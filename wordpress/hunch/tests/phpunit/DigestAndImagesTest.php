<?php
/**
 * Unit tests for the `hunch/digest` block and the `showImage` attribute across
 * `hunch/related`, `hunch/for-you`, and `hunch/digest` blocks.
 *
 * Runs in a separate process so minimal WordPress stubs never leak into other tests.
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

/**
 * @runClassInSeparateProcess
 * @preserveGlobalState disabled
 */
final class DigestAndImagesTest extends TestCase {

	/** @var string */
	private $uploads_dir = '';

	protected function setUp(): void {
		$this->uploads_dir = sys_get_temp_dir() . '/hunch-digest-test-' . bin2hex( random_bytes( 6 ) );
		mkdir( $this->uploads_dir, 0755, true );
		$this->bootstrap_stubs();
	}

	protected function tearDown(): void {
		$this->remove_dir( $this->uploads_dir );
	}

	private function bootstrap_stubs() {
		if ( ! defined( 'ABSPATH' ) ) {
			define( 'ABSPATH', dirname( __DIR__, 2 ) . '/' );
		}
		if ( ! defined( 'MINUTE_IN_SECONDS' ) ) {
			define( 'MINUTE_IN_SECONDS', 60 );
		}
		if ( ! defined( 'HOUR_IN_SECONDS' ) ) {
			define( 'HOUR_IN_SECONDS', 3600 );
		}

		$tests_dir = dirname( __DIR__ );
		require_once $tests_dir . '/class-wp-block-stub.php';
		require_once $tests_dir . '/class-wp-error-stub.php';
		require_once $tests_dir . '/class-wp-post-stub.php';
		require_once $tests_dir . '/class-wp-query-stub.php';
		require_once $tests_dir . '/class-wpdb-stub.php';
		require_once $tests_dir . '/wp-catalog-stubs.php';

		$includes = dirname( $tests_dir ) . '/includes';
		require_once $includes . '/class-hunch-settings.php';
		require_once $includes . '/class-hunch-catalog.php';
		require_once $includes . '/class-hunch-front.php';

		$GLOBALS['hunch_catalog_test'] = array(
			'options'         => array(),
			'transients'      => array(),
			'posts'           => array(),
			'meta'            => array(),
			'queries'         => array(),
			'cron'            => array(),
			'cron_clears'     => 0,
			'runtime_flushes' => 0,
			'actions'         => array(),
			'filters'         => array(),
			'caps'            => array(),
			'screen'          => null,
			'current_post'    => null,
			'styles'          => array(),
			'scripts'         => array(),
			'thumbnails'      => array(),
			'bloginfo'        => array( 'name' => 'My Tech Blog' ),
			'uploads_dir'     => $this->uploads_dir,
		);
		$GLOBALS['wpdb']               = new Hunch_Test_WPDB(); // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited -- isolated test stub.
	}

	private function add_post( $id, array $props = array() ) {
		$post = new WP_Post(
			array_merge(
				array(
					'ID'           => $id,
					'post_type'    => 'post',
					'post_status'  => 'publish',
					'post_title'   => 'Post ' . $id,
					'post_content' => 'Body ' . $id,
					'guid'         => 'https://example.com/?p=' . $id,
				),
				$props
			)
		);
		$GLOBALS['hunch_catalog_test']['posts'][ $id ] = $post;
		return $post;
	}

	private function store_vector( WP_Post $post, $seed = 1.0 ) {
		$values    = array_fill( 0, 768, 0.0 );
		$values[0] = (float) $seed;
		$values[1] = 0.5;
		$bytes     = pack( 'g*', ...$values );
		$input     = Hunch_Catalog::input( $post );
		Hunch_Catalog::store( $post, $input['hash'], $bytes );
	}

	private function remove_dir( $dir ) {
		if ( ! is_dir( $dir ) ) {
			return;
		}
		foreach ( array_diff( scandir( $dir ), array( '.', '..' ) ) as $entry ) {
			$path = $dir . '/' . $entry;
			if ( is_dir( $path ) ) {
				$this->remove_dir( $path );
			} else {
				unlink( $path );
			}
		}
		rmdir( $dir );
	}

