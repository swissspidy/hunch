<?php
/**
 * Deleting the plugin removes its settings, the stored vectors and the published files, on
 * every site of a network. Visitors' signals live in their own browsers; the personalization
 * controls' "Forget" deletes them.
 *
 * @package Hunch
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

/**
 * The names in a directory, without `.` and `..` (none when it doesn't exist).
 *
 * @param string $dir The directory.
 * @return string[]
 */
function hunch_uninstall_entries( $dir ) {
	$names = is_dir( $dir ) ? scandir( $dir ) : false;
	return is_array( $names ) ? array_values( array_diff( $names, array( '.', '..' ) ) ) : array();
}

/**
 * Removes Hunch's data from the current site.
 */
function hunch_uninstall_site() {
	foreach ( array( 'hunch_settings', 'hunch_state', 'hunch_retries', 'hunch_dirty', 'hunch_regenerating' ) as $option ) {
		delete_option( $option );
	}
	delete_transient( 'hunch_status_counts' );
	wp_clear_scheduled_hook( 'hunch_regenerate' );
	foreach ( array( '_hunch_vector', '_hunch_hash', '_hunch_model', '_hunch_stale', '_hunch_provisional' ) as $key ) {
		delete_post_meta_by_key( $key );
	}

	$uploads = wp_upload_dir( null, false );
	$dir     = $uploads['basedir'] . '/hunch';
	if ( ! is_dir( $dir ) ) {
		return;
	}
	// The site's catalog, and with Polylang one per language in a directory of its own (the
	// root's `shards/` too: a language named `shards` keeps its manifest there). Listed with
	// scandir(), not glob(): the uploads path may hold glob characters, such as `[1]`.
	$catalogs = array( $dir );
	foreach ( hunch_uninstall_entries( $dir ) as $name ) {
		if ( is_dir( $dir . '/' . $name ) ) {
			$catalogs[] = $dir . '/' . $name;
		}
	}
	foreach ( $catalogs as $catalog ) {
		$files = array( $catalog . '/manifest.json' );
		foreach ( hunch_uninstall_entries( $catalog ) as $name ) {
			if ( '.tmp' === substr( $name, -4 ) ) {
				$files[] = $catalog . '/' . $name;
			}
		}
		foreach ( hunch_uninstall_entries( $catalog . '/shards' ) as $name ) {
			if ( '.hunch' === substr( $name, -6 ) || '.tmp' === substr( $name, -4 ) ) {
				$files[] = $catalog . '/shards/' . $name;
			}
		}
		foreach ( $files as $file ) {
			if ( is_string( $file ) && is_file( $file ) ) {
				wp_delete_file( $file );
			}
		}
		@rmdir( $catalog . '/shards' ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged, WordPress.WP.AlternativeFunctions.file_system_operations_rmdir -- best effort.
		if ( $catalog !== $dir ) {
			@rmdir( $catalog ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged, WordPress.WP.AlternativeFunctions.file_system_operations_rmdir -- best effort.
		}
	}//end foreach
	if ( is_file( $dir . '/.htaccess' ) ) {
		wp_delete_file( $dir . '/.htaccess' );
	}
	@rmdir( $dir ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged, WordPress.WP.AlternativeFunctions.file_system_operations_rmdir -- best effort.
}

if ( is_multisite() ) {
	foreach ( get_sites(
		array(
			'fields' => 'ids',
			'number' => 0,
		)
	) as $hunch_site ) {
		switch_to_blog( $hunch_site );
		hunch_uninstall_site();
		restore_current_blog();
	}
} else {
	hunch_uninstall_site();
}
