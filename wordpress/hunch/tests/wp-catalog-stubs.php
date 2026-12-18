<?php
/**
 * Minimal WordPress function stubs for catalog, admin, front, REST and CLI lifecycle tests.
 * Loaded only inside separate-process PHPUnit tests so globals never leak.
 *
 * @package Hunch
 */

if ( ! function_exists( 'is_wp_error' ) ) {
	function is_wp_error( $thing ) {
		return $thing instanceof WP_Error;
	}
}

if ( ! function_exists( 'get_option' ) ) {
	function get_option( $name, $default_value = false ) {
		return array_key_exists( $name, $GLOBALS['hunch_catalog_test']['options'] )
			? $GLOBALS['hunch_catalog_test']['options'][ $name ]
			: $default_value;
	}
}

if ( ! function_exists( 'update_option' ) ) {
	function update_option( $name, $value, $autoload = null ) {
		unset( $autoload );
		$GLOBALS['hunch_catalog_test']['options'][ $name ] = $value;
		return true;
	}
}

if ( ! function_exists( 'delete_option' ) ) {
	function delete_option( $name ) {
		unset( $GLOBALS['hunch_catalog_test']['options'][ $name ] );
		return true;
	}
}

if ( ! function_exists( 'get_transient' ) ) {
	function get_transient( $name ) {
		return array_key_exists( $name, $GLOBALS['hunch_catalog_test']['transients'] )
			? $GLOBALS['hunch_catalog_test']['transients'][ $name ]
			: false;
	}
}

if ( ! function_exists( 'set_transient' ) ) {
	function set_transient( $name, $value, $expiration = 0 ) {
		unset( $expiration );
		$GLOBALS['hunch_catalog_test']['transients'][ $name ] = $value;
		return true;
	}
}

if ( ! function_exists( 'delete_transient' ) ) {
	function delete_transient( $name ) {
		unset( $GLOBALS['hunch_catalog_test']['transients'][ $name ] );
		return true;
	}
}

if ( ! function_exists( 'get_post' ) ) {
	function get_post( $post = null ) {
		if ( null === $post ) {
			return $GLOBALS['hunch_catalog_test']['current_post'];
		}
		if ( $post instanceof WP_Post ) {
			return $post;
		}
		$id = (int) $post;
		return isset( $GLOBALS['hunch_catalog_test']['posts'][ $id ] )
			? $GLOBALS['hunch_catalog_test']['posts'][ $id ]
			: null;
	}
}

if ( ! function_exists( 'get_posts' ) ) {
	function get_posts( array $args = array() ) {
		$GLOBALS['hunch_catalog_test']['get_posts_args'][] = $args;
		$types    = isset( $args['post_type'] ) ? (array) $args['post_type'] : array( 'post' );
		$excluded = isset( $args['post__not_in'] ) ? array_map( 'intval', (array) $args['post__not_in'] ) : array();
		$limit    = isset( $args['posts_per_page'] ) ? (int) $args['posts_per_page'] : 5;
		$cat      = isset( $args['cat'] ) ? (int) $args['cat'] : 0;
		$out      = array();
		foreach ( $GLOBALS['hunch_catalog_test']['posts'] as $post ) {
			if ( 'publish' !== $post->post_status || '' !== $post->post_password ) {
				continue;
			}
			if ( ! in_array( $post->post_type, $types, true ) || in_array( $post->ID, $excluded, true ) ) {
				continue;
			}
			if ( $cat > 0 ) {
				$cats = isset( $GLOBALS['hunch_catalog_test']['categories'][ $post->ID ] )
					? $GLOBALS['hunch_catalog_test']['categories'][ $post->ID ]
					: array();
				$in   = false;
				foreach ( $cats as $term ) {
					if ( (int) $term->term_id === $cat ) {
						$in = true;
						break;
					}
				}
				if ( ! $in ) {
					continue;
				}
			}
			$out[] = $post;
		}
		if ( isset( $args['orderby'] ) && 'comment_count' === $args['orderby'] ) {
			usort(
				$out,
				static function ( $a, $b ) {
					return $b->comment_count <=> $a->comment_count;
				}
			);
		}
		return array_slice( $out, 0, $limit );
	}
}

