<?php
/**
 * Unit tests for Hunch_Health (WordPress Site Health status test and debug information).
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
final class HealthTest extends TestCase {

	/** @var string */
	private $uploads_dir = '';

	protected function setUp(): void {
		$this->uploads_dir = sys_get_temp_dir() . '/hunch-health-test-' . bin2hex( random_bytes( 6 ) );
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
		if ( ! defined( 'HUNCH_VERSION' ) ) {
			define( 'HUNCH_VERSION', '0.1.0' );
		}
		if ( ! defined( 'HUNCH_FILE' ) ) {
			define( 'HUNCH_FILE', dirname( __DIR__, 2 ) . '/hunch.php' );
		}
		if ( ! defined( 'MINUTE_IN_SECONDS' ) ) {
			define( 'MINUTE_IN_SECONDS', 60 );
		}
		if ( ! defined( 'HOUR_IN_SECONDS' ) ) {
			define( 'HOUR_IN_SECONDS', 3600 );
		}

		$tests_dir = dirname( __DIR__ );
		require_once $tests_dir . '/class-wp-error-stub.php';
		require_once $tests_dir . '/class-wp-post-stub.php';
		require_once $tests_dir . '/class-wp-query-stub.php';
		require_once $tests_dir . '/class-wpdb-stub.php';
		require_once $tests_dir . '/wp-catalog-stubs.php';

		$includes = dirname( $tests_dir ) . '/includes';
		require_once $includes . '/class-hunch-settings.php';
		require_once $includes . '/class-hunch-consent.php';
		require_once $includes . '/class-hunch-catalog.php';
		require_once $includes . '/class-hunch-admin.php';
		require_once $includes . '/class-hunch-health.php';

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
			'bloginfo'        => array(),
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
			if ( is_file( $dir ) ) {
				unlink( $dir );
			}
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

	public function test_init_registers_site_health_filters() {
		Hunch_Health::init();

		$this->assertArrayHasKey( 'site_status_tests', $GLOBALS['hunch_catalog_test']['filters'] );
		$this->assertArrayHasKey( 'debug_information', $GLOBALS['hunch_catalog_test']['filters'] );
	}

	public function test_register_tests_adds_hunch_index_direct_test() {
		$tests = Hunch_Health::register_tests( array( 'direct' => array() ) );

		$this->assertArrayHasKey( 'hunch_index', $tests['direct'] );
		$this->assertSame( array( 'Hunch_Health', 'test_index' ), $tests['direct']['hunch_index']['test'] );
		$this->assertNotEmpty( $tests['direct']['hunch_index']['label'] );
	}

	public function test_index_returns_good_when_all_posts_indexed() {
		$post1 = $this->add_post( 1 );
		$post2 = $this->add_post( 2 );
		$this->store_vector( $post1, 1.0 );
		$this->store_vector( $post2, 2.0 );
		Hunch_Catalog::regenerate();

		$result = Hunch_Health::test_index();

		$this->assertSame( 'good', $result['status'] );
		$this->assertSame( 'hunch_index', $result['test'] );
		$this->assertSame( 'blue', $result['badge']['color'] );
		$this->assertStringContainsString( '2 of 2', $result['description'] );
		$this->assertSame( '', $result['actions'] );
	}

	public function test_index_returns_good_when_no_posts_exist() {
		$result = Hunch_Health::test_index();

		$this->assertSame( 'good', $result['status'] );
		$this->assertSame( 'hunch_index', $result['test'] );
		$this->assertStringContainsString( 'No published posts', $result['description'] );
	}

	public function test_index_returns_recommended_when_pending_posts_exist() {
		$this->add_post( 1 );

		$result = Hunch_Health::test_index();

		$this->assertSame( 'recommended', $result['status'] );
		$this->assertSame( 'orange', $result['badge']['color'] );
		$this->assertStringContainsString( '1 published post does not have a vector yet', $result['description'] );
		$this->assertStringContainsString( 'options-general.php?page=hunch', $result['actions'] );
	}

	public function test_index_returns_recommended_when_stale_posts_exist() {
		$post = $this->add_post( 1 );
		$this->store_vector( $post, 1.0 );
		update_post_meta( 1, Hunch_Catalog::META_STALE, '1' );

		$result = Hunch_Health::test_index();

		$this->assertSame( 'recommended', $result['status'] );
		$this->assertSame( 'orange', $result['badge']['color'] );
		$this->assertStringContainsString( '1 published post changed since it was last embedded', $result['description'] );
		$this->assertStringContainsString( 'Build index', $result['actions'] );
	}

	public function test_index_returns_recommended_when_both_pending_and_stale_exist() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );
		update_post_meta( 1, Hunch_Catalog::META_STALE, '1' );
		$this->add_post( 2 );

		$result = Hunch_Health::test_index();

		$this->assertSame( 'recommended', $result['status'] );
		$this->assertStringContainsString( '1 published post does not have a vector yet. 1 published post changed since it was last embedded.', $result['description'] );
	}

	public function test_index_returns_recommended_when_wp_consent_api_selected_without_plugin() {
		update_option( Hunch_Settings::OPTION, array( 'consent' => 'wp-consent-api' ) );

		$result = Hunch_Health::test_index();

		$this->assertSame( 'recommended', $result['status'] );
		$this->assertSame( 'orange', $result['badge']['color'] );
		$this->assertStringContainsString( 'WP Consent API', $result['description'] );
		$this->assertStringContainsString( 'options-general.php?page=hunch', $result['actions'] );
	}

	public function test_index_returns_critical_when_last_build_recorded_error() {
		update_option(
			Hunch_Catalog::STATE,
			array(
				'error' => 'Cannot write <manifest.json>: disk full',
			)
		);

		$result = Hunch_Health::test_index();

		$this->assertSame( 'critical', $result['status'] );
		$this->assertSame( 'red', $result['badge']['color'] );
		$this->assertStringContainsString( 'Cannot write &lt;manifest.json&gt;: disk full', $result['description'] );
		$this->assertStringContainsString( 'options-general.php?page=hunch', $result['actions'] );
	}

	public function test_index_returns_critical_when_catalog_dir_is_not_writable() {
		// Create a regular file at uploads/hunch so it cannot be a writable directory (even as root).
		file_put_contents( $this->uploads_dir . '/hunch', 'blocked' );

		$result = Hunch_Health::test_index();

		$this->assertSame( 'critical', $result['status'] );
		$this->assertSame( 'red', $result['badge']['color'] );
		$this->assertStringContainsString( $this->uploads_dir . '/hunch', $result['description'] );

		// A missing uploads directory beneath a writable ancestor is fine (wp_mkdir_p creates it).
		$GLOBALS['hunch_catalog_test']['uploads_dir'] = $this->uploads_dir . '/does-not-exist/nested';
		$missing_parent_result                        = Hunch_Health::test_index();
		$this->assertSame( 'good', $missing_parent_result['status'] );

		// A missing uploads directory whose nearest existing ancestor is a regular file is critical.
		$GLOBALS['hunch_catalog_test']['uploads_dir'] = $this->uploads_dir . '/hunch/nested';
		$blocked_ancestor_result                      = Hunch_Health::test_index();
		$this->assertSame( 'critical', $blocked_ancestor_result['status'] );
	}

	public function test_debug_information_exposes_plugin_model_counts_and_build_metadata() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );
		Hunch_Catalog::regenerate();
		$this->add_post( 2 );

		$info = Hunch_Health::debug_information( array() );

		$this->assertArrayHasKey( 'hunch', $info );
		$fields = $info['hunch']['fields'];

		$this->assertSame( '0.1.0', $fields['version']['value'] );
		$this->assertStringContainsString( 'embeddinggemma', $fields['model']['value'] );
		$this->assertSame( 256, $fields['dims']['value'] );
		$this->assertSame( 'int8', $fields['quantization']['value'] );
		$this->assertSame( 'post', $fields['post_types']['value'] );
		$this->assertSame( 'optin', $fields['consent']['value'] );
		$this->assertSame( 1, $fields['indexed']['value'] );
		$this->assertSame( 1, $fields['pending']['value'] );
		$this->assertSame( 0, $fields['stale']['value'] );
		$this->assertNotSame( 'Never', $fields['last_build']['value'] );
		$this->assertSame( 'None', $fields['last_error']['value'] );
	}

	public function test_debug_information_handles_unbuilt_state_and_errors() {
		update_option(
			Hunch_Catalog::STATE,
			array(
				'error' => 'Write failed',
			)
		);

		$info   = Hunch_Health::debug_information( array() );
		$fields = $info['hunch']['fields'];

		$this->assertSame( 'Never', $fields['last_build']['value'] );
		$this->assertSame( 'never', $fields['last_build']['debug'] );
		$this->assertSame( 'Write failed', $fields['last_error']['value'] );
		$this->assertSame( 'Write failed', $fields['last_error']['debug'] );
	}

	public function test_index_returns_recommended_when_vectors_exist_but_manifest_not_built() {
		$post1 = $this->add_post( 1 );
		$post2 = $this->add_post( 2 );
		$this->store_vector( $post1, 1.0 );
		$this->store_vector( $post2, 2.0 );

		$result = Hunch_Health::test_index();

		$this->assertSame( 'recommended', $result['status'] );
		$this->assertSame( 'orange', $result['badge']['color'] );
		$this->assertStringContainsString( 'manifest has not been generated yet', $result['description'] );
		$this->assertStringContainsString( 'options-general.php?page=hunch', $result['actions'] );
	}

	public function test_index_returns_recommended_when_regeneration_is_pending() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );
		Hunch_Catalog::regenerate();
		$this->assertSame( 'good', Hunch_Health::test_index()['status'] );

		// Storing a second post's vector without regenerating leaves the catalog behind.
		$post2 = $this->add_post( 2 );
		$this->store_vector( $post2, 2.0 );
		$pending = Hunch_Health::test_index();
		$this->assertSame( 'recommended', $pending['status'] );
		$this->assertSame( 'orange', $pending['badge']['color'] );
		$this->assertStringContainsString( 'needs to be rebuilt', $pending['label'] );
		$this->assertStringContainsString( 'options-general.php?page=hunch', $pending['actions'] );

		// Regenerating returns the check to good.
		Hunch_Catalog::regenerate();
		$this->assertSame( 'good', Hunch_Health::test_index()['status'] );

		// A dirty marker alone (e.g. a post changed or was unpublished) also reports recommended.
		Hunch_Catalog::schedule();
		$this->assertSame( 'recommended', Hunch_Health::test_index()['status'] );
	}

	public function test_health_handles_corrupt_non_scalar_hunch_state_fields() {
		$post1 = $this->add_post( 1 );
		$this->store_vector( $post1, 1.0 );

		$corrupt_states = array(
			array(
				'error'       => array( 'nested', 'error' ),
				'generatedAt' => array( '2026-01-01' ),
				'version'     => array( 'v1' ),
			),
			array(
				'error'       => new stdClass(),
				'generatedAt' => new stdClass(),
				'version'     => new stdClass(),
			),
		);

		foreach ( $corrupt_states as $state ) {
			update_option( Hunch_Catalog::STATE, $state );

			$result = Hunch_Health::test_index();
			$this->assertSame( 'recommended', $result['status'] );
			$this->assertStringContainsString( 'manifest has not been generated yet', $result['description'] );

			$info   = Hunch_Health::debug_information( array() );
			$fields = $info['hunch']['fields'];
			$this->assertSame( 'Never', $fields['last_build']['value'] );
			$this->assertSame( 'never', $fields['last_build']['debug'] );
			$this->assertSame( 'None', $fields['last_error']['value'] );
			$this->assertSame( 'none', $fields['last_error']['debug'] );
		}
	}
}
