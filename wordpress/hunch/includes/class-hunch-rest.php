<?php
/**
 * REST routes for the editor's browser and the `hunch` CLI (`hunch/v1`). Every route needs an
 * authenticated user with the right capability (cookie + `wp_rest` nonce in wp-admin, or an
 * Application Password from scripts and the CLI).
 *
 * @package Hunch
 */

defined( 'ABSPATH' ) || exit;

/**
 * The REST controller.
 */
final class Hunch_Rest {

	const NAMESPACE_V1 = 'hunch/v1';

	/**
	 * Hooks.
	 */
	public static function init() {
		add_action( 'rest_api_init', array( __CLASS__, 'routes' ) );
	}

	/**
	 * Registers the routes.
	 */
	public static function routes() {
		$id = array(
			'id' => array(
				'type'     => 'integer',
				'minimum'  => 1,
				'required' => true,
			),
		);
		register_rest_route(
			self::NAMESPACE_V1,
			'/posts/(?P<id>\d+)/input',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( __CLASS__, 'get_input' ),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'args'                => $id,
			)
		);
		register_rest_route(
			self::NAMESPACE_V1,
			'/posts/(?P<id>\d+)/vector',
			array(
				'methods'             => WP_REST_Server::EDITABLE,
				'callback'            => array( __CLASS__, 'put_vector' ),
				'permission_callback' => array( __CLASS__, 'can_edit_post' ),
				'args'                => $id + array(
					'hash'   => array(
						'type'     => 'string',
						'pattern'  => '^[0-9a-f]{64}$',
						'required' => true,
					),
					'vector' => array(
						'type'      => 'string',
						'required'  => true,
						'maxLength' => 65536,
					),
				),
			)
		);
		register_rest_route(
			self::NAMESPACE_V1,
			'/pending',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( __CLASS__, 'get_pending' ),
				'permission_callback' => array( __CLASS__, 'can_manage' ),
				'args'                => array(
					'after' => array(
						'type'    => 'integer',
						'minimum' => 0,
						'default' => 0,
					),
					'limit' => array(
						'type'    => 'integer',
						'minimum' => 1,
						'maximum' => 50,
						'default' => 8,
					),
				),
			)
		);
		register_rest_route(
			self::NAMESPACE_V1,
			'/status',
			array(
				'methods'             => WP_REST_Server::READABLE,
				'callback'            => array( __CLASS__, 'get_status' ),
				'permission_callback' => array( __CLASS__, 'can_manage' ),
			)
		);
		register_rest_route(
			self::NAMESPACE_V1,
			'/regenerate',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( __CLASS__, 'post_regenerate' ),
				'permission_callback' => array( __CLASS__, 'can_manage' ),
			)
		);
	}

	/**
	 * The user may edit the post, and it is of an indexed type.
	 *
	 * @param WP_REST_Request $request The request.
	 * @return bool
	 */
	public static function can_edit_post( WP_REST_Request $request ) {
		$post = get_post( (int) $request['id'] );
		return $post instanceof WP_Post
			&& current_user_can( 'edit_post', $post->ID )
			&& in_array( $post->post_type, (array) Hunch_Settings::get( 'post_types' ), true );
	}

	/**
	 * The user manages the site's settings.
	 *
	 * @return bool
	 */
	public static function can_manage() {
		return current_user_can( 'manage_options' );
	}

	/**
	 * The model input of a post, for the browser to embed.
	 *
	 * @param WP_REST_Request $request The request.
	 * @return WP_REST_Response
	 */
	public static function get_input( WP_REST_Request $request ) {
		$post       = get_post( (int) $request['id'] );
		$input      = Hunch_Catalog::input( $post );
		$indexed    = Hunch_Catalog::is_indexed( $post );
		$embeddable = $indexed
			|| ( 'future' === $post->post_status
				&& '' === $post->post_password
				&& in_array( $post->post_type, (array) Hunch_Settings::get( 'post_types' ), true ) );
		return rest_ensure_response(
			array(
				'id'         => $post->ID,
				'input'      => $input['input'],
				'hash'       => $input['hash'],
				'indexed'    => $indexed,
				'embeddable' => $embeddable,
				'current'    => Hunch_Catalog::is_current( $post, $input['hash'] ),
				'model'      => Hunch_Catalog::model_info(),
			)
		);
	}

	/**
	 * Stores a vector the browser or CLI made from the post's current input.
	 *
	 * @param WP_REST_Request $request The request.
	 * @return WP_REST_Response|WP_Error
	 */
	public static function put_vector( WP_REST_Request $request ) {
		$post  = get_post( (int) $request['id'] );
		$input = Hunch_Catalog::input( $post );
		if ( ! hash_equals( $input['hash'], (string) $request['hash'] ) ) {
			return new WP_Error( 'hunch_stale_input', __( 'The post changed while it was embedded.', 'hunch' ), array( 'status' => 409 ) );
		}
		$bytes = Hunch_Catalog::check_vector( $request['vector'] );
		if ( is_wp_error( $bytes ) ) {
			return $bytes;
		}
		if ( ! Hunch_Catalog::store( $post, $input['hash'], $bytes ) ) {
			return new WP_Error( 'hunch_store_failed', __( 'The vector could not be stored.', 'hunch' ), array( 'status' => 500 ) );
		}
		return rest_ensure_response(
			array(
				'id'     => $post->ID,
				'stored' => true,
			)
		);
	}

	/**
	 * Posts that need a vector, with the site's active model.
	 *
	 * @param WP_REST_Request $request The request.
	 * @return WP_REST_Response
	 */
	public static function get_pending( WP_REST_Request $request ) {
		return rest_ensure_response(
			array( 'model' => Hunch_Catalog::model_info() )
			+ Hunch_Catalog::pending( (int) $request['after'], (int) $request['limit'] )
		);
	}

	/**
	 * Counts and the last build.
	 *
	 * @return WP_REST_Response
	 */
	public static function get_status() {
		return rest_ensure_response( Hunch_Catalog::status() );
	}

	/**
	 * Writes the manifest and shards now, scheduling a retry if the write fails.
	 *
	 * @return WP_REST_Response|WP_Error
	 */
	public static function post_regenerate() {
		$state = Hunch_Catalog::regenerate_now();
		return is_wp_error( $state ) ? $state : rest_ensure_response( $state );
	}
}
