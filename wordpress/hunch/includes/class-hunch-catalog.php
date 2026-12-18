<?php
/**
 * Published posts as an Hunch catalog: their model input, the vectors the editors' browsers
 * sent, and the manifest and shards in `uploads/hunch/` (ADR 0007).
 *
 * @package Hunch
 */

defined( 'ABSPATH' ) || exit;

/**
 * The catalog.
 */
final class Hunch_Catalog {

	const META_VECTOR      = '_hunch_vector';
	const META_HASH        = '_hunch_hash';
	const META_MODEL       = '_hunch_model';
	const META_STALE       = '_hunch_stale';
	const META_PROVISIONAL = '_hunch_provisional';
	const HOOK             = 'hunch_regenerate';
	const STATE            = 'hunch_state';
	const LOCK             = 'hunch_regenerating';
	const RETRIES          = 'hunch_retries';
	const DIRTY            = 'hunch_dirty';
	const STATUS_TRANSIENT = 'hunch_status_counts';

	/**
	 * Seconds after which a lock left by a run that died (a fatal error, a timeout) is taken over.
	 */
	const LOCK_TTL = 600;

	/**
	 * Failed scheduled runs are retried this often, 2, 4 and 8 minutes apart.
	 */
	const MAX_RETRIES = 3;

	/**
	 * Hooks.
	 */
	public static function init() {
		add_action( self::HOOK, array( __CLASS__, 'scheduled_regenerate' ) );
		add_action( 'transition_post_status', array( __CLASS__, 'on_transition' ), 10, 3 );
		add_action( 'wp_after_insert_post', array( __CLASS__, 'on_after_insert' ), 10, 2 );
		add_action( 'deleted_post', array( __CLASS__, 'on_deleted_post' ), 10, 2 );
		add_action( 'set_object_terms', array( __CLASS__, 'on_set_object_terms' ), 10, 6 );
		add_action( 'added_post_meta', array( __CLASS__, 'on_post_meta_change' ), 10, 3 );
		add_action( 'updated_post_meta', array( __CLASS__, 'on_post_meta_change' ), 10, 3 );
		add_action( 'deleted_post_meta', array( __CLASS__, 'on_post_meta_change' ), 10, 3 );
		add_action( 'wp_update_comment_count', array( __CLASS__, 'on_comment_count' ) );
		add_action( 'add_option_' . Hunch_Settings::OPTION, array( __CLASS__, 'on_settings_change' ) );
		add_action( 'update_option_' . Hunch_Settings::OPTION, array( __CLASS__, 'on_settings_change' ) );
		add_action( 'admin_init', array( __CLASS__, 'check_languages' ) );
		add_action( 'admin_init', array( __CLASS__, 'check_reconciliation' ) );
	}

	/**
	 * Deactivation: no regeneration left scheduled.
	 */
	public static function deactivate() {
		wp_clear_scheduled_hook( self::HOOK );
		self::clear_status_cache();
	}

	/**
	 * The model the vectors come from: EmbeddingGemma, pinned as the CLI pins it, with the
	 * weights variant of the settings (q8, or the experimental q4: the CLI's `--dtype q4`).
	 * The variant is part of the embedding space: changing it makes every vector stale.
	 *
	 * @return array
	 */
	public static function model() {
		$model          = Hunch_Format::embedding_gemma();
		$model['dtype'] = Hunch_Settings::get( 'weights' );
		if ( 'q4' === $model['dtype'] ) {
			// The q4 file browsers can run, as the CLI picks it (`EMBEDDING_GEMMA.files`). Right
			// after `dtype`, where the CLI writes it: the manifests are compared byte for byte.
			$model = array_slice( $model, 0, 3, true ) + array( 'file' => 'model_no_gather' ) + array_slice( $model, 3, null, true );
		}
		return $model;
	}

	/**
	 * The model fields an embedder (the browser or the CLI) needs to match this site's space.
	 *
	 * @return array{id: string, revision: string, dtype: string, file: string|null, nativeDims: int}
	 */
	public static function model_info() {
		$model = self::model();
		return array(
			'id'         => $model['id'],
			'revision'   => $model['revision'],
			'dtype'      => $model['dtype'],
			'file'       => isset( $model['file'] ) ? $model['file'] : null,
			'nativeDims' => $model['nativeDims'],
		);
	}

	/**
	 * The model's key in post meta: vectors from another model or revision are not used.
	 *
	 * @return string
	 */
	public static function model_key() {
		$model = self::model();
		$file  = empty( $model['file'] ) ? '' : '/' . $model['file'];
		return $model['id'] . '@' . $model['revision'] . '|' . $model['dtype'] . $file . '|' . $model['nativeDims'];
	}

	/**
	 * Whether a post belongs in the catalog: published, public, of an indexed type, no password.
	 *
	 * @param WP_Post|int|null $post The post.
	 * @return bool
	 */
	public static function is_indexed( $post ) {
		$post    = get_post( $post );
		$indexed = self::is_candidate( $post );
		/**
		 * Filters whether a post belongs in the Hunch catalog.
		 *
		 * @param bool         $indexed Whether the post is indexed.
		 * @param WP_Post|null $post    The post.
		 */
		return (bool) apply_filters( 'hunch_is_indexed', $indexed, $post );
	}

	/**
	 * Whether a post matches the base catalog query (published, no password, configured post type),
	 * before applying the `hunch_is_indexed` filter.
	 *
	 * @param WP_Post|int|null $post The post.
	 * @return bool
	 */
	private static function is_candidate( $post ) {
		$post = get_post( $post );
		return $post instanceof WP_Post
			&& 'publish' === $post->post_status
			&& '' === $post->post_password
			&& in_array( $post->post_type, (array) Hunch_Settings::get( 'post_types' ), true );
	}

	/**
	 * The languages with their own catalog: Polylang's language slugs, or none (one catalog for
	 * the whole site) without Polylang.
	 *
	 * @return string[]
	 */
	public static function languages() {
		if ( ! function_exists( 'pll_languages_list' ) ) {
			return array();
		}
		$slugs = array_map( 'sanitize_key', (array) pll_languages_list( array( 'fields' => 'slug' ) ) );
		return array_values( array_unique( array_filter( $slugs ) ) );
	}

