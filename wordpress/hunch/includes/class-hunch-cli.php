<?php
/**
 * WP-CLI commands (`wp hunch`) for inspecting the index, exporting model inputs for posts that
 * need embedding, importing vectors produced by `hunch embed`, and regenerating the catalog.
 *
 * PHP does not run EmbeddingGemma itself; pipe `wp hunch pending` or `wp hunch input` through
 * `hunch embed` (locally or over SSH) and back into `wp hunch import`.
 *
 * @package Hunch
 */

defined( 'ABSPATH' ) || defined( 'HUNCH_STANDALONE' ) || exit;

/**
 * Inspect and update the Hunch recommendation index.
 */
final class Hunch_CLI {

	/**
	 * Shows index counts, the active model and the last build state.
	 *
	 * ## OPTIONS
	 *
	 * [--format=<format>]
	 * : Output format.
	 * ---
	 * default: table
	 * options:
	 *   - table
	 *   - json
	 * ---
	 *
	 * ## EXAMPLES
	 *
	 *     wp hunch status
	 *     wp hunch status --format=json
	 *
	 * @param array $args       Positional arguments.
	 * @param array $assoc_args Associative arguments.
	 */
	public function status( $args, $assoc_args ) {
		unset( $args );
		$format = isset( $assoc_args['format'] ) ? (string) $assoc_args['format'] : 'table';
		if ( ! in_array( $format, array( 'table', 'json' ), true ) ) {
			WP_CLI::error( sprintf( 'Unsupported format "%s". Use table or json.', $format ) );
		}

		$status = Hunch_Catalog::status();
		if ( 'json' === $format ) {
			WP_CLI::line( (string) wp_json_encode( $status ) );
			return;
		}

		$model = $status['model'];
		$state = $status['state'];
		$rows  = array(
			array(
				'field' => 'total',
				'value' => (string) $status['total'],
			),
			array(
				'field' => 'embedded',
				'value' => (string) $status['embedded'],
			),
			array(
				'field' => 'missing',
				'value' => (string) $status['missing'],
			),
			array(
				'field' => 'stale',
				'value' => (string) $status['stale'],
			),
			array(
				'field' => 'stale_reconciled',
				'value' => ! empty( $status['staleReconciled'] ) ? 'yes' : 'no',
			),
			array(
				'field' => 'needs_regenerate',
				'value' => ! empty( $status['needsRegenerate'] ) ? 'yes' : 'no',
			),
			array(
				'field' => 'model',
				'value' => sprintf( '%s@%s (%s)', $model['id'], $model['revision'], $model['dtype'] ),
			),
			array(
				'field' => 'version',
				'value' => ! empty( $state['version'] ) ? (string) $state['version'] : '(none)',
			),
			array(
				'field' => 'indexed',
				'value' => isset( $state['count'] ) ? (string) $state['count'] : '0',
			),
			array(
				'field' => 'generated_at',
				'value' => ! empty( $state['generatedAt'] ) ? (string) $state['generatedAt'] : '(never)',
			),
		);
		if ( ! empty( $state['error'] ) ) {
			$rows[] = array(
				'field' => 'error',
				'value' => (string) $state['error'],
			);
		}
		\WP_CLI\Utils\format_items( 'table', $rows, array( 'field', 'value' ) );
	}

