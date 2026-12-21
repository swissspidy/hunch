=== Hunch ===
Contributors: swissspidy
Tags: related posts, recommendations, personalization, privacy, embeddings
Requires at least: 7.2
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 0.1.0
License: Apache-2.0
License URI: https://www.apache.org/licenses/LICENSE-2.0

Related posts and "for you" lists ranked in the visitor's browser. The visitor's interests never leave their device.

== Description ==

Hunch ranks your posts in the visitor's browser. Related posts are ranked by meaning, not by shared tags. With the visitor's consent, a "for you" list follows what they read on your site. That reading history stays in their browser: nothing about the visitor is sent to your server or anyone else.

How it works:

1. **Embedding happens in a background worker in your browser, in wp-admin.** When you publish, schedule or update a post in the block editor, a Web Worker in your browser turns it into a vector with EmbeddingGemma, an open embedding model, without freezing the editor. Your server runs no model and needs no Node.js. The post's text goes from your site to your browser and nowhere else. The vector (about 3 KB) is stored with the post.
2. **Your site publishes the vectors as static files** in `wp-content/uploads/hunch/`: a small `manifest.json` and one shard per category. They are rewritten shortly after a post is published, updated or trashed.
3. **On your pages**, the plugin renders normal lists of your own posts: the newest posts in the same category after each post, and the newest posts in the "For you" and "Since your last visit" blocks. In the visitor's browser, Hunch's script (12 KB, gzipped) re-ranks them in idle time, slot for slot. Nothing moves on the page.

The vectors are the same as those the Hunch command-line tool (`npx @swissspidy/hunch build`) makes from your RSS feed with the same model, so you can switch between the two.

= Blocks =

* **Related posts (Hunch)**: posts similar to the current one. Also added after every post's content automatically, unless you turn that off.
* **For you (Hunch)**: the newest posts, re-ranked for the visitor once they agreed and read a few posts.
* **Since your last visit (Hunch)**: posts published since a returning visitor's previous visit, ranked for them with their consent, with an optional one-line summary where the browser has a built-in Summarizer. Shows the newest posts otherwise.
* **Personalization controls (Hunch)**: lets visitors turn personalization on (when you leave consent to them or to the WP Consent API), pause it, export what is stored, or forget it all. Put it on your privacy page.

= Consent =

Storing a reading history on the visitor's device may need their consent (in the EU, under the ePrivacy Directive), even though it never leaves the device. Under Settings → Hunch, choose how the plugin learns whether the visitor agreed:

* **The visitor turns it on** in the personalization controls block (the default).
* **A cookie** your consent manager sets, such as `hunch_consent=yes`.
* **A JavaScript function** your consent manager provides, returning true or a promise of true.
* **WP Consent API** (recommended when a consent manager supports it): the "preferences" category. The privacy controls block then sets that category in your consent manager, so the block and the cookie banner agree, and withdrawing it deletes what was stored. Hunch registers with the API and describes what it stores, so your consent manager can list it in its cookie policy. Without a consent manager that sets a consent type, the API reports consent for every visitor; Hunch then waits for the visitor's own "allow" from the privacy controls block instead, and the settings screen says so.
* **Always on**, where no consent is needed, or **off** (related posts only).

The plugin asks before every read or write. Related posts use no visitor data and work without consent.

== Installation ==

1. Upload the plugin and activate it.
2. Go to Settings → Hunch and click **Build index**. Keep the tab open: your browser downloads the model once (about 300 MB, or 195 MB with the experimental q4 weights; then cached) and embeds every published post. You can stop and continue later.
3. From then on, publishing or scheduling in the block editor embeds the post in your browser. A scheduled post's vector is saved provisionally and added to the index once the post is published (or discarded if the post changes before then without being embedded again). Posts published or edited another way (the classic editor, WP-CLI, the REST API, an import, or a scheduled post that goes live without a current vector) keep the fallback list or their previous vector until they are embedded: administrators see a notice on the Dashboard and post list linking to **Build index**, or you can embed them from the command line once published (see the FAQ).

The manifest should be served with a short cache lifetime and the shards with a long one. On Apache, the plugin writes an `.htaccess` file for this. On nginx:

    location /wp-content/uploads/hunch/ {
        location ~ manifest\.json$ { add_header Cache-Control "public, max-age=300"; }
        location ~ \.hunch$ { add_header Cache-Control "public, max-age=31536000, immutable"; }
    }

