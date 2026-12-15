<?php
/**
 * Minimal WP_CLI\Utils function stubs loaded only inside separate-process lifecycle tests.
 *
 * @package Hunch
 */

namespace WP_CLI\Utils;

if ( ! function_exists( __NAMESPACE__ . '\\format_items' ) ) {
	function format_items( $format, $items, $fields ) {
		$GLOBALS['hunch_catalog_test']['cli']['tables'][] = array(
			'format' => $format,
			'items'  => $items,
			'fields' => $fields,
		);
	}
}
