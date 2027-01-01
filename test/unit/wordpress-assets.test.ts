// WordPress plugin TS/TSX bundle and block metadata manifest (ADR 0007): valid outputs,
// externalized @wordpress/* and react/jsx-runtime imports, preserved i18n calls and
// `translators:` comments for `wp i18n make-pot`, and blocks.js rendering.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { buildBlocksManifest, bundleWordPress } from '../../scripts/bundle.ts';
import { tempDir } from '../helpers.ts';

const IIFE_SCRIPTS = ['blocks.js', 'controls.js', 'editor.js', 'embed.js', 'index.js'] as const;
const ALL_SCRIPTS = [...IIFE_SCRIPTS, 'embed-worker.js'].sort();

interface VNode {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
}

interface RegisteredBlock {
  edit: (props: {
    attributes: Record<string, unknown>;
    setAttributes: (next: Record<string, unknown>) => void;
    context: { postId?: number };
  }) => VNode;
  save: () => unknown;
}

test('bundleWordPress emits valid scripts, externalizes @wordpress/*, and preserves i18n', async () => {
  const out = await tempDir();
  await bundleWordPress(out);

  const files = (await readdir(out)).sort();
  assert.deepEqual(files, ALL_SCRIPTS);

  const outputs = new Map<string, string>();
  for (const file of ALL_SCRIPTS) {
    const code = await readFile(join(out, file), 'utf8');
    assert.doesNotMatch(code, /node_modules\//, `${file} must not bundle node_modules`);
    outputs.set(file, code);
  }

  // Classic scripts parse as standalone scripts; the worker parses as an ES module.
  for (const file of IIFE_SCRIPTS) {
    assert.doesNotThrow(() => new vm.Script(outputs.get(file)!, { filename: file }), file);
  }
  const workerJs = outputs.get('embed-worker.js')!;
  const workerCheck = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: workerJs,
    encoding: 'utf8',
  });
  assert.equal(workerCheck.status, 0, workerCheck.stderr);
  assert.ok(!workerJs.trimStart().startsWith('(() =>'), 'embed-worker.js stays an ES module');
  assert.match(workerJs, /import\(\w+\.transformersUrl\)/);
  assert.ok(workerJs.includes('postMessage({ type: "ready" })'));

  const embedJs = outputs.get('embed.js')!;
  assert.ok(embedJs.includes('document.currentScript'));
  assert.ok(embedJs.includes('wp.apiFetch'));
  assert.match(embedJs, /import\(\w+\.transformersUrl\)/);

  // Every `/* translators: ... */` comment remains right before its bare `__(` or `_n(` call so
  // `wp i18n make-pot` (Peast) extracts both the comment and the string literals.
  const translatorBeforeCall = /\/\* translators:[^*]*\*\/\s+(?:__|_n)\(/g;
  for (const [src, built] of [
    ['wordpress/hunch/src/controls.ts', 'controls.js'],
    ['wordpress/hunch/src/index.ts', 'index.js'],
  ] as const) {
    const sourceText = await readFile(src, 'utf8');
    const builtText = outputs.get(built)!;
    const expectedCount = (sourceText.match(/\/\* translators:/g) ?? []).length;
    assert.ok(expectedCount > 0, `${src} should have translators comments`);
    assert.equal(
      (builtText.match(translatorBeforeCall) ?? []).length,
      expectedCount,
      `${built} must keep every translators comment immediately before __() or _n()`,
    );
  }

  // UTF-8 characters stay unescaped and i18n helpers are never mangled.
  for (const file of ['blocks.js', 'controls.js', 'editor.js', 'index.js']) {
    const code = outputs.get(file)!;
    assert.ok(code.includes('wp.i18n'), `${file} reads wp.i18n`);
    assert.doesNotMatch(code, /\\u20(?:19|1c|1d|26)|\\u2192/i, `${file} keeps UTF-8 literals`);
  }
  assert.ok(outputs.get('blocks.js')!.includes('Settings → Hunch'));
  assert.ok(outputs.get('editor.js')!.includes('embedding this post in your browser…'));
  assert.ok(outputs.get('index.js')!.includes('Embedding “%s”…'));
});

