<?php
/**
 * Minimal WP_Post stub loaded only inside separate-process lifecycle tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_Post' ) ) {
	class WP_Post {
		/** @var int */
		public $ID = 0; // phpcs:ignore WordPress.NamingConventions.ValidVariableName.PropertyNotSnakeCase -- matches WP_Post.

		/** @var string */
		public $post_type = 'post';

		/** @var string */
		public $post_status = 'publish';

		/** @var string */
		public $post_password = '';

		/** @var string */
		public $post_title = '';

		/** @var string */
		public $post_content = '';

		/** @var string */
		public $guid = '';

		/** @var int */
		public $comment_count = 0;

		/** @var int */
		public $timestamp = 1700000000;

		public function __construct( array $props = array() ) {
			foreach ( $props as $key => $value ) {
				$this->$key = $value;
			}
		}
	}
}
