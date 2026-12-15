<?php
/**
 * Minimal WP_Query stub loaded only inside separate-process lifecycle tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_Query' ) ) {
	class WP_Query {
		/** @var array */
		public $posts = array();

		/** @var int */
		public $found_posts = 0;

		public function __construct( array $args = array() ) {
			$GLOBALS['hunch_catalog_test']['queries'][] = $args;

			$types   = isset( $args['post_type'] ) ? (array) $args['post_type'] : array( 'post' );
			$status  = isset( $args['post_status'] ) ? (string) $args['post_status'] : 'publish';
			$no_pass = isset( $args['has_password'] ) && false === $args['has_password'];
			$clauses = isset( $args['meta_query'] ) && is_array( $args['meta_query'] ) ? $args['meta_query'] : array();
			$meta    = $GLOBALS['hunch_catalog_test']['meta'];

			$matched = array();
			foreach ( $GLOBALS['hunch_catalog_test']['posts'] as $post ) {
				if ( ! in_array( $post->post_type, $types, true ) || $post->post_status !== $status ) {
					continue;
				}
				if ( $no_pass && '' !== $post->post_password ) {
					continue;
				}
				$ok = true;
				foreach ( $clauses as $clause ) {
					if ( ! is_array( $clause ) || ! isset( $clause['key'], $clause['value'] ) ) {
						continue;
					}
					$actual = isset( $meta[ $post->ID ][ $clause['key'] ] ) ? $meta[ $post->ID ][ $clause['key'] ] : '';
					if ( (string) $actual !== (string) $clause['value'] ) {
						$ok = false;
						break;
					}
				}
				if ( $ok ) {
					$matched[] = $post;
				}
			}

			usort(
				$matched,
				static function ( $a, $b ) {
					return $b->ID <=> $a->ID;
				}
			);

			$this->found_posts = count( $matched );
			$per_page          = isset( $args['posts_per_page'] ) ? (int) $args['posts_per_page'] : 10;
			$paged             = isset( $args['paged'] ) ? max( 1, (int) $args['paged'] ) : 1;
			$slice             = $per_page > 0 ? array_slice( $matched, ( $paged - 1 ) * $per_page, $per_page ) : $matched;
			if ( isset( $args['fields'] ) && 'ids' === $args['fields'] ) {
				$this->posts = array_map(
					static function ( $post ) {
						return $post->ID;
					},
					$slice
				);
			} else {
				$this->posts = $slice;
			}
		}
	}
}
