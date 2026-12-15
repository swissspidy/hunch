<?php
/**
 * Minimal WP_CLI stub loaded only inside separate-process lifecycle tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_CLI' ) ) {
	class WP_CLI {
		public static function line( $message = '' ) {
			$GLOBALS['hunch_catalog_test']['cli']['lines'][] = (string) $message;
		}

		public static function success( $message ) {
			$GLOBALS['hunch_catalog_test']['cli']['success'][] = (string) $message;
		}

		public static function warning( $message ) {
			$GLOBALS['hunch_catalog_test']['cli']['warnings'][] = (string) $message;
		}

		public static function error( $message ) {
			$GLOBALS['hunch_catalog_test']['cli']['errors'][] = (string) $message;
			throw new RuntimeException( 'WP_CLI::error: ' . (string) $message );
		}
	}
}
