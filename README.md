# Hunch

First-party, on-device personalization for websites. Hunch ranks your catalog in the
visitor's browser: related items, "for you" modules and "since your last visit" digests. Your
build step publishes a vector for each item, and the browser ranks them with plain arithmetic:
the ranking runs no model. There is no server-side profile, and nothing about the visitor
leaves the device.

**Website:** [swissspidy.github.io/hunch](https://swissspidy.github.io/hunch/), with the
[demo](https://swissspidy.github.io/hunch/demo/).

**Status: milestones 1–5.** The CLI builds a manifest and vector
shards from a feed. The client ranks related items, and, with the site's consent, "for you"
and "since your last visit" from signals kept on the device, with `explain()` and the
visitor's controls. See the [roadmap](#roadmap). The format,
the signals and the ranking function are specified in
[ADR 0001](docs/adr/0001-format-signals-ranking.md), and personalization in the client in
[ADR 0003](docs/adr/0003-personalization-client.md).

## How it works

1. **At build time**, `hunch build` reads your catalog (RSS/Atom, JSON, a sitemap, or your own
   loader) and embeds every item with a pinned open model. The default is
   [EmbeddingGemma](https://ai.google.dev/gemma/docs/embeddinggemma) through Transformers.js. It
   writes `manifest.json` and content-hashed binary shards split by section: 256-dimensional
   int8 vectors, about 260 KB gzipped per 1,000 items (about 130 KB at 128 dimensions).
2. **In the browser**, the client (9.1 KB gzipped, no dependencies) fetches the manifest and
   only the shards it needs, which cache immutably; returning readers download only shards that
   changed ([ADR 0012](docs/adr/0012-stable-shards.md)). It ranks by cosine similarity, a small
   recency boost and diversity (MMR), with a small WebAssembly SIMD kernel (and a JavaScript
   fallback where WebAssembly can't run, such as under a Content Security Policy without
   `'wasm-unsafe-eval'`). For "for you", similarity is to a profile derived from the visitor's
   signals (what they read, followed or hid), which stay in the site's own IndexedDB.
3. **On the page**, the server renders a normal, non-personalized list. `<hunch-related>` and
   `<hunch-for-you>` swap its entries in idle time, slot for slot, with no layout shift.

**Where it fits:** Hunch's sweet spot is roughly **50 to 5,000 items**—blogs, documentation
sites and independent publications. At 500 to 5,000 items, the catalog is about 130 KB to
1.3 MB gzipped across section shards (same-section related posts with a section hint fetch only
that section's shards), and ranking takes 1 to 4 ms. Beyond ~10,000 items, network transfer
dominates—100,000 items is about 26.5 MB gzipped even though the SIMD kernel ranks it in milliseconds
([ADR 0010](docs/adr/0010-columnar-catalog-simd.md),
[ADR 0011](docs/adr/0011-shard-columns.md)). At that scale, server-side retrieval makes more
sense than shipping the whole catalog to the browser.

## Quick start

Install the package, and Transformers.js for the build step:

```sh
npm install @swissspidy/hunch
npm install --save-dev @huggingface/transformers
```

Build the vectors from your feed into your public directory:

```sh
npx hunch build --source https://example.com/feed.xml --out public/hunch
```

The first build downloads the model (about 300 MB, once). Later builds embed only new or
changed items, from `.hunch-cache/`. Commit that directory and CI rebuilds without the model.

On an article page, render the fallback list as you would anyway, and wrap it:

```html
<script src="/hunch.global.js" defer></script>
<!-- copy it from node_modules/@swissspidy/hunch/dist/hunch.global.js, or bundle the module -->

<hunch-related manifest="/hunch/manifest.json" item="sourdough-starter" section="Food">
  <ol>
    <li data-hunch-slot data-hunch-id="rye-bread">
      <a href="/food/rye-bread/"><span data-hunch-title>Dense, dark rye bread</span></a>
      <span data-hunch-section>Food</span> · <time data-hunch-date>Oct 9, 2026</time>
    </li>
    <!-- … one slot per item to show -->
  </ol>
</hunch-related>
```

`item` is the item's id in the catalog: the feed item's `guid`, or its link. Give the slots a
fixed height and clamp titles to a fixed number of lines (see
[`demo/style.css`](demo/style.css)). If your CSS removes the list's markers
(`list-style: none`), add `role="list"` to it: Safari then no longer reports it as a list. Each slot is replaced by a copy of itself with the related
item's link, title, section, date and image, so nothing moves. If the manifest can't be
loaded, or the item isn't in the catalog yet (no related items), the fallback stays. The
element sets `data-hunch-state` to `loading`, `ready` or `error`, and fires `hunch:ready` with
the recommendations.

### "For you"

Personalization stays off until the site says the visitor agreed. Set the consent hook before
the script, record views on article pages, and wrap a list in the site's own order (the cold
start) on the home page:

```html
<script>
  window.HunchConfig = { consent: () => myConsentManager.allows('personalization') };
</script>
<script src="/hunch.global.js" defer></script>

<!-- On an article page: records the view, and dwell time from 10 seconds on. -->
<hunch-page manifest="/hunch/manifest.json" item="sourdough-starter"></hunch-page>

<!-- On the home page: the editors' picks, replaced once the visitor has a profile. -->
<hunch-for-you manifest="/hunch/manifest.json">
  <ol>
    <li data-hunch-slot data-hunch-id="night-train-alps">…</li>
    <!-- … -->
  </ol>
</hunch-for-you>
```

Without consent nothing is stored (not even an empty database) and the list never changes.
With consent, items the visitor has read are left out, hidden items never come back, and the
profile takes over gradually as signals accumulate. `HunchConfig.manifest` sets the manifest
of components that have no `manifest` attribute.

### The client

```js
import { Hunch } from '@swissspidy/hunch';

const hunch = await Hunch.load({
  manifest: '/hunch/manifest.json',
  consent: () => myConsentManager.allows('personalization'), // asked before every read or write
});

await hunch.related('sourdough-starter', { n: 4, sections: 'same' }); // no visitor data
hunch.observe('sourdough-starter'); // a view now, dwell time as the page is left
await hunch.record('follow', 'rye-bread'); // or 'hide', 'click', 'view', 'dwell'
await hunch.recommend({ n: 4 }); // "for you"
await hunch.rank(['a', 'b', 'c']); // reorder a server-rendered list
await hunch.explain('cold-brew'); // { similarity, confidence, because: [{ id, title, share }], … }

// The visitor's controls
await hunch.pause(); // and resume(), paused()
await hunch.export(); // { format: 'hunch/signals', signals: [{ itemId, kind, weight, at }] }
await hunch.forget(); // deletes everything; forget(itemId) one item's signals
```

The [API reference](https://swissspidy.github.io/hunch/api/) documents every entry point:
the client, `/elements`, `/digest`, `/query`, `/format`, `/build` and `/astro`.

Every result has `why`: `similarity`, `relevance`, `recency`, `prior`, `redundancy`,
`confidence`, `similarityShare` (how much of the score the profile accounts for: low means an
editors' pick) and `because` (the visitor's items it leans on).

### "Since your last visit"

`<hunch-digest>` shows what was published since the visitor's previous visit (with consent),
ranked by their interests. Where the browser has a built-in Summarizer with its on-device model,
it also writes a one-line summary. Elsewhere the placeholder stays:

```html
<hunch-digest manifest="/hunch/manifest.json">
  <p data-hunch-summary>The latest articles.</p>
  <ol>
    <li data-hunch-slot data-hunch-id="newest-post">…</li>
  </ol>
</hunch-digest>
```

In code: `await hunch.sinceLastVisit({ n: 5 })`, and `summarize(items)` from
`@swissspidy/hunch/digest`. A visit ends after 30 minutes without activity
([ADR 0004](docs/adr/0004-since-your-last-visit.md)).

### Measuring clicks

Hunch never sends anything, so it can't tell you whether readers click its recommendations.
Its components tell your page instead: `hunch:ready` fires when a list is filled (an
impression, with `detail.recommendations`), and `hunch:click` bubbles when a link (`a` or
`[data-hunch-href]`) to the slot's item (matching its primary link's resolved web `href`, not a
click outside a link, a link to a different destination such as a byline, or an anchor without a
web `href`) is clicked, with `detail`
`{ id, url, position, list, personalized }`. Send them to the analytics you
already use, without any profile:

```js
document.addEventListener('hunch:click', ({ detail }) => {
  // Plausible, for example; position counts from 1, list is the element's name.
  plausible('Recommendation click', {
    props: { list: detail.list, position: detail.position, personalized: detail.personalized },
  });
});
```

Send the list, the position and whether it was personalized, not the visitor's history: that
is what tells you whether the recommendations work. Give the server-rendered slots their
items' `data-hunch-id` (as in the examples above): when a list keeps its fallback (no manifest,
no consent, no profile yet), `detail.recommendations` is empty and the slots' own ids are what
is shown and clicked. Count those impressions from the slots
(`list.querySelectorAll('[data-hunch-slot]:not([hidden])')`) rather than from the array.

## WordPress

The [WordPress plugin](wordpress/hunch/readme.txt) needs no Node on the server and no CI.
Posts are embedded with the same pinned EmbeddingGemma in a Web Worker in the editor's browser,
in wp-admin, on publish or schedule and with a "Build index" button, so the editor stays
responsive. PHP writes the same manifest and shards as the CLI, in `wp-content/uploads/hunch/`. It
adds related posts after each post, "For you" and "Since your last visit" blocks, and a block with
the visitor's controls, with the consent setting of your choice
([ADR 0007](docs/adr/0007-wordpress-plugin.md)).
`npm run wordpress:build` compiles the plugin's scripts and block metadata manifest, bundles the
client into the plugin and writes `wordpress/hunch.zip`.

For published posts created or edited outside the block editor (the classic editor, WP-CLI, the REST
API, imports, or scheduled posts that went live without a current pre-embedded vector), you can
embed from any machine with Node 24+ and `@huggingface/transformers` without opening wp-admin:
`hunch wp-sync` talks to the `hunch/v1` REST API with an Application Password, or pipe
`wp hunch pending --all --format=json` (locally or over SSH) through `hunch embed` into
`wp hunch import - --regenerate`. Both CLI paths only embed indexed (published) posts and skip
still-scheduled ones, so sync a scheduled post after it publishes. The agent skill at
[`.agents/skills/hunch-wordpress-index/SKILL.md`](.agents/skills/hunch-wordpress-index/SKILL.md)
(installable with `npx skills add swissspidy/hunch`) walks coding agents through both.

**Try it:** [in WordPress Playground](https://swissspidy.github.io/hunch/wordpress/playground.html),
a demo site in your browser with the demo's articles already embedded, or
[download the latest nightly build](https://swissspidy.github.io/hunch/wordpress/hunch.zip) and
upload it under Plugins → Add New (it hooks into WordPress's `Update URI` updater, so installed
sites can update from the Plugins screen). On your own site, **Build index** under Settings →
Hunch embeds the posts you already have.

## The demo

**Live:** [swissspidy.github.io/hunch/demo](https://swissspidy.github.io/hunch/demo/), next to
the [front page](https://swissspidy.github.io/hunch/) and the
[API reference](https://swissspidy.github.io/hunch/api/), deployed from `main` by
[`pages.yml`](.github/workflows/pages.yml) (`npm run site` builds the front page from
[`site/`](site/) and the demo into `site/dist`). To run the demo locally:

```sh
npm ci
npm run demo -- --serve     # http://127.0.0.1:4173/
```

[`demo/feed.xml`](demo/feed.xml) is a fictional publication with 32 articles in four sections.
Its EmbeddingGemma vectors come from the committed embedding cache, so the demo builds without
the model. Open an article: the "Related" list is ranked in your browser, and "Why these?" shows
each item's similarity. On the home page, turn on personalization under "Your data", read a few
articles, and "For you" follows. "More like this" and "Not interested" on an article are
explicit signals, and pause, export and forget are on the home page. To try "since your last
visit", follow the home page's link to visit as if it were 15 September 2026, then come back
today. At the bottom of the home page, an optional lab experiment lets you try on-device semantic
search (a one-time download of about 195 MB from Hugging Face). The browser tests check
that the pages fetch only `manifest.json` and the shards, that nothing is stored without
consent, and that the layout shift is 0 on desktop and phone viewports.

## The CLI

```
hunch build --source <file|url> [--source …] --out <dir> [options]
  --source <file|url>     JSON, RSS/Atom, sitemap, or a loader module (.js/.mjs/.ts)
  --provider <name|file>  transformers (default) | hash | a provider module
  --dims <n>              Published dimensions (Matryoshka truncation; default 256)
  --quantization <q>      int8 (default) | float32
  --shard-by <how>        section (default) | none
  --cache-dir <dir>       Embedding cache (default: .hunch-cache)
hunch inspect [manifest.json]
hunch embed [--input <file|->] [provider options]
hunch wp-sync --site <url> [--post <id>] [--user <name>] [--batch-size <n>] [--no-regenerate]
```

`hunch --help` lists every option. A JSON catalog is an array of
`{ id, url, title, text, section?, tags?, date?, image?, popularity? }`. A loader module's default
export returns that array. `popularity` (or, without it, catalog order) sets the cold-start
order. The same build step is a library, `@swissspidy/hunch/build`, for build helpers in
Next.js or static site generators (Astro has [its own integration](#astro)).

The `hash` provider is a deterministic lexical embedding that needs no model. It is for tests
and baselines, not for production.

## Astro

The integration builds the vectors as part of `astro build` and loads the components on every
page ([ADR 0006](docs/adr/0006-astro-integration.md)):

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import hunch from '@swissspidy/hunch/astro';

export default defineConfig({
  integrations: [hunch({ include: ['/blog/*'] })],
});
```

After the pages are built, it reads each one's HTML as the sitemap source does (`og:title`,
`article:section`, `article:published_time`, `article:tag`, `og:image`, and the text of
`<article>` or `<main>`), embeds them, and writes `dist/hunch/`. An item's id is its path,
as `Astro.url.pathname` gives it, for every `build.format` and `trailingSlash`. In a layout,
render the slots and leave out `manifest`:

```astro
---
const related = await sameSectionPosts(Astro.props.section); // your own fallback query
---
<hunch-page item={Astro.url.pathname}></hunch-page>
<hunch-related item={Astro.url.pathname} section={Astro.props.section}>
  <ol>
    {related.slice(0, 4).map((post) => (
      <li data-hunch-slot data-hunch-id={post.url}>
        <a href={post.url}><span data-hunch-title>{post.title}</span></a>
      </li>
    ))}
  </ol>
</hunch-related>
```

The consent hook goes in `<head>`, as on any site:
`<script is:inline>window.HunchConfig = { consent: () => … };</script>`.

| Option                            | Default                     |                                                                                                |
| --------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------- |
| `include`, `exclude`              | all pages                   | Paths without `base`: `'/blog/*'` (not `/blog/` itself), `'/tags/**'`, a RegExp, or a function |
| `page(item, { path, html })`      |                             | Change an item (its section, say), or return `null` to drop it                                 |
| `items({ pages })`                |                             | The whole catalog: the built pages, filtered or enriched, or other items                       |
| `provider`                        | `'transformers'`            | EmbeddingGemma; `'hash'` for tests, or a provider object                                       |
| `cacheDir`                        | `node_modules/.cache/hunch` | The embedding cache, relative to the project; `false` for none                                 |
| `out`                             | `'hunch'`                   | Directory in the build output                                                                  |
| `dims`, `quantization`, `shardBy` |                             | As for the CLI                                                                                 |
| `script`                          | `true`                      | `false` to load the components yourself                                                        |

Install `@huggingface/transformers` as a dev dependency for the default provider. A build
embeds only pages that are new or changed since the cached ones. In CI, restore the cache after
`npm ci` (which empties `node_modules`) and before the build:

```yaml
- run: npm ci
- uses: actions/cache@v6
  with:
    path: node_modules/.cache/hunch
    key: hunch-${{ github.run_id }}
    restore-keys: hunch-
- run: npx astro build
```

`astro dev` builds no vectors. It serves those of the last `astro build` from `dist/hunch/`,
and before the first build the lists keep their server-rendered fallback.

## Optional lab extra: on-device semantic search

Hunch's recommendations run no model in the browser. As an optional experiment,
`@swissspidy/hunch/query` can embed a free-text query locally with the catalog's own pinned model
(Transformers.js, loaded lazily on the first search) and pass the vector to `hunch.search()`, so
the query text never leaves the device ([ADR 0005](docs/adr/0005-query-embedding.md)):

```js
import { createQueryEmbedder } from '@swissspidy/hunch/query';

const embedder = await createQueryEmbedder(hunch.manifest, {
  transformers: () => import('@huggingface/transformers'),
  dtype: 'q4', // model_no_gather_q4: ~195 MB once (vs ~309 MB for q8), then cached
});
const results = await hunch.search(await embedder.embed('night trains'), { n: 5 });
```

`personalize: 0.3` blends in the visitor's profile; hidden items never appear.

**Trade-off:** the first search downloads ~195 MB of weights from Hugging Face (unless
self-hosted). Treat this as an optional lab extra, not a default site search box—for most sites,
regular keyword or server-side search is a better fit.

## Privacy

- Related items use no visitor data and store nothing on the device.
- The "for you" profile is derived on every page from a list of signals (item id, kind, weight,
  time) in the site's own IndexedDB, and never stored itself. Nothing is sent anywhere: the
  only requests are for the manifest and the shards, which are the same for every visitor.
- Recording is off until the site's consent hook says yes, and the hook is asked before every
  read or write. `pause()`, `export()` and `forget()` give the visitor control. `forget()`
  deletes the database and works even without consent, so call it when consent is withdrawn.
- **Consent is the site's call.** Storing personalization signals on the visitor's device may
  need consent under the EU ePrivacy Directive (Art. 5(3)), even though nothing leaves the
  device.

## Roadmap

1. ✅ The CLI builds a manifest and vector shards from an RSS feed. The client recommends
   related items on a demo site with no model in the browser.
2. ✅ Signals, decay, profile derivation, "for you" ranking, `explain()`, user controls. CLS 0
   on the demo.
3. ✅ Model switch: the browser stores only signals (item ids, never vectors), so changing the
   embedding model needs no client-side migration.
4. ✅ Offline evaluation: on MIND, nDCG@10 0.390 vs 0.308 for popularity.
5. ✅ Optional extras: a "since your last visit" digest with the built-in Summarizer, and an
   experimental on-device semantic search module (`@swissspidy/hunch/query`).

## Stability

Hunch is 0.x: a breaking change comes in a minor release, with a changeset that says what to
do. [ADR 0009](docs/adr/0009-stability.md) says what counts as breaking:

- **Published files.** A client refuses a manifest or shard format version it doesn't know (the
  fallback stays), and keeps reading older versions for at least two minor releases after the
  build stops writing them. A frozen fixture in the tests pins format version 1.
- **The visitor's data.** Upgrades migrate the signals in IndexedDB without losing any or
  changing what they mean. An older client leaves a newer database alone.
- **The API.** The entry points' exports, the elements' attributes and events, and the CLI
  follow semantic versioning from 1.0.
- **Not stable:** the ranking. Weights, scores and the order of results may change in any
  release.

## Evaluation

[`eval/`](eval/README.md) replays click logs through the real client and compares Hunch with
random and popularity rankings: a synthetic dataset in CI, and
[MIND](https://msnews.github.io/) (Microsoft News) on demand. The results are in
[docs/evaluation.md](docs/evaluation.md).

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [ADRs](docs/adr/README.md).

## License

Apache-2.0. EmbeddingGemma is distributed under the
[Gemma Terms of Use](https://ai.google.dev/gemma/terms). The vectors you publish are derived
from it, so check that its terms suit your use.
