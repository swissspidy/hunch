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
	 * Registers the WordPress update filter for the plugin's Update URI host.
	 */
	public static function init() {
		$host = self::update_host();
		if ( '' === $host ) {
			return;
		}
		add_filter( 'update_plugins_' . $host, array( __CLASS__, 'filter_update' ), 10, 3 );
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

		$slug = isset( $data['slug'] ) && is_string( $data['slug'] ) && '' !== $data['slug']
			? $data['slug']
			: 'hunch';
		if ( 'hunch' !== $slug ) {
			return null;
		}

		$out = array(
			'id'         => isset( $data['id'] ) && is_string( $data['id'] ) && '' !== $data['id'] ? $data['id'] : $update_uri,
			'slug'       => $slug,
			'version'    => $version,
			'package'    => $package,
			'autoupdate' => ! isset( $data['autoupdate'] ) || (bool) $data['autoupdate'],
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
