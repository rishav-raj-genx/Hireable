import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = await readFile(path.join(root, 'README.md'), 'utf8');
let checked = 0;
for (const match of source.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu)) {
  const target = match[1];
  if (/^[a-z]+:/iu.test(target)) continue;
  const [file, fragment] = target.split('#');
  const resolved = path.resolve(root, decodeURIComponent(file || 'README.md'));
  assert((await stat(resolved)).isFile(), `Missing README target: ${target}`);
  if (fragment) {
    const content = await readFile(resolved, 'utf8');
    const anchors = [...content.matchAll(/^#{1,6}\s+(.+)$/gmu)].map(heading => heading[1]
      .toLowerCase().replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/ /gu, '-'));
    assert(anchors.includes(decodeURIComponent(fragment)), `Missing README heading: ${target}`);
  }
  checked += 1;
}
process.stdout.write(`README local links passed: ${checked}.\n`);
