<?php
/**
 * Minimal wpdb stub loaded only inside separate-process lifecycle tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'Hunch_Test_WPDB' ) ) {
	class Hunch_Test_WPDB {
		/** @var string */
		public $posts = 'wp_posts';

		/** @var string */
		public $options = 'wp_options';

		public function prepare( $query, ...$args ) {
			if ( 1 === count( $args ) && is_array( $args[0] ) ) {
				$args = $args[0];
			}
			return array(
				'query' => $query,
				'args'  => $args,
			);
		}

		public function get_col( $prepared ) {
			$args  = $prepared['args'];
			$after = (int) array_shift( $args );
			$limit = (int) array_pop( $args );
			$types = $args;

			$ids = array();
			foreach ( $GLOBALS['hunch_catalog_test']['posts'] as $post ) {
				if ( $post->ID > $after
					&& 'publish' === $post->post_status
					&& '' === $post->post_password
					&& in_array( $post->post_type, $types, true ) ) {
					$ids[] = $post->ID;
				}
			}
			sort( $ids, SORT_NUMERIC );
			return array_slice( $ids, 0, $limit );
		}

		public function get_var( $prepared ) {
			$name = (string) $prepared['args'][0];
			return isset( $GLOBALS['hunch_catalog_test']['options'][ $name ] )
				? $GLOBALS['hunch_catalog_test']['options'][ $name ]
				: null;
		}

		public function query( $prepared ) {
			$sql  = $prepared['query'];
			$args = $prepared['args'];
			if ( 0 === strpos( $sql, 'INSERT IGNORE INTO' ) ) {
				$name  = (string) $args[0];
				$value = (string) $args[1];
				if ( isset( $GLOBALS['hunch_catalog_test']['options'][ $name ] ) ) {
					return 0;
				}
				$GLOBALS['hunch_catalog_test']['options'][ $name ] = $value;
				return 1;
			}
			if ( 0 === strpos( $sql, 'UPDATE ' ) ) {
				$value = (string) $args[0];
				$name  = (string) $args[1];
				$held  = (string) $args[2];
				if ( isset( $GLOBALS['hunch_catalog_test']['options'][ $name ] )
					&& $GLOBALS['hunch_catalog_test']['options'][ $name ] === $held ) {
					$GLOBALS['hunch_catalog_test']['options'][ $name ] = $value;
					return 1;
				}
				return 0;
			}
			if ( 0 === strpos( $sql, 'DELETE FROM' ) ) {
				$name  = (string) $args[0];
				$value = (string) $args[1];
				if ( isset( $GLOBALS['hunch_catalog_test']['options'][ $name ] )
					&& $GLOBALS['hunch_catalog_test']['options'][ $name ] === $value ) {
					unset( $GLOBALS['hunch_catalog_test']['options'][ $name ] );
					return 1;
				}
				return 0;
			}
			return 0;
		}
	}
}
