<?php
/**
 * Tests for Hunch_Settings::defaults(), get(), and sanitize().
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

/**
 * @runClassInSeparateProcess
 * @preserveGlobalState disabled
 */
final class SettingsTest extends TestCase {

	protected function setUp(): void {
		if ( ! defined( 'ABSPATH' ) ) {
			define( 'ABSPATH', dirname( __DIR__, 2 ) . '/' );
		}
		$tests_dir = dirname( __DIR__ );
		require_once $tests_dir . '/wp-catalog-stubs.php';
		require_once dirname( $tests_dir ) . '/includes/class-hunch-settings.php';

		$GLOBALS['hunch_catalog_test'] = array(
			'options'        => array(),
			'post_types'     => array(
				'post'       => true,
				'page'       => true,
				'book'       => true,
				'attachment' => true,
				'internal'   => false,
			),
			'get_posts_args' => array(),
			'categories'     => array(),
			'filters'        => array(),
			'caps'           => array(),
			'current_post'   => null,
			'styles'         => array(),
			'scripts'        => array(),
		);

		if ( ! function_exists( 'post_type_exists' ) ) {
			function post_type_exists( $post_type ) {
				return array_key_exists( $post_type, $GLOBALS['hunch_catalog_test']['post_types'] );
			}
		}
		if ( ! function_exists( 'is_post_type_viewable' ) ) {
			function is_post_type_viewable( $post_type ) {
				return ! empty( $GLOBALS['hunch_catalog_test']['post_types'][ $post_type ] );
			}
		}
	}

	public function test_get_merges_stored_option_with_defaults() {
		$defaults = Hunch_Settings::defaults();
		$this->assertSame( $defaults, Hunch_Settings::get() );
		$this->assertSame( 'optin', Hunch_Settings::get( 'consent' ) );

		update_option( Hunch_Settings::OPTION, array( 'consent' => 'always' ) );
		$this->assertSame( 'always', Hunch_Settings::get( 'consent' ) );
		$this->assertSame( 256, Hunch_Settings::get( 'dims' ) );

		// Non-array stored value safely falls back to defaults.
		update_option( Hunch_Settings::OPTION, 'corrupted' );
		$this->assertSame( $defaults, Hunch_Settings::get() );
	}

	public function test_sanitize_validates_choices_and_falls_back_to_defaults() {
		$valid = Hunch_Settings::sanitize(
			array(
				'sections'     => 'none',
				'priors'       => 'comments',
				'dims'         => '512',
				'quantization' => 'float32',
				'weights'      => 'q4',
				'consent'      => 'wp-consent-api',
			)
		);
		$this->assertSame( 'none', $valid['sections'] );
		$this->assertSame( 'comments', $valid['priors'] );
		$this->assertSame( 512, $valid['dims'] );
		$this->assertSame( 'float32', $valid['quantization'] );
		$this->assertSame( 'q4', $valid['weights'] );
		$this->assertSame( 'wp-consent-api', $valid['consent'] );

		$invalid = Hunch_Settings::sanitize(
			array(
				'sections'     => 'invalid',
				'priors'       => 'views',
				'dims'         => 999,
				'quantization' => 'fp16',
				'weights'      => 'q2',
				'consent'      => 'custom',
			)
		);
		$this->assertSame( 'category', $invalid['sections'] );
		$this->assertSame( 'recency', $invalid['priors'] );
		$this->assertSame( 256, $invalid['dims'] );
		$this->assertSame( 'int8', $invalid['quantization'] );
		$this->assertSame( 'q8', $invalid['weights'] );
		$this->assertSame( 'optin', $invalid['consent'] );
	}

	public function test_sanitize_rejects_consent_function_injection_attempts() {
		$this->assertSame(
			'cmp.allows',
			Hunch_Settings::sanitize( array( 'consent_function' => '  cmp.allows  ' ) )['consent_function']
		);
		$this->assertSame(
			'$cmp._check1',
			Hunch_Settings::sanitize( array( 'consent_function' => '$cmp._check1' ) )['consent_function']
		);

		$malicious = array(
			'alert(1)',
			'foo();bar',
			'window["eval"]',
			'a..b',
			'123abc',
			"foo\nalert(1)",
			'() => true',
			'',
		);
		foreach ( $malicious as $payload ) {
			$this->assertSame(
				'hunchConsent',
				Hunch_Settings::sanitize( array( 'consent_function' => $payload ) )['consent_function'],
				'Expected injection payload to be rejected: ' . $payload
			);
		}
	}

	public function test_sanitize_validates_consent_cookie() {
		$this->assertSame(
			'my_cookie.1=allow',
			Hunch_Settings::sanitize( array( 'consent_cookie' => '  my_cookie.1=allow  ' ) )['consent_cookie']
		);
		$this->assertSame(
			'flag=',
			Hunch_Settings::sanitize( array( 'consent_cookie' => 'flag=' ) )['consent_cookie']
		);

		foreach ( array( 'noequals', 'a=1; b=2', 'bad name=1', 'a=1 2', '' ) as $bad ) {
			$this->assertSame(
				'hunch_consent=yes',
				Hunch_Settings::sanitize( array( 'consent_cookie' => $bad ) )['consent_cookie'],
				'Expected invalid cookie to be rejected: ' . $bad
			);
		}
	}

	public function test_sanitize_filters_post_types_and_clamps_related_count() {
		$out = Hunch_Settings::sanitize(
			array(
				'post_types'    => array( 'post', 'book', 'attachment', 'internal', 'nonexistent' ),
				'related_count' => 99,
				'related_auto'  => '1',
				'related_same'  => '1',
			)
		);
		$this->assertSame( array( 'post', 'book' ), $out['post_types'] );
		$this->assertSame( 12, $out['related_count'] );
		$this->assertTrue( $out['related_auto'] );
		$this->assertTrue( $out['related_same'] );

		$fallback = Hunch_Settings::sanitize(
			array(
				'post_types'    => array( 'attachment', 'internal', 'missing' ),
				'related_count' => 0,
			)
		);
		$this->assertSame( array( 'post' ), $fallback['post_types'] );
		$this->assertSame( 1, $fallback['related_count'] );
		$this->assertFalse( $fallback['related_auto'] );
		$this->assertFalse( $fallback['related_same'] );
	}
}