	public function test_digest_block_renders_hunch_digest_with_defaults_and_enqueues_assets() {
		$post1 = $this->add_post( 1, array( 'post_title' => 'First Post' ) );
		$post2 = $this->add_post( 2, array( 'post_title' => 'Second Post' ) );
		$this->store_vector( $post1, 1.0 );
		$this->store_vector( $post2, 2.0 );
		Hunch_Catalog::regenerate();

		$html = Hunch_Front::render_digest_block( array() );

		$this->assertStringContainsString( 'class="hunch-list hunch-digest"', $html );
		$this->assertMatchesRegularExpression( '/<section[^>]+aria-labelledby="(hunch-heading-\d+)"><h2 id="\1" class="hunch-list__heading">Since your last visit<\/h2>/', $html );
		$this->assertStringContainsString( '<hunch-digest manifest="https://example.com/wp-content/uploads/hunch/manifest.json?v=', $html );
		$this->assertStringContainsString( 'context="My Tech Blog"', $html );
		$this->assertStringContainsString( '<p class="hunch-digest__summary" data-hunch-summary></p>', $html );
		$this->assertStringContainsString( '<ol class="hunch-list__items" role="list">', $html );
		$this->assertStringContainsString( '</hunch-digest>', $html );
		$this->assertSame( 2, substr_count( $html, 'data-hunch-slot' ) );
		$this->assertContains( 'hunch', $GLOBALS['hunch_catalog_test']['scripts'] );
		$this->assertContains( 'hunch', $GLOBALS['hunch_catalog_test']['styles'] );
	}

	public function test_digest_block_respects_custom_heading_context_and_count_clamping() {
		for ( $i = 1; $i <= 6; $i++ ) {
			$post = $this->add_post( $i );
			$this->store_vector( $post, (float) $i );
		}
		Hunch_Catalog::regenerate();

		$html = Hunch_Front::render_digest_block(
			array(
				'heading'      => 'What you missed',
				'headingLevel' => 3,
				'context'      => 'A weekly newsletter on WordPress',
				'count'        => 2,
			)
		);

		$this->assertMatchesRegularExpression( '/<section[^>]+aria-labelledby="(hunch-heading-\d+)"><h3 id="\1" class="hunch-list__heading">What you missed<\/h3>/', $html );
		$this->assertStringContainsString( 'context="A weekly newsletter on WordPress"', $html );
		$this->assertSame( 2, substr_count( $html, 'data-hunch-slot' ) );

		$clamped_low = Hunch_Front::render_digest_block( array( 'count' => -5 ) );
		$this->assertSame( 1, substr_count( $clamped_low, 'data-hunch-slot' ) );
	}

	public function test_digest_block_renders_fallback_without_component_when_catalog_empty() {
		$this->add_post( 1 );
		$this->add_post( 2 );

		$html = Hunch_Front::render_digest_block( array() );

		$this->assertStringContainsString( '<ol class="hunch-list__items" role="list">', $html );
		$this->assertSame( 2, substr_count( $html, 'data-hunch-slot' ) );
		$this->assertStringNotContainsString( '<hunch-digest', $html );
		$this->assertStringNotContainsString( 'data-hunch-summary', $html );
		$this->assertNotContains( 'hunch', $GLOBALS['hunch_catalog_test']['scripts'] );
		$this->assertContains( 'hunch', $GLOBALS['hunch_catalog_test']['styles'] );
	}

	public function test_digest_block_returns_empty_string_when_no_published_posts_exist() {
		$this->assertSame( '', Hunch_Front::render_digest_block( array() ) );
	}

	public function test_show_image_renders_thumbnail_and_sourceless_fallback_on_digest_block() {
		$post1 = $this->add_post( 1 );
		$post2 = $this->add_post( 2 );
		$this->store_vector( $post1, 1.0 );
		$this->store_vector( $post2, 2.0 );
		Hunch_Catalog::regenerate();

		$GLOBALS['hunch_catalog_test']['thumbnails'][1] = 'https://example.com/wp-content/uploads/thumb-1.jpg';

		$html = Hunch_Front::render_digest_block( array( 'showImage' => true ) );

		$this->assertStringContainsString( 'hunch-list--images', $html );
		$this->assertStringContainsString(
			'<img class="hunch-slot__image" data-hunch-image src="https://example.com/wp-content/uploads/thumb-1.jpg" alt="" loading="lazy" decoding="async">',
			$html
		);
		$this->assertStringContainsString(
			'<img class="hunch-slot__image" data-hunch-image alt="" loading="lazy" decoding="async">',
			$html
		);
		$this->assertStringNotContainsString( 'hidden', $html );
	}