== Frequently Asked Questions ==

= Does my server send anything anywhere? =

No post text or visitor data leaves your site. On the front end, PHP makes no external requests; in wp-admin, nightly builds downloaded from GitHub Pages check `https://swissspidy.github.io/hunch/wordpress/update.json` for newer builds (local builds and git checkouts do not). When you embed posts in wp-admin, your browser loads Transformers.js (from jsDelivr by default; the `hunch_transformers_url` filter points it at a copy you host yourself) and the model's weights from the Hugging Face Hub. Those requests carry no post text.

= How do I update the index from WP-CLI or the REST API? =

PHP does not run EmbeddingGemma, so embedding runs in Node.js (24+) on your own machine or in CI with `@swissspidy/hunch` and `@huggingface/transformers` installed; your WordPress server stays PHP-only.

With WP-CLI, the plugin adds `wp hunch status`, `pending`, `input <id>`, `import [<file>] [--regenerate]` and `regenerate`. Pipe inputs through `hunch embed` (locally or over SSH):

    wp hunch pending --all --format=json | npx hunch embed | wp hunch import - --regenerate
    wp hunch input 42 | npx hunch embed | wp hunch import - --regenerate

Over the REST API, use a WordPress Application Password (HTTPS, or `http://localhost` for local sites):

    HUNCH_WP_USER=you HUNCH_WP_PASSWORD=xxxx npx hunch wp-sync --site https://example.com

Pass `--post <id>` to sync specific posts (and `--no-regenerate` if the user lacks `manage_options`). Unpublishing, trashing or force-deleting a post needs no embedding; Hunch schedules a rebuild in 30 seconds, or run `wp hunch regenerate` to write the files right away.

= Can I see whether visitors click the recommendations? =

Hunch sends nothing, so it can't count clicks itself. The lists fire a `hunch:click` event in the page when a visitor clicks a post, with the list (`hunch-related`, `hunch-for-you` or `hunch-digest`), the post's position and whether the list was personalized. Forward it to the analytics you already use, for example with a small script in your theme: `document.addEventListener('hunch:click', ({ detail }) => plausible('Recommendation click', { props: { list: detail.list, position: detail.position } }));`. The `hunch:ready` event marks a list as shown.

= Does it work with Polylang? =

Yes. With Polylang active, each language gets its own index in `wp-content/uploads/hunch/<language>/`, and the lists only show posts in the language of the page: related posts never suggest a post in another language, nor the post's own translation. Posts of types Polylang doesn't translate appear in every language. Vectors are per post, so turning Polylang on or off, or adding or removing a language, rewrites the files without embedding anything again (shortly after the next visit to wp-admin).

= What does the visitor's browser download? =

Hunch's script, `manifest.json` and the shards it needs, all from your site. About 260 KB per 1,000 posts, gzipped, at the default 256 dimensions.

= What happens if I change the model, dimensions or categories? =

Changing the dimensions, quantization or sections rewrites the files from the stored vectors, with no new embedding. A new plugin version with another model, or switching **Model weights** between q8 and q4, needs a new **Build index**: until it finishes, the lists show your newest posts. Visitors' histories survive both: they are kept as post ids, and the profile is recomputed from the new vectors.

= What is stored on the visitor's device? =

A list of signals: the post's id, the kind (view, click, dwell, follow, hide), a weight and a time, in the site's IndexedDB database `hunch`. At most 2,000 signals, none older than 180 days.

= What does deleting the plugin remove? =

Its settings, the stored vectors and the files in `wp-content/uploads/hunch/` (with Polylang, every language's), on every site of a network. Visitors' reading histories are in their own browsers: the personalization controls' "Forget" deletes them.

== Hooks ==

* `hunch_is_indexed` (filter): whether a post belongs in the catalog.
* `hunch_post_text` (filter): the plain text a post is embedded from.
* `hunch_post_section` (filter): a post's section; the default is its primary category.
* `hunch_item` (filter): a post as published in the shards (`id`, `url`, `title`, `section`, `tags`, `date`, `image`, `popularity`).
* `hunch_transformers_url` (filter): where wp-admin loads Transformers.js from.

== Changelog ==

= 0.1.0 =

* First version: embedding in the editor's browser, related posts, "for you", personalization controls.
