// WordPress plugin TS/TSX bundle (ADR 0007): valid outputs, preserved i18n calls and
// `translators:` comments for `wp i18n make-pot`, and `wp.element` JSX rendering.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { bundleWordPress } from '../../scripts/bundle.ts';
import { tempDir } from '../helpers.ts';

const IIFE_SCRIPTS = ['blocks.js', 'controls.js', 'editor.js', 'embed.js', 'index.js'] as const;
const ALL_SCRIPTS = [...IIFE_SCRIPTS, 'embed-worker.js'].sort();

interface VNode {
  type: unknown;
  props: Record<string, unknown> | null;
  children: unknown[];
}

interface RegisteredBlock {
  apiVersion: number;
  title: string;
  description: string;
  attributes: Record<string, { type: string; default?: unknown }>;
  edit: (props: {
    attributes: Record<string, unknown>;
    setAttributes: (next: Record<string, unknown>) => void;
    context?: { postId?: number };
  }) => VNode;
  save: () => unknown;
}

test('bundleWordPress emits valid scripts and preserves wp.i18n calls and translators comments', async () => {
  const out = await tempDir();
  await bundleWordPress(out);

  const files = (await readdir(out)).sort();
  assert.deepEqual(files, ALL_SCRIPTS);

  const outputs = new Map<string, string>();
  for (const file of ALL_SCRIPTS) {
    outputs.set(file, await readFile(join(out, file), 'utf8'));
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
  assert.match(embedJs, /import\(\w+\.transformersUrl\)/);

  // Every `/* translators: ... */` comment remains right before its `__(` or `_n(` call so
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
  assert.ok(outputs.get('blocks.js')!.includes('reader’s browser'));
  assert.ok(outputs.get('index.js')!.includes('Embedding “%s”…'));
});

test('compiled blocks.js uses wp.element (no react-jsx-runtime) and registers all blocks', async () => {
  const out = await tempDir();
  await bundleWordPress(out);
  const code = await readFile(join(out, 'blocks.js'), 'utf8');

  assert.ok(code.includes('wp.element.createElement'));
  assert.ok(code.includes('wp.element.Fragment'));
  assert.doesNotMatch(code, /jsx-runtime|jsxDEV/);

  const registered = new Map<string, RegisteredBlock>();
  const Fragment = Symbol('Fragment');
  const InspectorControls = Symbol('InspectorControls');
  const PanelBody = Symbol('PanelBody');
  const TextControl = Symbol('TextControl');
  const SelectControl = Symbol('SelectControl');
  const RangeControl = Symbol('RangeControl');
  const ServerSideRender = Symbol('ServerSideRender');

  const context = vm.createContext({
    wp: {
      blocks: {
        registerBlockType(name: string, settings: RegisteredBlock) {
          registered.set(name, settings);
        },
      },
      element: {
        createElement: (
          type: unknown,
          props: Record<string, unknown> | null,
          ...children: unknown[]
        ): VNode => ({ type, props, children }),
        Fragment,
      },
      blockEditor: {
        InspectorControls,
        useBlockProps: () => ({ className: 'wp-block-hunch' }),
      },
      components: { PanelBody, RangeControl, SelectControl, TextControl },
      i18n: { __: (text: string) => text },
      serverSideRender: ServerSideRender,
    },
  });
  new vm.Script(code, { filename: 'blocks.js' }).runInContext(context);

  assert.deepEqual(
    [...registered.keys()],
    ['hunch/related', 'hunch/for-you', 'hunch/privacy-controls'],
  );

  const related = registered.get('hunch/related')!;
  assert.equal(related.apiVersion, 3);
  assert.equal(related.attributes.count?.default, 0);
  assert.equal(related.attributes.headingLevel?.default, 2);
  assert.equal(related.save(), null);

  const updates: Array<Record<string, unknown>> = [];
  const tree = related.edit({
    attributes: { heading: 'More', headingLevel: 3, count: 5 },
    setAttributes: (next) => updates.push(next),
    context: { postId: 42 },
  });
  assert.equal(tree.type, Fragment);
  const inspector = tree.children[0] as VNode;
  assert.equal(inspector.type, InspectorControls);
  const panel = inspector.children[0] as VNode;
  assert.equal(panel.type, PanelBody);
  assert.deepEqual(
    panel.children.map((child) => (child as VNode).type),
    [TextControl, SelectControl, RangeControl],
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
  assert.equal(wrapper.props?.className, 'wp-block-hunch');
  const ssr = wrapper.children[0] as VNode;
  assert.equal(ssr.type, ServerSideRender);
  assert.ok(ssr.props);
  assert.deepEqual(plain(ssr.props.urlQueryArgs), { post_id: 42 });
  const EmptyPlaceholder = ssr.props.EmptyResponsePlaceholder as () => VNode;
  const empty = EmptyPlaceholder();
  assert.equal(empty.type, 'p');
  assert.equal(empty.children[0], 'Related posts appear here on published posts.');

  const forYou = registered.get('hunch/for-you')!;
  assert.equal(forYou.attributes.count?.default, 4);

  const privacy = registered.get('hunch/privacy-controls')!;
  assert.deepEqual(plain(privacy.attributes), {});
  const privacyTree = privacy.edit({ attributes: {}, setAttributes: () => {} });
  assert.equal(privacyTree.children[0], false);
});