test('compiled blocks.js uses ReactJSXRuntime and registers blocks by block.json name', async () => {
  const out = await tempDir();
  await bundleWordPress(out);
  const code = await readFile(join(out, 'blocks.js'), 'utf8');

  assert.ok(code.includes('ReactJSXRuntime'));
  assert.doesNotMatch(code, /jsxDEV/);

  const registered = new Map<string, RegisteredBlock>();
  const Fragment = Symbol('Fragment');
  const InspectorControls = Symbol('InspectorControls');
  const PanelBody = Symbol('PanelBody');
  const TextControl = Symbol('TextControl');
  const SelectControl = Symbol('SelectControl');
  const RangeControl = Symbol('RangeControl');
  const ToggleControl = Symbol('ToggleControl');
  const ServerSideRender = Symbol('ServerSideRender');

  const createVNode = (type: unknown, props: Record<string, unknown> | null): VNode => {
    const { children, ...rest } = props ?? {};
    const list = children === undefined ? [] : Array.isArray(children) ? [...children] : [children];
    return { type, props: rest, children: list };
  };

  const context = vm.createContext({
    ReactJSXRuntime: { Fragment, jsx: createVNode, jsxs: createVNode },
    wp: {
      blocks: {
        registerBlockType(name: string, settings: RegisteredBlock) {
          registered.set(name, settings);
        },
      },
      blockEditor: {
        InspectorControls,
        useBlockProps: () => ({ className: 'wp-block-hunch' }),
      },
      components: { PanelBody, RangeControl, SelectControl, TextControl, ToggleControl },
      i18n: { __: (text: string) => text },
      serverSideRender: Object.assign(() => null, { ServerSideRender }),
    },
  });
  new vm.Script(code, { filename: 'blocks.js' }).runInContext(context);

  assert.deepEqual(
    [...registered.keys()],
    ['hunch/related', 'hunch/for-you', 'hunch/digest', 'hunch/privacy-controls'],
  );

  const related = registered.get('hunch/related')!;
  // Metadata comes from block.json on the server so translations are not overwritten.
  assert.deepEqual(Object.keys(related).sort(), ['edit', 'save']);
  assert.equal(related.save(), null);

  const updates: Array<Record<string, unknown>> = [];
  const tree = related.edit({
    attributes: { heading: 'More', headingLevel: 3, count: 5, showImage: true },
    setAttributes: (next) => updates.push(next),
    context: { postId: 42 },
  });
  assert.equal(tree.type, Fragment);
  const inspector = tree.children[0] as VNode;
  assert.equal(inspector.type, InspectorControls);
  const panel = inspector.children[0] as VNode;
  assert.equal(panel.type, PanelBody);
  assert.deepEqual(
    panel.children.filter(Boolean).map((child) => (child as VNode).type),
    [TextControl, SelectControl, RangeControl, ToggleControl],
  );
  const selectProps = (panel.children[1] as VNode).props as {
    value: string;
    onChange: (value: string) => void;
  };
  assert.equal(selectProps.value, '3');
  selectProps.onChange('4');
  const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(updates), [{ headingLevel: 4 }]);

  const wrapper = tree.children[1] as VNode;
  assert.equal(wrapper.type, 'div');
  assert.equal(wrapper.props.className, 'wp-block-hunch');
  const ssr = wrapper.children[0] as VNode;
  assert.equal(ssr.type, ServerSideRender);
  assert.deepEqual(plain(ssr.props.urlQueryArgs), { post_id: 42 });
  const EmptyPlaceholder = ssr.props.EmptyResponsePlaceholder as () => VNode;
  const empty = EmptyPlaceholder();
  assert.equal(empty.type, 'p');
  assert.equal(empty.children[0], 'Related posts appear here on published posts.');

  const forYou = registered.get('hunch/for-you')!;
  const forYouUpdates: Array<Record<string, unknown>> = [];
  const forYouTree = forYou.edit({
    attributes: {},
    setAttributes: (next) => forYouUpdates.push(next),
    context: {},
  });
  const forYouPanel = (forYouTree.children[0] as VNode).children[0] as VNode;
  const forYouControls = forYouPanel.children.filter(Boolean) as VNode[];
  assert.deepEqual(
    forYouControls.map((child) => child.type),
    [TextControl, SelectControl, RangeControl, ToggleControl, ToggleControl, ToggleControl],
  );
  const becauseToggle = forYouControls[4]!.props as {
    checked: boolean;
    onChange: (value: boolean) => void;
  };
  const hideToggle = forYouControls[5]!.props as {
    checked: boolean;
    onChange: (value: boolean) => void;
  };
  assert.equal(becauseToggle.checked, true);
  assert.equal(hideToggle.checked, true);
  becauseToggle.onChange(false);
  hideToggle.onChange(false);
  assert.deepEqual(plain(forYouUpdates), [{ showBecause: false }, { showHide: false }]);

  const digest = registered.get('hunch/digest')!;
  const digestTree = digest.edit({
    attributes: { context: 'Tech blog' },
    setAttributes: () => {},
    context: {},
  });
  const digestPanel = (digestTree.children[0] as VNode).children[0] as VNode;
  assert.deepEqual(
    digestPanel.children.filter(Boolean).map((child) => (child as VNode).type),
    [TextControl, SelectControl, RangeControl, ToggleControl, TextControl],
  );

  const privacy = registered.get('hunch/privacy-controls')!;
  const privacyTree = privacy.edit({ attributes: {}, setAttributes: () => {}, context: {} });
  assert.equal(privacyTree.children[0], false);
});

