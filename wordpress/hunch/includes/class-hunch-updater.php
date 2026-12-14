<?php
/**
 * WordPress plugin updates from GitHub Pages (Update URI), so sites testing nightly builds
 * receive updates through WordPress's own Plugins screen and auto-updates.
 *
 * @package Hunch
 */

defined( 'ABSPATH' ) || defined( 'HUNCH_STANDALONE' ) || exit;

/**
 * Hooks the `update_plugins_{hostname}` filter for Hunch's Update URI.
 */
final class Hunch_Updater {

	/**
	 * Per-upgrade context captured on `upgrader_package_options` and cleared once installation
	 * finishes or aborts, binding `verify_source_selection` to the exact package WordPress selected.
	 *
	 * @var array<string,mixed>|null
	 */
	private static $pending_upgrade = null;

	/**
	 * Registers the WordPress update filter and package version guard for the Update URI host.
	 */
	public static function init() {
		$host = self::update_host();
		if ( '' === $host ) {
			return;
		}
		add_filter( 'update_plugins_' . $host, array( __CLASS__, 'filter_update' ), 10, 3 );
		add_filter( 'upgrader_package_options', array( __CLASS__, 'capture_upgrade_options' ), 10, 1 );
		add_filter( 'upgrader_pre_install', array( __CLASS__, 'record_active_state' ), 5, 2 );
		add_filter( 'upgrader_source_selection', array( __CLASS__, 'verify_source_selection' ), 10, 4 );
		add_filter( 'upgrader_install_package_result', array( __CLASS__, 'clear_upgrade_state' ), 10, 2 );
	}

	/**
	 * Clears any pending upgrade verification state (used between runs and in tests).
	 */
	public static function reset_upgrade_state() {
		self::$pending_upgrade = null;
	}

	/**
	 * Returns the hostname of the configured Update URI, or an empty string if unset.
	 *
	 * @param string|null $uri Optional URI override (for tests).
	 * @return string Lowercase hostname, or empty string.
	 */
	public static function update_host( $uri = null ) {
		if ( null === $uri ) {
			$uri = defined( 'HUNCH_UPDATE_URI' ) ? HUNCH_UPDATE_URI : '';
		}
		if ( ! is_string( $uri ) || '' === $uri ) {
			return '';
		}
		$host = function_exists( 'wp_parse_url' )
			? wp_parse_url( $uri, PHP_URL_HOST )
			: parse_url( $uri, PHP_URL_HOST ); // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- fallback for standalone PHPUnit tests.
		return is_string( $host ) ? strtolower( $host ) : '';
	}

	/**
	 * Filters the update response for this plugin.
	 *
	 * @param array|false $update      The plugin update data with the latest details. Default false.
	 * @param array       $plugin_data Plugin headers.
	 * @param string      $plugin_file Plugin filename relative to the plugins directory.
	 * @return array|false Filtered update data.
	 */
	public static function filter_update( $update, $plugin_data, $plugin_file ) {
		if ( plugin_basename( HUNCH_FILE ) !== $plugin_file ) {
			return $update;
		}

		$uri = isset( $plugin_data['UpdateURI'] ) && is_string( $plugin_data['UpdateURI'] )
			? $plugin_data['UpdateURI']
			: '';
		if ( '' === $uri ) {
			return $update;
		}

		if ( ! class_exists( 'WP_Automatic_Updater' ) ) {
			require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';
		}
		$updater = new WP_Automatic_Updater();
		if ( $updater->is_vcs_checkout( HUNCH_DIR ) ) {
			return $update;
		}

		$response = wp_remote_get(
			$uri,
			array(
				'timeout' => 10,
			)
		);
		if ( is_wp_error( $response ) || 200 !== (int) wp_remote_retrieve_response_code( $response ) ) {
			return $update;
		}

		$parsed = self::parse_response( wp_remote_retrieve_body( $response ), $uri );
		return null !== $parsed ? $parsed : $update;
	}

