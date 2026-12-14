<?php
/**
 * Tests for Hunch_Updater's Update URI parsing and validation.
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

final class UpdaterTest extends TestCase {

	const UPDATE_URI = 'https://swissspidy.github.io/hunch/wordpress/update.json';

	public function test_update_host_parses_hostname() {
		$this->assertSame( 'swissspidy.github.io', Hunch_Updater::update_host( self::UPDATE_URI ) );
		$this->assertSame( 'example.com', Hunch_Updater::update_host( 'https://EXAMPLE.COM/update.json' ) );
		$this->assertSame( '', Hunch_Updater::update_host( '' ) );
		$this->assertSame( '', Hunch_Updater::update_host( 'false' ) );
		$this->assertSame( '', Hunch_Updater::update_host( 'not-a-url' ) );
	}

	public function test_check_package_version_enforces_exact_match_and_upgrade() {
		$this->assertTrue(
			Hunch_Updater::check_package_version(
				'0.1.20261214.195710-27687d9',
				'0.1.20261214.195710-27687d9',
				'0.1.0'
			)
		);
		$this->assertTrue(
			Hunch_Updater::check_package_version(
				'0.1.20261214.200500-bbbbbbb',
				'0.1.20261214.200500-bbbbbbb',
				'0.1.20261214.195710-27687d9'
			)
		);
		// Downloaded archive does not match the offered version.
		$this->assertIsString(
			Hunch_Updater::check_package_version(
				'0.1.20261214.200500-bbbbbbb',
				'0.1.20261214.195710-27687d9',
				'0.1.0'
			)
		);
		// Missing version header in archive.
		$this->assertIsString(
			Hunch_Updater::check_package_version(
				'',
				'0.1.20261214.195710-27687d9',
				'0.1.0'
			)
		);
		// Downgrade or same-version reinstall blocked.
		$this->assertIsString(
			Hunch_Updater::check_package_version(
				'0.1.20261214.180000-aaaaaaa',
				'0.1.20261214.180000-aaaaaaa',
				'0.1.20261214.195710-27687d9'
			)
		);
		$this->assertIsString(
			Hunch_Updater::check_package_version(
				'0.1.20261214.195710-27687d9',
				'0.1.20261214.195710-27687d9',
				'0.1.20261214.195710-27687d9'
			)
		);
	}

	public function test_parse_response_accepts_valid_update_json() {
		$body = (string) json_encode(
			array(
				'id'           => self::UPDATE_URI,
				'slug'         => 'hunch',
				'version'      => '0.1.20261214.183502-abc1234',
				'url'          => 'https://github.com/swissspidy/hunch',
				'package'      => 'https://swissspidy.github.io/hunch/wordpress/hunch-0.1.20261214.183502-abc1234.zip',
				'tested'       => '7.1',
				'requires'     => '6.5',
				'requires_php' => '7.4',
			)
		);

		$parsed = Hunch_Updater::parse_response( $body, self::UPDATE_URI );

		$this->assertSame(
			array(
				'id'           => self::UPDATE_URI,
				'slug'         => 'hunch',
				'version'      => '0.1.20261214.183502-abc1234',
				'package'      => 'https://swissspidy.github.io/hunch/wordpress/hunch-0.1.20261214.183502-abc1234.zip',
				'url'          => 'https://github.com/swissspidy/hunch',
				'tested'       => '7.1',
				'requires'     => '6.5',
				'requires_php' => '7.4',
			),
			$parsed
		);
	}

	public function test_parse_response_rejects_invalid_or_untrusted_payloads() {
		$this->assertNull( Hunch_Updater::parse_response( '', self::UPDATE_URI ) );
		$this->assertNull( Hunch_Updater::parse_response( 'not json', self::UPDATE_URI ) );
		$this->assertNull( Hunch_Updater::parse_response( 'null', self::UPDATE_URI ) );
		// Missing required fields.
		$this->assertNull(
			Hunch_Updater::parse_response(
				(string) json_encode( array( 'version' => '0.2.0' ) ),
				self::UPDATE_URI
			)
		);
		// Non-HTTPS package URL.
		$this->assertNull(
			Hunch_Updater::parse_response(
				(string) json_encode(
					array(
						'version' => '0.2.0',
						'package' => 'http://swissspidy.github.io/hunch/wordpress/hunch-0.2.0.zip',
					)
				),
				self::UPDATE_URI
			)
		);
		// Package URL on a different host than the Update URI.
		$this->assertNull(
			Hunch_Updater::parse_response(
				(string) json_encode(
					array(
						'version' => '0.2.0',
						'package' => 'https://evil.example/hunch-0.2.0.zip',
					)
				),
				self::UPDATE_URI
			)
		);
		// Wrong plugin slug.
		$this->assertNull(
			Hunch_Updater::parse_response(
				(string) json_encode(
					array(
						'slug'    => 'other-plugin',
						'version' => '0.2.0',
						'package' => 'https://swissspidy.github.io/hunch/wordpress/hunch-0.2.0.zip',
					)
				),
				self::UPDATE_URI
			)
		);
		// Versioned package filename disagrees with declared version.
		$this->assertNull(
			Hunch_Updater::parse_response(
				(string) json_encode(
					array(
						'version' => '0.2.0',
						'package' => 'https://swissspidy.github.io/hunch/wordpress/hunch-0.1.9.zip',
					)
				),
				self::UPDATE_URI
			)
		);
	}

	public function test_parse_response_drops_non_https_url_and_does_not_force_autoupdate() {
		$parsed = Hunch_Updater::parse_response(
			(string) json_encode(
				array(
					'version'    => '0.2.0',
					'package'    => 'https://swissspidy.github.io/hunch/wordpress/hunch-0.2.0.zip',
					'url'        => 'javascript:alert(1)',
					'autoupdate' => true,
				)
			),
			self::UPDATE_URI
		);

		$this->assertIsArray( $parsed );
		$this->assertArrayNotHasKey( 'url', $parsed );
		$this->assertArrayNotHasKey( 'autoupdate', $parsed );
	}

	public function test_resolve_local_source_maps_ftp_paths_to_wp_content_dir() {
		// FTP-relative wp_content_dir mapped to native server path.
		$this->assertSame(
			'/var/www/site/public_html/wp-content/upgrade/hunch-abc/hunch/',
			Hunch_Updater::resolve_local_source(
				'/public_html/wp-content/upgrade/hunch-abc/hunch/',
				'/public_html/wp-content/',
				'/var/www/site/public_html/wp-content'
			)
		);
		// FTP chrooted directly to wp-content ('/').
		$this->assertSame(
			'/var/www/site/wp-content/upgrade/hunch-abc/hunch/',
			Hunch_Updater::resolve_local_source(
				'/upgrade/hunch-abc/hunch/',
				'/',
				'/var/www/site/wp-content'
			)
		);
		// Direct filesystem: unchanged.
		$this->assertSame(
			'/var/www/site/wp-content/upgrade/hunch-abc/hunch/',
			Hunch_Updater::resolve_local_source(
				'/var/www/site/wp-content/upgrade/hunch-abc/hunch/',
				'/var/www/site/wp-content/',
				'/var/www/site/wp-content'
			)
		);
		// Unmatched prefix or missing dirs: returned unchanged.
		$this->assertSame(
			'/tmp/other/hunch/',
			Hunch_Updater::resolve_local_source( '/tmp/other/hunch/', '/public_html/wp-content/', '/var/www/wp-content' )
		);
		$this->assertSame(
			'/public_html/wp-content/upgrade/hunch/',
			Hunch_Updater::resolve_local_source( '/public_html/wp-content/upgrade/hunch/', '', '' )
		);
	}

	public function test_version_from_package_url_and_resolve_expected_version() {
		$ver_a = '0.1.20261214.195710-27687d9';
		$ver_b = '0.1.20261214.200500-bbbbbbb';
		$url_a = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $ver_a . '.zip';
		$url_b = 'https://swissspidy.github.io/hunch/wordpress/hunch-' . $ver_b . '.zip';
		$plain = 'https://swissspidy.github.io/hunch/wordpress/hunch.zip';

		$this->assertSame( $ver_a, Hunch_Updater::version_from_package_url( $url_a ) );
		$this->assertSame( $ver_a, Hunch_Updater::version_from_package_url( $url_a . '?cache=1' ) );
		$this->assertSame( '', Hunch_Updater::version_from_package_url( $plain ) );
		$this->assertSame( '', Hunch_Updater::version_from_package_url( '' ) );

		// Matching offer and versioned package URL.
		$offer_a = (object) array(
			'package'     => $url_a,
			'new_version' => $ver_a,
		);
		$this->assertSame( $ver_a, Hunch_Updater::resolve_expected_version( $url_a, $offer_a ) );

		// Transient replaced with a different offer: still bound to url_a's embedded version.
		$offer_b = (object) array(
			'package'     => $url_b,
			'new_version' => $ver_b,
		);
		$this->assertSame( $ver_a, Hunch_Updater::resolve_expected_version( $url_a, $offer_b ) );

		// Transient absent: still bound to url_a's embedded version.
		$this->assertSame( $ver_a, Hunch_Updater::resolve_expected_version( $url_a, null ) );

		// Conflicting offer (same package URL, wrong new_version): fail closed.
		$conflicting = (object) array(
			'package'     => $url_a,
			'new_version' => $ver_b,
		);
		$this->assertSame( '', Hunch_Updater::resolve_expected_version( $url_a, $conflicting ) );

		// Unversioned URL with matching offer succeeds; with absent or different offer fails closed.
		$plain_offer = (object) array(
			'package'     => $plain,
			'new_version' => $ver_a,
		);
		$this->assertSame( $ver_a, Hunch_Updater::resolve_expected_version( $plain, $plain_offer ) );
		$this->assertSame( '', Hunch_Updater::resolve_expected_version( $plain, null ) );
		$this->assertSame( '', Hunch_Updater::resolve_expected_version( $plain, $offer_b ) );
	}
}