test('buildBlocksManifest generates deterministic PHP and validates block directory names', async () => {
  const out = await tempDir();
  const manifestPath = join(out, 'blocks-manifest.php');
  await buildBlocksManifest('wordpress/hunch/blocks', manifestPath);
  const php = await readFile(manifestPath, 'utf8');

  assert.ok(
    php.startsWith('<?php\n// This file is generated. Do not modify it manually.\nreturn array(\n'),
  );
  assert.ok(php.includes("'$schema' => 'https://schemas.wp.org/trunk/block.json'"));
  assert.ok(php.includes("'apiVersion' => 3,"));
  assert.ok(php.includes('reader’s browser'));
  assert.ok(
    php.indexOf("\t'digest' =>") < php.indexOf("\t'for-you' =>") &&
      php.indexOf("\t'for-you' =>") < php.indexOf("\t'privacy-controls' =>") &&
      php.indexOf("\t'privacy-controls' =>") < php.indexOf("\t'related' =>"),
    'entries are sorted deterministically by directory name',
  );

  // Escapes single quotes and backslashes, and rejects mismatched directory names.
  const fixture = await tempDir();
  await mkdir(join(fixture, 'sample'));
  await writeFile(
    join(fixture, 'sample', 'block.json'),
    JSON.stringify({
      name: 'hunch/sample',
      title: "It's a \\ test $var",
      attributes: {},
      keywords: [],
    }),
  );
  const sampleOut = join(fixture, 'blocks-manifest.php');
  await buildBlocksManifest(fixture, sampleOut);
  const samplePhp = await readFile(sampleOut, 'utf8');
  assert.ok(samplePhp.includes("'title' => 'It\\'s a \\\\ test $var',"));
  assert.ok(samplePhp.includes("'attributes' => array(),"));
  assert.ok(samplePhp.includes("'keywords' => array(),"));

  await writeFile(join(fixture, 'sample', 'block.json'), JSON.stringify({ name: 'hunch/other' }));
  await assert.rejects(buildBlocksManifest(fixture, sampleOut), /ending with "\/sample"/);
});
