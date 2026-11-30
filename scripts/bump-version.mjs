import { readFile, writeFile } from 'node:fs/promises';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('usage: node scripts/bump-version.mjs <x.y.z>');

// Rewrite only the manifest's own version fields so indentation, key order and
// dependency versions stay untouched. `package-lock.json` repeats the root
// package version inside packages[""], which always follows the root "name".
const patterns = {
  'package.json': [/^(\s{2}"version"\s*:\s*")\d+\.\d+\.\d+(")/m],
  'package-lock.json': [
    /^(\s{2}"version"\s*:\s*")\d+\.\d+\.\d+(")/m,
    /^(\s+"name"\s*:\s*"[^"]+",\n\s{6}"version"\s*:\s*")\d+\.\d+\.\d+(")/m,
  ],
};

for (const [name, list] of Object.entries(patterns)) {
  let text = (await readFile(name, 'utf8')).replace(/^\uFEFF/, '');
  for (const pattern of list) {
    if (!pattern.test(text)) throw new Error(`${name}: no version field matched ${pattern}`);
    text = text.replace(pattern, (_match, head, tail) => `${head}${version}${tail}`);
  }
  if (text.charCodeAt(0) === 0xfeff) throw new Error(`${name} gained a BOM`);
  const parsed = JSON.parse(text);
  if (parsed.version !== version) throw new Error(`${name} top-level version did not change`);
  if (name === 'package-lock.json' && parsed.packages[''].version !== version) throw new Error('lock root package version did not change');
  await writeFile(name, text, 'utf8');
  console.log(`${name} -> ${version}`);
}
