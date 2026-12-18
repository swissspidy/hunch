<?php
/**
 * Plugin Name:       Hunch
 * Plugin URI:        https://github.com/swissspidy/hunch
 * Description:       Related posts and "for you" lists ranked in the visitor's browser. The visitor's interests stay on their device.
 * Version:           0.1.0
 * Requires at least: 6.5
 * Tested up to:      7.1
 * Requires PHP:      7.4
 * Author:            Pascal Birchler
 * Author URI:        https://pascalbirchler.com
 * License:           Apache-2.0
 * License URI:       https://www.apache.org/licenses/LICENSE-2.0
 * Text Domain:       hunch
 * Update URI:        false
 *
 * @package Hunch
 */

defined( 'ABSPATH' ) || exit;

define( 'HUNCH_VERSION', '0.1.0' );
define( 'HUNCH_UPDATE_URI', '' );
define( 'HUNCH_FILE', __FILE__ );
define( 'HUNCH_DIR', __DIR__ );

require_once __DIR__ . '/includes/class-hunch-format.php';
require_once __DIR__ . '/includes/class-hunch-shard.php';
require_once __DIR__ . '/includes/class-hunch-writer.php';
require_once __DIR__ . '/includes/class-hunch-settings.php';
require_once __DIR__ . '/includes/class-hunch-consent.php';
require_once __DIR__ . '/includes/class-hunch-catalog.php';
require_once __DIR__ . '/includes/class-hunch-rest.php';
require_once __DIR__ . '/includes/class-hunch-admin.php';
require_once __DIR__ . '/includes/class-hunch-front.php';
require_once __DIR__ . '/includes/class-hunch-health.php';
require_once __DIR__ . '/includes/class-hunch-updater.php';

Hunch_Catalog::init();
Hunch_Consent::init();
Hunch_Rest::init();
Hunch_Admin::init();
Hunch_Front::init();
Hunch_Health::init();
Hunch_Updater::init();

if ( defined( 'WP_CLI' ) && WP_CLI ) {
	require_once __DIR__ . '/includes/class-hunch-cli.php';
	WP_CLI::add_command( 'hunch', 'Hunch_CLI' );
}

register_deactivation_hook( __FILE__, array( 'Hunch_Catalog', 'deactivate' ) );