if ( ! function_exists( 'get_post_meta' ) ) {
	function get_post_meta( $post_id, $key = '', $single = false ) {
		unset( $single );
		return isset( $GLOBALS['hunch_catalog_test']['meta'][ $post_id ][ $key ] )
			? $GLOBALS['hunch_catalog_test']['meta'][ $post_id ][ $key ]
			: '';
	}
}

if ( ! function_exists( 'update_post_meta' ) ) {
	function update_post_meta( $post_id, $key, $value ) {
		if ( ! empty( $GLOBALS['hunch_catalog_test']['fail_meta_keys'] )
			&& in_array( $key, $GLOBALS['hunch_catalog_test']['fail_meta_keys'], true ) ) {
			return false;
		}
		$prev = isset( $GLOBALS['hunch_catalog_test']['meta'][ $post_id ][ $key ] )
			? $GLOBALS['hunch_catalog_test']['meta'][ $post_id ][ $key ]
			: null;
		if ( $prev === $value ) {
			return false;
		}
		$GLOBALS['hunch_catalog_test']['meta'][ $post_id ][ $key ] = $value;
		if ( isset( $GLOBALS['hunch_catalog_test']['on_meta_write'] ) && is_callable( $GLOBALS['hunch_catalog_test']['on_meta_write'] ) ) {
			call_user_func( $GLOBALS['hunch_catalog_test']['on_meta_write'], $post_id, $key, $value );
		}
		return true;
	}
}

if ( ! function_exists( 'delete_post_meta' ) ) {
	function delete_post_meta( $post_id, $key ) {
		unset( $GLOBALS['hunch_catalog_test']['meta'][ $post_id ][ $key ] );
		return true;
	}
}

if ( ! function_exists( '_prime_post_caches' ) ) {
	function _prime_post_caches( $ids, $update_term_cache = true, $update_meta_cache = true ) {
		unset( $ids, $update_term_cache, $update_meta_cache );
	}
}

if ( ! function_exists( 'wp_cache_flush_runtime' ) ) {
	function wp_cache_flush_runtime() {
		++$GLOBALS['hunch_catalog_test']['runtime_flushes'];
		if ( isset( $GLOBALS['hunch_catalog_test']['on_runtime_flush'] ) && is_callable( $GLOBALS['hunch_catalog_test']['on_runtime_flush'] ) ) {
			call_user_func( $GLOBALS['hunch_catalog_test']['on_runtime_flush'] );
		}
		return true;
	}
}

if ( ! function_exists( 'wp_cache_delete' ) ) {
	function wp_cache_delete( $key, $group = '' ) {
		unset( $key, $group );
		return true;
	}
}

if ( ! function_exists( 'wp_next_scheduled' ) ) {
	function wp_next_scheduled( $hook ) {
		if ( empty( $GLOBALS['hunch_catalog_test']['cron'][ $hook ] ) ) {
			return false;
		}
		return min( $GLOBALS['hunch_catalog_test']['cron'][ $hook ] );
	}
}

if ( ! function_exists( 'wp_schedule_single_event' ) ) {
	function wp_schedule_single_event( $timestamp, $hook ) {
		$timestamp = (int) $timestamp;
		// Mirror WP core's 10-minute duplicate-event suppression for the same hook and args.
		if ( ! empty( $GLOBALS['hunch_catalog_test']['cron'][ $hook ] ) ) {
			foreach ( $GLOBALS['hunch_catalog_test']['cron'][ $hook ] as $existing ) {
				if ( abs( $existing - $timestamp ) <= 10 * MINUTE_IN_SECONDS ) {
					return false;
				}
			}
		}
		$GLOBALS['hunch_catalog_test']['cron'][ $hook ][] = $timestamp;
		sort( $GLOBALS['hunch_catalog_test']['cron'][ $hook ], SORT_NUMERIC );
		return true;
	}
}

if ( ! function_exists( 'wp_clear_scheduled_hook' ) ) {
	function wp_clear_scheduled_hook( $hook ) {
		unset( $GLOBALS['hunch_catalog_test']['cron'][ $hook ] );
		++$GLOBALS['hunch_catalog_test']['cron_clears'];
		return 1;
	}
}

if ( ! function_exists( 'wp_generate_password' ) ) {
	function wp_generate_password( $length = 12, $special_chars = true ) {
		unset( $special_chars );
		return substr( bin2hex( random_bytes( max( 1, (int) ceil( $length / 2 ) ) ) ), 0, $length );
	}
}