	/**
	 * Lists published posts whose vector is missing or outdated.
	 *
	 * With `--format=json`, prints `{ model, posts, cursor, done }` ready to pipe into
	 * `hunch embed`.
	 *
	 * ## OPTIONS
	 *
	 * [--after=<id>]
	 * : Resume scanning after this post ID.
	 * ---
	 * default: 0
	 * ---
	 *
	 * [--limit=<n>]
	 * : Maximum number of pending posts to return (ignored with `--all`).
	 * ---
	 * default: 50
	 * ---
	 *
	 * [--all]
	 * : Return every pending post in the catalog.
	 *
	 * [--format=<format>]
	 * : Output format.
	 * ---
	 * default: table
	 * options:
	 *   - table
	 *   - json
	 *   - ids
	 *   - count
	 * ---
	 *
	 * ## EXAMPLES
	 *
	 *     wp hunch pending
	 *     wp hunch pending --all --format=json | npx hunch embed | wp hunch import - --regenerate
	 *
	 * @param array $args       Positional arguments.
	 * @param array $assoc_args Associative arguments.
	 */
	public function pending( $args, $assoc_args ) {
		unset( $args );
		$format = isset( $assoc_args['format'] ) ? (string) $assoc_args['format'] : 'table';
		if ( ! in_array( $format, array( 'table', 'json', 'ids', 'count' ), true ) ) {
			WP_CLI::error( sprintf( 'Unsupported format "%s". Use table, json, ids or count.', $format ) );
		}

		$raw_after = isset( $assoc_args['after'] ) ? (string) $assoc_args['after'] : '0';
		if ( 1 !== preg_match( '/^\d+$/', $raw_after ) ) {
			WP_CLI::error( '--after must be a non-negative integer.' );
		}
		$cursor = (int) $raw_after;

		$all   = ! empty( $assoc_args['all'] );
		$limit = 50;
		if ( ! $all ) {
			$raw_limit = isset( $assoc_args['limit'] ) ? (string) $assoc_args['limit'] : '50';
			if ( 1 !== preg_match( '/^[1-9]\d*$/', $raw_limit ) ) {
				WP_CLI::error( '--limit must be a positive integer.' );
			}
			$limit = (int) $raw_limit;
		}

		$posts = array();
		$found = 0;
		$done  = false;
		while ( ! $done && ( $all || $found < $limit ) ) {
			$batch_limit = $all ? 50 : min( 50, $limit - $found );
			$batch       = Hunch_Catalog::pending( $cursor, $batch_limit, 200 );
			foreach ( $batch['posts'] as $post ) {
				$posts[] = $post;
				++$found;
			}
			$done = (bool) $batch['done'];
			if ( ! $done && (int) $batch['cursor'] <= $cursor ) {
				break;
			}
			$cursor = (int) $batch['cursor'];
			wp_cache_flush_runtime();
		}

		if ( 'json' === $format ) {
			WP_CLI::line(
				(string) wp_json_encode(
					array(
						'model'  => Hunch_Catalog::model_info(),
						'posts'  => $posts,
						'cursor' => $cursor,
						'done'   => $done,
					)
				)
			);
			return;
		}
		if ( 'ids' === $format ) {
			WP_CLI::line( implode( ' ', array_column( $posts, 'id' ) ) );
			return;
		}
		if ( 'count' === $format ) {
			WP_CLI::line( (string) count( $posts ) );
			return;
		}
		\WP_CLI\Utils\format_items( 'table', $posts, array( 'id', 'title', 'hash' ) );
	}

	/**
	 * Prints one post's model input and hash as JSON, ready to pipe into `hunch embed`.
	 *
	 * ## OPTIONS
	 *
	 * <id>
	 * : The post ID.
	 *
	 * ## EXAMPLES
	 *
	 *     wp hunch input 42 | npx hunch embed | wp hunch import - --regenerate
	 *
	 * @param array $args       Positional arguments.
	 * @param array $assoc_args Associative arguments.
	 */
	public function input( $args, $assoc_args ) {
		unset( $assoc_args );
		$raw_id = isset( $args[0] ) ? (string) $args[0] : '';
		if ( 1 !== preg_match( '/^[1-9]\d*$/', $raw_id ) ) {
			WP_CLI::error( 'Post ID must be a positive integer.' );
		}
		$post = get_post( (int) $raw_id );
		if ( ! $post instanceof WP_Post ) {
			WP_CLI::error( sprintf( 'Post %d not found.', (int) $raw_id ) );
		}
		if ( ! in_array( $post->post_type, (array) Hunch_Settings::get( 'post_types' ), true ) ) {
			WP_CLI::error( sprintf( 'Post %d has post type "%s", which Hunch does not index.', $post->ID, $post->post_type ) );
		}

		$input = Hunch_Catalog::input( $post );
		WP_CLI::line(
			(string) wp_json_encode(
				array(
					'id'      => $post->ID,
					'input'   => $input['input'],
					'hash'    => $input['hash'],
					'indexed' => Hunch_Catalog::is_indexed( $post ),
					'current' => Hunch_Catalog::is_current( $post, $input['hash'] ),
					'model'   => Hunch_Catalog::model_info(),
				)
			)
		);
	}

