// Decrypt the append-only native transcript into plain JSONL.
//
//   node scripts/export-history.mjs                      # every account under ~/.config/magpie
//   node scripts/export-history.mjs --account <profile>   # one account
//   node scripts/export-history.mjs --thread <uuid>       # one thread
//   node scripts/export-history.mjs --out <file>          # write a file instead of stdout
//   node scripts/export-history.mjs --list                # thread ids and record counts only
//
// The key lives beside the data (`transcript-v1/transcript.key`); this script never
// copies it out. Output contains the original text, so treat the file as secret.
import { readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { listTranscriptThreads, readTranscript } from '../src/native/transcript.mjs';

const args = process.argv.slice(2);
const value = flag => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};
const flag = name => args.includes(name);

const root = resolve(value('--root') ?? join(homedir(), '.config', 'magpie', 'chatgpt-web-native', 'accounts'));
const account = value('--account');
const thread = value('--thread');
const out = value('--out');

if (flag('--help')) {
  console.log('usage: node scripts/export-history.mjs [--root <accounts-dir>] [--account <profile>] [--thread <uuid>] [--out <file>] [--list]');
  process.exit(0);
}

let homes;
if (account) {
  homes = [[account, join(root, account)]];
} else {
  const entries = await readdir(root, { withFileTypes: true }).catch(error => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  homes = entries.filter(entry => entry.isDirectory()).map(entry => [entry.name, join(root, entry.name)]);
}

const lines = [];
for (const [profile, home] of homes) {
  const threads = thread ? [thread] : await listTranscriptThreads(home);
  for (const id of threads) {
    let records;
    try { records = await readTranscript(home, id); }
    catch (error) { if (error?.code === 'ENOENT') continue; throw error; }
    if (flag('--list')) {
      console.log(`${profile}\t${id}\t${records.length} records`);
      continue;
    }
    for (const record of records) lines.push(JSON.stringify({ account: profile, ...record }));
  }
}

if (flag('--list')) process.exit(0);
const text = lines.join('\n') + (lines.length ? '\n' : '');
if (out) {
  await writeFile(resolve(out), text, { encoding: 'utf8', mode: 0o600 });
  console.error(`wrote ${lines.length} records to ${resolve(out)}`);
} else {
  process.stdout.write(text);
}
