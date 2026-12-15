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
	}
}