if ( ! function_exists( 'wp_upload_dir' ) ) {
	function wp_upload_dir( $time = null, $create_dir = true ) {
		unset( $time, $create_dir );
		return array(
			'basedir' => $GLOBALS['hunch_catalog_test']['uploads_dir'],
			'baseurl' => 'https://example.com/wp-content/uploads',
		);
	}
}

if ( ! function_exists( 'set_url_scheme' ) ) {
	function set_url_scheme( $url ) {
		return (string) $url;
	}
}

if ( ! function_exists( 'wp_mkdir_p' ) ) {
	function wp_mkdir_p( $target ) {
		return is_dir( $target ) || @mkdir( $target, 0755, true );
	}
}

if ( ! function_exists( 'wp_delete_file' ) ) {
	function wp_delete_file( $file ) {
		if ( is_file( $file ) ) {
			unlink( $file );
		}
	}
}

if ( ! function_exists( 'wp_json_encode' ) ) {
	function wp_json_encode( $data, $options = 0, $depth = 512 ) {
		return json_encode( $data, $options, $depth );
	}
}

if ( ! function_exists( 'apply_filters' ) ) {
	function apply_filters( $hook, $value, ...$args ) {
		if ( ! empty( $GLOBALS['hunch_catalog_test']['filters'][ $hook ] ) ) {
			foreach ( $GLOBALS['hunch_catalog_test']['filters'][ $hook ] as $callback ) {
				$value = call_user_func( $callback, $value, ...$args );
			}
		}
		return $value;
	}
}

if ( ! function_exists( 'has_filter' ) ) {
	function has_filter( $hook, $callback = false ) {
		unset( $callback );
		return ! empty( $GLOBALS['hunch_catalog_test']['filters'][ $hook ] );
	}
}

if ( ! function_exists( 'add_action' ) ) {
	function add_action( $hook, $callback, $priority = 10, $accepted_args = 1 ) {
		$GLOBALS['hunch_catalog_test']['actions'][] = array( $hook, $callback, $priority, $accepted_args );
		return true;
	}
}

if ( ! function_exists( 'add_filter' ) ) {
	function add_filter( $hook, $callback, $priority = 10, $accepted_args = 1 ) {
		unset( $priority, $accepted_args );
		$GLOBALS['hunch_catalog_test']['filters'][ $hook ][] = $callback;
		return true;
	}
}

if ( ! function_exists( 'strip_shortcodes' ) ) {
	function strip_shortcodes( $content ) {
		return (string) $content;
	}
}

if ( ! function_exists( 'get_the_title' ) ) {
	function get_the_title( $post ) {
		$post = get_post( $post );
		return $post ? $post->post_title : '';
	}
}

if ( ! function_exists( 'get_the_terms' ) ) {
	function get_the_terms( $post, $taxonomy ) {
		unset( $post, $taxonomy );
		return array();
	}
}

if ( ! function_exists( 'get_the_category' ) ) {
	function get_the_category( $post_id ) {
		return isset( $GLOBALS['hunch_catalog_test']['categories'][ (int) $post_id ] )
			? $GLOBALS['hunch_catalog_test']['categories'][ (int) $post_id ]
			: array();
	}
}

if ( ! function_exists( 'get_cat_ID' ) ) {
	function get_cat_ID( $cat_name ) { // phpcs:ignore WordPress.NamingConventions.ValidFunctionName.FunctionNameInvalid -- matches WP core.
		unset( $cat_name );
		return 0;
	}
}

if ( ! function_exists( 'get_the_post_thumbnail_url' ) ) {
	function get_the_post_thumbnail_url( $post, $size = 'post-thumbnail' ) {
		unset( $size );
		$post = get_post( $post );
		if ( ! $post ) {
			return false;
		}
		return isset( $GLOBALS['hunch_catalog_test']['thumbnails'][ $post->ID ] )
			? $GLOBALS['hunch_catalog_test']['thumbnails'][ $post->ID ]
			: false;
	}
}

if ( ! function_exists( 'get_permalink' ) ) {
	function get_permalink( $post ) {
		$post = get_post( $post );
		return 'https://example.com/?p=' . ( $post ? $post->ID : 0 );
	}
}

if ( ! function_exists( 'get_post_time' ) ) {
	function get_post_time( $format, $gmt, $post ) {
		unset( $format, $gmt );
		$post = get_post( $post );
		return $post ? $post->timestamp : 0;
	}
}

