<?php
/**
 * Minimal WordPress upgrader/plugin function stubs loaded only inside separate-process tests.
 *
 * @package Hunch
 */

if ( ! function_exists( 'is_wp_error' ) ) {
	function is_wp_error( $thing ) {
		return $thing instanceof WP_Error;
	}
}

if ( ! function_exists( 'plugin_basename' ) ) {
	function plugin_basename( $file ) {
		unset( $file );
		return 'hunch/hunch.php';
	}
}

if ( ! function_exists( 'get_site_transient' ) ) {
	function get_site_transient( $name ) {
		unset( $name );
		return $GLOBALS['hunch_test_state']['transient'];
	}
}

if ( ! function_exists( 'get_option' ) ) {
	function get_option( $name, $default_value = false ) {
		if ( 'active_plugins' === $name ) {
			return $GLOBALS['hunch_test_state']['active_plugins'];
		}
		return $default_value;
	}
}

if ( ! function_exists( 'is_multisite' ) ) {
	function is_multisite() {
		return (bool) $GLOBALS['hunch_test_state']['multisite'];
	}
}

if ( ! function_exists( 'is_plugin_active_for_network' ) ) {
	function is_plugin_active_for_network( $plugin ) {
		return isset( $GLOBALS['hunch_test_state']['network_plugins'][ $plugin ] );
	}
}

if ( ! function_exists( 'activate_plugin' ) ) {
	function activate_plugin( $plugin, $redirect = '', $network_wide = false, $silent = false ) {
		unset( $redirect );
		$GLOBALS['hunch_test_state']['activations'][] = array(
			'plugin'       => $plugin,
			'network_wide' => (bool) $network_wide,
			'silent'       => (bool) $silent,
		);
		if ( $network_wide ) {
			$GLOBALS['hunch_test_state']['network_plugins'][ $plugin ] = time();
		} elseif ( ! in_array( $plugin, $GLOBALS['hunch_test_state']['active_plugins'], true ) ) {
			$GLOBALS['hunch_test_state']['active_plugins'][] = $plugin;
		}
		return null;
	}
}

if ( ! function_exists( 'trailingslashit' ) ) {
	function trailingslashit( $value ) {
		return rtrim( $value, '/\\' ) . '/';
	}
}

if ( ! function_exists( 'get_file_data' ) ) {
	function get_file_data( $file, $headers, $context = '' ) {
		unset( $context );
		$data = (string) file_get_contents( $file );
		$out  = array();
		foreach ( $headers as $field => $regex ) {
			if ( preg_match( '/^(?:[ \t<\/*#@]*)' . preg_quote( $regex, '/' ) . ':(.*)$/mi', $data, $match ) && $match[1] ) {
				$out[ $field ] = trim( $match[1] );
			} else {
				$out[ $field ] = '';
			}
		}
		return $out;
	}
}

if ( ! function_exists( '__' ) ) {
	function __( $text, $domain = 'default' ) {
		unset( $domain );
		return $text;
	}
}
