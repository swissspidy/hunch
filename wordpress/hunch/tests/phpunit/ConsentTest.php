<?php
/**
 * Tests for Hunch_Consent::available(), describe_storage(), and status().
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

/**
 * @runTestsInSeparateProcesses
 * @preserveGlobalState disabled
 */
final class ConsentTest extends TestCase {

	private function bootstrap_base() {
		if ( ! defined( 'ABSPATH' ) ) {
			define( 'ABSPATH', dirname( __DIR__, 2 ) . '/' );
		}
		$tests_dir = dirname( __DIR__ );
		require_once $tests_dir . '/wp-catalog-stubs.php';
		require_once dirname( $tests_dir ) . '/includes/class-hunch-settings.php';
		require_once dirname( $tests_dir ) . '/includes/class-hunch-consent.php';

		$GLOBALS['hunch_catalog_test'] = array(
			'options'      => array(),
			'cookies'      => array(),
			'consent_type' => '',
		);
	}

	private function define_wp_consent_api() {
		if ( ! function_exists( 'wp_has_consent' ) ) {
			function wp_has_consent( $category ) {
				unset( $category );
				return false;
			}
		}
		if ( ! function_exists( 'wp_add_cookie_info' ) ) {
			function wp_add_cookie_info( ...$args ) {
				$GLOBALS['hunch_catalog_test']['cookies'][] = $args;
			}
		}
		if ( ! function_exists( 'wp_get_consent_type' ) ) {
			function wp_get_consent_type() {
				return $GLOBALS['hunch_catalog_test']['consent_type'];
			}
		}
	}

	public function test_unavailable_without_wp_consent_api_functions() {
		$this->bootstrap_base();

		$this->assertFalse( Hunch_Consent::available() );
		Hunch_Consent::describe_storage();
		$this->assertSame( array(), $GLOBALS['hunch_catalog_test']['cookies'] );

		$status = Hunch_Consent::status( 'wp-consent-api' );
		$this->assertIsArray( $status );
		$this->assertSame( 'error', $status['type'] );

		$this->assertNull( Hunch_Consent::status( 'optin' ) );
		$this->assertNull( Hunch_Consent::status( 'off' ) );
	}

	public function test_describe_storage_and_status_with_wp_consent_api() {
		$this->bootstrap_base();
		$this->define_wp_consent_api();

		$this->assertTrue( Hunch_Consent::available() );

		// Off mode registers no storage descriptions.
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'off' ) );
		Hunch_Consent::describe_storage();
		$this->assertSame( array(), $GLOBALS['hunch_catalog_test']['cookies'] );

		// Optin mode describes both `hunch` (preferences) and `hunch-consent` (functional).
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'optin' ) );
		Hunch_Consent::describe_storage();
		$this->assertCount( 2, $GLOBALS['hunch_catalog_test']['cookies'] );
		$this->assertSame( 'hunch', $GLOBALS['hunch_catalog_test']['cookies'][0][0] );
		$this->assertSame( 'preferences', $GLOBALS['hunch_catalog_test']['cookies'][0][2] );
		$this->assertSame( 'hunch-consent', $GLOBALS['hunch_catalog_test']['cookies'][1][0] );
		$this->assertSame( 'functional', $GLOBALS['hunch_catalog_test']['cookies'][1][2] );

		// wp-consent-api mode describes only `hunch`.
		$GLOBALS['hunch_catalog_test']['cookies'] = array();
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'wp-consent-api' ) );
		Hunch_Consent::describe_storage();
		$this->assertCount( 1, $GLOBALS['hunch_catalog_test']['cookies'] );
		$this->assertSame( 'hunch', $GLOBALS['hunch_catalog_test']['cookies'][0][0] );

		// Status with no consent type returns warning.
		$GLOBALS['hunch_catalog_test']['consent_type'] = '';
		$warning                                       = Hunch_Consent::status( 'wp-consent-api' );
		$this->assertIsArray( $warning );
		$this->assertSame( 'warning', $warning['type'] );

		// Status with consent type returns null.
		$GLOBALS['hunch_catalog_test']['consent_type'] = 'optin';
		$this->assertNull( Hunch_Consent::status( 'wp-consent-api' ) );

		// Non-API modes suggest switching when API is active, except off and always.
		$info = Hunch_Consent::status( 'optin' );
		$this->assertIsArray( $info );
		$this->assertSame( 'info', $info['type'] );
		$this->assertSame( 'info', Hunch_Consent::status( 'cookie' )['type'] );
		$this->assertSame( 'info', Hunch_Consent::status( 'function' )['type'] );
		$this->assertNull( Hunch_Consent::status( 'off' ) );
		$this->assertNull( Hunch_Consent::status( 'always' ) );
	}
}