if ( ! function_exists( 'get_the_date' ) ) {
	function get_the_date( $format, $post ) {
		unset( $format, $post );
		return 'Nov 14, 2023';
	}
}

if ( ! function_exists( 'wp_list_pluck' ) ) {
	function wp_list_pluck( $items, $field ) {
		$out = array();
		foreach ( $items as $item ) {
			$out[] = is_object( $item ) ? $item->$field : $item[ $field ];
		}
		return $out;
	}
}

if ( ! function_exists( 'current_user_can' ) ) {
	function current_user_can( $cap, ...$args ) {
		$entry = isset( $GLOBALS['hunch_catalog_test']['caps'][ $cap ] )
			? $GLOBALS['hunch_catalog_test']['caps'][ $cap ]
			: false;
		if ( is_callable( $entry ) ) {
			return (bool) call_user_func( $entry, ...$args );
		}
		return ! empty( $entry );
	}
}

if ( ! function_exists( 'get_current_screen' ) ) {
	function get_current_screen() {
		return $GLOBALS['hunch_catalog_test']['screen'];
	}
}

if ( ! function_exists( 'admin_url' ) ) {
	function admin_url( $path = '' ) {
		return 'https://example.com/wp-admin/' . ltrim( $path, '/' );
	}
}

if ( ! function_exists( 'esc_html' ) ) {
	function esc_html( $text ) {
		return htmlspecialchars( (string) $text, ENT_QUOTES, 'UTF-8' );
	}
}

if ( ! function_exists( 'esc_html__' ) ) {
	function esc_html__( $text, $domain = 'default' ) {
		unset( $domain );
		return esc_html( $text );
	}
}

if ( ! function_exists( 'esc_html_e' ) ) {
	function esc_html_e( $text, $domain = 'default' ) {
		unset( $domain );
		echo esc_html( $text );
	}
}

if ( ! function_exists( 'esc_attr' ) ) {
	function esc_attr( $text ) {
		return htmlspecialchars( (string) $text, ENT_QUOTES, 'UTF-8' );
	}
}

if ( ! function_exists( 'esc_attr__' ) ) {
	function esc_attr__( $text, $domain = 'default' ) {
		unset( $domain );
		return esc_attr( $text );
	}
}

if ( ! function_exists( 'esc_url' ) ) {
	function esc_url( $url ) {
		$url = trim( (string) $url );
		if ( '' === $url ) {
			return '';
		}
		if ( preg_match( '/^[a-z][a-z0-9+.-]*:/i', $url ) && ! preg_match( '/^https?:/i', $url ) ) {
			return '';
		}
		return htmlspecialchars( $url, ENT_QUOTES, 'UTF-8' );
	}
}

if ( ! function_exists( '__' ) ) {
	function __( $text, $domain = 'default' ) {
		unset( $domain );
		return $text;
	}
}

if ( ! function_exists( '_n' ) ) {
	function _n( $single, $plural, $number, $domain = 'default' ) {
		unset( $domain );
		return 1 === (int) $number ? $single : $plural;
	}
}

if ( ! function_exists( 'is_singular' ) ) {
	function is_singular() {
		return array_key_exists( 'is_singular', $GLOBALS['hunch_catalog_test'] )
			? (bool) $GLOBALS['hunch_catalog_test']['is_singular']
			: true;
	}
}

if ( ! function_exists( 'in_the_loop' ) ) {
	function in_the_loop() {
		return true;
	}
}

if ( ! function_exists( 'is_main_query' ) ) {
	function is_main_query() {
		return true;
	}
}

if ( ! function_exists( 'get_the_ID' ) ) {
	function get_the_ID() { // phpcs:ignore WordPress.NamingConventions.ValidFunctionName.FunctionNameInvalid -- matches WP core.
		$post = $GLOBALS['hunch_catalog_test']['current_post'];
		return $post instanceof WP_Post ? $post->ID : false;
	}
}

if ( ! function_exists( 'get_queried_object' ) ) {
	function get_queried_object() {
		return array_key_exists( 'queried_object', $GLOBALS['hunch_catalog_test'] )
			? $GLOBALS['hunch_catalog_test']['queried_object']
			: $GLOBALS['hunch_catalog_test']['current_post'];
	}
}

