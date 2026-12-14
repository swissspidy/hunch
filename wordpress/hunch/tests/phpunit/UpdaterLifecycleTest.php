<?php
/**
 * Lifecycle tests for Hunch_Updater's WordPress upgrader hooks:
 * FTP path translation, active-state restoration on rejection, and per-upgrade offer binding.
 *
 * Runs in separate processes so minimal WordPress function stubs never leak into other test files.
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

final class UpdaterLifecycleTest extends TestCase {

	const UPDATE_URI = 'https://swissspidy.github.io/hunch/wordpress/update.json';
	const PLUGIN     = 'hunch/hunch.php';

	/**
	 * Temporary directory acting as WP_CONTENT_DIR for a test case.
	 *
	 * @var string
	 */
	private $wp_content_dir = '';

	protected function setUp(): void {
		$this->wp_content_dir = sys_get_temp_dir() . '/hunch-updater-test-' . bin2hex( random_bytes( 6 ) );
		mkdir( $this->wp_content_dir . '/upgrade/pkg/hunch', 0755, true );
		$this->bootstrap_wp_stubs( $this->wp_content_dir );
		Hunch_Updater::reset_upgrade_state();
	}

	protected function tearDown(): void {
		Hunch_Updater::reset_upgrade_state();
		$this->remove_dir( $this->wp_content_dir );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_ftp_source_path_is_translated_and_original_source_returned() {
		$version = '0.1.20261214.201500-abc1234';
		$package = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $version . '.zip';
		$this->write_unpacked_plugin( $version );

		$GLOBALS['hunch_test_state']['fs_content_dir'] = '/ftp-root/wp-content/';
		$GLOBALS['hunch_test_state']['transient']      = (object) array(
			'response' => array(
				self::PLUGIN => (object) array(
					'package'     => $package,
					'new_version' => $version,
				),
			),
		);
		$GLOBALS['hunch_test_state']['active_plugins'] = array( self::PLUGIN );

		$hook_extra = array( 'plugin' => self::PLUGIN );
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => $package,
				'hook_extra' => $hook_extra,
			)
		);
		Hunch_Updater::record_active_state( true, $hook_extra );

		// Simulate core's FTP-relative source path.
		$ftp_source = '/ftp-root/wp-content/upgrade/pkg/hunch/';
		$result     = Hunch_Updater::verify_source_selection( $ftp_source, '/ftp-root/wp-content/upgrade/pkg', null, $hook_extra );

		$this->assertSame( $ftp_source, $result );
		$this->assertSame( array(), $GLOBALS['hunch_test_state']['activations'] );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_version_mismatch_rejects_and_restores_active_state() {
		$offered = '0.1.20261214.201500-abc1234';
		$package = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $offered . '.zip';
		$this->write_unpacked_plugin( '0.1.20261214.202000-wrong00' );

		$GLOBALS['hunch_test_state']['active_plugins'] = array( self::PLUGIN );
		$GLOBALS['hunch_test_state']['transient']      = (object) array(
			'response' => array(
				self::PLUGIN => (object) array(
					'package'     => $package,
					'new_version' => $offered,
				),
			),
		);

		$hook_extra = array( 'plugin' => self::PLUGIN );
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => $package,
				'hook_extra' => $hook_extra,
			)
		);
		Hunch_Updater::record_active_state( true, $hook_extra );

		// Simulate core's deactivate_plugin_before_upgrade() running at priority 10.
		$GLOBALS['hunch_test_state']['active_plugins'] = array();

		$source = $this->wp_content_dir . '/upgrade/pkg/hunch/';
		$result = Hunch_Updater::verify_source_selection( $source, $this->wp_content_dir . '/upgrade/pkg', null, $hook_extra );

		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( 'hunch_version_mismatch', $result->get_error_code() );
		$this->assertContains( self::PLUGIN, $GLOBALS['hunch_test_state']['active_plugins'] );
		$this->assertSame(
			array(
				array(
					'plugin'       => self::PLUGIN,
					'network_wide' => false,
					'silent'       => true,
				),
			),
			$GLOBALS['hunch_test_state']['activations']
		);
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_missing_plugin_file_rejects_and_restores_network_and_site_active_state() {
		$offered = '0.1.20261214.201500-abc1234';
		$package = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $offered . '.zip';
		// Intentionally do not write hunch.php into the unpacked source directory.

		$GLOBALS['hunch_test_state']['multisite']       = true;
		$GLOBALS['hunch_test_state']['active_plugins']  = array( self::PLUGIN );
		$GLOBALS['hunch_test_state']['network_plugins'] = array( self::PLUGIN => 1 );

		$hook_extra = array( 'plugin' => self::PLUGIN );
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => $package,
				'hook_extra' => $hook_extra,
			)
		);
		Hunch_Updater::record_active_state( true, $hook_extra );

		// Simulate core's deactivate_plugins( $plugin, true ) on multisite.
		$GLOBALS['hunch_test_state']['active_plugins']  = array();
		$GLOBALS['hunch_test_state']['network_plugins'] = array();

		$source = $this->wp_content_dir . '/upgrade/pkg/hunch/';
		$result = Hunch_Updater::verify_source_selection( $source, $this->wp_content_dir . '/upgrade/pkg', null, $hook_extra );

		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( 'hunch_invalid_package', $result->get_error_code() );
		$this->assertContains( self::PLUGIN, $GLOBALS['hunch_test_state']['active_plugins'] );
		$this->assertArrayHasKey( self::PLUGIN, $GLOBALS['hunch_test_state']['network_plugins'] );
		$this->assertCount( 2, $GLOBALS['hunch_test_state']['activations'] );
		$this->assertTrue( $GLOBALS['hunch_test_state']['activations'][0]['network_wide'] );
		$this->assertTrue( $GLOBALS['hunch_test_state']['activations'][0]['silent'] );
		$this->assertFalse( $GLOBALS['hunch_test_state']['activations'][1]['network_wide'] );
		$this->assertTrue( $GLOBALS['hunch_test_state']['activations'][1]['silent'] );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_rejected_upgrade_does_not_activate_inactive_plugin() {
		$offered = '0.1.20261214.201500-abc1234';
		$package = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $offered . '.zip';
		$this->write_unpacked_plugin( '0.1.20261214.202000-wrong00' );

		$GLOBALS['hunch_test_state']['active_plugins'] = array();

		$hook_extra = array( 'plugin' => self::PLUGIN );
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => $package,
				'hook_extra' => $hook_extra,
			)
		);
		Hunch_Updater::record_active_state( true, $hook_extra );

		$source = $this->wp_content_dir . '/upgrade/pkg/hunch/';
		$result = Hunch_Updater::verify_source_selection( $source, $this->wp_content_dir . '/upgrade/pkg', null, $hook_extra );

		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( 'hunch_version_mismatch', $result->get_error_code() );
		$this->assertSame( array(), $GLOBALS['hunch_test_state']['active_plugins'] );
		$this->assertSame( array(), $GLOBALS['hunch_test_state']['activations'] );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_transient_mutation_after_selection_cannot_swap_or_bypass_expected_version() {
		$ver_a = '0.1.20261214.201500-aaaaaaa';
		$ver_b = '0.1.20261214.202500-bbbbbbb';
		$pkg_a = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $ver_a . '.zip';
		$pkg_b = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $ver_b . '.zip';
		$this->write_unpacked_plugin( $ver_b );

		$GLOBALS['hunch_test_state']['transient'] = (object) array(
			'response' => array(
				self::PLUGIN => (object) array(
					'package'     => $pkg_a,
					'new_version' => $ver_a,
				),
			),
		);

		$hook_extra = array( 'plugin' => self::PLUGIN );
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => $pkg_a,
				'hook_extra' => $hook_extra,
			)
		);

		// Transient is refreshed to offer B (or cleared) before unpack finishes.
		$GLOBALS['hunch_test_state']['transient'] = (object) array(
			'response' => array(
				self::PLUGIN => (object) array(
					'package'     => $pkg_b,
					'new_version' => $ver_b,
				),
			),
		);

		$source = $this->wp_content_dir . '/upgrade/pkg/hunch/';
		$result = Hunch_Updater::verify_source_selection( $source, $this->wp_content_dir . '/upgrade/pkg', null, $hook_extra );

		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( 'hunch_version_mismatch', $result->get_error_code() );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_unversioned_package_without_matching_transient_fails_closed() {
		$this->write_unpacked_plugin( '0.1.20261214.202500-bbbbbbb' );
		$GLOBALS['hunch_test_state']['transient'] = null;

		$hook_extra = array( 'plugin' => self::PLUGIN );
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => 'https://swissspidy.github.io/hunch/wordpress/hunch.zip',
				'hook_extra' => $hook_extra,
			)
		);

		$source = $this->wp_content_dir . '/upgrade/pkg/hunch/';
		$result = Hunch_Updater::verify_source_selection( $source, $this->wp_content_dir . '/upgrade/pkg', null, $hook_extra );

		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( 'hunch_version_mismatch', $result->get_error_code() );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_manual_local_zip_upload_passes_through_untouched() {
		$this->write_unpacked_plugin( '0.0.1' );

		$hook_extra = array(
			'type'   => 'plugin',
			'action' => 'install',
		);
		Hunch_Updater::capture_upgrade_options(
			array(
				'package'    => '/tmp/hunch.zip',
				'hook_extra' => $hook_extra,
			)
		);

		$source = $this->wp_content_dir . '/upgrade/pkg/hunch/';
		$result = Hunch_Updater::verify_source_selection( $source, $this->wp_content_dir . '/upgrade/pkg', null, $hook_extra );

		$this->assertSame( $source, $result );
	}

	private function write_unpacked_plugin( string $version ) {
		$php = "<?php\n/**\n * Plugin Name: Hunch\n * Version: {$version}\n */\n";
		file_put_contents( $this->wp_content_dir . '/upgrade/pkg/hunch/hunch.php', $php );
	}

	private function bootstrap_wp_stubs( string $wp_content_dir ) {
		$GLOBALS['hunch_test_state'] = array(
			'fs_content_dir'  => rtrim( $wp_content_dir, '/' ) . '/',
			'transient'       => null,
			'active_plugins'  => array(),
			'network_plugins' => array(),
			'multisite'       => false,
			'activations'     => array(),
		);

		if ( ! defined( 'HUNCH_FILE' ) ) {
			define( 'HUNCH_FILE', '/var/www/wp-content/plugins/hunch/hunch.php' );
		}
		if ( ! defined( 'HUNCH_VERSION' ) ) {
			define( 'HUNCH_VERSION', '0.1.0' );
		}
		if ( ! defined( 'HUNCH_UPDATE_URI' ) ) {
			define( 'HUNCH_UPDATE_URI', self::UPDATE_URI );
		}
		if ( ! defined( 'WP_CONTENT_DIR' ) ) {
			define( 'WP_CONTENT_DIR', $wp_content_dir );
		}

		$GLOBALS['wp_filesystem'] = new class() {
			public function wp_content_dir() {
				return $GLOBALS['hunch_test_state']['fs_content_dir'];
			}
		};

		require_once dirname( __DIR__ ) . '/class-wp-error-stub.php';
		require_once dirname( __DIR__ ) . '/wp-stubs.php';
	}

	private function remove_dir( string $dir ) {
		if ( '' === $dir || ! is_dir( $dir ) ) {
			return;
		}
		$items = scandir( $dir );
		if ( ! is_array( $items ) ) {
			return;
		}
		foreach ( $items as $item ) {
			if ( '.' === $item || '..' === $item ) {
				continue;
			}
			$path = $dir . '/' . $item;
			if ( is_dir( $path ) ) {
				$this->remove_dir( $path );
			} else {
				unlink( $path );
			}
		}
		rmdir( $dir );
	}
}
