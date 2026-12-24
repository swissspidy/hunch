<?php
/**
 * Shared base TestCase for WordPress catalog/plugin unit tests.
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

abstract class Hunch_Catalog_Test_Case extends TestCase {

	/** @var string */
	protected $uploads_dir = '';

	/**
	 * Plugin include files to load for this test class (relative to `includes/`).
	 *
	 * @var string[]
	 */
	protected $includes = array();

	/**
	 * Extra WP stub files to load for this test class (relative to `tests/`).
	 *
	 * @var string[]
	 */
	protected $extra_stubs = array();

	/**
	 * Overrides merged into `$GLOBALS['hunch_catalog_test']`.
	 *
	 * @var array
	 */
	protected $state_overrides = array();

	protected function setUp(): void {
		$this->uploads_dir = sys_get_temp_dir() . '/hunch-test-' . bin2hex( random_bytes( 6 ) );
		mkdir( $this->uploads_dir, 0755, true );
		$this->bootstrap_catalog_stubs();
	}

	protected function tearDown(): void {
		$this->remove_dir( $this->uploads_dir );
	}

	protected function bootstrap_catalog_stubs() {
		$plugin_dir = dirname( __DIR__ );
		if ( ! defined( 'ABSPATH' ) ) {
			define( 'ABSPATH', $plugin_dir . '/' );
		}
		if ( ! defined( 'HUNCH_DIR' ) ) {
			define( 'HUNCH_DIR', $plugin_dir );
		}
		if ( ! defined( 'HUNCH_FILE' ) ) {
			define( 'HUNCH_FILE', $plugin_dir . '/hunch.php' );
		}
		if ( ! defined( 'HUNCH_VERSION' ) ) {
			define( 'HUNCH_VERSION', '0.1.0' );
		}
		if ( ! defined( 'MINUTE_IN_SECONDS' ) ) {
			define( 'MINUTE_IN_SECONDS', 60 );
		}
		if ( ! defined( 'HOUR_IN_SECONDS' ) ) {
			define( 'HOUR_IN_SECONDS', 3600 );
		}

		$tests_dir = __DIR__;
		foreach (
			array_merge(
				array(
					'class-wp-error-stub.php',
					'class-wp-post-stub.php',
					'class-wp-query-stub.php',
					'class-wpdb-stub.php',
				),
				$this->extra_stubs,
				array( 'wp-catalog-stubs.php' )
			) as $stub
		) {
			require_once $tests_dir . '/' . $stub;
		}

		$includes_dir = $plugin_dir . '/includes';
		foreach ( array_merge( array( 'class-hunch-settings.php', 'class-hunch-catalog.php' ), $this->includes ) as $file ) {
			require_once $includes_dir . '/' . $file;
		}

		$GLOBALS['hunch_catalog_test'] = array_merge(
			array(
				'options'             => array(),
				'transients'          => array(),
				'posts'               => array(),
				'meta'                => array(),
				'queries'             => array(),
				'get_posts_args'      => array(),
				'categories'          => array(),
				'cron'                => array(),
				'cron_clears'         => 0,
				'runtime_flushes'     => 0,
				'actions'             => array(),
				'filters'             => array(),
				'caps'                => array(),
				'screen'              => null,
				'current_post'        => null,
				'is_singular'         => true,
				'styles'              => array(),
				'scripts'             => array(),
				'registered_scripts'  => array(),
				'registered_styles'   => array(),
				'inline_scripts'      => array(),
				'script_translations' => array(),
				'block_collections'   => array(),
				'registered_blocks'   => array(),
				'block_events'        => array(),
				'thumbnails'          => array(),
				'bloginfo'            => array(),
				'uploads_dir'         => $this->uploads_dir,
			),
			$this->state_overrides
		);
		$GLOBALS['wpdb']               = new Hunch_Test_WPDB(); // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited -- isolated test stub.
	}

	protected function add_post( $id, array $props = array() ) {
		$post = new WP_Post(
			array_merge(
				array(
					'ID'           => $id,
					'post_type'    => 'post',
					'post_status'  => 'publish',
					'post_title'   => 'Post ' . $id,
					'post_content' => 'Body ' . $id,
					'guid'         => 'https://example.com/?p=' . $id,
				),
				$props
			)
		);
		$GLOBALS['hunch_catalog_test']['posts'][ $id ] = $post;
		return $post;
	}

	protected function sample_vector_bytes( $seed = 1.0 ) {
		$values    = array_fill( 0, 768, 0.0 );
		$values[0] = (float) $seed;
		$values[1] = 0.5;
		return pack( 'g*', ...$values );
	}

	protected function store_vector( WP_Post $post, $seed = 1.0 ) {
		$input = Hunch_Catalog::input( $post );
		Hunch_Catalog::store( $post, $input['hash'], $this->sample_vector_bytes( $seed ) );
	}

	protected function remove_dir( $dir ) {
		if ( ! is_dir( $dir ) ) {
			if ( is_file( $dir ) ) {
				unlink( $dir );
			}
			return;
		}
		foreach ( array_diff( scandir( $dir ), array( '.', '..' ) ) as $entry ) {
			$path = $dir . '/' . $entry;
			if ( is_dir( $path ) ) {
				$this->remove_dir( $path );
			} else {
				unlink( $path );
			}
		}
		rmdir( $dir );
	}
}