if ( ! function_exists( 'wp_unique_id' ) ) {
	function wp_unique_id( $prefix = '' ) {
		static $id_counter = 0;
		return $prefix . (string) ++$id_counter;
	}
}

if ( ! function_exists( 'wp_print_inline_script_tag' ) ) {
	function wp_print_inline_script_tag( $data, $attributes = array() ) {
		unset( $attributes );
		echo '<script>' . $data . "</script>\n";
	}
}

if ( ! function_exists( 'get_block_wrapper_attributes' ) ) {
	function get_block_wrapper_attributes( $extra_attributes = array() ) {
		$parts = array();
		foreach ( $extra_attributes as $name => $value ) {
			$parts[] = $name . '="' . esc_attr( $value ) . '"';
		}
		return implode( ' ', $parts );
	}
}

if ( ! function_exists( 'wp_enqueue_style' ) ) {
	function wp_enqueue_style( $handle ) {
		$GLOBALS['hunch_catalog_test']['styles'][] = $handle;
	}
}

if ( ! function_exists( 'wp_enqueue_script' ) ) {
	function wp_enqueue_script( $handle ) {
		$GLOBALS['hunch_catalog_test']['scripts'][] = $handle;
	}
}

if ( ! function_exists( 'rest_ensure_response' ) ) {
	function rest_ensure_response( $response ) {
		return $response;
	}
}

if ( ! function_exists( 'sanitize_key' ) ) {
	function sanitize_key( $key ) {
		return preg_replace( '/[^a-z0-9_\-]/', '', strtolower( (string) $key ) );
	}
}

if ( ! function_exists( 'plugins_url' ) ) {
	function plugins_url( $path = '', $plugin = '' ) {
		unset( $plugin );
		return 'https://example.com/wp-content/plugins/hunch/' . ltrim( $path, '/' );
	}
}

if ( ! function_exists( 'wp_register_script' ) ) {
	function wp_register_script( $handle, $src, $deps = array(), $ver = false, $args = array() ) {
		$GLOBALS['hunch_catalog_test']['registered_scripts'][ $handle ] = array(
			'src'  => $src,
			'deps' => $deps,
			'ver'  => $ver,
			'args' => $args,
		);
		return true;
	}
}

if ( ! function_exists( 'wp_add_inline_script' ) ) {
	function wp_add_inline_script( $handle, $data, $position = 'after' ) {
		$GLOBALS['hunch_catalog_test']['inline_scripts'][] = array( $handle, $data, $position );
		return true;
	}
}

if ( ! function_exists( 'wp_set_script_translations' ) ) {
	function wp_set_script_translations( $handle, $domain = 'default', $path = '' ) {
		unset( $path );
		$GLOBALS['hunch_catalog_test']['script_translations'][ $handle ] = $domain;
		return true;
	}
}

if ( ! function_exists( 'wp_register_style' ) ) {
	function wp_register_style( $handle, $src, $deps = array(), $ver = false, $media = 'all' ) {
		unset( $media );
		$GLOBALS['hunch_catalog_test']['registered_styles'][ $handle ] = array(
			'src'  => $src,
			'deps' => $deps,
			'ver'  => $ver,
		);
		return true;
	}
}

if ( ! function_exists( 'wp_register_block_metadata_collection' ) ) {
	function wp_register_block_metadata_collection( $path, $manifest ) {
		$GLOBALS['hunch_catalog_test']['block_events'][]      = 'collection';
		$GLOBALS['hunch_catalog_test']['block_collections'][] = array( $path, $manifest );
	}
}

if ( ! function_exists( 'register_block_type_from_metadata' ) ) {
	function register_block_type_from_metadata( $file_or_folder, $args = array() ) {
		$GLOBALS['hunch_catalog_test']['block_events'][]      = 'block:' . basename( $file_or_folder );
		$GLOBALS['hunch_catalog_test']['registered_blocks'][] = array(
			'path' => $file_or_folder,
			'args' => $args,
		);
		return true;
	}
}

if ( ! function_exists( 'get_bloginfo' ) ) {
	function get_bloginfo( $show = '', $filter = 'raw' ) {
		unset( $filter );
		if ( isset( $GLOBALS['hunch_catalog_test']['bloginfo'][ $show ] ) ) {
			return (string) $GLOBALS['hunch_catalog_test']['bloginfo'][ $show ];
		}
		return 'name' === $show ? 'Test Site' : '';
	}
}
