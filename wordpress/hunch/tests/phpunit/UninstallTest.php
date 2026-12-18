<?php
/**
 * Tests for uninstall.php cleanup (single-site and multisite).
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

/**
 * @runTestsInSeparateProcesses
 * @preserveGlobalState disabled
 */
final class UninstallTest extends TestCase {

	/** @var string */
	private $base_dir = '';

	protected function setUp(): void {
		$this->base_dir = sys_get_temp_dir() . '/hunch-uninstall-test-' . bin2hex( random_bytes( 6 ) );
		mkdir( $this->base_dir, 0755, true );
	}

	protected function tearDown(): void {
		$this->remove_dir( $this->base_dir );
	}

	private function remove_dir( $dir ) {
		if ( ! is_dir( $dir ) ) {
			return;
		}
		foreach ( (array) scandir( $dir ) as $entry ) {
			if ( '.' === $entry || '..' === $entry ) {
				continue;
			}
			$path = $dir . '/' . $entry;
			if ( is_dir( $path ) ) {
				$this->remove_dir( $path );
			} else {
				unlink( $path );
			}
		}
		@rmdir( $dir );
	}

	private function create_site_files( $uploads_dir ) {
		mkdir( $uploads_dir . '/hunch/shards', 0755, true );
		mkdir( $uploads_dir . '/hunch/de/shards', 0755, true );
		file_put_contents( $uploads_dir . '/hunch/manifest.json', '{}' );
		file_put_contents( $uploads_dir . '/hunch/manifest.json.tmp', '{}' );
		file_put_contents( $uploads_dir . '/hunch/shards/all.1234567890ab.hunch', 'data' );
		file_put_contents( $uploads_dir . '/hunch/shards/all.tmp', 'tmp' );
		file_put_contents( $uploads_dir . '/hunch/de/manifest.json', '{}' );
		file_put_contents( $uploads_dir . '/hunch/de/shards/all.abcdef123456.hunch', 'data' );
		file_put_contents( $uploads_dir . '/hunch/.htaccess', 'deny' );
	}

	private function bootstrap_uninstall_stubs( $multisite, array $site_dirs ) {
		if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
			define( 'WP_UNINSTALL_PLUGIN', 'hunch/hunch.php' );
		}

		$GLOBALS['hunch_uninstall_test'] = array(
			'multisite'       => $multisite,
			'site_dirs'       => $site_dirs,
			'current_site'    => array_key_first( $site_dirs ),
			'deleted_options' => array(),
			'deleted_trans'   => array(),
			'cleared_hooks'   => array(),
			'deleted_meta'    => array(),
			'switched_to'     => array(),
			'restored_count'  => 0,
		);

		if ( ! function_exists( 'delete_option' ) ) {
			function delete_option( $name ) {
				$site = $GLOBALS['hunch_uninstall_test']['current_site'];
				$GLOBALS['hunch_uninstall_test']['deleted_options'][ $site ][] = $name;
				return true;
			}
		}
		if ( ! function_exists( 'delete_transient' ) ) {
			function delete_transient( $name ) {
				$site = $GLOBALS['hunch_uninstall_test']['current_site'];
				$GLOBALS['hunch_uninstall_test']['deleted_trans'][ $site ][] = $name;
				return true;
			}
		}
		if ( ! function_exists( 'wp_clear_scheduled_hook' ) ) {
			function wp_clear_scheduled_hook( $hook ) {
				$site = $GLOBALS['hunch_uninstall_test']['current_site'];
				$GLOBALS['hunch_uninstall_test']['cleared_hooks'][ $site ][] = $hook;
				return 1;
			}
		}
		if ( ! function_exists( 'delete_post_meta_by_key' ) ) {
			function delete_post_meta_by_key( $key ) {
				$site = $GLOBALS['hunch_uninstall_test']['current_site'];
				$GLOBALS['hunch_uninstall_test']['deleted_meta'][ $site ][] = $key;
				return true;
			}
		}
		if ( ! function_exists( 'wp_upload_dir' ) ) {
			function wp_upload_dir( $time = null, $create_dir = true ) {
				unset( $time, $create_dir );
				$site = $GLOBALS['hunch_uninstall_test']['current_site'];
				return array( 'basedir' => $GLOBALS['hunch_uninstall_test']['site_dirs'][ $site ] );
			}
		}
		if ( ! function_exists( 'wp_delete_file' ) ) {
			function wp_delete_file( $file ) {
				if ( is_file( $file ) ) {
					unlink( $file );
				}
			}
		}
		if ( ! function_exists( 'is_multisite' ) ) {
			function is_multisite() {
				return (bool) $GLOBALS['hunch_uninstall_test']['multisite'];
			}
		}
		if ( ! function_exists( 'get_sites' ) ) {
			function get_sites( $args = array() ) {
				unset( $args );
				return array_keys( $GLOBALS['hunch_uninstall_test']['site_dirs'] );
			}
		}
		if ( ! function_exists( 'switch_to_blog' ) ) {
			function switch_to_blog( $blog_id ) {
				$GLOBALS['hunch_uninstall_test']['current_site']  = $blog_id;
				$GLOBALS['hunch_uninstall_test']['switched_to'][] = $blog_id;
				return true;
			}
		}
		if ( ! function_exists( 'restore_current_blog' ) ) {
			function restore_current_blog() {
				++$GLOBALS['hunch_uninstall_test']['restored_count'];
				return true;
			}
		}
	}

	public function test_uninstall_removes_all_data_and_files_on_single_site() {
		$uploads = $this->base_dir . '/site1';
		$this->create_site_files( $uploads );
		$this->bootstrap_uninstall_stubs( false, array( 1 => $uploads ) );

		require dirname( __DIR__, 2 ) . '/uninstall.php';

		$this->assertSame(
			array( 'hunch_settings', 'hunch_state', 'hunch_retries', 'hunch_dirty', 'hunch_regenerating' ),
			$GLOBALS['hunch_uninstall_test']['deleted_options'][1]
		);
		$this->assertSame( array( 'hunch_status_counts' ), $GLOBALS['hunch_uninstall_test']['deleted_trans'][1] );
		$this->assertSame( array( 'hunch_regenerate' ), $GLOBALS['hunch_uninstall_test']['cleared_hooks'][1] );
		$this->assertSame(
			array( '_hunch_vector', '_hunch_hash', '_hunch_model', '_hunch_stale', '_hunch_provisional' ),
			$GLOBALS['hunch_uninstall_test']['deleted_meta'][1]
		);
		$this->assertDirectoryDoesNotExist( $uploads . '/hunch' );
	}

	public function test_uninstall_cleans_every_site_in_multisite() {
		$site1 = $this->base_dir . '/blog1';
		$site2 = $this->base_dir . '/blog2';
		$this->create_site_files( $site1 );
		$this->create_site_files( $site2 );
		$this->bootstrap_uninstall_stubs(
			true,
			array(
				1 => $site1,
				2 => $site2,
			)
		);

		require dirname( __DIR__, 2 ) . '/uninstall.php';

		$this->assertSame( array( 1, 2 ), $GLOBALS['hunch_uninstall_test']['switched_to'] );
		$this->assertSame( 2, $GLOBALS['hunch_uninstall_test']['restored_count'] );
		$this->assertDirectoryDoesNotExist( $site1 . '/hunch' );
		$this->assertDirectoryDoesNotExist( $site2 . '/hunch' );
		$this->assertCount( 5, $GLOBALS['hunch_uninstall_test']['deleted_options'][1] );
		$this->assertCount( 5, $GLOBALS['hunch_uninstall_test']['deleted_options'][2] );
	}
}