	/**
	 * Captures the selected package URL and expected version at the start of `WP_Upgrader::run()`.
	 *
	 * Runs before download, unpack, or `upgrader_pre_install`, binding verification strictly to
	 * this upgrade operation's chosen package rather than whatever the `update_plugins` transient
	 * happens to contain later. Manual ZIP uploads pass a local path (not our Update URI host)
	 * and leave `$pending_upgrade` null so they pass through untouched.
	 *
	 * @param array $options Upgrader package options.
	 * @return array Unmodified options.
	 */
	public static function capture_upgrade_options( $options ) {
		self::$pending_upgrade = null;

		if ( ! is_array( $options ) || empty( $options['package'] ) || ! is_string( $options['package'] ) ) {
			return $options;
		}
		$hook_extra  = isset( $options['hook_extra'] ) && is_array( $options['hook_extra'] ) ? $options['hook_extra'] : array();
		$plugin_file = plugin_basename( HUNCH_FILE );
		if ( empty( $hook_extra['plugin'] ) || $plugin_file !== $hook_extra['plugin'] ) {
			return $options;
		}
		if ( ! self::is_allowed_package_url( $options['package'], HUNCH_UPDATE_URI ) ) {
			return $options;
		}

		$transient = get_site_transient( 'update_plugins' );
		$offer     = ( is_object( $transient ) && isset( $transient->response[ $plugin_file ] ) )
			? $transient->response[ $plugin_file ]
			: null;

		self::$pending_upgrade = array(
			'plugin'             => $plugin_file,
			'package'            => $options['package'],
			'expected_version'   => self::resolve_expected_version( $options['package'], $offer ),
			'was_site_active'    => false,
			'was_network_active' => false,
		);

		return $options;
	}

