<?php
/**
 * Tests for Hunch_Front: consent_js(), consent_cleanup(), related() category entities,
 * render_related_block(), render_for_you_block(), render_controls_block(), and page_element().
 *
 * @package Hunch
 */

/**
 * @runClassInSeparateProcess
 * @preserveGlobalState disabled
 */
final class FrontTest extends Hunch_Catalog_Test_Case {

	protected $extra_stubs = array(
		'class-wp-block-stub.php',
		'class-wp-block-supports-stub.php',
	);

	protected $includes = array(
		'class-hunch-front.php',
	);

	public function test_consent_js_covers_all_six_modes() {
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'always' ) );
		$this->assertSame( 'true', Hunch_Front::consent_js() );

		update_option( Hunch_Settings::OPTION, array( 'consent' => 'off' ) );
		$this->assertSame( 'false', Hunch_Front::consent_js() );

		update_option(
			Hunch_Settings::OPTION,
			array(
				'consent'        => 'cookie',
				'consent_cookie' => 'cmp_ok=1',
			)
		);
		$this->assertStringContainsString( '"cmp_ok=1"', Hunch_Front::consent_js() );
		$this->assertStringContainsString( 'document.cookie', Hunch_Front::consent_js() );

		update_option(
			Hunch_Settings::OPTION,
			array(
				'consent'          => 'function',
				'consent_function' => 'cmp.allows',
			)
		);
		$fn = Hunch_Front::consent_js();
		$this->assertStringContainsString( '["cmp"]', $fn );
		$this->assertStringContainsString( '"allows"', $fn );
		$this->assertStringContainsString( 'f.call(o)', $fn );

		update_option( Hunch_Settings::OPTION, array( 'consent' => 'wp-consent-api' ) );
		$api = Hunch_Front::consent_js();
		$this->assertStringContainsString( 'wp_has_consent', $api );
		$this->assertStringContainsString( '_preferences=allow', $api );

		update_option( Hunch_Settings::OPTION, array( 'consent' => 'optin' ) );
		$this->assertStringContainsString( 'localStorage.getItem("hunch-consent") === "yes"', Hunch_Front::consent_js() );
	}

	public function test_consent_cleanup_only_prints_for_wp_consent_api_and_refreshes_on_deny() {
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'optin' ) );
		ob_start();
		Hunch_Front::consent_cleanup();
		$this->assertSame( '', (string) ob_get_clean() );

		update_option( Hunch_Settings::OPTION, array( 'consent' => 'wp-consent-api' ) );
		update_option( Hunch_Catalog::STATE, array( 'version' => 'abc123' ) );
		ob_start();
		Hunch_Front::consent_cleanup();
		$output = (string) ob_get_clean();

		$this->assertStringContainsString( 'wp_listen_for_consent_change', $output );
		$this->assertStringContainsString( 'window.Hunch?.shared', $output );
		$this->assertStringContainsString( 'h.forget()', $output );
		$this->assertStringContainsString( 'indexedDB.deleteDatabase("hunch")', $output );
		$this->assertStringContainsString( 'hunch:forgotten', $output );
		$this->assertStringContainsString( 'document.querySelectorAll("hunch-for-you, hunch-digest").forEach((l) => l.refresh?.())', $output );
		$this->assertStringContainsString( 'req.onsuccess = forgotten', $output );
		$this->assertStringNotContainsString( 'req.onerror', $output );
		$this->assertLessThan(
			strpos( $output, 'window.Hunch?.shared' ),
			strpos( $output, 'indexedDB.deleteDatabase("hunch")' )
		);
	}

	public function test_render_related_block_uses_primary_category_term_id_for_html_entity_names() {
		$food_and_drink = (object) array(
			'term_id' => 42,
			'name'    => 'Food &amp; Drink',
		);
		$other_cat      = (object) array(
			'term_id' => 99,
			'name'    => 'Travel',
		);

		$current = $this->add_post( 1, array( 'post_title' => 'Current Post' ) );
		$same    = $this->add_post( 2, array( 'post_title' => 'Same Category Post' ) );
		$other   = $this->add_post( 3, array( 'post_title' => 'Other Category Post' ) );

		$GLOBALS['hunch_catalog_test']['categories'][ $current->ID ] = array( $food_and_drink );
		$GLOBALS['hunch_catalog_test']['categories'][ $same->ID ]    = array( $food_and_drink );
		$GLOBALS['hunch_catalog_test']['categories'][ $other->ID ]   = array( $other_cat );

		update_option(
			Hunch_Settings::OPTION,
			array(
				'sections'     => 'category',
				'related_same' => true,
			)
		);
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v1' ) );
		update_post_meta( $current->ID, Hunch_Catalog::META_MODEL, Hunch_Catalog::model_key() );
		update_post_meta( $current->ID, Hunch_Catalog::META_VECTOR, 'vec' );

		$block = new WP_Block( array( 'postId' => $current->ID ) );
		$html  = Hunch_Front::render_related_block(
			array(
				'count'        => 4,
				'heading'      => 'More Food & Drink',
				'headingLevel' => 3,
			),
			'',
			$block
		);

		// Should query cat=42 directly via primary_category() even though get_cat_ID() returns 0.
		$this->assertSame( 42, $GLOBALS['hunch_catalog_test']['get_posts_args'][0]['cat'] );
		$this->assertStringContainsString( 'Same Category Post', $html );
		$this->assertStringNotContainsString( 'Other Category Post', $html );
		$this->assertStringContainsString( 'section="Food &amp; Drink"', $html );
		$this->assertStringContainsString( 'sections="same"', $html );
		$this->assertStringContainsString( 'role="list"', $html );
		$this->assertMatchesRegularExpression( '/<section[^>]+aria-labelledby="(hunch-heading-\d+)"><h3 id="\1" class="hunch-list__heading">More Food &amp; Drink<\/h3>/', $html );
	}

	public function test_render_for_you_block_respects_priors_comments_and_heading_level() {
		$this->add_post(
			10,
			array(
				'post_title'    => 'Few Comments',
				'comment_count' => 1,
			)
		);
		$this->add_post(
			11,
			array(
				'post_title'    => 'Many Comments',
				'comment_count' => 50,
			)
		);
		update_option(
			Hunch_Settings::OPTION,
			array(
				'priors'  => 'comments',
				'consent' => 'optin',
			)
		);
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v2' ) );

		$html = Hunch_Front::render_for_you_block(
			array(
				'count'        => 2,
				'heading'      => 'Recommended',
				'headingLevel' => 9, // Clamped to 6.
			)
		);

		$this->assertSame( 'comment_count', $GLOBALS['hunch_catalog_test']['get_posts_args'][0]['orderby'] );
		$this->assertLessThan( strpos( $html, 'Few Comments' ), strpos( $html, 'Many Comments' ) );
		$this->assertStringContainsString( 'role="list"', $html );
		$this->assertMatchesRegularExpression( '/<section[^>]+aria-labelledby="(hunch-heading-\d+)"><h6 id="\1" class="hunch-list__heading">Recommended<\/h6>/', $html );
	}

	public function test_personal_blocks_exclude_current_singular_post_from_fallback_and_component() {
		$current = $this->add_post( 30, array( 'post_title' => 'Current Post' ) );
		$this->add_post( 31, array( 'post_title' => 'Other Post' ) );
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'always' ) );
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v5' ) );

		$GLOBALS['hunch_catalog_test']['is_singular']  = true;
		$GLOBALS['hunch_catalog_test']['current_post'] = $current;

		$for_you = Hunch_Front::render_for_you_block( array( 'count' => 4 ) );
		$digest  = Hunch_Front::render_digest_block( array( 'count' => 4 ) );

		$this->assertSame( array( 30 ), $GLOBALS['hunch_catalog_test']['get_posts_args'][0]['post__not_in'] );
		$this->assertSame( array( 30 ), $GLOBALS['hunch_catalog_test']['get_posts_args'][1]['post__not_in'] );
		foreach ( array( $for_you, $digest ) as $html ) {
			$this->assertStringContainsString( 'exclude="https://example.com/?p=30"', $html );
			$this->assertStringContainsString( 'Other Post', $html );
			$this->assertStringNotContainsString( 'Current Post', $html );
		}

		// Non-singular views do not exclude a post.
		$GLOBALS['hunch_catalog_test']['is_singular'] = false;

		$archive = Hunch_Front::render_for_you_block( array( 'count' => 4 ) );
		$this->assertArrayNotHasKey( 'post__not_in', $GLOBALS['hunch_catalog_test']['get_posts_args'][2] );
		$this->assertStringNotContainsString( 'exclude="', $archive );
		$this->assertStringContainsString( 'Current Post', $archive );

		// Singular views of a non-indexed post type do not add exclude or post__not_in.
		$page = $this->add_post(
			32,
			array(
				'post_title' => 'About Page',
				'post_type'  => 'page',
			)
		);

		$GLOBALS['hunch_catalog_test']['is_singular']  = true;
		$GLOBALS['hunch_catalog_test']['current_post'] = $page;

		$on_page = Hunch_Front::render_for_you_block( array( 'count' => 4 ) );
		$this->assertArrayNotHasKey( 'post__not_in', $GLOBALS['hunch_catalog_test']['get_posts_args'][3] );
		$this->assertStringNotContainsString( 'exclude="', $on_page );
	}

	public function test_personal_blocks_json_encode_exclude_attribute_for_special_guids() {
		$comma_guid = 'https://example.com/posts/a,b/';
		$current    = $this->add_post(
			40,
			array(
				'post_title' => 'Comma GUID Post',
				'guid'       => $comma_guid,
			)
		);
		$this->add_post( 41, array( 'post_title' => 'Other Post' ) );
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'always' ) );
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v6' ) );

		$GLOBALS['hunch_catalog_test']['is_singular']  = true;
		$GLOBALS['hunch_catalog_test']['current_post'] = $current;

		$for_you = Hunch_Front::render_for_you_block( array( 'count' => 4 ) );
		$digest  = Hunch_Front::render_digest_block( array( 'count' => 4 ) );

		foreach ( array( $for_you, $digest ) as $html ) {
			$this->assertStringNotContainsString( 'Comma GUID Post', $html );
			$this->assertStringContainsString( 'Other Post', $html );
			$this->assertMatchesRegularExpression( '/exclude="([^"]+)"/', $html );
			preg_match( '/exclude="([^"]+)"/', $html, $matches );
			$decoded = json_decode( html_entity_decode( $matches[1], ENT_QUOTES, 'UTF-8' ), true );
			$this->assertSame( array( $comma_guid ), $decoded );
		}

		// Bracket-prefixed GUIDs are also JSON-encoded so they are never misparsed as JSON arrays.
		$bracket_guid = '[draft]/post';
		$bracket_post = $this->add_post(
			42,
			array(
				'post_title' => 'Bracket GUID Post',
				'guid'       => $bracket_guid,
			)
		);

		$GLOBALS['hunch_catalog_test']['current_post'] = $bracket_post;

		$bracket_html = Hunch_Front::render_for_you_block( array( 'count' => 4 ) );
		preg_match( '/exclude="([^"]+)"/', $bracket_html, $bracket_matches );
		$this->assertSame(
			array( $bracket_guid ),
			json_decode( html_entity_decode( $bracket_matches[1], ENT_QUOTES, 'UTF-8' ), true )
		);
	}

	public function test_render_for_you_block_respects_show_because_and_show_hide_toggles() {
		$this->add_post( 50, array( 'post_title' => 'Sample Post' ) );
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'always' ) );
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v7' ) );

		// Defaults: both "Because you read" and the hide button are rendered.
		$default = Hunch_Front::render_for_you_block( array() );
		$this->assertStringContainsString( 'hunch-list--personal hunch-list--because hunch-list--hide', $default );
		$this->assertStringContainsString( 'because="Because you read {title}"', $default );
		$this->assertStringContainsString( 'data-hunch-because', $default );
		$this->assertStringContainsString( 'data-hunch-hide', $default );
		$this->assertStringContainsString( 'data-hunch-announce', $default );

		// Both disabled: omits because attribute/span, hide button, announce region, and their modifier classes.
		$minimal = Hunch_Front::render_for_you_block(
			array(
				'showBecause' => false,
				'showHide'    => false,
			)
		);
		$this->assertStringContainsString( 'hunch-list--personal', $minimal );
		$this->assertStringNotContainsString( 'hunch-list--because', $minimal );
		$this->assertStringNotContainsString( 'hunch-list--hide', $minimal );
		$this->assertStringNotContainsString( 'because="', $minimal );
		$this->assertStringNotContainsString( 'data-hunch-because', $minimal );
		$this->assertStringNotContainsString( 'data-hunch-hide', $minimal );
		$this->assertStringNotContainsString( 'data-hunch-announce', $minimal );

		// Only showBecause enabled.
		$because_only = Hunch_Front::render_for_you_block(
			array(
				'showBecause' => true,
				'showHide'    => false,
			)
		);
		$this->assertStringContainsString( 'hunch-list--because', $because_only );
		$this->assertStringNotContainsString( 'hunch-list--hide', $because_only );
		$this->assertStringContainsString( 'because="Because you read {title}"', $because_only );
		$this->assertStringContainsString( 'data-hunch-because', $because_only );
		$this->assertStringNotContainsString( 'data-hunch-hide', $because_only );
		$this->assertStringNotContainsString( 'data-hunch-announce', $because_only );

		// Only showHide enabled.
		$hide_only = Hunch_Front::render_for_you_block(
			array(
				'showBecause' => false,
				'showHide'    => true,
			)
		);
		$this->assertStringNotContainsString( 'hunch-list--because', $hide_only );
		$this->assertStringContainsString( 'hunch-list--hide', $hide_only );
		$this->assertStringNotContainsString( 'because="', $hide_only );
		$this->assertStringNotContainsString( 'data-hunch-because', $hide_only );
		$this->assertStringContainsString( 'data-hunch-hide', $hide_only );
		$this->assertStringContainsString( 'data-hunch-announce', $hide_only );
	}

	public function test_render_controls_block_renders_markup_and_enqueues_assets() {
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'optin' ) );
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v3' ) );

		$html = Hunch_Front::render_controls_block();
		$this->assertStringContainsString( 'data-hunch-controls', $html );
		$this->assertStringContainsString( 'data-hunch-consent', $html );
		$this->assertStringContainsString( 'data-hunch-pause', $html );
		$this->assertStringContainsString( 'data-hunch-export', $html );
		$this->assertStringContainsString( 'data-hunch-forget', $html );
		$this->assertContains( 'hunch-controls', $GLOBALS['hunch_catalog_test']['scripts'] );
		$this->assertContains( 'hunch', $GLOBALS['hunch_catalog_test']['styles'] );

		// Off mode omits consent/pause/export but keeps forget.
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'off' ) );
		$off = Hunch_Front::render_controls_block();
		$this->assertStringNotContainsString( 'data-hunch-consent', $off );
		$this->assertStringNotContainsString( 'data-hunch-pause', $off );
		$this->assertStringContainsString( 'data-hunch-forget', $off );
	}

	public function test_page_element_emits_only_for_singular_indexed_posts_when_enabled() {
		$post = $this->add_post( 20 );
		$GLOBALS['hunch_catalog_test']['current_post'] = $post;
		update_option( Hunch_Catalog::STATE, array( 'version' => 'v4' ) );

		ob_start();
		Hunch_Front::page_element();
		$out = (string) ob_get_clean();
		$this->assertStringContainsString( '<hunch-page manifest="', $out );
		$this->assertStringContainsString( 'item="https://example.com/?p=20"', $out );

		// Off mode emits nothing.
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'off' ) );
		ob_start();
		Hunch_Front::page_element();
		$this->assertSame( '', (string) ob_get_clean() );

		// Non-singular emits nothing.
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'optin' ) );
		$GLOBALS['hunch_catalog_test']['is_singular'] = false;
		ob_start();
		Hunch_Front::page_element();
		$this->assertSame( '', (string) ob_get_clean() );
	}

	public function test_register_registers_assets_metadata_collection_and_blocks() {
		Hunch_Front::register();

		$scripts = $GLOBALS['hunch_catalog_test']['registered_scripts'];
		$this->assertArrayHasKey( 'hunch', $scripts );
		$this->assertArrayHasKey( 'hunch-controls', $scripts );
		$this->assertArrayHasKey( 'hunch-blocks', $scripts );
		$this->assertSame(
			array( 'react-jsx-runtime', 'wp-block-editor', 'wp-blocks', 'wp-components', 'wp-i18n', 'wp-server-side-render' ),
			$scripts['hunch-blocks']['deps']
		);
		$this->assertSame( 'hunch', $GLOBALS['hunch_catalog_test']['script_translations']['hunch-controls'] );
		$this->assertSame( 'hunch', $GLOBALS['hunch_catalog_test']['script_translations']['hunch-blocks'] );
		$this->assertArrayHasKey( 'hunch', $GLOBALS['hunch_catalog_test']['registered_styles'] );

		$blocks_dir = HUNCH_DIR . '/blocks';
		$this->assertSame(
			array( array( $blocks_dir, $blocks_dir . '/blocks-manifest.php' ) ),
			$GLOBALS['hunch_catalog_test']['block_collections']
		);
		$this->assertSame(
			array( 'collection', 'block:related', 'block:for-you', 'block:digest', 'block:privacy-controls' ),
			$GLOBALS['hunch_catalog_test']['block_events']
		);

		$expected = array(
			'related'          => 'render_related_block',
			'for-you'          => 'render_for_you_block',
			'digest'           => 'render_digest_block',
			'privacy-controls' => 'render_controls_block',
		);
		$this->assertCount( count( $expected ), $GLOBALS['hunch_catalog_test']['registered_blocks'] );
		foreach ( $GLOBALS['hunch_catalog_test']['registered_blocks'] as $entry ) {
			$slug = basename( $entry['path'] );
			$this->assertSame( $blocks_dir . '/' . $slug, $entry['path'] );
			$this->assertSame( array( 'Hunch_Front', $expected[ $slug ] ), $entry['args']['render_callback'] );

			$json_file = $entry['path'] . '/block.json';
			$this->assertFileExists( $json_file );
			$metadata = json_decode( (string) file_get_contents( $json_file ), true );
			$this->assertIsArray( $metadata );
			$this->assertSame( 3, $metadata['apiVersion'] );
			$this->assertSame( 'hunch/' . $slug, $metadata['name'] );
			$this->assertSame( 'hunch', $metadata['textdomain'] );
			$this->assertSame( 'hunch-blocks', $metadata['editorScript'] );
			$this->assertSame( 'hunch', $metadata['style'] );
		}
	}
}
