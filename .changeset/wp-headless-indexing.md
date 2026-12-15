---
'@swissspidy/hunch': minor
---

Two new CLI commands for updating a WordPress site's Hunch index without opening wp-admin: `hunch wp-sync` embeds pending or named posts over the plugin's `hunch/v1` REST API (using a WordPress Application Password in `HUNCH_WP_PASSWORD`), and `hunch embed` turns JSON post inputs from stdin or `--input` into base64 little-endian float32 vectors for piping between `wp hunch pending` / `wp hunch input` and `wp hunch import`. Both match the site's reported model and verify each input hash before loading the model.
