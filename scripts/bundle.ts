/** esbuild bundles: the script-tag client, the size-budget core, and the WordPress plugin scripts. */

import { fileURLToPath } from 'node:url';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build, type BuildOptions, type Plugin } from 'esbuild';

const common: BuildOptions = {
  bundle: true,
  minify: true,
  target: 'es2022',
  platform: 'browser',
  legalComments: 'none',
  logLevel: 'warning',
};

const WORDPRESS_SRC = 'wordpress/hunch/src';
const WORDPRESS_BLOCKS = 'wordpress/hunch/blocks';

/**
 * Direct ESM shims for globals whose bindings should stay bare in the emitted bundle (no
 * `__toESM` wrapper). Keeping `@wordpress/i18n` as direct destructured exports preserves bare
 * `__()` / `_n()` calls right beneath `translators:` comments for `wp i18n make-pot`.
 */
const WORDPRESS_ESM_SHIMS: Record<string, string> = {
  'react/jsx-runtime': 'export const { Fragment, jsx, jsxs } = ReactJSXRuntime;',
  'react/jsx-dev-runtime': 'export const { Fragment, jsxDEV } = ReactJSXRuntime;',
  '@wordpress/api-fetch': 'export default wp.apiFetch;',
  '@wordpress/i18n':
    'export const { __, _x, _n, _nx, sprintf, isRTL, hasTranslation, getLocaleData, setLocaleData, resetLocaleData, subscribe, createI18n, defaultI18n } = wp.i18n;',
};

const REACT_GLOBALS: Record<string, string> = {
  react: 'React',
  'react-dom': 'ReactDOM',
  'react-dom/client': 'ReactDOM',
};

/**
 * Maps `@wordpress/*` and React imports to the globals WordPress registers on the page, matching
 * `@wordpress/dependency-extraction-webpack-plugin` so no core package is bundled into the plugin.
 */
const wordpressExternals: Plugin = {
  name: 'wordpress-externals',
  setup(pluginBuild) {
    pluginBuild.onResolve(
      { filter: /^(?:@wordpress\/|react(?:\/jsx-(?:dev-)?runtime)?$|react-dom(?:\/client)?$)/ },
      (args) => ({ path: args.path, namespace: 'wp-global' }),
    );
    pluginBuild.onLoad({ filter: /.*/, namespace: 'wp-global' }, (args) => {
      const shim = WORDPRESS_ESM_SHIMS[args.path];
      if (shim) return { contents: shim, loader: 'js' };
      const reactGlobal = REACT_GLOBALS[args.path];
      if (reactGlobal) return { contents: `module.exports = ${reactGlobal};`, loader: 'js' };
      const prop = args.path
        .slice('@wordpress/'.length)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      return { contents: `module.exports = wp.${prop};`, loader: 'js' };
    });
  },
};

/** `hunch.global.js`: the client as `window.Hunch` and the web components registered. */
export async function bundleGlobal(outfile: string): Promise<void> {
  await build({ ...common, entryPoints: ['src/elements/global.ts'], format: 'iife', outfile });
}

/** A minified ESM bundle of an entry point, in memory. */
export async function bundleEsm(entry: string): Promise<Uint8Array> {
  const result = await build({ ...common, entryPoints: [entry], format: 'esm', write: false });
  return result.outputFiles[0]!.contents;
}

/**
 * Compiles the WordPress plugin's TypeScript and TSX scripts into `outdir`. `@wordpress/*` and
 * `react/jsx-runtime` imports resolve to WordPress's globals. Output stays unminified with UTF-8
 * literals and inline comments so `wp i18n make-pot` can extract `__`/`_n` calls and
 * `translators:` comments.
 */
export async function bundleWordPress(outdir = 'wordpress/hunch/assets'): Promise<void> {
  const wpCommon: BuildOptions = {
    bundle: true,
    minify: false,
    charset: 'utf8',
    target: 'es2022',
    platform: 'browser',
    legalComments: 'inline',
    tsconfig: 'wordpress/hunch/tsconfig.json',
    logLevel: 'warning',
    outdir,
  };
  await Promise.all([
    build({
      ...wpCommon,
      entryPoints: [
        `${WORDPRESS_SRC}/blocks.tsx`,
        `${WORDPRESS_SRC}/controls.ts`,
        `${WORDPRESS_SRC}/editor.ts`,
        `${WORDPRESS_SRC}/embed.ts`,
        `${WORDPRESS_SRC}/index.ts`,
      ],
      format: 'iife',
      jsx: 'automatic',
      jsxImportSource: 'react',
      jsxDev: false,
      plugins: [wordpressExternals],
    }),
    build({
      ...wpCommon,
      entryPoints: [`${WORDPRESS_SRC}/embed-worker.ts`],
      format: 'esm',
    }),
  ]);
}

function toPhpString(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

function toPhpValue(value: unknown, depth = 0): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Non-finite number in block.json: ${value}`);
    return String(value);
  }
  if (typeof value === 'string') return toPhpString(value);
  const indent = '\t'.repeat(depth);
  const inner = '\t'.repeat(depth + 1);
  if (Array.isArray(value)) {
    if (value.length === 0) return 'array()';
    const items = value.map((item) => `${inner}${toPhpValue(item, depth + 1)},`).join('\n');
    return `array(\n${items}\n${indent})`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return 'array()';
    const items = entries
      .map(([key, item]) => `${inner}${toPhpString(key)} => ${toPhpValue(item, depth + 1)},`)
      .join('\n');
    return `array(\n${items}\n${indent})`;
  }
  throw new Error(`Unsupported value in block.json: ${typeof value}`);
}

/**
 * Generates `blocks-manifest.php` from `<blocksDir>/<slug>/block.json` for
 * `wp_register_block_metadata_collection()`, matching `wp-scripts build-blocks-manifest`.
 */
export async function buildBlocksManifest(
  blocksDir = WORDPRESS_BLOCKS,
  outfile = join(blocksDir, 'blocks-manifest.php'),
): Promise<void> {
  const dirs = (await readdir(blocksDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const manifest: Record<string, unknown> = {};
  for (const dir of dirs) {
    const file = join(blocksDir, dir, 'block.json');
    const metadata = JSON.parse(await readFile(file, 'utf8')) as { name?: unknown };
    if (typeof metadata.name !== 'string' || !metadata.name.endsWith(`/${dir}`)) {
      throw new Error(`${file}: expected block name ending with "/${dir}"`);
    }
    manifest[dir] = metadata;
  }
  if (Object.keys(manifest).length === 0) {
    throw new Error(`No block.json files found in ${blocksDir}`);
  }
  const php = `<?php\n// This file is generated. Do not modify it manually.\nreturn ${toPhpValue(manifest)};\n`;
  await mkdir(dirname(outfile), { recursive: true });
  await writeFile(outfile, php, 'utf8');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await bundleGlobal('dist/hunch.global.js');
}