	/**
	 * A post's language, as a catalog key: its Polylang language (the default language when it
	 * has none yet), or null when it is in every language's catalog (no Polylang, or a post type
	 * Polylang doesn't translate).
	 *
	 * @param WP_Post $post The post.
	 * @return string|null
	 */
	public static function post_language( WP_Post $post ) {
		if ( ! self::languages() || ! function_exists( 'pll_get_post_language' )
			|| ( function_exists( 'pll_is_translated_post_type' ) && ! pll_is_translated_post_type( $post->post_type ) ) ) {
			return null;
		}
		$language = pll_get_post_language( $post->ID, 'slug' );
		if ( ! $language && function_exists( 'pll_default_language' ) ) {
			$language = pll_default_language( 'slug' );
		}
		return $language ? sanitize_key( $language ) : null;
	}

	/**
	 * The language of the page being rendered, as a catalog key: Polylang's current language
	 * (the default one where there is none, as in the block editor), or null without Polylang.
	 *
	 * @return string|null
	 */
	public static function current_language() {
		if ( ! self::languages() ) {
			return null;
		}
		$language = function_exists( 'pll_current_language' ) ? pll_current_language( 'slug' ) : false;
		if ( ! $language && function_exists( 'pll_default_language' ) ) {
			$language = pll_default_language( 'slug' );
		}
		return $language ? sanitize_key( $language ) : null;
	}

	/**
	 * Query arguments that keep a fallback list in one language (none without Polylang).
	 *
	 * @param string|null $language A catalog key, from `post_language()` or `current_language()`.
	 * @return array
	 */
	public static function language_query( $language ) {
		return null === $language ? array() : array( 'lang' => $language );
	}

	/**
	 * The model input for a post (title and plain text in the document prompt) and its hash.
	 *
	 * @param WP_Post $post The post.
	 * @return array{input: string, hash: string}
	 */
	public static function input( WP_Post $post ) {
		$model = self::model();
		$title = Hunch_Format::html_to_text( $post->post_title );
		/**
		 * Filters the plain text a post is embedded from. It stays on the site: only the
		 * editor's browser sees it.
		 *
		 * @param string  $text The text.
		 * @param WP_Post $post The post.
		 */
		$text  = (string) apply_filters( 'hunch_post_text', Hunch_Format::html_to_text( strip_shortcodes( $post->post_content ) ), $post );
		$input = Hunch_Format::document_input( $model['documentPrompt'], $title, $text );
		return array(
			'input' => $input,
			'hash'  => Hunch_Format::input_hash( $model, $input ),
		);
	}

	/**
	 * Whether the post has a stored vector for the current model (current or stale).
	 *
	 * @param WP_Post $post The post.
	 * @return bool
	 */
	public static function has_vector( WP_Post $post ) {
		return get_post_meta( $post->ID, self::META_MODEL, true ) === self::model_key()
			&& '' !== get_post_meta( $post->ID, self::META_VECTOR, true );
	}

	/**
	 * Whether the post's stored vector is for its current input and model.
	 *
	 * @param WP_Post $post The post.
	 * @param string  $hash The current input hash.
	 * @return bool
	 */
	public static function is_current( WP_Post $post, $hash ) {
		return get_post_meta( $post->ID, self::META_HASH, true ) === $hash
			&& self::has_vector( $post );
	}

	/**
	 * Checks a vector sent by a browser: base64 of the model's `nativeDims` little-endian
	 * float32 components, all finite, not all zero.
	 *
	 * @param mixed $base64 The encoded vector.
	 * @return string|WP_Error The decoded bytes.
	 */
	public static function check_vector( $base64 ) {
		$dims  = self::model()['nativeDims'];
		$bytes = is_string( $base64 ) ? base64_decode( $base64, true ) : false; // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_decode -- binary vector data.
		if ( false === $bytes || strlen( $bytes ) !== $dims * 4 ) {
			return new WP_Error(
				'hunch_bad_vector',
				sprintf(
					/* translators: %d: number of float32 values */
					__( 'The vector must be %d float32 values, base64-encoded.', 'hunch' ),
					$dims
				),
				array( 'status' => 400 )
			);
		}
		$sum = 0.0;
		foreach ( unpack( 'g*', $bytes ) as $x ) {
			if ( ! is_finite( $x ) ) {
				return new WP_Error( 'hunch_bad_vector', __( 'The vector has a non-finite component.', 'hunch' ), array( 'status' => 400 ) );
			}
			$sum += $x * $x;
		}
		if ( ! ( $sum > 0 ) || ! is_finite( $sum ) ) {
			return new WP_Error( 'hunch_bad_vector', __( 'The vector is zero.', 'hunch' ), array( 'status' => 400 ) );
		}
		return $bytes;
	}