	/**
	 * Records Hunch's activation state before core's `deactivate_plugin_before_upgrade()` runs.
	 *
	 * Hooked on `upgrader_pre_install` at priority 5 so rejected packages can restore the exact
	 * prior active / network-active state instead of leaving Hunch deactivated.
	 *
	 * @param bool|WP_Error $response   Installation response before installation starts.
	 * @param array         $hook_extra Extra arguments passed to hooked filters.
	 * @return bool|WP_Error Unmodified installation response.
	 */
	public static function record_active_state( $response, $hook_extra ) {
		if ( is_wp_error( $response ) || ! is_array( self::$pending_upgrade ) ) {
			return $response;
		}
		$plugin_file = self::$pending_upgrade['plugin'];
		if ( ! is_array( $hook_extra ) || empty( $hook_extra['plugin'] ) || $plugin_file !== $hook_extra['plugin'] ) {
			return $response;
		}

		if ( ! function_exists( 'is_plugin_active_for_network' ) && defined( 'ABSPATH' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}

		$active_list                                 = get_option( 'active_plugins', array() );
		self::$pending_upgrade['was_site_active']    = is_array( $active_list ) && in_array( $plugin_file, $active_list, true );
		self::$pending_upgrade['was_network_active'] = is_multisite()
			&& function_exists( 'is_plugin_active_for_network' )
			&& is_plugin_active_for_network( $plugin_file );

		return $response;
	}

	/**
	 * Verifies that an unpacked update package matches the version captured for this upgrade.
	 *
	 * Translates `$source` from `$wp_filesystem->wp_content_dir()` to `WP_CONTENT_DIR` before
	 * native PHP reads (matching `Plugin_Upgrader::check_package()` for FTP/SSH filesystems),
	 * returns the original `$source` on success, and restores Hunch's prior active state before
	 * returning a `WP_Error` on failure.
	 *
	 * @param string|WP_Error $source        File source location.
	 * @param string          $remote_source Remote file source location.
	 * @param WP_Upgrader     $upgrader      Upgrader instance.
	 * @param array           $hook_extra    Extra arguments passed to hooked filters.
	 * @return string|WP_Error The original `$source` path, or a WP_Error if verification fails.
	 */
	public static function verify_source_selection( $source, $remote_source, $upgrader, $hook_extra ) {
		unset( $remote_source, $upgrader );
		if ( is_wp_error( $source ) || ! is_string( $source ) ) {
			return $source;
		}
		$state = self::$pending_upgrade;
		if ( ! is_array( $state ) ) {
			return $source;
		}
		$plugin_file = $state['plugin'];
		if ( ! is_array( $hook_extra ) || empty( $hook_extra['plugin'] ) || $plugin_file !== $hook_extra['plugin'] ) {
			return $source;
		}

		$local_source = self::resolve_local_source( $source );
		$plugin_path  = trailingslashit( $local_source ) . 'hunch.php';
		if ( ! is_readable( $plugin_path ) ) {
			self::restore_active_state( $state );
			self::$pending_upgrade = null;
			return new WP_Error(
				'hunch_invalid_package',
				__( 'The downloaded Hunch package is missing hunch.php.', 'hunch' )
			);
		}

		$headers = get_file_data( $plugin_path, array( 'Version' => 'Version' ), 'plugin' );
		$check   = self::check_package_version( $headers['Version'], $state['expected_version'], HUNCH_VERSION );
		if ( true !== $check ) {
			self::restore_active_state( $state );
			self::$pending_upgrade = null;
			return new WP_Error( 'hunch_version_mismatch', $check );
		}

		self::$pending_upgrade = null;
		return $source;
	}

	/**
	 * Clears any leftover upgrade context after `WP_Upgrader::install_package()` completes.
	 *
	 * @param array|WP_Error $result     Result from `WP_Upgrader::install_package()`.
	 * @param array          $hook_extra Extra arguments passed to hooked filters.
	 * @return array|WP_Error Unmodified installation result.
	 */
	public static function clear_upgrade_state( $result, $hook_extra ) {
		unset( $hook_extra );
		self::$pending_upgrade = null;
		return $result;
	}

	/**
	 * Translates a `WP_Filesystem` source path into a native server path for PHP file reads.
	 *
	 * Mirrors `Plugin_Upgrader::check_package()` so FTP/SSH installations whose
	 * `wp_content_dir()` differs from `WP_CONTENT_DIR` resolve to readable local paths.
	 *
	 * @param string $source         File source location from `WP_Upgrader`.
	 * @param string $fs_content_dir Optional `WP_Filesystem::wp_content_dir()` override (for tests).
	 * @param string $local_dir      Optional `WP_CONTENT_DIR` override (for tests).
	 * @return string Native filesystem directory path.
	 */
	public static function resolve_local_source( $source, $fs_content_dir = '', $local_dir = '' ) {
		if ( '' === $fs_content_dir ) {
			global $wp_filesystem;
			if ( is_object( $wp_filesystem ) && method_exists( $wp_filesystem, 'wp_content_dir' ) ) {
				$dir            = $wp_filesystem->wp_content_dir();
				$fs_content_dir = is_string( $dir ) ? $dir : '';
			}
		}
		if ( '' === $local_dir && defined( 'WP_CONTENT_DIR' ) ) {
			$local_dir = WP_CONTENT_DIR;
		}
		if ( '' === $fs_content_dir || '' === $local_dir ) {
			return $source;
		}

		$norm_source  = str_replace( '\\', '/', $source );
		$fs_prefix    = rtrim( str_replace( '\\', '/', $fs_content_dir ), '/' ) . '/';
		$local_prefix = rtrim( str_replace( '\\', '/', $local_dir ), '/' ) . '/';

		if ( 0 === strpos( $norm_source, $fs_prefix ) ) {
			return $local_prefix . substr( $norm_source, strlen( $fs_prefix ) );
		}
		return $source;
	}

	/**
	 * Extracts the version embedded in a version-bound archive URL (`.../hunch-<version>.zip`).
	 *
	 * @param string $package Package URL.
	 * @return string Version string, or empty string if the URL is not version-bound.
	 */
	public static function version_from_package_url( $package ) {
		if ( ! is_string( $package ) || '' === $package ) {
			return '';
		}
		$path = function_exists( 'wp_parse_url' )
			? wp_parse_url( $package, PHP_URL_PATH )
			: parse_url( $package, PHP_URL_PATH ); // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url -- fallback for standalone PHPUnit tests.
		if ( ! is_string( $path ) || '' === $path ) {
			return '';
		}
		if ( preg_match( '#/hunch-([0-9A-Za-z.+-]+)\.zip$#', $path, $matches ) ) {
			return $matches[1];
		}
		return '';
	}

	/**
	 * Resolves the expected plugin version for a specific upgrade operation's package URL.
	 *
	 * Uses the transient offer only when its `package` exactly matches `$package_url`, and
	 * cross-checks against the version embedded in a version-bound filename. Returns an empty
	 * string (causing `check_package_version()` to fail closed) when they disagree or when
	 * neither identifies a version.
	 *
	 * @param string      $package_url Package URL selected for this upgrade operation.
	 * @param object|null $offer       Transient entry for this plugin, if any.
	 * @return string Expected version, or empty string to fail closed.
	 */
	public static function resolve_expected_version( $package_url, $offer ) {
		$url_version   = self::version_from_package_url( $package_url );
		$offer_version = ( is_object( $offer ) && ! empty( $offer->package ) && (string) $offer->package === $package_url && ! empty( $offer->new_version ) )
			? trim( (string) $offer->new_version )
			: '';

		if ( '' !== $url_version && '' !== $offer_version ) {
			return $url_version === $offer_version ? $offer_version : '';
		}
		return '' !== $offer_version ? $offer_version : $url_version;
	}

	/**
	 * Checks that an unpacked archive's Version header matches the offered version and is newer
	 * than the currently installed version.
	 *
	 * @param string $actual   Version header from the unpacked package.
	 * @param string $expected Version WordPress approved from update.json.
	 * @param string $current  Currently installed plugin version.
	 * @return true|string True when valid, or an error message.
	 */
	public static function check_package_version( $actual, $expected, $current ) {
		$actual   = is_string( $actual ) ? trim( $actual ) : '';
		$expected = is_string( $expected ) ? trim( $expected ) : '';
		$current  = is_string( $current ) ? trim( $current ) : '';

		if ( '' === $actual || '' === $expected || $actual !== $expected ) {
			return sprintf(
				'Downloaded Hunch package version (%s) does not match offered version (%s). Check for updates and try again.',
				'' !== $actual ? $actual : 'unknown',
				'' !== $expected ? $expected : 'unknown'
			);
		}
		if ( '' !== $current && ! version_compare( $actual, $current, '>' ) ) {
			return sprintf(
				'Downloaded Hunch package version (%s) is not newer than the installed version (%s).',
				$actual,
				$current
			);
		}
		return true;
	}

	/**
	 * Parses and validates an `update.json` response body for WordPress's plugin updater.
	 *
	 * @param string $body       Raw HTTP response body.
	 * @param string $update_uri The plugin's Update URI (used to pin the package host).
	 * @return array|null Validated update array, or null if malformed or untrusted.
	 */
	public static function parse_response( $body, $update_uri ) {
		if ( ! is_string( $body ) || '' === $body ) {
			return null;
		}

		$data = json_decode( $body, true );
		if ( ! is_array( $data ) ) {
			return null;
		}

		$version = isset( $data['version'] ) && is_string( $data['version'] ) ? trim( $data['version'] ) : '';
		$package = isset( $data['package'] ) && is_string( $data['package'] ) ? trim( $data['package'] ) : '';
		if ( '' === $version || '' === $package ) {
			return null;
		}

		if ( ! self::is_allowed_package_url( $package, $update_uri ) ) {
			return null;
		}

		$url_version = self::version_from_package_url( $package );
		if ( '' !== $url_version && $url_version !== $version ) {
			return null;
		}

		$slug = isset( $data['slug'] ) && is_string( $data['slug'] ) && '' !== $data['slug']
			? $data['slug']
			: 'hunch';
		if ( 'hunch' !== $slug ) {
			return null;
		}

		$out = array(
			'id'      => isset( $data['id'] ) && is_string( $data['id'] ) && '' !== $data['id'] ? $data['id'] : $update_uri,
			'slug'    => $slug,
			'version' => $version,
			'package' => $package,
		);

		if ( isset( $data['url'] ) && is_string( $data['url'] ) && 0 === strpos( $data['url'], 'https://' ) ) {
			$out['url'] = $data['url'];
		}

		foreach ( array( 'tested', 'requires', 'requires_php' ) as $field ) {
			if ( isset( $data[ $field ] ) && is_string( $data[ $field ] ) && '' !== $data[ $field ] ) {
				$out[ $field ] = $data[ $field ];
			}
		}

		return $out;
	}

	/**
	 * Silently restores Hunch's prior active / network-active state after a rejected package.
	 *
	 * Core's `Plugin_Upgrader::deactivate_plugin_before_upgrade()` runs on `upgrader_pre_install`
	 * before `upgrader_source_selection`, and core does not reactivate the plugin when installation
	 * aborts with a `WP_Error`.
	 *
	 * @param array<string,mixed> $state Captured upgrade state.
	 */
	private static function restore_active_state( array $state ) {
		if ( empty( $state['was_site_active'] ) && empty( $state['was_network_active'] ) ) {
			return;
		}
		$plugin_file = $state['plugin'];
		if ( ! function_exists( 'activate_plugin' ) && defined( 'ABSPATH' ) ) {
			require_once ABSPATH . 'wp-admin/includes/plugin.php';
		}
		if ( ! function_exists( 'activate_plugin' ) ) {
			return;
		}
		if ( ! empty( $state['was_network_active'] ) && is_multisite() && ! is_plugin_active_for_network( $plugin_file ) ) {
			activate_plugin( $plugin_file, '', true, true );
		}
		if ( ! empty( $state['was_site_active'] ) ) {
			$active_list = get_option( 'active_plugins', array() );
			if ( ! is_array( $active_list ) || ! in_array( $plugin_file, $active_list, true ) ) {
				activate_plugin( $plugin_file, '', false, true );
			}
		}
	}

	/**
	 * Ensures the package ZIP comes over HTTPS from the same host as the Update URI.
	 *
	 * @param string $package    Package URL from update.json.
	 * @param string $update_uri Update URI that was queried.
	 * @return bool
	 */
	private static function is_allowed_package_url( $package, $update_uri ) {
		$parse = function_exists( 'wp_parse_url' ) ? 'wp_parse_url' : 'parse_url';
		$pkg   = $parse( $package );
		$uri   = $parse( $update_uri );
		if ( ! is_array( $pkg ) || ! is_array( $uri ) ) {
			return false;
		}
		if ( empty( $pkg['scheme'] ) || 'https' !== strtolower( $pkg['scheme'] ) ) {
			return false;
		}
		if ( empty( $pkg['host'] ) || empty( $uri['host'] ) ) {
			return false;
		}
		return strtolower( $pkg['host'] ) === strtolower( $uri['host'] );
	}
}
