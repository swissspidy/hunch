<?php
/**
 * Minimal WP_Block stub loaded only inside separate-process tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_Block' ) ) {
	class WP_Block {
		/** @var array */
		public $context = array();

		public function __construct( array $context = array() ) {
			$this->context = $context;
		}
	}
}
