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
		$this->assertSame( '', Hunch_Updater::update_host( 'not-a-url' ) );
	}

	public function test_parse_response_accepts_valid_update_json() {
		$body = (string) json_encode(
			array(
				'id'           => self::UPDATE_URI,
				'slug'         => 'hunch',
				'version'      => '0.1.20261214.183502-abc1234',
				'url'          => 'https://github.com/swissspidy/hunch',
				'package'      => 'https://swissspidy.github.io/hunch/wordpress/hunch.zip',
				'tested'       => '7.1',
				'requires'     => '6.5',
				'requires_php' => '7.4',
				'autoupdate'   => true,
			)
		);

		$parsed = Hunch_Updater::parse_response( $body, self::UPDATE_URI );

		$this->assertSame(
			array(
				'id'           => self::UPDATE_URI,
				'slug'         => 'hunch',
				'version'      => '0.1.20261214.183502-abc1234',
				'package'      => 'https://swissspidy.github.io/hunch/wordpress/hunch.zip',
				'autoupdate'   => true,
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
						'package' => 'http://swissspidy.github.io/hunch/wordpress/hunch.zip',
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
						'package' => 'https://evil.example/hunch.zip',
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
						'package' => 'https://swissspidy.github.io/hunch/wordpress/hunch.zip',
					)
				),
				self::UPDATE_URI
			)
		);
	}

	public function test_parse_response_drops_non_https_url() {
		$parsed = Hunch_Updater::parse_response(
			(string) json_encode(
				array(
					'version'    => '0.2.0',
					'package'    => 'https://swissspidy.github.io/hunch/wordpress/hunch.zip',
					'url'        => 'javascript:alert(1)',
					'autoupdate' => false,
				)
			),
			self::UPDATE_URI
		);

		$this->assertIsArray( $parsed );
		$this->assertArrayNotHasKey( 'url', $parsed );
		$this->assertFalse( $parsed['autoupdate'] );
	}
}
