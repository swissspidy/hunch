/** esbuild bundles: the script-tag client, the size-budget core, and the WordPress plugin scripts. */

import { build, type BuildOptions } from 'esbuild';

const common: BuildOptions = {
  bundle: true,
  minify: true,
  target: 'es2022',
  platform: 'browser',
  legalComments: 'none',
  logLevel: 'warning',
};

const WORDPRESS_SRC = 'wordpress/hunch/src';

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
 * Compiles the WordPress plugin's TypeScript and TSX scripts into `outdir`. Output stays
 * unminified with UTF-8 literals and inline comments so `wp i18n make-pot` can extract `__`/`_n`
 * calls and `translators:` comments, and JSX targets `wp.element` for WordPress 6.5 compatibility.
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
      jsx: 'transform',
      jsxFactory: 'wp.element.createElement',
      jsxFragment: 'wp.element.Fragment',
    }),
    build({
      ...wpCommon,
      entryPoints: [`${WORDPRESS_SRC}/embed-worker.ts`],
      format: 'esm',
    }),
  ]);
}
