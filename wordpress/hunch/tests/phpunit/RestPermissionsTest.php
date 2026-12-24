<?php
/**
 * Tests for Hunch_Rest permission callbacks and scheduled-post embeddable flag.
 *
 * @package Hunch
 */

/**
 * @runClassInSeparateProcess
 * @preserveGlobalState disabled
 */
final class RestPermissionsTest extends Hunch_Catalog_Test_Case {

	protected $extra_stubs = array(
		'class-wp-rest-request-stub.php',
	);

	protected $includes = array(
		'class-hunch-rest.php',
	);

	public function test_can_manage_requires_manage_options() {
		$this->assertFalse( Hunch_Rest::can_manage() );
		$GLOBALS['hunch_catalog_test']['caps']['manage_options'] = true;
		$this->assertTrue( Hunch_Rest::can_manage() );
	}

	public function test_can_edit_post_checks_existence_capability_and_post_type() {
		$this->add_post( 1, array( 'post_type' => 'post' ) );
		$this->add_post( 2, array( 'post_type' => 'page' ) );

		$GLOBALS['hunch_catalog_test']['caps']['edit_post'] = static function ( $post_id ) {
			return 1 === (int) $post_id || 2 === (int) $post_id;
		};

		$this->assertTrue( Hunch_Rest::can_edit_post( new WP_REST_Request( array( 'id' => 1 ) ) ) );
		// Page is not in default post_types.
		$this->assertFalse( Hunch_Rest::can_edit_post( new WP_REST_Request( array( 'id' => 2 ) ) ) );
		// Missing post.
		$this->assertFalse( Hunch_Rest::can_edit_post( new WP_REST_Request( array( 'id' => 999 ) ) ) );

		// Without edit_post cap.
		$GLOBALS['hunch_catalog_test']['caps']['edit_post'] = false;
		$this->assertFalse( Hunch_Rest::can_edit_post( new WP_REST_Request( array( 'id' => 1 ) ) ) );
	}

	public function test_get_input_sets_embeddable_for_future_posts_and_not_drafts() {
		$this->add_post( 10, array( 'post_status' => 'publish' ) );
		$this->add_post( 11, array( 'post_status' => 'future' ) );
		$this->add_post(
			12,
			array(
				'post_status'   => 'future',
				'post_password' => 'secret',
			)
		);
		$this->add_post( 13, array( 'post_status' => 'draft' ) );

		$published = Hunch_Rest::get_input( new WP_REST_Request( array( 'id' => 10 ) ) );
		$this->assertTrue( $published['indexed'] );
		$this->assertTrue( $published['embeddable'] );

		$future = Hunch_Rest::get_input( new WP_REST_Request( array( 'id' => 11 ) ) );
		$this->assertFalse( $future['indexed'] );
		$this->assertTrue( $future['embeddable'] );

		$future_protected = Hunch_Rest::get_input( new WP_REST_Request( array( 'id' => 12 ) ) );
		$this->assertFalse( $future_protected['indexed'] );
		$this->assertFalse( $future_protected['embeddable'] );

		$draft = Hunch_Rest::get_input( new WP_REST_Request( array( 'id' => 13 ) ) );
		$this->assertFalse( $draft['indexed'] );
		$this->assertFalse( $draft['embeddable'] );
	}
}
