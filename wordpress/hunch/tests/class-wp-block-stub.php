<?php
/**
 * Minimal WP_Block stub for block rendering tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_Block' ) ) {
	class WP_Block {
		public $context = array();

		public function __construct( array $context = array() ) {
			$this->context = $context;
		}
	}
}