	/**
	 * Imports base64-encoded float32 vectors from a JSON file or standard input.
	 *
	 * Accepts a single `{ id, hash, vector }` object or a JSON array of them (the output of
	 * `hunch embed`). Each entry's hash is checked against the post's current input and active
	 * model so stale or mismatched vectors are never stored.
	 *
	 * ## OPTIONS
	 *
	 * [<file>]
	 * : Path to a JSON file, or `-` to read from standard input.
	 * ---
	 * default: -
	 * ---
	 *
	 * [--regenerate]
	 * : Write the manifest and shards immediately when at least one vector is stored (or when the
	 * input is `[]` and a previous build is still pending or failed), instead of waiting for
	 * WP-Cron.
	 *
	 * ## EXAMPLES
	 *
	 *     wp hunch import vectors.json --regenerate
	 *     wp hunch pending --all --format=json | npx hunch embed | wp hunch import - --regenerate
	 *
	 * @param array $args       Positional arguments.
	 * @param array $assoc_args Associative arguments.
	 */
	public function import( $args, $assoc_args ) {
		$file = isset( $args[0] ) ? (string) $args[0] : '-';
		if ( '-' === $file ) {
			$raw = file_get_contents( 'php://stdin' ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- reads stdin in WP-CLI.
		} else {
			if ( ! is_file( $file ) || ! is_readable( $file ) ) {
				WP_CLI::error( sprintf( 'Cannot read file "%s".', $file ) );
			}
			$raw = file_get_contents( $file ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents -- reads local file in WP-CLI.
		}
		if ( false === $raw ) {
			WP_CLI::error( sprintf( 'Failed to read "%s".', $file ) );
		}

		$entries = self::parse_import_payload( $raw );
		if ( is_string( $entries ) ) {
			WP_CLI::error( $entries );
		}
		if ( ! $entries ) {
			if ( ! empty( $assoc_args['regenerate'] ) && Hunch_Catalog::needs_regeneration() ) {
				$state = Hunch_Catalog::regenerate_now();
				if ( is_wp_error( $state ) ) {
					WP_CLI::error( sprintf( 'Nothing to import, and regeneration failed: %s', $state->get_error_message() ) );
				}
				WP_CLI::success(
					sprintf(
						'Nothing to import; rebuilt the index (%d posts, %d missing, %d stale).',
						(int) $state['count'],
						(int) $state['pending'],
						isset( $state['stale'] ) ? (int) $state['stale'] : 0
					)
				);
				return;
			}
			WP_CLI::success( 'Nothing to import.' );
			return;
		}

		$types  = (array) Hunch_Settings::get( 'post_types' );
		$stored = 0;
		$stale  = 0;
		$failed = 0;

		foreach ( $entries as $index => $entry ) {
			if ( ! is_object( $entry )
				|| ! isset( $entry->id, $entry->hash, $entry->vector )
				|| ! is_int( $entry->id ) || $entry->id < 1
				|| ! is_string( $entry->hash ) || 1 !== preg_match( '/^[0-9a-f]{64}$/', $entry->hash )
				|| ! is_string( $entry->vector ) || strlen( $entry->vector ) > 65536 ) {
				WP_CLI::warning( sprintf( 'Entry %d is missing a valid id, hash or vector; skipped.', (int) $index ) );
				++$failed;
				continue;
			}

			$post = get_post( $entry->id );
			if ( ! $post instanceof WP_Post || ! in_array( $post->post_type, $types, true ) ) {
				WP_CLI::warning( sprintf( 'Post %d was not found or is not an indexed post type; skipped.', $entry->id ) );
				++$failed;
				continue;
			}

			$input = Hunch_Catalog::input( $post );
			if ( ! hash_equals( $input['hash'], $entry->hash ) ) {
				WP_CLI::warning( sprintf( 'Post %d changed (or was embedded with another model); skipped.', $post->ID ) );
				++$stale;
				continue;
			}

			$bytes = Hunch_Catalog::check_vector( $entry->vector );
			if ( is_wp_error( $bytes ) ) {
				WP_CLI::warning( sprintf( 'Post %d: %s', $post->ID, $bytes->get_error_message() ) );
				++$failed;
				continue;
			}

			if ( ! Hunch_Catalog::store( $post, $input['hash'], $bytes ) ) {
				WP_CLI::warning( sprintf( 'Post %d: could not store the vector; skipped.', $post->ID ) );
				++$failed;
				continue;
			}
			++$stored;
		}//end foreach

		$regenerated = false;
		$state       = null;
		if ( ! empty( $assoc_args['regenerate'] ) && $stored > 0 ) {
			$state = Hunch_Catalog::regenerate_now();
			if ( is_wp_error( $state ) ) {
				WP_CLI::error( sprintf( 'Stored %d vector(s), but regeneration failed: %s', $stored, $state->get_error_message() ) );
			}
			$regenerated = true;
		}

		if ( $stale > 0 || $failed > 0 ) {
			WP_CLI::error(
				sprintf(
					'Stored %d vector(s), skipped %d stale, %d failed.%s',
					$stored,
					$stale,
					$failed,
					$regenerated ? ' Index regenerated for stored vectors.' : ''
				)
			);
		}

		if ( $regenerated && is_array( $state ) ) {
			WP_CLI::success(
				sprintf(
					'Stored %d vector(s) and rebuilt the index (%d posts, %d missing, %d stale).',
					$stored,
					(int) $state['count'],
					(int) $state['pending'],
					isset( $state['stale'] ) ? (int) $state['stale'] : 0
				)
			);
			return;
		}

		WP_CLI::success( sprintf( 'Stored %d vector(s); index regeneration is scheduled.', $stored ) );
	}

	/**
	 * Writes the manifest and shards immediately from stored vectors.
	 *
	 * ## OPTIONS
	 *
	 * [--format=<format>]
	 * : Output format.
	 * ---
	 * default: table
	 * options:
	 *   - table
	 *   - json
	 * ---
	 *
	 * ## EXAMPLES
	 *
	 *     wp hunch regenerate
	 *     wp hunch regenerate --format=json
	 *
	 * @param array $args       Positional arguments.
	 * @param array $assoc_args Associative arguments.
	 */
	public function regenerate( $args, $assoc_args ) {
		unset( $args );
		$format = isset( $assoc_args['format'] ) ? (string) $assoc_args['format'] : 'table';
		if ( ! in_array( $format, array( 'table', 'json' ), true ) ) {
			WP_CLI::error( sprintf( 'Unsupported format "%s". Use table or json.', $format ) );
		}

		$state = Hunch_Catalog::regenerate_now();
		if ( is_wp_error( $state ) ) {
			WP_CLI::error( $state->get_error_message() );
		}

		if ( 'json' === $format ) {
			WP_CLI::line( (string) wp_json_encode( $state ) );
			return;
		}

		WP_CLI::success(
			sprintf(
				'Rebuilt index: %d posts (%d missing, %d stale), version %s.',
				(int) $state['count'],
				(int) $state['pending'],
				isset( $state['stale'] ) ? (int) $state['stale'] : 0,
				! empty( $state['version'] ) ? (string) $state['version'] : '(none)'
			)
		);
	}

	/**
	 * Parses a JSON import payload (a single object or an array of objects).
	 *
	 * Static so WP-CLI does not register it as a subcommand.
	 *
	 * @param string $raw Raw JSON input.
	 * @return array|string List of decoded entries, or an error message.
	 */
	public static function parse_import_payload( $raw ) {
		if ( ! is_string( $raw ) || '' === trim( $raw ) ) {
			return 'No JSON input received.';
		}
		$decoded = json_decode( $raw, false );
		if ( JSON_ERROR_NONE !== json_last_error() ) {
			return 'Invalid JSON: ' . json_last_error_msg();
		}
		if ( is_object( $decoded ) ) {
			return array( $decoded );
		}
		if ( is_array( $decoded ) ) {
			return $decoded;
		}
		return 'Expected a JSON object or array of { id, hash, vector } objects.';
	}
}
