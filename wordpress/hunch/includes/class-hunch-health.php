<?php
/**
 * WordPress Site Health integration: checks the Hunch catalog status and exposes debug information
 * on the Tools → Site Health screen.
 *
 * @package Hunch
 */

defined( 'ABSPATH' ) || exit;

/**
 * Site Health tests and debug info.
 */
final class Hunch_Health {

	/**
	 * Hooks.
	 */
	public static function init() {
		add_filter( 'site_status_tests', array( __CLASS__, 'register_tests' ) );
		add_filter( 'debug_information', array( __CLASS__, 'debug_information' ) );
	}

	/**
	 * Registers the direct Site Health test for the Hunch recommendation index.
	 *
	 * @param array $tests Existing Site Health tests.
	 * @return array
	 */
	public static function register_tests( $tests ) {
		if ( ! is_array( $tests ) ) {
			$tests = array();
		}
		if ( ! isset( $tests['direct'] ) || ! is_array( $tests['direct'] ) ) {
			$tests['direct'] = array();
		}
		$tests['direct']['hunch_index'] = array(
			'label' => __( 'Hunch recommendation index', 'hunch' ),
			'test'  => array( __CLASS__, 'test_index' ),
		);
		return $tests;
	}

	/**
	 * Evaluates the health of the Hunch recommendation index and consent configuration.
	 *
	 * @return array{label: string, status: string, badge: array{label: string, color: string}, description: string, actions: string, test: string}
	 */
	public static function test_index() {
		$settings_url = admin_url( 'options-general.php?page=' . Hunch_Admin::PAGE );
		$saved        = get_option( Hunch_Catalog::STATE, array() );
		$state        = is_array( $saved ) ? $saved : array();
		$last_error   = isset( $state['error'] ) && is_string( $state['error'] ) ? $state['error'] : '';

		if ( '' !== $last_error ) {
			return self::result(
				__( 'Hunch failed to build the recommendation index', 'hunch' ),
				'critical',
				sprintf(
					/* translators: %s: error message from the last catalog build */
					esc_html__( 'The last Hunch catalog build failed with the following error: %s', 'hunch' ),
					esc_html( $last_error )
				),
				__( 'Review Hunch settings and rebuild the index', 'hunch' ),
				$settings_url
			);
		}

		$location = Hunch_Catalog::location();
		if ( ! self::is_dir_writable( $location['dir'] ) ) {
			return self::result(
				__( 'Hunch catalog directory is not writable', 'hunch' ),
				'critical',
				sprintf(
					/* translators: %s: filesystem path to uploads/hunch/ */
					esc_html__( 'WordPress cannot write the Hunch manifest and shards to %s. Check directory permissions so the index can be generated.', 'hunch' ),
					'<code>' . esc_html( $location['dir'] ) . '</code>'
				),
				__( 'Open Hunch settings', 'hunch' ),
				$settings_url
			);
		}

		if ( 'wp-consent-api' === Hunch_Settings::get( 'consent' ) && ! Hunch_Consent::available() ) {
			return self::result(
				__( 'Hunch is configured for WP Consent API, but the plugin is not active', 'hunch' ),
				'recommended',
				esc_html__( 'Personalization is set to follow the WP Consent API, but the WP Consent API plugin is not active. Install and activate it, or choose another consent mode in Hunch settings.', 'hunch' ),
				__( 'Configure Hunch consent settings', 'hunch' ),
				$settings_url
			);
		}

		$counts  = Hunch_Catalog::counts();
		$missing = (int) $counts['missing'];
		$stale   = (int) $counts['stale'];

		if ( $missing > 0 || $stale > 0 ) {
			$parts = array();
			if ( $missing > 0 ) {
				$parts[] = sprintf(
					/* translators: %d: number of published posts without a vector */
					_n( '%d published post does not have a vector yet.', '%d published posts do not have a vector yet.', $missing, 'hunch' ),
					$missing
				);
			}
			if ( $stale > 0 ) {
				$parts[] = sprintf(
					/* translators: %d: number of published posts edited since embedding */
					_n( '%d published post changed since it was last embedded.', '%d published posts changed since they were last embedded.', $stale, 'hunch' ),
					$stale
				);
			}
			return self::result(
				__( 'Hunch recommendation index has pending or stale posts', 'hunch' ),
				'recommended',
				esc_html( implode( ' ', $parts ) ),
				__( 'Build index', 'hunch' ),
				$settings_url
			);
		}//end if

		$embedded  = (int) $counts['embedded'];
		$total     = (int) $counts['total'];
		$build_ver = isset( $state['version'] ) && is_string( $state['version'] ) ? $state['version'] : '';

		if ( $embedded > 0 && '' === $build_ver ) {
			return self::result(
				__( 'Hunch recommendation catalog has not been built yet', 'hunch' ),
				'recommended',
				esc_html__( 'All published posts have vectors, but the Hunch catalog manifest has not been generated yet. Build the index to publish recommendations.', 'hunch' ),
				__( 'Build index', 'hunch' ),
				$settings_url
			);
		}

		if ( Hunch_Catalog::needs_regeneration( $counts, $state ) ) {
			return self::result(
				__( 'Hunch recommendation catalog needs to be rebuilt', 'hunch' ),
				'recommended',
				esc_html__( 'Recent changes have not been written to the Hunch catalog yet. A rebuild may already be scheduled, or you can run it now.', 'hunch' ),
				__( 'Build index', 'hunch' ),
				$settings_url
			);
		}

		if ( $total > 0 ) {
			$summary = sprintf(
				/* translators: 1: number of indexed posts, 2: total number of published posts */
				_n( 'The Hunch recommendation index is up to date (%1$d of %2$d published post indexed).', 'The Hunch recommendation index is up to date (%1$d of %2$d published posts indexed).', $total, 'hunch' ),
				$embedded,
				$total
			);
		} else {
			$summary = __( 'Hunch is ready. No published posts need indexing yet.', 'hunch' );
		}

		return self::result(
			__( 'Hunch recommendation index is healthy', 'hunch' ),
			'good',
			esc_html( $summary )
		);
	}

