<?php
/**
 * Minimal WP_REST_Request stub loaded only inside separate-process lifecycle tests.
 *
 * @package Hunch
 */

if ( ! class_exists( 'WP_REST_Request' ) ) {
	class WP_REST_Request extends ArrayObject {
	}
}
