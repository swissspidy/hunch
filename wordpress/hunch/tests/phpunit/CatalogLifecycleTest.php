<?php
/**
 * Lifecycle tests for Hunch_Catalog stale tracking and hooks, Hunch_Admin::pending_notice(),
 * Hunch_Front::append_related(), Hunch_Rest model metadata, and Hunch_CLI.
 *
 * Runs in a separate process so minimal WordPress and WP-CLI stubs never leak into other tests.
 *
 * @package Hunch
 */

use PHPUnit\Framework\TestCase;

/**
 * @runClassInSeparateProcess
 * @preserveGlobalState disabled
 */
final class CatalogLifecycleTest extends TestCase {

	/** @var string */
	private $uploads_dir = '';

	protected function setUp(): void {
		$this->uploads_dir = sys_get_temp_dir() . '/hunch-catalog-test-' . bin2hex( random_bytes( 6 ) );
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
		require_once $tests_dir . '/class-wp-error-stub.php';
		require_once $tests_dir . '/class-wp-post-stub.php';
		require_once $tests_dir . '/class-wp-query-stub.php';
		require_once $tests_dir . '/class-wp-block-stub.php';
		require_once $tests_dir . '/class-wp-block-supports-stub.php';
		require_once $tests_dir . '/class-wp-rest-request-stub.php';
		require_once $tests_dir . '/class-wp-cli-stub.php';
		require_once $tests_dir . '/class-wpdb-stub.php';
		require_once $tests_dir . '/wp-cli-utils-stubs.php';
		require_once $tests_dir . '/wp-catalog-stubs.php';

		$includes = dirname( $tests_dir ) . '/includes';
		require_once $includes . '/class-hunch-settings.php';
		require_once $includes . '/class-hunch-catalog.php';
		require_once $includes . '/class-hunch-admin.php';
		require_once $includes . '/class-hunch-front.php';
		require_once $includes . '/class-hunch-rest.php';
		require_once $includes . '/class-hunch-cli.php';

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
			'caps'            => array(),
			'screen'          => null,
			'current_post'    => null,
			'styles'          => array(),
			'scripts'         => array(),
			'uploads_dir'     => $this->uploads_dir,
			'cli'             => array(
				'lines'    => array(),
				'success'  => array(),
				'warnings' => array(),
				'errors'   => array(),
				'tables'   => array(),
			),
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

	private function sample_vector_bytes( $seed = 1.0 ) {
		$values    = array_fill( 0, 768, 0.0 );
		$values[0] = (float) $seed;
		$values[1] = 0.5;
		return pack( 'g*', ...$values );
	}

	private function sample_vector_base64( $seed = 1.0 ) {
		return base64_encode( $this->sample_vector_bytes( $seed ) ); // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode -- binary vector fixture.
	}

	private function reset_cli_output() {
		$GLOBALS['hunch_catalog_test']['cli'] = array(
			'lines'    => array(),
			'success'  => array(),
			'warnings' => array(),
			'errors'   => array(),
			'tables'   => array(),
		);
	}

	private function render_notice() {
		ob_start();
		Hunch_Admin::pending_notice();
		return (string) ob_get_clean();
	}

	private function remove_dir( $dir ) {
		if ( ! is_dir( $dir ) ) {
			return;
		}
		$entries = scandir( $dir );
		if ( is_array( $entries ) ) {
			foreach ( $entries as $entry ) {
				if ( '.' === $entry || '..' === $entry ) {
					continue;
				}
				$path = $dir . '/' . $entry;
				if ( is_dir( $path ) ) {
					$this->remove_dir( $path );
				} else {
					unlink( $path );
				}
			}
		}
		rmdir( $dir );
	}

	public function test_init_registers_headless_and_settings_hooks() {
		Hunch_Catalog::init();
		$hooks = array_column( $GLOBALS['hunch_catalog_test']['actions'], 0 );
		$this->assertContains( 'wp_after_insert_post', $hooks );
		$this->assertContains( 'deleted_post', $hooks );
		$this->assertContains( 'add_option_hunch_settings', $hooks );
		$this->assertContains( 'update_option_hunch_settings', $hooks );
	}

	public function test_model_info_for_q8_and_q4() {
		$q8 = Hunch_Catalog::model_info();
		$this->assertSame( 'q8', $q8['dtype'] );
		$this->assertNull( $q8['file'] );
		$this->assertSame( 768, $q8['nativeDims'] );
		$this->assertNotEmpty( $q8['id'] );
		$this->assertNotEmpty( $q8['revision'] );

		update_option( Hunch_Settings::OPTION, array( 'weights' => 'q4' ) );
		$q4 = Hunch_Catalog::model_info();
		$this->assertSame( 'q4', $q4['dtype'] );
		$this->assertSame( 'model_no_gather', $q4['file'] );
		$this->assertSame( 768, $q4['nativeDims'] );
	}

	public function test_stale_tracking_counts_cache_and_deletion_hooks() {
		// Empty site runs only the total query and passes lang => '' for Polylang.
		$empty = Hunch_Catalog::counts();
		$this->assertSame(
			array(
				'total'    => 0,
				'embedded' => 0,
				'missing'  => 0,
				'stale'    => 0,
			),
			$empty
		);
		$this->assertCount( 1, $GLOBALS['hunch_catalog_test']['queries'] );
		$this->assertSame( '', $GLOBALS['hunch_catalog_test']['queries'][0]['lang'] );

		// cached_counts() uses the transient without querying again.
		$GLOBALS['hunch_catalog_test']['queries'] = array();
		$this->assertSame( $empty, Hunch_Catalog::cached_counts() );
		$this->assertCount( 0, $GLOBALS['hunch_catalog_test']['queries'] );

		// Two posts, none embedded: skips the stale query (2 queries total).
		$p1 = $this->add_post( 1 );
		$p2 = $this->add_post( 2 );
		$this->assertFalse( Hunch_Catalog::has_vector( $p1 ) );
		$GLOBALS['hunch_catalog_test']['queries'] = array();
		$counts                                   = Hunch_Catalog::counts();
		$this->assertSame( 2, $counts['missing'] );
		$this->assertSame( 0, $counts['stale'] );
		$this->assertCount( 2, $GLOBALS['hunch_catalog_test']['queries'] );

		// Storing a vector marks p1 current and clears the status transient.
		$orig_input = Hunch_Catalog::input( $p1 );
		Hunch_Catalog::store( $p1, $orig_input['hash'], $this->sample_vector_bytes() );
		$this->assertTrue( Hunch_Catalog::has_vector( $p1 ) );
		$this->assertTrue( Hunch_Catalog::is_current( $p1, $orig_input['hash'] ) );
		$this->assertFalse( get_transient( Hunch_Catalog::STATUS_TRANSIENT ) );

		// Editing p1 via wp_after_insert_post sets _hunch_stale and clears cache.
		Hunch_Catalog::counts();
		$p1->post_content = 'Edited body';
		Hunch_Catalog::on_after_insert( $p1->ID, $p1 );
		$this->assertSame( '1', get_post_meta( $p1->ID, Hunch_Catalog::META_STALE, true ) );
		$this->assertFalse( get_transient( Hunch_Catalog::STATUS_TRANSIENT ) );
		$this->assertTrue( Hunch_Catalog::has_vector( $p1 ) );
		$this->assertFalse( Hunch_Catalog::is_current( $p1, Hunch_Catalog::input( $p1 )['hash'] ) );

		$status = Hunch_Catalog::status();
		$this->assertSame( 2, $status['total'] );
		$this->assertSame( 1, $status['embedded'] );
		$this->assertSame( 1, $status['missing'] );
		$this->assertSame( 1, $status['stale'] );
		$this->assertSame( Hunch_Catalog::model_info(), $status['model'] );

		// Reverting p1 clears _hunch_stale.
		$p1->post_content = 'Body 1';
		Hunch_Catalog::on_after_insert( $p1->ID, $p1 );
		$this->assertSame( '', get_post_meta( $p1->ID, Hunch_Catalog::META_STALE, true ) );

		// Re-editing then storing a fresh vector also clears _hunch_stale.
		$p1->post_content = 'Updated again';
		Hunch_Catalog::on_after_insert( $p1->ID, $p1 );
		$this->assertSame( '1', get_post_meta( $p1->ID, Hunch_Catalog::META_STALE, true ) );
		Hunch_Catalog::store( $p1, Hunch_Catalog::input( $p1 )['hash'], $this->sample_vector_bytes( 2.0 ) );
		$this->assertSame( '', get_post_meta( $p1->ID, Hunch_Catalog::META_STALE, true ) );

		// Editing an un-embedded post does not mark it stale.
		Hunch_Catalog::on_after_insert( $p2->ID, $p2 );
		$this->assertSame( '', get_post_meta( $p2->ID, Hunch_Catalog::META_STALE, true ) );

		// Force-delete schedules regen and clears cache only for published indexed posts.
		$GLOBALS['hunch_catalog_test']['cron'] = array();
		Hunch_Catalog::counts();
		$draft = new WP_Post(
			array(
				'ID'          => 9,
				'post_status' => 'draft',
				'post_type'   => 'post',
			)
		);
		$page  = new WP_Post(
			array(
				'ID'          => 10,
				'post_status' => 'publish',
				'post_type'   => 'page',
			)
		);
		Hunch_Catalog::on_deleted_post( 9, $draft );
		Hunch_Catalog::on_deleted_post( 10, $page );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertIsArray( get_transient( Hunch_Catalog::STATUS_TRANSIENT ) );

		Hunch_Catalog::on_deleted_post( $p1->ID, $p1 );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertFalse( get_transient( Hunch_Catalog::STATUS_TRANSIENT ) );

		// Settings change and deactivation clear the transient.
		$GLOBALS['hunch_catalog_test']['cron'] = array();
		Hunch_Catalog::counts();
		Hunch_Catalog::on_settings_change();
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertFalse( get_transient( Hunch_Catalog::STATUS_TRANSIENT ) );

		Hunch_Catalog::counts();
		Hunch_Catalog::deactivate();
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertFalse( get_transient( Hunch_Catalog::STATUS_TRANSIENT ) );
	}

	public function test_regenerate_reconciles_stale_meta_and_records_stale_count() {
		$p1 = $this->add_post( 1 );
		$this->add_post( 2 );
		Hunch_Catalog::store( $p1, Hunch_Catalog::input( $p1 )['hash'], $this->sample_vector_bytes() );
		// Simulate a direct DB edit that bypassed wp_after_insert_post.
		$p1->post_content = 'Changed directly';
		$this->assertSame( '', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );

		$state = Hunch_Catalog::regenerate();
		$this->assertIsArray( $state );
		$this->assertSame( 1, $state['count'] );
		$this->assertSame( 1, $state['pending'] );
		$this->assertSame( 1, $state['stale'] );
		$this->assertSame( '1', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );
		$this->assertFileExists( $this->uploads_dir . '/hunch/manifest.json' );
	}

	public function test_admin_pending_notice_gates_and_messages() {
		$dashboard = (object) array(
			'base'      => 'dashboard',
			'post_type' => '',
		);
		$edit_post = (object) array(
			'base'      => 'edit',
			'post_type' => 'post',
		);
		$edit_page = (object) array(
			'base'      => 'edit',
			'post_type' => 'page',
		);
		$settings  = (object) array(
			'base'      => 'settings_page_hunch',
			'post_type' => '',
		);

		set_transient(
			Hunch_Catalog::STATUS_TRANSIENT,
			array(
				'total'    => 3,
				'embedded' => 2,
				'missing'  => 1,
				'stale'    => 0,
			)
		);
		$GLOBALS['hunch_catalog_test']['screen'] = $dashboard;

		// Without manage_options: silent.
		$this->assertSame( '', $this->render_notice() );

		$GLOBALS['hunch_catalog_test']['caps']['manage_options'] = true;

		// Unrelated screens: silent.
		$GLOBALS['hunch_catalog_test']['screen'] = $settings;
		$this->assertSame( '', $this->render_notice() );
		$GLOBALS['hunch_catalog_test']['screen'] = $edit_page;
		$this->assertSame( '', $this->render_notice() );

		// Missing only (dashboard).
		$GLOBALS['hunch_catalog_test']['screen'] = $dashboard;
		$html                                    = $this->render_notice();
		$this->assertStringContainsString( 'Hunch: 1 published post has no vector yet.', $html );
		$this->assertStringContainsString( 'options-general.php?page=hunch', $html );

		// Stale only (indexed post list).
		$GLOBALS['hunch_catalog_test']['screen'] = $edit_post;
		set_transient(
			Hunch_Catalog::STATUS_TRANSIENT,
			array(
				'total'    => 3,
				'embedded' => 3,
				'missing'  => 0,
				'stale'    => 2,
			)
		);
		$this->assertStringContainsString( 'Hunch: 2 published posts changed since they were embedded.', $this->render_notice() );

		// Both missing and stale.
		set_transient(
			Hunch_Catalog::STATUS_TRANSIENT,
			array(
				'total'    => 5,
				'embedded' => 3,
				'missing'  => 2,
				'stale'    => 1,
			)
		);
		$this->assertStringContainsString( 'Hunch: 3 published posts need embedding or re-embedding.', $this->render_notice() );

		// All current: silent.
		set_transient(
			Hunch_Catalog::STATUS_TRANSIENT,
			array(
				'total'    => 5,
				'embedded' => 5,
				'missing'  => 0,
				'stale'    => 0,
			)
		);
		$this->assertSame( '', $this->render_notice() );
	}

	public function test_front_related_skips_component_without_current_model_vector() {
		$p1 = $this->add_post( 1, array( 'post_title' => 'Current' ) );
		$this->add_post( 2, array( 'post_title' => 'Fallback post' ) );
		update_option( Hunch_Catalog::STATE, array( 'version' => 'deadbeef' ) );
		$GLOBALS['hunch_catalog_test']['current_post'] = $p1;

		// No vector yet: fallback renders without <hunch-related> and without loading the script.
		$without = Hunch_Front::append_related( '<p>Hello</p>' );
		$this->assertStringContainsString( 'Fallback post', $without );
		$this->assertStringNotContainsString( '<hunch-related', $without );
		$this->assertNotContains( 'hunch', $GLOBALS['hunch_catalog_test']['scripts'] );

		// Vector from another model variant (e.g. q4 while site is q8): still skipped.
		update_post_meta( 1, Hunch_Catalog::META_MODEL, 'other@1|q4|768' );
		update_post_meta( 1, Hunch_Catalog::META_VECTOR, $this->sample_vector_base64() );
		$wrong_model = Hunch_Front::append_related( '<p>Hello</p>' );
		$this->assertStringNotContainsString( '<hunch-related', $wrong_model );

		// Vector for the active model: wrapped in <hunch-related> and script enqueued.
		Hunch_Catalog::store( $p1, Hunch_Catalog::input( $p1 )['hash'], $this->sample_vector_bytes() );
		$with = Hunch_Front::append_related( '<p>Hello</p>' );
		$this->assertStringContainsString( '<hunch-related manifest="https://example.com/wp-content/uploads/hunch/manifest.json?v=deadbeef"', $with );
		$this->assertContains( 'hunch', $GLOBALS['hunch_catalog_test']['scripts'] );
	}

	public function test_rest_input_and_pending_include_model() {
		$this->add_post( 1 );
		$input = Hunch_Rest::get_input( new WP_REST_Request( array( 'id' => 1 ) ) );
		$this->assertSame( Hunch_Catalog::model_info(), $input['model'] );
		$this->assertTrue( $input['indexed'] );
		$this->assertFalse( $input['current'] );

		$pending = Hunch_Rest::get_pending(
			new WP_REST_Request(
				array(
					'after' => 0,
					'limit' => 8,
				)
			)
		);
		$this->assertSame( Hunch_Catalog::model_info(), $pending['model'] );
		$this->assertCount( 1, $pending['posts'] );
		$this->assertTrue( $pending['done'] );
	}

	public function test_cli_parse_import_payload() {
		$method = new ReflectionMethod( 'Hunch_CLI', 'parse_import_payload' );
		$this->assertTrue( $method->isStatic(), 'Helper must stay static so WP-CLI does not expose it as a subcommand.' );

		$this->assertIsString( Hunch_CLI::parse_import_payload( '' ) );
		$this->assertIsString( Hunch_CLI::parse_import_payload( '   ' ) );
		$this->assertIsString( Hunch_CLI::parse_import_payload( '{bad' ) );
		$this->assertIsString( Hunch_CLI::parse_import_payload( 'null' ) );
		$this->assertIsString( Hunch_CLI::parse_import_payload( '42' ) );
		$this->assertIsString( Hunch_CLI::parse_import_payload( '"hi"' ) );

		$this->assertSame( array(), Hunch_CLI::parse_import_payload( '[]' ) );

		$single = Hunch_CLI::parse_import_payload( '{}' );
		$this->assertIsArray( $single );
		$this->assertCount( 1, $single );
		$this->assertIsObject( $single[0] );

		$many = Hunch_CLI::parse_import_payload( '[{"id":1},{"id":2}]' );
		$this->assertIsArray( $many );
		$this->assertCount( 2, $many );
		$this->assertSame( 2, $many[1]->id );
	}

	public function test_cli_status_pending_pagination_and_input() {
		$cli   = new Hunch_CLI();
		$bytes = $this->sample_vector_bytes();

		// 205 published posts: first 201 already current (spans a full 200-post empty scan window),
		// 202 and 205 pending, 203 and 204 current.
		for ( $i = 1; $i <= 205; $i++ ) {
			$post = $this->add_post( $i );
			if ( 202 !== $i && 205 !== $i ) {
				$input = Hunch_Catalog::input( $post );
				Hunch_Catalog::store( $post, $input['hash'], $bytes );
			}
		}
		$this->add_post( 300, array( 'post_type' => 'page' ) );

		// status --format=json and table.
		$cli->status( array(), array( 'format' => 'json' ) );
		$status = json_decode( $GLOBALS['hunch_catalog_test']['cli']['lines'][0], true );
		$this->assertSame( 205, $status['total'] );
		$this->assertSame( 2, $status['missing'] );
		$this->assertSame( 0, $status['stale'] );
		$this->assertSame( Hunch_Catalog::model_info(), $status['model'] );

		$this->reset_cli_output();
		$cli->status( array(), array() );
		$this->assertCount( 1, $GLOBALS['hunch_catalog_test']['cli']['tables'] );

		// pending --all --format=json scans past the empty first 200-post window.
		$this->reset_cli_output();
		$cli->pending(
			array(),
			array(
				'all'    => true,
				'format' => 'json',
			)
		);
		$pending = json_decode( $GLOBALS['hunch_catalog_test']['cli']['lines'][0], true );
		$this->assertSame( array( 202, 205 ), array_column( $pending['posts'], 'id' ) );
		$this->assertTrue( $pending['done'] );
		$this->assertSame( Hunch_Catalog::model_info(), $pending['model'] );
		$this->assertGreaterThanOrEqual( 2, $GLOBALS['hunch_catalog_test']['runtime_flushes'] );

		// pending --limit=1 --format=ids and --all --format=count.
		$this->reset_cli_output();
		$cli->pending(
			array(),
			array(
				'limit'  => '1',
				'format' => 'ids',
			)
		);
		$this->assertSame( '202', $GLOBALS['hunch_catalog_test']['cli']['lines'][0] );

		$this->reset_cli_output();
		$cli->pending(
			array(),
			array(
				'all'    => true,
				'format' => 'count',
			)
		);
		$this->assertSame( '2', $GLOBALS['hunch_catalog_test']['cli']['lines'][0] );

		// input <id>: valid, missing, and unindexed post type.
		$this->reset_cli_output();
		$cli->input( array( '202' ), array() );
		$in = json_decode( $GLOBALS['hunch_catalog_test']['cli']['lines'][0], true );
		$this->assertSame( 202, $in['id'] );
		$this->assertTrue( $in['indexed'] );
		$this->assertFalse( $in['current'] );
		$this->assertSame( Hunch_Catalog::model_info(), $in['model'] );

		try {
			$cli->input( array( '999' ), array() );
			$this->fail( 'Expected WP_CLI::error for missing post.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'Post 999 not found', $e->getMessage() );
		}

		try {
			$cli->input( array( '300' ), array() );
			$this->fail( 'Expected WP_CLI::error for unindexed post type.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'does not index', $e->getMessage() );
		}
	}

	public function test_cli_import_and_regenerate() {
		$cli  = new Hunch_CLI();
		$p1   = $this->add_post( 1 );
		$p2   = $this->add_post( 2 );
		$page = $this->add_post( 3, array( 'post_type' => 'page' ) );
		$file = $this->uploads_dir . '/vectors.json';

		// Empty file fails.
		file_put_contents( $file, '' );
		try {
			$cli->import( array( $file ), array( 'regenerate' => true ) );
			$this->fail( 'Expected WP_CLI::error for empty file.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'No JSON input received', $e->getMessage() );
		}

		// Empty array succeeds without regenerating.
		$this->reset_cli_output();
		file_put_contents( $file, '[]' );
		$cli->import( array( $file ), array( 'regenerate' => true ) );
		$this->assertSame( array( 'Nothing to import.' ), $GLOBALS['hunch_catalog_test']['cli']['success'] );
		$this->assertFileDoesNotExist( $this->uploads_dir . '/hunch/manifest.json' );

		// Only invalid/stale/unindexed entries: fails and does NOT regenerate ($stored === 0).
		$this->reset_cli_output();
		file_put_contents(
			$file,
			json_encode(
				array(
					array(
						'id'     => $p1->ID,
						'hash'   => str_repeat( '0', 64 ),
						'vector' => $this->sample_vector_base64(),
					),
					array(
						'id'     => $p2->ID,
						'hash'   => Hunch_Catalog::input( $p2 )['hash'],
						'vector' => 'not-valid-vector',
					),
					array(
						'id'     => $page->ID,
						'hash'   => Hunch_Catalog::input( $page )['hash'],
						'vector' => $this->sample_vector_base64(),
					),
				)
			)
		);
		try {
			$cli->import( array( $file ), array( 'regenerate' => true ) );
			$this->fail( 'Expected WP_CLI::error for rejected entries.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'Stored 0 vector(s), skipped 1 stale, 2 failed.', $e->getMessage() );
		}
		$this->assertFileDoesNotExist( $this->uploads_dir . '/hunch/manifest.json' );

		// Mixed valid + stale with --regenerate: stores valid, regenerates, then errors.
		$this->reset_cli_output();
		file_put_contents(
			$file,
			json_encode(
				array(
					array(
						'id'     => $p1->ID,
						'hash'   => Hunch_Catalog::input( $p1 )['hash'],
						'vector' => $this->sample_vector_base64( 1.0 ),
					),
					array(
						'id'     => $p2->ID,
						'hash'   => str_repeat( 'f', 64 ),
						'vector' => $this->sample_vector_base64( 2.0 ),
					),
				)
			)
		);
		try {
			$cli->import( array( $file ), array( 'regenerate' => true ) );
			$this->fail( 'Expected WP_CLI::error when one entry is stale.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'Stored 1 vector(s), skipped 1 stale, 0 failed. Index regenerated for stored vectors.', $e->getMessage() );
		}
		$this->assertFileExists( $this->uploads_dir . '/hunch/manifest.json' );

		// Valid single object without --regenerate stores and schedules cron.
		$this->reset_cli_output();
		file_put_contents(
			$file,
			json_encode(
				array(
					'id'     => $p2->ID,
					'hash'   => Hunch_Catalog::input( $p2 )['hash'],
					'vector' => $this->sample_vector_base64( 2.0 ),
				)
			)
		);
		$cli->import( array( $file ), array() );
		$this->assertStringContainsString( 'Stored 1 vector(s); index regeneration is scheduled.', $GLOBALS['hunch_catalog_test']['cli']['success'][0] );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// regenerate --format=json clears cron and reports both posts indexed.
		$this->reset_cli_output();
		$cli->regenerate( array(), array( 'format' => 'json' ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$state = json_decode( $GLOBALS['hunch_catalog_test']['cli']['lines'][0], true );
		$this->assertSame( 2, $state['count'] );
		$this->assertSame( 0, $state['pending'] );
		$this->assertSame( 0, $state['stale'] );
		$this->assertFalse( Hunch_Catalog::needs_regeneration() );
	}

	public function test_store_verifies_meta_writes_and_callers_handle_failure() {
		$p1    = $this->add_post( 1 );
		$orig  = Hunch_Catalog::input( $p1 );
		$bytes = $this->sample_vector_bytes( 1.0 );

		$this->assertTrue( Hunch_Catalog::store( $p1, $orig['hash'], $bytes ) );
		// Unchanged values cause update_post_meta() to return false; read-back still succeeds.
		$this->assertTrue( Hunch_Catalog::store( $p1, $orig['hash'], $bytes ) );

		// Edit post so it is stale, then fail each metadata key in turn.
		$p1->post_content = 'Changed content';
		Hunch_Catalog::on_after_insert( $p1->ID, $p1 );
		$this->assertSame( '1', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );
		$updated   = Hunch_Catalog::input( $p1 );
		$new_bytes = $this->sample_vector_bytes( 3.0 );

		$GLOBALS['hunch_catalog_test']['cron']           = array();
		$GLOBALS['hunch_catalog_test']['fail_meta_keys'] = array( Hunch_Catalog::META_VECTOR );
		$this->assertFalse( Hunch_Catalog::store( $p1, $updated['hash'], $new_bytes ) );
		$this->assertSame( $orig['hash'], get_post_meta( 1, Hunch_Catalog::META_HASH, true ) );
		$this->assertSame( '1', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// REST put_vector() surfaces a WP_Error on failed store().
		$rest_result = Hunch_Rest::put_vector(
			new WP_REST_Request(
				array(
					'id'     => 1,
					'hash'   => $updated['hash'],
					'vector' => $this->sample_vector_base64( 3.0 ),
				)
			)
		);
		$this->assertInstanceOf( WP_Error::class, $rest_result );
		$this->assertSame( 'hunch_store_failed', $rest_result->get_error_code() );

		// CLI import warns, increments failed (not stored), and skips regeneration.
		$cli  = new Hunch_CLI();
		$file = $this->uploads_dir . '/fail.json';
		file_put_contents(
			$file,
			json_encode(
				array(
					'id'     => 1,
					'hash'   => $updated['hash'],
					'vector' => $this->sample_vector_base64( 3.0 ),
				)
			)
		);
		try {
			$cli->import( array( $file ), array( 'regenerate' => true ) );
			$this->fail( 'Expected WP_CLI::error when store() fails.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'Stored 0 vector(s), skipped 0 stale, 1 failed.', $e->getMessage() );
		}
		$this->assertNotEmpty( $GLOBALS['hunch_catalog_test']['cli']['warnings'] );
		$this->assertFileDoesNotExist( $this->uploads_dir . '/hunch/manifest.json' );

		// Failing _hunch_hash keeps _hunch_stale set and leaves the post not current.
		$GLOBALS['hunch_catalog_test']['fail_meta_keys'] = array( Hunch_Catalog::META_HASH );
		$this->assertFalse( Hunch_Catalog::store( $p1, $updated['hash'], $new_bytes ) );
		$this->assertSame( '1', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );
		$this->assertFalse( Hunch_Catalog::is_current( $p1, $updated['hash'] ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Failing _hunch_model on a new post leaves has_vector() false.
		$p2 = $this->add_post( 2 );
		$GLOBALS['hunch_catalog_test']['fail_meta_keys'] = array( Hunch_Catalog::META_MODEL );
		$this->assertFalse( Hunch_Catalog::store( $p2, Hunch_Catalog::input( $p2 )['hash'], $bytes ) );
		$this->assertFalse( Hunch_Catalog::has_vector( $p2 ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
	}

	public function test_store_preserves_stale_flag_on_concurrent_save() {
		$p1   = $this->add_post( 1 );
		$orig = Hunch_Catalog::input( $p1 );

		$GLOBALS['hunch_catalog_test']['on_meta_write'] = static function ( $post_id, $key ) use ( $p1 ) {
			if ( 1 === $post_id && Hunch_Catalog::META_HASH === $key ) {
				$p1->post_content = 'Concurrent edit';
				$GLOBALS['hunch_catalog_test']['meta'][1][ Hunch_Catalog::META_STALE ] = '1';
			}
		};

		$this->assertTrue( Hunch_Catalog::store( $p1, $orig['hash'], $this->sample_vector_bytes() ) );
		$this->assertSame( '1', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );
		$this->assertFalse( Hunch_Catalog::is_current( $p1, Hunch_Catalog::input( $p1 )['hash'] ) );
	}

	public function test_immediate_regenerate_retries_on_failure_and_empty_import_recovers() {
		$p1 = $this->add_post( 1 );
		$this->assertTrue( Hunch_Catalog::store( $p1, Hunch_Catalog::input( $p1 )['hash'], $this->sample_vector_bytes() ) );

		// Block uploads/hunch/shards with a regular file so Hunch_Writer::write() throws cleanly,
		// and add an orphaned language manifest so retire() schedules its hourly cleanup too.
		mkdir( $this->uploads_dir . '/hunch/de', 0755, true );
		file_put_contents( $this->uploads_dir . '/hunch/.htaccess', "# test\n" );
		file_put_contents( $this->uploads_dir . '/hunch/shards', 'blocker' );
		file_put_contents( $this->uploads_dir . '/hunch/de/manifest.json', '{}' );

		$before = time();
		$res    = @Hunch_Rest::post_regenerate();
		$this->assertInstanceOf( WP_Error::class, $res );
		$this->assertSame( 'hunch_write_failed', $res->get_error_code() );
		$this->assertStringContainsString( 'cannot create', $res->get_error_message() );
		$this->assertSame( 1, (int) get_option( Hunch_Catalog::RETRIES, 0 ) );
		$this->assertTrue( Hunch_Catalog::needs_regeneration() );

		$events = $GLOBALS['hunch_catalog_test']['cron'][ Hunch_Catalog::HOOK ];
		$this->assertCount( 2, $events );
		$this->assertGreaterThanOrEqual( $before + 120, $events[0] );
		$this->assertLessThanOrEqual( $before + 130, $events[0] );
		$this->assertGreaterThanOrEqual( $before + HOUR_IN_SECONDS, $events[1] );

		// Scheduled retries back off (2 -> 4 min, 3 -> 8 min) and then stop while staying dirty.
		$GLOBALS['hunch_catalog_test']['cron'] = array();
		@Hunch_Catalog::scheduled_regenerate();
		$this->assertSame( 2, (int) get_option( Hunch_Catalog::RETRIES, 0 ) );
		$this->assertGreaterThanOrEqual( $before + 240, wp_next_scheduled( Hunch_Catalog::HOOK ) );

		$GLOBALS['hunch_catalog_test']['cron'] = array();
		@Hunch_Catalog::scheduled_regenerate();
		$this->assertSame( 3, (int) get_option( Hunch_Catalog::RETRIES, 0 ) );
		$this->assertGreaterThanOrEqual( $before + 480, wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// An explicit CLI regenerate starts a fresh retry cycle even when RETRIES was at MAX_RETRIES.
		$cli = new Hunch_CLI();
		try {
			@$cli->regenerate( array(), array() );
			$this->fail( 'Expected WP_CLI::error on write failure.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'cannot create', $e->getMessage() );
		}
		$this->assertSame( 1, (int) get_option( Hunch_Catalog::RETRIES, 0 ) );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// CLI import --regenerate also stores the vector and schedules a retry when the write fails.
		$p2          = $this->add_post( 2 );
		$import_file = $this->uploads_dir . '/p2.json';
		file_put_contents(
			$import_file,
			json_encode(
				array(
					'id'     => 2,
					'hash'   => Hunch_Catalog::input( $p2 )['hash'],
					'vector' => $this->sample_vector_base64( 2.0 ),
				)
			)
		);
		$GLOBALS['hunch_catalog_test']['cron'] = array();
		try {
			@$cli->import( array( $import_file ), array( 'regenerate' => true ) );
			$this->fail( 'Expected WP_CLI::error on import regeneration failure.' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'Stored 1 vector(s), but regeneration failed:', $e->getMessage() );
		}
		$this->assertTrue( Hunch_Catalog::has_vector( $p2 ) );
		$this->assertSame( 1, (int) get_option( Hunch_Catalog::RETRIES, 0 ) );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Busy lock preserves RETRIES and schedules a follow-up in ~30s.
		update_option( Hunch_Catalog::LOCK, 'other:' . ( time() + 600 ) );
		$busy = Hunch_Catalog::regenerate_now();
		$this->assertInstanceOf( WP_Error::class, $busy );
		$this->assertSame( 'hunch_busy', $busy->get_error_code() );
		$this->assertSame( 1, (int) get_option( Hunch_Catalog::RETRIES, 0 ) );
		$this->assertLessThanOrEqual( time() + 35, wp_next_scheduled( Hunch_Catalog::HOOK ) );
		delete_option( Hunch_Catalog::LOCK );

		// When a 30s rebuild is already queued, WP-Cron rejects the duplicate retry and RETRIES stays put.
		delete_option( Hunch_Catalog::RETRIES );
		$GLOBALS['hunch_catalog_test']['cron'] = array( Hunch_Catalog::HOOK => array( time() + 30 ) );
		@Hunch_Catalog::scheduled_regenerate();
		$this->assertFalse( get_option( Hunch_Catalog::RETRIES, false ) );
		$this->assertCount( 1, $GLOBALS['hunch_catalog_test']['cron'][ Hunch_Catalog::HOOK ] );

		// Exhausting scheduled retries clears RETRIES, yet needs_regeneration() stays true.
		update_option( Hunch_Catalog::RETRIES, Hunch_Catalog::MAX_RETRIES );
		$GLOBALS['hunch_catalog_test']['cron'] = array();
		@Hunch_Catalog::scheduled_regenerate();
		$this->assertFalse( get_option( Hunch_Catalog::RETRIES, false ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertTrue( Hunch_Catalog::needs_regeneration() );

		// Repair the directory; rerunning `wp hunch import [] --regenerate` publishes the stored vectors.
		unlink( $this->uploads_dir . '/hunch/shards' );
		$file = $this->uploads_dir . '/empty.json';
		file_put_contents( $file, '[]' );
		$this->reset_cli_output();
		$cli->import( array( $file ), array( 'regenerate' => true ) );
		$this->assertStringContainsString( 'Nothing to import; rebuilt the index (2 posts, 0 missing, 0 stale).', $GLOBALS['hunch_catalog_test']['cli']['success'][0] );
		$this->assertFileExists( $this->uploads_dir . '/hunch/manifest.json' );
		$this->assertFalse( Hunch_Catalog::needs_regeneration() );
		$this->assertFalse( get_option( Hunch_Catalog::DIRTY, false ) );
		$this->assertArrayNotHasKey( 'error', get_option( Hunch_Catalog::STATE, array() ) );

		// Another empty import with --regenerate now skips rebuilding.
		$this->reset_cli_output();
		$clears_before = $GLOBALS['hunch_catalog_test']['cron_clears'];
		$cli->import( array( $file ), array( 'regenerate' => true ) );
		$this->assertSame( array( 'Nothing to import.' ), $GLOBALS['hunch_catalog_test']['cli']['success'] );
		$this->assertSame( $clears_before, $GLOBALS['hunch_catalog_test']['cron_clears'] );

		// A newer DIRTY token written mid-rebuild is not deleted when the older rebuild finishes.
		update_option( Hunch_Catalog::DIRTY, 'initial-token', false );
		$GLOBALS['hunch_catalog_test']['on_runtime_flush'] = static function () {
			update_option( Hunch_Catalog::DIRTY, 'newer-token', false );
		};
		$this->assertIsArray( Hunch_Catalog::regenerate_now() );
		unset( $GLOBALS['hunch_catalog_test']['on_runtime_flush'] );
		$this->assertSame( 'newer-token', get_option( Hunch_Catalog::DIRTY, false ) );
		$this->assertTrue( Hunch_Catalog::needs_regeneration() );
	}

	public function test_stale_reconciled_and_check_reconciliation() {
		Hunch_Catalog::init();
		$this->assertContains(
			array( 'admin_init', array( 'Hunch_Catalog', 'check_reconciliation' ), 10, 1 ),
			$GLOBALS['hunch_catalog_test']['actions']
		);

		// Empty site is trivially reconciled and needs no rebuild.
		$empty = Hunch_Catalog::status();
		$this->assertTrue( $empty['staleReconciled'] );
		$this->assertFalse( $empty['needsRegenerate'] );

		// Simulate a pre-upgrade site: stored vector with outdated hash, no _hunch_stale, old state.
		$p1 = $this->add_post( 1 );
		update_post_meta( 1, Hunch_Catalog::META_VECTOR, $this->sample_vector_base64() );
		update_post_meta( 1, Hunch_Catalog::META_HASH, str_repeat( 'a', 64 ) );
		update_post_meta( 1, Hunch_Catalog::META_MODEL, Hunch_Catalog::model_key() );
		update_option(
			Hunch_Catalog::STATE,
			array(
				'version' => 'legacy',
				'count'   => 1,
				'pending' => 0,
			)
		);

		$pre = Hunch_Catalog::status();
		$this->assertSame( 0, $pre['stale'] );
		$this->assertFalse( $pre['staleReconciled'] );
		$this->assertTrue( $pre['needsRegenerate'] );

		// Does not re-schedule on admin_init while a build error is already recorded.
		update_option(
			Hunch_Catalog::STATE,
			array(
				'version' => 'legacy',
				'count'   => 1,
				'error'   => 'disk full',
			)
		);
		Hunch_Catalog::check_reconciliation();
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Without an error, check_reconciliation() schedules a rebuild.
		update_option(
			Hunch_Catalog::STATE,
			array(
				'version' => 'legacy',
				'count'   => 1,
			)
		);
		Hunch_Catalog::check_reconciliation();
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Regeneration reconciles _hunch_stale and marks the active model reconciled.
		$state = Hunch_Catalog::regenerate_now();
		$this->assertIsArray( $state );
		$after = Hunch_Catalog::status();
		$this->assertSame( 1, $after['stale'] );
		$this->assertTrue( $after['staleReconciled'] );
		$this->assertFalse( $after['needsRegenerate'] );

		Hunch_Catalog::check_reconciliation();
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Switching q8 -> q4 (rebuild) -> edit post -> q8 marks q8 unreconciled until rebuilt.
		Hunch_Catalog::store( $p1, Hunch_Catalog::input( $p1 )['hash'], $this->sample_vector_bytes() );
		Hunch_Catalog::regenerate_now();
		update_option( Hunch_Settings::OPTION, array( 'weights' => 'q4' ) );
		Hunch_Catalog::regenerate_now();
		$p1->post_content = 'Edited while on q4';
		Hunch_Catalog::on_after_insert( $p1->ID, $p1 );
		$this->assertSame( '', get_post_meta( 1, Hunch_Catalog::META_STALE, true ) );

		update_option( Hunch_Settings::OPTION, array( 'weights' => 'q8' ) );
		$switched = Hunch_Catalog::status();
		$this->assertFalse( $switched['staleReconciled'] );
		$this->assertTrue( $switched['needsRegenerate'] );

		Hunch_Catalog::regenerate_now();
		$reconciled = Hunch_Catalog::status();
		$this->assertTrue( $reconciled['staleReconciled'] );
		$this->assertSame( 1, $reconciled['stale'] );
	}

	public function test_write_deduplicates_duplicate_item_ids() {
		$p1 = $this->add_post( 1, array( 'guid' => 'https://example.com/?p=shared' ) );
		$p2 = $this->add_post( 2, array( 'guid' => 'https://example.com/?p=shared' ) );
		$p3 = $this->add_post( 3, array( 'guid' => 'https://example.com/?p=unique' ) );

		foreach ( array( $p1, $p2, $p3 ) as $i => $post ) {
			Hunch_Catalog::store( $post, Hunch_Catalog::input( $post )['hash'], $this->sample_vector_bytes( $i + 1 ) );
		}

		$state = Hunch_Catalog::regenerate_now();
		$this->assertIsArray( $state );
		$this->assertSame( 2, $state['count'] );
	}

	public function test_is_indexed_honors_hunch_is_indexed_filter() {
		$p1 = $this->add_post( 1 );
		$p2 = $this->add_post( 2 );
		$this->assertTrue( Hunch_Catalog::is_indexed( $p1 ) );
		$this->assertTrue( Hunch_Catalog::is_indexed( $p2 ) );

		$GLOBALS['hunch_catalog_test']['filters']['hunch_is_indexed'][] = static function ( $indexed, $post ) {
			return ( $post instanceof WP_Post && 2 === $post->ID ) ? false : $indexed;
		};

		$this->assertTrue( Hunch_Catalog::is_indexed( $p1 ) );
		$this->assertFalse( Hunch_Catalog::is_indexed( $p2 ) );

		// Excluded post is omitted during catalog write, counts, and pending scan, and regeneration settles.
		$p3 = $this->add_post( 3 );
		$GLOBALS['hunch_catalog_test']['filters']['hunch_is_indexed'][] = static function ( $indexed, $post ) {
			return ( $post instanceof WP_Post && 3 === $post->ID ) ? false : $indexed;
		};
		Hunch_Catalog::store( $p1, Hunch_Catalog::input( $p1 )['hash'], $this->sample_vector_bytes( 1 ) );
		Hunch_Catalog::store( $p2, Hunch_Catalog::input( $p2 )['hash'], $this->sample_vector_bytes( 2 ) );
		$state = Hunch_Catalog::regenerate_now();
		$this->assertIsArray( $state );
		$this->assertSame( 1, $state['count'] );
		$this->assertSame(
			array(
				'total'    => 1,
				'embedded' => 1,
				'missing'  => 0,
				'stale'    => 0,
			),
			Hunch_Catalog::counts()
		);
		$this->assertSame( array(), Hunch_Catalog::pending( 0, 10 )['posts'] );
		$this->assertFalse( Hunch_Catalog::needs_regeneration() );

		// Excluding the remaining embedded post retires the catalog and also settles cleanly.
		$GLOBALS['hunch_catalog_test']['filters']['hunch_is_indexed'][] = static function () {
			return false;
		};
		$this->assertTrue( Hunch_Catalog::needs_regeneration() );
		$empty_state = Hunch_Catalog::regenerate_now();
		$this->assertSame( 0, $empty_state['count'] );
		$this->assertNull( $empty_state['version'] );
		$this->assertFalse( Hunch_Catalog::needs_regeneration() );
		unset( $p3 );
	}

	public function test_store_skips_schedule_for_draft_and_future_posts() {
		$draft  = $this->add_post( 10, array( 'post_status' => 'draft' ) );
		$future = $this->add_post( 11, array( 'post_status' => 'future' ) );
		$pub    = $this->add_post( 12, array( 'post_status' => 'publish' ) );

		$this->assertTrue( Hunch_Catalog::store( $draft, Hunch_Catalog::input( $draft )['hash'], $this->sample_vector_bytes( 1 ) ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertSame( '1', get_post_meta( $draft->ID, Hunch_Catalog::META_PROVISIONAL, true ) );

		$this->assertTrue( Hunch_Catalog::store( $future, Hunch_Catalog::input( $future )['hash'], $this->sample_vector_bytes( 2 ) ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertTrue( Hunch_Catalog::has_vector( $future ) );
		$this->assertSame( '1', get_post_meta( $future->ID, Hunch_Catalog::META_PROVISIONAL, true ) );

		$this->assertTrue( Hunch_Catalog::store( $pub, Hunch_Catalog::input( $pub )['hash'], $this->sample_vector_bytes( 3 ) ) );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		$this->assertSame( '', get_post_meta( $pub->ID, Hunch_Catalog::META_PROVISIONAL, true ) );
	}

	public function test_provisional_vector_is_published_only_when_matching_published_content() {
		$unchanged   = $this->add_post(
			20,
			array(
				'post_status'  => 'future',
				'post_content' => 'Ready to publish',
			)
		);
		$edited      = $this->add_post(
			21,
			array(
				'post_status'  => 'future',
				'post_content' => 'Draft with removed confidential paragraph',
			)
		);
		$edited_hook = $this->add_post(
			22,
			array(
				'post_status'  => 'future',
				'post_content' => 'Another draft revision',
			)
		);

		Hunch_Catalog::store( $unchanged, Hunch_Catalog::input( $unchanged )['hash'], $this->sample_vector_bytes( 1 ) );
		Hunch_Catalog::store( $edited, Hunch_Catalog::input( $edited )['hash'], $this->sample_vector_bytes( 2 ) );
		Hunch_Catalog::store( $edited_hook, Hunch_Catalog::input( $edited_hook )['hash'], $this->sample_vector_bytes( 3 ) );

		// Publish unchanged as-is, and edit the other two without re-embedding before publishing.
		$unchanged->post_status    = 'publish';
		$edited->post_content      = 'Public text only';
		$edited->post_status       = 'publish';
		$edited_hook->post_content = 'Updated public text';
		$edited_hook->post_status  = 'publish';

		// on_after_insert() immediately discards a stale provisional vector.
		Hunch_Catalog::on_after_insert( $edited_hook->ID, $edited_hook );
		$this->assertFalse( Hunch_Catalog::has_vector( $edited_hook ) );
		$this->assertSame( '', get_post_meta( $edited_hook->ID, Hunch_Catalog::META_PROVISIONAL, true ) );

		// regenerate_now() also discards a stale provisional vector even without on_after_insert(),
		// while promoting the unchanged one to a published vector.
		$state = Hunch_Catalog::regenerate_now();
		$this->assertSame( 1, $state['count'] );
		$this->assertSame( 2, $state['pending'] );
		$this->assertSame( 0, $state['stale'] );
		$this->assertTrue( Hunch_Catalog::has_vector( $unchanged ) );
		$this->assertSame( '', get_post_meta( $unchanged->ID, Hunch_Catalog::META_PROVISIONAL, true ) );
		$this->assertFalse( Hunch_Catalog::has_vector( $edited ) );
		$this->assertSame( '', get_post_meta( $edited->ID, Hunch_Catalog::META_PROVISIONAL, true ) );
		$this->assertFalse( Hunch_Catalog::needs_regeneration() );
	}

	public function test_init_hooks_terms_and_meta_and_schedules_for_indexed_posts() {
		Hunch_Catalog::init();
		$hooks = array_column( $GLOBALS['hunch_catalog_test']['actions'], 0 );
		$this->assertContains( 'set_object_terms', $hooks );
		$this->assertContains( 'added_post_meta', $hooks );
		$this->assertContains( 'updated_post_meta', $hooks );
		$this->assertContains( 'deleted_post_meta', $hooks );

		$pub       = $this->add_post( 1, array( 'post_status' => 'publish' ) );
		$draft     = $this->add_post( 2, array( 'post_status' => 'draft' ) );
		$protected = $this->add_post(
			3,
			array(
				'post_status'   => 'publish',
				'post_password' => 'secret',
			)
		);

		// Unchanged terms or non-candidate post do not schedule.
		Hunch_Catalog::on_set_object_terms( $pub->ID, array(), array( 1 ), 'category', false, array( 1 ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		Hunch_Catalog::on_set_object_terms( $draft->ID, array(), array( 2 ), 'category', false, array( 1 ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		Hunch_Catalog::on_set_object_terms( $protected->ID, array(), array( 2 ), 'category', false, array( 1 ) );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Changed terms on indexed post schedules regeneration.
		Hunch_Catalog::on_set_object_terms( $pub->ID, array(), array( 2 ), 'category', false, array( 1 ) );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		wp_clear_scheduled_hook( Hunch_Catalog::HOOK );

		// Unrelated meta key or draft post do not schedule.
		Hunch_Catalog::on_post_meta_change( 1, $pub->ID, '_edit_lock' );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		Hunch_Catalog::on_post_meta_change( 1, $draft->ID, '_thumbnail_id' );
		$this->assertFalse( wp_next_scheduled( Hunch_Catalog::HOOK ) );

		// Relevant meta keys on indexed post schedule regeneration.
		Hunch_Catalog::on_post_meta_change( 1, $pub->ID, '_thumbnail_id' );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		wp_clear_scheduled_hook( Hunch_Catalog::HOOK );

		Hunch_Catalog::on_post_meta_change( 2, $pub->ID, '_yoast_wpseo_primary_category' );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		wp_clear_scheduled_hook( Hunch_Catalog::HOOK );

		// A published candidate newly excluded by hunch_is_indexed still schedules a rebuild so
		// its stale catalog entry is removed.
		$GLOBALS['hunch_catalog_test']['filters']['hunch_is_indexed'][] = static function () {
			return false;
		};
		Hunch_Catalog::on_set_object_terms( $pub->ID, array(), array( 42 ), 'category', false, array( 2 ) );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
		wp_clear_scheduled_hook( Hunch_Catalog::HOOK );

		Hunch_Catalog::on_post_meta_change( 3, $pub->ID, '_yoast_wpseo_primary_category' );
		$this->assertIsInt( wp_next_scheduled( Hunch_Catalog::HOOK ) );
	}

	/**
	 * @runInSeparateProcess
	 * @preserveGlobalState disabled
	 */
	public function test_write_deduplicates_item_ids_per_polylang_catalog() {
		$GLOBALS['hunch_catalog_test']['pll_languages'] = array( 'en', 'de' );
		$GLOBALS['hunch_catalog_test']['pll_post_lang'] = array(
			1 => 'en',
			2 => 'de',
			3 => 'en',
		);
		if ( ! function_exists( 'pll_languages_list' ) ) {
			function pll_languages_list( $args = array() ) {
				unset( $args );
				return $GLOBALS['hunch_catalog_test']['pll_languages'];
			}
		}
		if ( ! function_exists( 'pll_get_post_language' ) ) {
			function pll_get_post_language( $post_id, $field = 'slug' ) {
				unset( $field );
				return $GLOBALS['hunch_catalog_test']['pll_post_lang'][ $post_id ] ?? false;
			}
		}

		$en1 = $this->add_post( 1, array( 'guid' => 'https://example.com/?p=shared' ) );
		$de1 = $this->add_post( 2, array( 'guid' => 'https://example.com/?p=shared' ) );
		$en2 = $this->add_post( 3, array( 'guid' => 'https://example.com/?p=shared' ) );
		foreach ( array( $en1, $de1, $en2 ) as $i => $post ) {
			Hunch_Catalog::store( $post, Hunch_Catalog::input( $post )['hash'], $this->sample_vector_bytes( $i + 1 ) );
		}

		$state = Hunch_Catalog::regenerate_now();
		$this->assertIsArray( $state );
		$this->assertArrayHasKey( 'en', $state['catalogs'] );
		$this->assertArrayHasKey( 'de', $state['catalogs'] );
		$this->assertSame( 2, $state['count'] );

		$en_manifest = json_decode( (string) file_get_contents( $this->uploads_dir . '/hunch/en/manifest.json' ), true );
		$de_manifest = json_decode( (string) file_get_contents( $this->uploads_dir . '/hunch/de/manifest.json' ), true );
		$this->assertSame( 1, $en_manifest['count'] );
		$this->assertSame( 1, $de_manifest['count'] );
	}
}
