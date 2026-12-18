/**
 * `npm run wordpress:build`: compiles the plugin's TypeScript/TSX scripts
 * (wordpress/hunch/src/ → wordpress/hunch/assets/*.js), generates the block metadata manifest
 * (wordpress/hunch/blocks/blocks-manifest.php), bundles the script-tag client
 * (wordpress/hunch/assets/hunch.global.js, the same bundle as dist/hunch.global.js) and
 * zips the plugin for upload: wordpress/hunch.zip, without its sources, tests and dev tools
 * (ADR 0007).
 *
 *   node scripts/wordpress.ts [--out wordpress/hunch.zip] [--version <ver>] [--update-uri <url>]
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';
import { buildBlocksManifest, bundleGlobal, bundleWordPress } from './bundle.ts';

const PLUGIN = 'wordpress/hunch';
/** What the plugin ships: the rest of the directory is for development. */
const SHIPPED = ['hunch.php', 'uninstall.php', 'readme.txt', 'includes', 'assets', 'blocks'];

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'wordpress/hunch.zip' },
    version: { type: 'string' },
    'update-uri': { type: 'string' },
  },
});

if (values.version !== undefined && !/^[0-9A-Za-z.+-]+$/.test(values.version)) {
  throw new Error(`Invalid --version "${values.version}"`);
}
if (values['update-uri'] !== undefined) {
  const parsed = new URL(values['update-uri']);
  if (parsed.protocol !== 'https:' || /['\\\r\n]|\*\//.test(values['update-uri'])) {
    throw new Error(`Invalid --update-uri "${values['update-uri']}"`);
  }
}

await Promise.all([
  bundleGlobal(join(PLUGIN, 'assets', 'hunch.global.js')),
  bundleWordPress(join(PLUGIN, 'assets')),
  buildBlocksManifest(join(PLUGIN, 'blocks')),
]);

const files: string[] = [];
for (const entry of SHIPPED) {
  const path = join(PLUGIN, entry);
  if (entry.includes('.')) files.push(path);
  else {
    for (const file of await readdir(path, { recursive: true, withFileTypes: true })) {
      if (file.isFile()) files.push(join(file.parentPath, file.name));
    }
  }
}
files.sort();

const entries = await Promise.all(
  files.map(async (file) => {
    const name = `hunch/${relative(PLUGIN, file).split(sep).join('/')}`;
    let data = await readFile(file);
    if (name === 'hunch/hunch.php' && (values.version || values['update-uri'])) {
      data = Buffer.from(
        stampPluginPhp(data.toString('utf8'), values.version, values['update-uri']),
        'utf8',
      );
    }
    return { name, data };
  }),
);
const zip = zipFiles([
  ...entries,
  // The repository's Apache-2.0 license, at the plugin's root.
  { name: 'hunch/LICENSE', data: await readFile('LICENSE') },
]);
await mkdir(dirname(values.out), { recursive: true });
await writeFile(values.out, zip);
console.log(`${values.out}: ${files.length + 1} files, ${(zip.length / 1024).toFixed(1)} KB`);

function stampPluginPhp(source: string, version?: string, updateUri?: string): string {
  let out = source;
  if (version) {
    out = replaceRequired(
      out,
      /^(\s*\* Version:\s+).+$/m,
      (_, prefix) => `${prefix}${version}`,
      'Version header',
    );
    out = replaceRequired(
      out,
      /(define\(\s*'HUNCH_VERSION',\s*')[^']+('\s*\);)/,
      (_, prefix, suffix) => `${prefix}${version}${suffix}`,
      'HUNCH_VERSION',
    );
  }
  if (updateUri) {
    out = replaceRequired(
      out,
      /^(\s*\* Update URI:\s+).+$/m,
      (_, prefix) => `${prefix}${updateUri}`,
      'Update URI header',
    );
    out = replaceRequired(
      out,
      /(define\(\s*'HUNCH_UPDATE_URI',\s*')[^']*('\s*\);)/,
      (_, prefix, suffix) => `${prefix}${updateUri}${suffix}`,
      'HUNCH_UPDATE_URI',
    );
  }
  return out;
}

function replaceRequired(
  text: string,
  pattern: RegExp,
  replacement: (match: string, ...groups: string[]) => string,
  what: string,
): string {
  if (!pattern.test(text)) throw new Error(`wordpress/hunch/hunch.php is missing ${what}`);
  return text.replace(pattern, replacement);
}

/** A plain zip archive (deflate), with a fixed date so the same files give the same bytes. */
function zipFiles(entries: { name: string; data: Buffer }[]): Buffer {
  const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01, DOS format
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4); // version needed
    header.writeUInt16LE(0x0800, 6); // UTF-8 names
    header.writeUInt16LE(8, 8); // deflate
    header.writeUInt16LE(0, 10); // time
    header.writeUInt16LE(DATE, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, compressed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4); // version made by
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(0, 12);
    entry.writeUInt16LE(DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += header.length + nameBytes.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
