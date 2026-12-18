#!/usr/bin/env node
// A checkout runs the TypeScript sources directly; an installed copy has only dist/.
import { existsSync } from 'node:fs';

const fromSource = existsSync(new URL('../src/node/cli.ts', import.meta.url));
const { main } = await import(fromSource ? '../src/node/cli.ts' : '../dist/node/cli.js');
process.exitCode = await main(process.argv.slice(2));