	/**
	 * Stores a post's vector with the hash of the input it was made from, and schedules a
	 * regeneration when the post is indexed.
	 *
	 * @param WP_Post $post  The post.
	 * @param string  $hash  The input hash.
	 * @param string  $bytes The vector, from `check_vector()`.
	 * @return bool True when the vector, hash and model metadata all persisted.
	 */
	public static function store( WP_Post $post, $hash, $bytes ) {
		$vector      = base64_encode( $bytes ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode -- binary vector data.
		$model       = self::model_key();
		$was_indexed = self::is_indexed( $post );
		// Mark vectors stored before a post is indexed (e.g. scheduled posts) as provisional before
		// saving the vector, so an unpublished revision cannot become public after an unembedded edit.
		if ( ! $was_indexed ) {
			update_post_meta( $post->ID, self::META_PROVISIONAL, '1' );
			if ( '1' !== get_post_meta( $post->ID, self::META_PROVISIONAL, true ) ) {
				return false;
			}
		}
		// update_post_meta() also returns false for an unchanged value, so read each value back.
		update_post_meta( $post->ID, self::META_VECTOR, $vector );
		if ( get_post_meta( $post->ID, self::META_VECTOR, true ) !== $vector ) {
			return false;
		}
		update_post_meta( $post->ID, self::META_HASH, $hash );
		if ( get_post_meta( $post->ID, self::META_HASH, true ) !== $hash ) {
			return false;
		}
		update_post_meta( $post->ID, self::META_MODEL, $model );
		if ( get_post_meta( $post->ID, self::META_MODEL, true ) !== $model ) {
			return false;
		}
		// Re-read the post instead of clearing _hunch_stale blindly, so a concurrent save that
		// landed after the caller validated the input stays marked stale.
		wp_cache_delete( $post->ID, 'posts' );
		wp_cache_delete( $post->ID, 'post_meta' );
		$fresh  = get_post( $post->ID );
		$target = $fresh instanceof WP_Post ? $fresh : $post;
		$stale  = false;
		if ( $fresh instanceof WP_Post ) {
			$stale = self::sync_stale_meta( $fresh, self::input( $fresh )['hash'] );
		} else {
			delete_post_meta( $post->ID, self::META_STALE );
		}
		$now_indexed = self::is_indexed( $target );
		if ( $was_indexed || ( $now_indexed && ! $stale ) ) {
			delete_post_meta( $post->ID, self::META_PROVISIONAL );
		}
		self::clear_status_cache();
		if ( $now_indexed ) {
			self::schedule();
		}
		return true;
	}

	/**
	 * Posts that need a vector, for the "Build index" screen: scans up to `$scan` indexed posts
	 * after `$after` (by ID) and returns those whose vector is missing or stale.
	 *
	 * @param int $after Last post ID already scanned.
	 * @param int $limit Most posts to return.
	 * @param int $scan  Most posts to scan.
	 * @return array{posts: array[], cursor: int, done: bool, scanned: int}
	 */
	public static function pending( $after, $limit, $scan = 200 ) {
		global $wpdb;
		$types        = (array) Hunch_Settings::get( 'post_types' );
		$placeholders = implode( ', ', array_fill( 0, count( $types ), '%s' ) );
		// Ordered by ID so the scan can resume from a cursor; WP_Query has no "ID greater than".
		$ids     = $wpdb->get_col( // phpcs:ignore WordPress.DB.DirectDatabaseQuery
			$wpdb->prepare( // phpcs:ignore WordPress.DB.PreparedSQLPlaceholders.ReplacementsWrongNumber -- one %s per post type.
				"SELECT ID FROM {$wpdb->posts} WHERE ID > %d AND post_status = 'publish' AND post_password = '' AND post_type IN ($placeholders) ORDER BY ID ASC LIMIT %d", // phpcs:ignore WordPress.DB.PreparedSQLPlaceholders.UnfinishedPrepare, WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- the placeholders are built above.
				array_merge( array( (int) $after ), $types, array( (int) $scan ) )
			)
		);
		$ids     = array_map( 'intval', $ids );
		$posts   = array();
		$cursor  = (int) $after;
		$scanned = 0;
		_prime_post_caches( $ids, false, true );
		foreach ( $ids as $id ) {
			if ( count( $posts ) >= $limit ) {
				break;
			}
			$post   = get_post( $id );
			$cursor = $id;
			++$scanned;
			if ( ! $post || ! self::is_indexed( $post ) ) {
				continue;
			}
			$input = self::input( $post );
			if ( ! self::is_current( $post, $input['hash'] ) ) {
				$posts[] = array(
					'id'    => $post->ID,
					'title' => get_the_title( $post ),
					'input' => $input['input'],
					'hash'  => $input['hash'],
				);
			}
		}
		return array(
			'posts'   => $posts,
			'cursor'  => $cursor,
			'done'    => count( $ids ) === $scanned && count( $ids ) < $scan,
			'scanned' => $scanned,
		);
	}

	/**
	 * Live counts of published posts: total, with a vector for the current model, missing a vector,
	 * and with an outdated vector (changed since embedding). Also refreshes the transient used by
	 * the admin notice.
	 *
	 * @return array{total: int, embedded: int, missing: int, stale: int}
	 */
	public static function counts() {
		if ( has_filter( 'hunch_is_indexed' ) ) {
			$counts = self::filtered_counts();
			set_transient( self::STATUS_TRANSIENT, $counts, 5 * MINUTE_IN_SECONDS );
			return $counts;
		}
		$common         = array(
			'post_type'      => (array) Hunch_Settings::get( 'post_types' ),
			'post_status'    => 'publish',
			'has_password'   => false,
			'fields'         => 'ids',
			'posts_per_page' => 1,
			'no_found_rows'  => false,
			// Every language: Polylang filters queries by language unless told otherwise.
			'lang'           => '',
		);
		$total          = new WP_Query( $common );
		$total_count    = (int) $total->found_posts;
		$embedded_count = 0;
		$stale_count    = 0;
		if ( $total_count > 0 ) {
			$model_clause   = array(
				'key'   => self::META_MODEL,
				'value' => self::model_key(),
			);
			$embedded       = new WP_Query(
				$common + array(
					'meta_query' => array( $model_clause ), // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query
				)
			);
			$embedded_count = (int) $embedded->found_posts;
			if ( $embedded_count > 0 ) {
				$stale       = new WP_Query(
					$common + array(
						'meta_query' => array( // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query
							$model_clause,
							array(
								'key'   => self::META_STALE,
								'value' => '1',
							),
						),
					)
				);
				$stale_count = min( $embedded_count, (int) $stale->found_posts );
			}
		}//end if
		$counts = array(
			'total'    => $total_count,
			'embedded' => $embedded_count,
			'missing'  => max( 0, $total_count - $embedded_count ),
			'stale'    => $stale_count,
		);
		set_transient( self::STATUS_TRANSIENT, $counts, 5 * MINUTE_IN_SECONDS );
		return $counts;
	}

	/**
	 * Counts indexed posts by paging through candidates when a `hunch_is_indexed` filter is
	 * registered, so counts and `needs_regeneration()` match `write()`.
	 *
	 * @return array{total: int, embedded: int, missing: int, stale: int}
	 */
	private static function filtered_counts() {
		$model_key      = self::model_key();
		$total_count    = 0;
		$embedded_count = 0;
		$stale_count    = 0;
		for ( $page = 1; ; $page++ ) {
			$query = new WP_Query(
				array(
					'post_type'              => (array) Hunch_Settings::get( 'post_types' ),
					'post_status'            => 'publish',
					'has_password'           => false,
					'orderby'                => 'ID',
					'order'                  => 'ASC',
					'posts_per_page'         => 200, // phpcs:ignore WordPress.WP.PostsPerPage.posts_per_page_posts_per_page -- paged scan when hunch_is_indexed is hooked.
					'paged'                  => $page,
					'no_found_rows'          => true,
					'ignore_sticky_posts'    => true,
					'suppress_filters'       => true,
					// Every language: Polylang filters queries by language unless told otherwise.
					'lang'                   => '',
					'update_post_meta_cache' => true,
					'update_post_term_cache' => true,
				)
			);
			if ( ! $query->posts ) {
				break;
			}
			foreach ( $query->posts as $post ) {
				if ( ! self::is_indexed( $post ) ) {
					continue;
				}
				++$total_count;
				if ( get_post_meta( $post->ID, self::META_MODEL, true ) === $model_key ) {
					++$embedded_count;
					if ( '1' === get_post_meta( $post->ID, self::META_STALE, true ) ) {
						++$stale_count;
					}
				}
			}
			wp_cache_flush_runtime();
			if ( count( $query->posts ) < 200 ) {
				break;
			}
		}//end for
		return array(
			'total'    => $total_count,
			'embedded' => $embedded_count,
			'missing'  => max( 0, $total_count - $embedded_count ),
			'stale'    => $stale_count,
		);
	}

	/**
	 * Cached counts for the wp-admin notice, cleared whenever posts, vectors or settings change.
	 *
	 * @return array{total: int, embedded: int, missing: int, stale: int}
	 */
	public static function cached_counts() {
		$cached = get_transient( self::STATUS_TRANSIENT );
		if ( is_array( $cached ) && isset( $cached['total'], $cached['embedded'], $cached['missing'], $cached['stale'] ) ) {
			return $cached;
		}
		return self::counts();
	}

	/**
	 * Drops the cached counts used by the wp-admin notice.
	 */
	public static function clear_status_cache() {
		delete_transient( self::STATUS_TRANSIENT );
	}

	/**
	 * Whether `_hunch_stale` flags have been reconciled against stored input hashes for the active
	 * model (always true when no post has a vector for it yet).
	 *
	 * @param array $counts Counts from `counts()`.
	 * @param array $state  Saved `hunch_state` option.
	 * @return bool
	 */
	public static function is_stale_reconciled( array $counts, array $state ) {
		if ( 0 === (int) $counts['embedded'] ) {
			return true;
		}
		return isset( $state['stale'], $state['reconciledModel'] )
			&& self::model_key() === $state['reconciledModel'];
	}

	/**
	 * Whether the published catalog has pending changes, a failed last build, or unreconciled
	 * stale flags that a regeneration should resolve.
	 *
	 * @param array|null $counts Optional counts from `counts()`.
	 * @param array|null $state  Optional saved `hunch_state` option.
	 * @return bool
	 */
	public static function needs_regeneration( $counts = null, $state = null ) {
		if ( '' !== (string) get_option( self::DIRTY, '' ) ) {
			return true;
		}
		if ( null === $state ) {
			$saved = get_option( self::STATE, array() );
			$state = is_array( $saved ) ? $saved : array();
		}
		if ( ! empty( $state['error'] ) ) {
			return true;
		}
		if ( null === $counts ) {
			$counts = self::counts();
		}
		if ( ! self::is_stale_reconciled( $counts, $state ) ) {
			return true;
		}
		$embedded = (int) $counts['embedded'];
		if ( $embedded > 0 && empty( $state['version'] ) ) {
			return true;
		}
		if ( 0 === $embedded && ! empty( $state['version'] ) ) {
			return true;
		}
		return isset( $state['count'] ) && (int) $state['count'] !== $embedded;
	}

	/**
	 * Counts, active model and last build state for the "Build index" screen, REST API and WP-CLI.
	 *
	 * @return array{total: int, embedded: int, missing: int, stale: int, staleReconciled: bool, needsRegenerate: bool, model: array, state: array}
	 */
	public static function status() {
		$saved  = get_option( self::STATE, array() );
		$state  = is_array( $saved ) ? $saved : array();
		$counts = self::counts();
		return $counts + array(
			'staleReconciled' => self::is_stale_reconciled( $counts, $state ),
			'needsRegenerate' => self::needs_regeneration( $counts, $state ),
			'model'           => self::model_info(),
			'state'           => $state,
		);
	}

	/**
	 * Schedules a regeneration in 30 seconds, once: many changes in a row write once.
	 */
	public static function schedule() {
		update_option( self::DIRTY, wp_generate_password( 12, false ), false );
		$next = wp_next_scheduled( self::HOOK );
		// A retry or the empty catalog's clean-up may be pending further out: don't wait for it.
		if ( ! $next || $next > time() + 60 ) {
			wp_schedule_single_event( time() + 30, self::HOOK );
		}
	}

	/**
	 * Settings were added or changed: refresh cached counts and rebuild.
	 */
	public static function on_settings_change() {
		self::clear_status_cache();
		self::schedule();
	}

	/**
	 * A post entered or left the published state, or changed while published.
	 *
	 * @param string  $new_status New status.
	 * @param string  $old_status Old status.
	 * @param WP_Post $post       The post.
	 */
	public static function on_transition( $new_status, $old_status, $post ) {
		if ( ( 'publish' === $new_status || 'publish' === $old_status )
			&& in_array( $post->post_type, (array) Hunch_Settings::get( 'post_types' ), true ) ) {
			self::clear_status_cache();
			self::schedule();
		}
	}

	/**
	 * Marks a published post's stored vector stale (or clears the flag if reverted) once a save
	 * finishes, including edits made via WP-CLI, the REST API or the classic editor.
	 *
	 * @param int     $post_id Post ID.
	 * @param WP_Post $post    The saved post.
	 */
	public static function on_after_insert( $post_id, $post ) {
		unset( $post_id );
		if ( ! $post instanceof WP_Post || ! self::is_indexed( $post ) || ! self::has_vector( $post ) ) {
			return;
		}
		$stale = self::sync_stale_meta( $post, self::input( $post )['hash'] );
		if ( '1' === get_post_meta( $post->ID, self::META_PROVISIONAL, true ) ) {
			if ( $stale ) {
				self::delete_vector( $post->ID );
			} else {
				delete_post_meta( $post->ID, self::META_PROVISIONAL );
			}
		}
		self::clear_status_cache();
	}

	/**
	 * A published post was permanently deleted (skipping the trash, e.g. `wp post delete --force`
	 * or `DELETE /wp/v2/posts/<id>?force=true`), which does not fire `transition_post_status`.
	 *
	 * @param int     $post_id Post ID.
	 * @param WP_Post $post    The deleted post.
	 */
	public static function on_deleted_post( $post_id, $post ) {
		unset( $post_id );
		if ( $post instanceof WP_Post
			&& 'publish' === $post->post_status
			&& in_array( $post->post_type, (array) Hunch_Settings::get( 'post_types' ), true ) ) {
			self::clear_status_cache();
			self::schedule();
		}
	}

	/**
	 * Removes all stored vector metadata for a post.
	 *
	 * @param int $post_id Post ID.
	 */
	private static function delete_vector( $post_id ) {
		foreach ( array( self::META_VECTOR, self::META_HASH, self::META_MODEL, self::META_STALE, self::META_PROVISIONAL ) as $key ) {
			delete_post_meta( $post_id, $key );
		}
	}

	/**
	 * Keeps `_hunch_stale` in sync with whether a post's stored hash matches `$hash`.
	 *
	 * @param WP_Post $post The post (already known to have a vector for the current model).
	 * @param string  $hash The post's current input hash.
	 * @return bool True when the stored vector is stale.
	 */
	private static function sync_stale_meta( WP_Post $post, $hash ) {
		$stale  = get_post_meta( $post->ID, self::META_HASH, true ) !== $hash;
		$marked = '1' === get_post_meta( $post->ID, self::META_STALE, true );
		if ( $stale && ! $marked ) {
			update_post_meta( $post->ID, self::META_STALE, '1' );
		} elseif ( ! $stale && $marked ) {
			delete_post_meta( $post->ID, self::META_STALE );
		}
		return $stale;
	}

	/**
	 * Comment counts set the priors when the site chose so.
	 */
	public static function on_comment_count() {
		if ( 'comments' === Hunch_Settings::get( 'priors' ) ) {
			self::schedule();
		}
	}

	/**
	 * A post's terms (categories, tags) changed: rebuild the catalog for published candidate posts,
	 * including when `hunch_is_indexed` now excludes the post so its old entry is removed.
	 *
	 * @param int        $object_id  Object ID.
	 * @param array      $terms      An array of object term IDs or slugs.
	 * @param array      $tt_ids     An array of term taxonomy IDs.
	 * @param string     $taxonomy   Taxonomy slug.
	 * @param bool       $append     Whether to append new terms to the old terms.
	 * @param array|null $old_tt_ids Old array of term taxonomy IDs.
	 */
	public static function on_set_object_terms( $object_id, $terms = array(), $tt_ids = array(), $taxonomy = '', $append = false, $old_tt_ids = null ) {
		unset( $terms, $taxonomy, $append );
		if ( is_array( $old_tt_ids ) && $tt_ids === $old_tt_ids ) {
			return;
		}
		if ( self::is_candidate( (int) $object_id ) ) {
			self::clear_status_cache();
			self::schedule();
		}
	}

	/**
	 * A post's featured image or primary category changed: rebuild the catalog for published
	 * candidate posts, including when `hunch_is_indexed` now excludes the post.
	 *
	 * @param int|string[] $meta_id  Meta ID (or array of IDs on delete).
	 * @param int          $post_id  Post ID.
	 * @param string       $meta_key Meta key.
	 */
	public static function on_post_meta_change( $meta_id, $post_id, $meta_key ) {
		unset( $meta_id );
		if ( ! in_array( $meta_key, array( '_thumbnail_id', '_yoast_wpseo_primary_category' ), true ) ) {
			return;
		}
		if ( self::is_candidate( (int) $post_id ) ) {
			self::clear_status_cache();
			self::schedule();
		}
	}

	/**
	 * The directory and URL of the published files: `uploads/hunch/`, and with Polylang one
	 * directory in it per language, such as `uploads/hunch/de/`.
	 *
	 * @param string $language A catalog key, or '' for the site's single catalog.
	 * @return array{dir: string, url: string}
	 */
	public static function location( $language = '' ) {
		$uploads = wp_upload_dir( null, false );
		$path    = '/hunch' . ( '' === $language ? '' : '/' . $language );
		return array(
			'dir' => $uploads['basedir'] . $path,
			'url' => set_url_scheme( $uploads['baseurl'] . $path ),
		);
	}

	/**
	 * A manifest of the site, for what works on any catalog (the visitor's signals are shared by
	 * all of them): the current language's, else the first language's that has one.
	 *
	 * @return string|null
	 */
	public static function any_manifest_url() {
		$url = self::manifest_url();
		foreach ( self::languages() as $language ) {
			$url = $url ? $url : self::manifest_url( $language );
		}
		return $url;
	}

	/**
	 * The manifest's URL with its version (so caches in front of it see a new URL after a
	 * rebuild), or null before the first build. With Polylang, the manifest of a language.
	 *
	 * @param string|null $language A catalog key; the current page's language when null.
	 * @return string|null
	 */
	public static function manifest_url( $language = null ) {
		$key      = self::languages() ? (string) ( null === $language ? self::current_language() : $language ) : '';
		$catalogs = self::saved_catalogs();
		$version  = isset( $catalogs[ $key ] ) ? $catalogs[ $key ] : null;
		if ( empty( $version ) ) {
			return null;
		}
		return self::location( $key )['url'] . '/manifest.json?v=' . rawurlencode( (string) $version );
	}

	/**
	 * A post as a catalog item.
	 *
	 * @param WP_Post $post The post.
	 * @return array
	 */
	public static function item( WP_Post $post ) {
		$tags  = array();
		$terms = get_the_terms( $post, 'post_tag' );
		if ( is_array( $terms ) ) {
			foreach ( $terms as $term ) {
				$tags[] = html_entity_decode( $term->name, ENT_QUOTES, 'UTF-8' );
			}
		}
		$image = get_the_post_thumbnail_url( $post, 'medium' );
		$item  = array(
			'id'      => self::item_id( $post ),
			'url'     => (string) get_permalink( $post ),
			'title'   => Hunch_Format::html_to_text( get_the_title( $post ) ),
			'section' => self::section( $post ),
			'tags'    => $tags,
			'date'    => Hunch_Format::iso_time( (int) get_post_time( 'U', true, $post ) ),
			'image'   => $image ? $image : null,
		);
		if ( 'comments' === Hunch_Settings::get( 'priors' ) ) {
			$item['popularity'] = (int) $post->comment_count;
		}
		/**
		 * Filters a post's published item: `id`, `url`, `title`, `section`, `tags`, `date`,
		 * `image`, and `popularity` (sets the cold-start order). Its text is never published.
		 *
		 * @param array   $item The item.
		 * @param WP_Post $post The post.
		 */
		return apply_filters( 'hunch_item', $item, $post );
	}

	/**
	 * A post's stable item id: its GUID, as in the site's RSS feed, so a catalog built by the
	 * CLI from the feed has the same ids (and visitors' signals carry over).
	 *
	 * @param WP_Post $post The post.
	 * @return string
	 */
	public static function item_id( WP_Post $post ) {
		$guid = html_entity_decode( (string) $post->guid, ENT_QUOTES, 'UTF-8' );
		return '' === $guid ? (string) $post->ID : $guid;
	}

	/**
	 * A post's primary category (Yoast SEO's, where set, else the first), or null when it has none.
	 *
	 * @param WP_Post $post The post.
	 * @return WP_Term|null
	 */
	public static function primary_category( WP_Post $post ) {
		$primary    = (int) get_post_meta( $post->ID, '_yoast_wpseo_primary_category', true );
		$categories = get_the_category( $post->ID );
		if ( ! is_array( $categories ) || ! $categories ) {
			return null;
		}
		foreach ( $categories as $category ) {
			if ( (int) $category->term_id === $primary ) {
				return $category;
			}
		}
		return $categories[0];
	}

	/**
	 * A post's section: its primary category (Yoast SEO's, where set, else the first), unless
	 * sections are off.
	 *
	 * @param WP_Post $post The post.
	 * @return string|null
	 */
	public static function section( WP_Post $post ) {
		$section = null;
		if ( 'category' === Hunch_Settings::get( 'sections' ) ) {
			$term    = self::primary_category( $post );
			$section = $term ? html_entity_decode( $term->name, ENT_QUOTES, 'UTF-8' ) : null;
		}
		/**
		 * Filters a post's section (one shard per section). Null for none.
		 *
		 * @param string|null $section The section.
		 * @param WP_Post     $post    The post.
		 */
		return apply_filters( 'hunch_post_section', $section, $post );
	}

	/**
	 * The scheduled run: a failed write is retried a few times, further apart each time.
	 */
	public static function scheduled_regenerate() {
		$result = self::regenerate();
		if ( ! is_wp_error( $result ) ) {
			delete_option( self::RETRIES );
			return;
		}
		if ( 'hunch_write_failed' === $result->get_error_code() ) {
			self::schedule_retry();
		}
		// Busy: regenerate() has scheduled the next run.
	}

	/**
	 * Writes the manifest and shards immediately, replacing any queued run. A failed write starts a
	 * fresh retry cycle (2, 4 and 8 minutes) so clearing the queued hook never leaves stored
	 * vectors without a retry; when busy, `regenerate()` schedules a follow-up run.
	 *
	 * @return array|WP_Error The new state, or the error from `regenerate()`.
	 */
	public static function regenerate_now() {
		wp_clear_scheduled_hook( self::HOOK );
		$result = self::regenerate();
		if ( ! is_wp_error( $result ) ) {
			delete_option( self::RETRIES );
		} elseif ( 'hunch_write_failed' === $result->get_error_code() ) {
			delete_option( self::RETRIES );
			self::schedule_retry();
		}
		return $result;
	}

	/**
	 * Schedules the next exponential-backoff retry after a write failure, up to `MAX_RETRIES`.
	 */
	private static function schedule_retry() {
		$retries = (int) get_option( self::RETRIES, 0 ) + 1;
		if ( $retries <= self::MAX_RETRIES ) {
			if ( wp_schedule_single_event( time() + 60 * ( 2 ** $retries ), self::HOOK ) ) {
				update_option( self::RETRIES, $retries, false );
			}
		} else {
			// Given up: the next change or "Build index" starts again.
			delete_option( self::RETRIES );
		}
	}

	/**
	 * Writes the manifest and shards from every published post with a vector, one run at a time.
	 *
	 * @return array|WP_Error The new state: `version`, `count`, `pending`, `stale`, `reconciledModel`, `generatedAt`.
	 */
	public static function regenerate() {
		$token = self::lock();
		if ( null === $token ) {
			self::schedule();
			return new WP_Error( 'hunch_busy', __( 'A regeneration is running.', 'hunch' ), array( 'status' => 409 ) );
		}
		try {
			$state = self::write();
		} catch ( Exception $e ) {
			$state = new WP_Error( 'hunch_write_failed', $e->getMessage(), array( 'status' => 500 ) );
			$saved = get_option( self::STATE, array() );
			update_option( self::STATE, array_merge( is_array( $saved ) ? $saved : array(), array( 'error' => $e->getMessage() ) ), false );
		} finally {
			self::unlock( $token );
		}
		return $state;
	}

	/**
	 * Takes the regeneration lock: a row in the options table inserted atomically (INSERT
	 * IGNORE, as WordPress's own upgrader lock), holding a random token and its expiry. A lock
	 * past its expiry is taken over with a compare-and-swap on its old value.
	 *
	 * @return string|null The lock's value, to release it with; null when another run holds it.
	 */
	private static function lock() {
		global $wpdb;
		$value = wp_generate_password( 20, false ) . ':' . ( time() + self::LOCK_TTL );
		// phpcs:disable WordPress.DB.DirectDatabaseQuery -- the lock must bypass the options cache.
		$inserted = $wpdb->query( $wpdb->prepare( "INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'no')", self::LOCK, $value ) );
		if ( ! $inserted ) {
			$held    = (string) $wpdb->get_var( $wpdb->prepare( "SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", self::LOCK ) );
			$expires = (int) substr( (string) strrchr( $held, ':' ), 1 );
			$taken   = '' !== $held && $expires < time()
				&& $wpdb->query( $wpdb->prepare( "UPDATE {$wpdb->options} SET option_value = %s WHERE option_name = %s AND option_value = %s", $value, self::LOCK, $held ) );
			if ( ! $taken ) {
				return null;
			}
		}
		// phpcs:enable WordPress.DB.DirectDatabaseQuery
		wp_cache_delete( self::LOCK, 'options' );
		return $value;
	}

	/**
	 * Releases the lock, unless another run has taken it over meanwhile.
	 *
	 * @param string $value The value `lock()` returned.
	 */
	private static function unlock( $value ) {
		global $wpdb;
		$wpdb->query( $wpdb->prepare( "DELETE FROM {$wpdb->options} WHERE option_name = %s AND option_value = %s", self::LOCK, $value ) ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery
		wp_cache_delete( self::LOCK, 'options' );
	}

	/**
	 * The regeneration itself: one catalog for the site, or with Polylang one per language
	 * (posts of untranslated types are in each).
	 *
	 * @return array
	 * @throws Exception When a catalog cannot be written (see Hunch_Writer::write()).
	 */
	private static function write() {
		$dirty_token = (string) get_option( self::DIRTY, '' );
		$settings    = Hunch_Settings::get();
		$model_key   = self::model_key();
		$languages   = self::languages();
		$keys        = $languages ? $languages : array( '' );
		$groups      = array_fill_keys( $keys, array() );
		$items       = array();
		$rows        = array();
		$seen_ids    = array_fill_keys( $keys, array() );
		$pending     = 0;
		$stale       = 0;
		// Newest first: the catalog order, and so the cold-start order unless comments decide.
		for ( $page = 1; ; $page++ ) {
			$query = new WP_Query(
				array(
					'post_type'              => $settings['post_types'],
					'post_status'            => 'publish',
					'has_password'           => false,
					'orderby'                => array(
						'date' => 'DESC',
						'ID'   => 'DESC',
					),
					'posts_per_page'         => 200, // phpcs:ignore WordPress.WP.PostsPerPage.posts_per_page_posts_per_page -- ids and meta, in pages.
					'paged'                  => $page,
					'no_found_rows'          => true,
					'ignore_sticky_posts'    => true,
					'suppress_filters'       => true,
					// Every language: Polylang filters queries by language unless told otherwise.
					'lang'                   => '',
					'update_post_meta_cache' => true,
					'update_post_term_cache' => true,
				)
			);
			if ( ! $query->posts ) {
				break;
			}
			foreach ( $query->posts as $post ) {
				if ( ! self::is_indexed( $post ) ) {
					continue;
				}
				$vector = get_post_meta( $post->ID, self::META_VECTOR, true );
				if ( '' === $vector || get_post_meta( $post->ID, self::META_MODEL, true ) !== $model_key ) {
					++$pending;
					continue;
				}
				$bytes = self::check_vector( $vector );
				if ( is_wp_error( $bytes ) ) {
					++$pending;
					continue;
				}
				$is_stale = self::sync_stale_meta( $post, self::input( $post )['hash'] );
				if ( '1' === get_post_meta( $post->ID, self::META_PROVISIONAL, true ) ) {
					if ( $is_stale ) {
						// Never publish a vector computed from an unpublished revision that changed.
						self::delete_vector( $post->ID );
						++$pending;
						continue;
					}
					delete_post_meta( $post->ID, self::META_PROVISIONAL );
				}
				$item       = self::item( $post );
				$id         = (string) $item['id'];
				$language   = $languages ? self::post_language( $post ) : '';
				$targets    = array();
				$in_catalog = false;
				foreach ( ( null === $language ? $keys : array( $language ) ) as $key ) {
					// A language Polylang no longer lists has no catalog.
					if ( ! isset( $groups[ $key ] ) ) {
						continue;
					}
					$in_catalog = true;
					if ( ! isset( $seen_ids[ $key ][ $id ] ) ) {
						$targets[] = $key;
					}
				}
				if ( $in_catalog && ! $targets ) {
					continue;
				}
				if ( $is_stale ) {
					++$stale;
				}
				$index   = count( $items );
				$items[] = $item;
				$rows[]  = Hunch_Shard::row( array_values( unpack( 'g*', $bytes ) ), (int) $settings['dims'], $settings['quantization'] );
				foreach ( $targets as $key ) {
					$seen_ids[ $key ][ $id ] = true;
					$groups[ $key ][]        = $index;
				}
			}//end foreach
			wp_cache_flush_runtime();
		}//end for

		$state = array(
			'version'         => null,
			'count'           => count( $items ),
			'pending'         => $pending,
			'stale'           => $stale,
			'reconciledModel' => $model_key,
			'generatedAt'     => Hunch_Format::iso_time( time() ),
			'catalogs'        => array(),
			'languages'       => $keys,
		);
		// Each catalog is written on its own: a failure in one leaves the others (and the clean-up
		// below) to go ahead, and the saved state names the manifests actually on disk.
		$saved  = self::saved_catalogs();
		$empty  = array();
		$errors = array();
		foreach ( $groups as $key => $members ) {
			$location = self::location( $key );
			if ( ! $members ) {
				$empty[] = $location['dir'];
				continue;
			}
			try {
				self::prepare_dir( self::location()['dir'] );
				$result                    = Hunch_Writer::write(
					array(
						'items'        => array_map(
							static function ( $i ) use ( $items ) {
								return $items[ $i ];
							},
							$members
						),
						'rows'         => array_map(
							static function ( $i ) use ( $rows ) {
								return $rows[ $i ];
							},
							$members
						),
						'dir'          => $location['dir'],
						'model'        => self::model(),
						'dims'         => (int) $settings['dims'],
						'quantization' => $settings['quantization'],
						'shard_by'     => 'none' === $settings['sections'] ? 'none' : 'section',
					)
				);
				$state['catalogs'][ $key ] = $result['manifest']['version'];
				$state['generatedAt']      = $result['manifest']['generatedAt'];
			} catch ( Exception $e ) {
				$errors[] = $e;
				// Its previous manifest, if any, is still on disk and still the one to point at.
				if ( isset( $saved[ $key ] ) ) {
					$state['catalogs'][ $key ] = $saved[ $key ];
				}
			}//end try
		}//end foreach
		// Catalogs no longer written: the single one once Polylang is on, a language's once it is
		// gone, or every language's once Polylang is off.
		// The root's own `shards/` directory is never a catalog's: it has no manifest, and a
		// language named `shards` keeps its files in `shards/manifest.json` and `shards/shards/`.
		$root = self::location()['dir'];
		if ( $languages ) {
			$empty[] = $root;
		}
		foreach ( self::entries( $root ) as $name ) {
			if ( is_dir( $root . '/' . $name ) && ! isset( $groups[ $name ] ) ) {
				$empty[] = $root . '/' . $name;
			}
		}
		foreach ( $empty as $dir ) {
			self::retire( $dir );
		}
		$versions = array_values( $state['catalogs'] );
		if ( 1 === count( $versions ) && '' === array_key_first( $state['catalogs'] ) ) {
			$state['version'] = $versions[0];
		} elseif ( $versions ) {
			$state['version'] = substr( hash( 'sha256', implode( ',', $versions ) ), 0, 16 );
		}
		if ( $errors ) {
			update_option( self::STATE, $state, false );
			self::clear_status_cache();
			// regenerate() records the error with this state; scheduled_regenerate() and
			// regenerate_now() schedule the retries.
			throw $errors[0];
		}
		update_option( self::STATE, $state, false );
		if ( '' !== $dirty_token ) {
			global $wpdb;
			$deleted = $wpdb->query( $wpdb->prepare( "DELETE FROM {$wpdb->options} WHERE option_name = %s AND option_value = %s", self::DIRTY, $dirty_token ) ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery -- atomic compare-and-delete, as in unlock().
			if ( $deleted ) {
				wp_cache_delete( self::DIRTY, 'options' );
			}
		}
		self::clear_status_cache();
		return $state;
	}

	/**
	 * The catalogs of the saved state, by key. State written before catalogs were per language
	 * holds only the site's single catalog's version.
	 *
	 * @return array<string, string>
	 */
	private static function saved_catalogs() {
		$state = get_option( self::STATE, array() );
		if ( ! is_array( $state ) ) {
			return array();
		}
		if ( isset( $state['catalogs'] ) && is_array( $state['catalogs'] ) ) {
			return $state['catalogs'];
		}
		return empty( $state['version'] ) ? array() : array( '' => (string) $state['version'] );
	}

	/**
	 * Polylang turned on or off, or a language added or removed: the published catalogs no longer
	 * match the languages, so a regeneration is scheduled (checked in wp-admin).
	 */
	public static function check_languages() {
		$state = get_option( self::STATE, array() );
		if ( ! is_array( $state ) || empty( $state['version'] ) ) {
			return;
		}
		$expected = self::languages() ? self::languages() : array( '' );
		// The languages the last run wrote for (a language without posts has no catalog); state
		// from before per-language catalogs was written for the single one.
		$written = isset( $state['languages'] ) && is_array( $state['languages'] ) ? $state['languages'] : array( '' );
		if ( array_diff( $expected, $written ) || array_diff( $written, $expected ) ) {
			self::schedule();
		}
	}

	/**
	 * Schedules a regeneration when an existing published catalog predates `_hunch_stale` tracking
	 * (or was last reconciled for another model), so stale flags reflect stored input hashes.
	 */
	public static function check_reconciliation() {
		$state = get_option( self::STATE, array() );
		if ( ! is_array( $state ) || empty( $state['version'] ) || ! empty( $state['error'] ) ) {
			return;
		}
		if ( ! isset( $state['stale'], $state['reconciledModel'] ) || self::model_key() !== $state['reconciledModel'] ) {
			self::schedule();
		}
	}

	/**
	 * Takes down a catalog that is not written any more (empty, or of a language that is gone).
	 * Pages stop pointing at its manifest right away; its shards stay one more run for clients
	 * and cached pages holding it, as after any rebuild (ADR 0007), and that run is scheduled
	 * now so they don't stay indefinitely. That run removes them.
	 *
	 * @param string $dir The catalog's directory.
	 */
	private static function retire( $dir ) {
		if ( is_file( $dir . '/manifest.json' ) ) {
			wp_delete_file( $dir . '/manifest.json' );
			wp_schedule_single_event( time() + HOUR_IN_SECONDS, self::HOOK );
			return;
		}
		foreach ( self::entries( $dir . '/shards' ) as $name ) {
			if ( '.hunch' === substr( $name, -6 ) ) {
				wp_delete_file( $dir . '/shards/' . $name );
			}
		}
	}

	/**
	 * The names in a directory, without `.` and `..` (none when it doesn't exist). Not glob():
	 * the uploads path may hold glob characters, such as `[1]`, and match another directory.
	 *
	 * @param string $dir The directory.
	 * @return string[]
	 */
	private static function entries( $dir ) {
		$names = is_dir( $dir ) ? scandir( $dir ) : false;
		return is_array( $names ) ? array_values( array_diff( $names, array( '.', '..' ) ) ) : array();
	}

	/**
	 * Creates the directory, with cache headers for Apache: the manifest briefly, the
	 * content-hashed shards for a year. Other servers need the same rules in their own config.
	 *
	 * @param string $dir The directory.
	 */
	private static function prepare_dir( $dir ) {
		wp_mkdir_p( $dir . '/shards' );
		$htaccess = $dir . '/.htaccess';
		if ( ! is_file( $htaccess ) ) {
			$rules = "# Written by Hunch.\n"
				. "<IfModule mod_mime.c>\n\tAddType application/octet-stream .hunch\n</IfModule>\n"
				. "<IfModule mod_headers.c>\n"
				. "\t<Files \"manifest.json\">\n\t\tHeader set Cache-Control \"public, max-age=300\"\n\t</Files>\n"
				. "\t<FilesMatch \"\\.hunch$\">\n\t\tHeader set Cache-Control \"public, max-age=31536000, immutable\"\n\t</FilesMatch>\n"
				. "</IfModule>\n";
			file_put_contents( $htaccess, $rules ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents -- uploads is writable; WP_Filesystem may need credentials.
		}
	}
}