	/**
	 * Builds a Site Health test result array.
	 *
	 * @param string $label       Test summary label.
	 * @param string $status      Result status (`good`, `recommended`, or `critical`).
	 * @param string $description Escaped HTML body for the paragraph.
	 * @param string $action_text Optional action link text.
	 * @param string $action_url  Optional action link URL.
	 * @return array{label: string, status: string, badge: array{label: string, color: string}, description: string, actions: string, test: string}
	 */
	private static function result( $label, $status, $description, $action_text = '', $action_url = '' ) {
		$colors = array(
			'critical'    => 'red',
			'recommended' => 'orange',
			'good'        => 'blue',
		);
		return array(
			'label'       => $label,
			'status'      => $status,
			'badge'       => array(
				'label' => __( 'Hunch', 'hunch' ),
				'color' => isset( $colors[ $status ] ) ? $colors[ $status ] : 'blue',
			),
			'description' => '<p>' . $description . '</p>',
			'actions'     => '' !== $action_text
				? sprintf( '<p><a href="%s">%s</a></p>', esc_url( $action_url ), esc_html( $action_text ) )
				: '',
			'test'        => 'hunch_index',
		);
	}

	/**
	 * Adds a Hunch section to Tools → Site Health → Info.
	 *
	 * @param array $info Existing debug information sections.
	 * @return array
	 */
	public static function debug_information( $info ) {
		if ( ! is_array( $info ) ) {
			$info = array();
		}

		$settings = Hunch_Settings::get();
		$model    = Hunch_Catalog::model_info();
		$counts   = Hunch_Catalog::counts();
		$saved    = get_option( Hunch_Catalog::STATE, array() );
		$state    = is_array( $saved ) ? $saved : array();

		$version      = defined( 'HUNCH_VERSION' ) ? (string) HUNCH_VERSION : '0.1.0';
		$model_dtype  = isset( $model['dtype'] ) && is_scalar( $model['dtype'] ) ? (string) $model['dtype'] : '';
		$model_value  = sprintf( '%s (%s, %s)', $model['id'], $model['revision'], $model_dtype );
		$post_types   = implode( ', ', array_filter( (array) $settings['post_types'], 'is_scalar' ) );
		$generated_at = isset( $state['generatedAt'] ) && is_string( $state['generatedAt'] ) ? $state['generatedAt'] : '';
		$build_ver    = isset( $state['version'] ) && is_string( $state['version'] ) ? $state['version'] : '';
		$last_error   = isset( $state['error'] ) && is_string( $state['error'] ) ? $state['error'] : '';

		if ( '' !== $generated_at && '' !== $build_ver ) {
			$last_build_value = sprintf( '%s (%s)', $generated_at, $build_ver );
		} elseif ( '' !== $generated_at ) {
			$last_build_value = $generated_at;
		} else {
			$last_build_value = __( 'Never', 'hunch' );
		}

		$info['hunch'] = array(
			'label'  => __( 'Hunch', 'hunch' ),
			'fields' => array(
				'version'    => array(
					'label' => __( 'Plugin version', 'hunch' ),
					'value' => $version,
				),
				'model'      => array(
					'label' => __( 'Embedding model', 'hunch' ),
					'value' => $model_value,
				),
				'dims'       => array(
					'label' => __( 'Dimensions', 'hunch' ),
					'value' => (int) $settings['dims'],
				),
				'post_types' => array(
					'label' => __( 'Post types', 'hunch' ),
					'value' => $post_types,
				),
				'consent'    => array(
					'label' => __( 'Consent mode', 'hunch' ),
					'value' => is_scalar( $settings['consent'] ) ? (string) $settings['consent'] : '',
				),
				'indexed'    => array(
					'label' => __( 'Indexed posts', 'hunch' ),
					'value' => (int) $counts['embedded'],
				),
				'pending'    => array(
					'label' => __( 'Pending posts', 'hunch' ),
					'value' => (int) $counts['missing'],
				),
				'stale'      => array(
					'label' => __( 'Stale posts', 'hunch' ),
					'value' => (int) $counts['stale'],
				),
				'last_build' => array(
					'label' => __( 'Last build', 'hunch' ),
					'value' => $last_build_value,
					'debug' => '' !== $generated_at ? $last_build_value : 'never',
				),
				'last_error' => array(
					'label' => __( 'Last build error', 'hunch' ),
					'value' => '' !== $last_error ? $last_error : __( 'None', 'hunch' ),
					'debug' => '' !== $last_error ? $last_error : 'none',
				),
			),
		);

		return $info;
	}

	/**
	 * Checks whether the catalog directory (or its nearest existing ancestor, since
	 * `Hunch_Catalog::prepare_dir()` creates missing parents with `wp_mkdir_p()`) is writable.
	 *
	 * @param string $dir Catalog directory path.
	 * @return bool
	 */
	private static function is_dir_writable( $dir ) {
		if ( ! is_string( $dir ) || '' === $dir ) {
			return false;
		}
		$path = $dir;
		while ( ! file_exists( $path ) && ! is_link( $path ) && dirname( $path ) !== $path ) {
			$path = dirname( $path );
		}
		return is_dir( $path ) && self::path_is_writable( $path );
	}

	/**
	 * Checks whether a filesystem path is writable, using WordPress's `wp_is_writable()` when
	 * available.
	 *
	 * @param string $path Filesystem path.
	 * @return bool
	 */
	private static function path_is_writable( $path ) {
		if ( function_exists( 'wp_is_writable' ) ) {
			return wp_is_writable( $path );
		}
		return is_writable( $path ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_is_writable -- fallback when wp_is_writable() is unavailable.
	}
}