	public function test_show_image_works_on_related_and_for_you_blocks() {
		$current = $this->add_post( 1 );
		$post2   = $this->add_post( 2 );
		$post3   = $this->add_post( 3 );
		$this->store_vector( $current, 1.0 );
		$this->store_vector( $post2, 2.0 );
		$this->store_vector( $post3, 3.0 );
		Hunch_Catalog::regenerate();

		$GLOBALS['hunch_catalog_test']['thumbnails'][2] = 'https://example.com/wp-content/uploads/thumb-2.jpg';

		$block   = new WP_Block( array( 'postId' => 1 ) );
		$related = Hunch_Front::render_related_block( array( 'showImage' => true ), '', $block );
		$for_you = Hunch_Front::render_for_you_block( array( 'showImage' => true ) );

		foreach ( array( $related, $for_you ) as $html ) {
			$this->assertStringContainsString( 'hunch-list--images', $html );
			$this->assertStringContainsString(
				'<img class="hunch-slot__image" data-hunch-image src="https://example.com/wp-content/uploads/thumb-2.jpg" alt="" loading="lazy" decoding="async">',
				$html
			);
			$this->assertStringContainsString(
				'<img class="hunch-slot__image" data-hunch-image alt="" loading="lazy" decoding="async">',
				$html
			);
		}
	}

	public function test_show_image_false_omits_img_on_all_list_blocks() {
		$current = $this->add_post( 1 );
		$post2   = $this->add_post( 2 );
		$this->store_vector( $current, 1.0 );
		$this->store_vector( $post2, 2.0 );
		Hunch_Catalog::regenerate();

		$GLOBALS['hunch_catalog_test']['thumbnails'][2] = 'https://example.com/wp-content/uploads/thumb-2.jpg';

		$block   = new WP_Block( array( 'postId' => 1 ) );
		$related = Hunch_Front::render_related_block( array( 'showImage' => false ), '', $block );
		$for_you = Hunch_Front::render_for_you_block( array( 'showImage' => false ) );
		$digest  = Hunch_Front::render_digest_block( array( 'showImage' => false ) );

		foreach ( array( $related, $for_you, $digest ) as $html ) {
			$this->assertStringNotContainsString( '<img', $html );
			$this->assertStringNotContainsString( 'hunch-list--images', $html );
		}
	}

	public function test_show_image_omits_src_for_disallowed_thumbnail_url_scheme() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );
		Hunch_Catalog::regenerate();

		$GLOBALS['hunch_catalog_test']['thumbnails'][1] = 'javascript:alert(1)';

		$html = Hunch_Front::render_digest_block( array( 'showImage' => true ) );

		$this->assertStringContainsString(
			'<img class="hunch-slot__image" data-hunch-image alt="" loading="lazy" decoding="async">',
			$html
		);
		$this->assertStringNotContainsString( 'src="', $html );
		$this->assertStringNotContainsString( 'javascript:', $html );
	}

	public function test_digest_block_omits_component_when_consent_is_off() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );
		Hunch_Catalog::regenerate();
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'off' ) );

		$html = Hunch_Front::render_digest_block( array() );

		$this->assertStringContainsString( '<ol class="hunch-list__items" role="list">', $html );
		$this->assertStringNotContainsString( '<hunch-digest', $html );
		$this->assertStringNotContainsString( 'data-hunch-summary', $html );
		$this->assertNotContains( 'hunch', $GLOBALS['hunch_catalog_test']['scripts'] );
	}

	public function test_digest_block_escapes_heading_and_context_attributes() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );
		Hunch_Catalog::regenerate();

		$html = Hunch_Front::render_digest_block(
			array(
				'heading' => '<script>alert(1)</script> & "News"',
				'context' => 'Tech "AI" & <Blog>',
			)
		);

		$this->assertMatchesRegularExpression(
			'/<section[^>]+aria-labelledby="(hunch-heading-\d+)"><h2 id="\1" class="hunch-list__heading">&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;News&quot;<\/h2>/',
			$html
		);
		$this->assertStringContainsString(
			'context="Tech &quot;AI&quot; &amp; &lt;Blog&gt;"',
			$html
		);
		$this->assertStringNotContainsString( '<script>', $html );
	}

	public function test_digest_block_clamps_count_upper_bound_to_twelve() {
		for ( $i = 1; $i <= 15; $i++ ) {
			$post = $this->add_post( $i );
			$this->store_vector( $post, (float) $i );
		}
		Hunch_Catalog::regenerate();

		$html = Hunch_Front::render_digest_block( array( 'count' => 50 ) );

		$this->assertSame( 12, substr_count( $html, 'data-hunch-slot' ) );
	}
}
