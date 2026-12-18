<?php
/**
 * Minimal WP_Block_Supports stub loaded only inside separate-process tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_Block_Supports' ) ) {
	class WP_Block_Supports {
		/** @var array|null */
		public static $block_to_render = null;
	}
}
