// List sessions older than a retention period and delete them ONLY after you approve.
// Nothing in the app deletes old sessions on its own; this is the only way whole sessions go.
//
//   node scripts/purge-old.js            sessions older than 365 days
//   node scripts/purge-old.js --days 400
//
// Uses data.json locally. To purge the live Redis, set UPSTASH_REDIS_REST_URL and
// UPSTASH_REDIS_REST_TOKEN (from the Upstash console) in this terminal first.
'use strict';
const readline = require('readline');
const { store, storeKind } = require('../lib/handler');

const i = process.argv.indexOf('--days');
const days = i > -1 ? Number(process.argv[i + 1]) : 365;
if (!Number.isFinite(days) || days < 365) {
  console.error('Retention is at least 365 days. Pass --days 365 or more.');
  process.exit(1);
}
if (!process.stdin.isTTY) {
  console.error('This needs a person at the keyboard to approve deletions. Run it in a terminal.');
  process.exit(1);
}

const ask = q => new Promise(r => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, a => { rl.close(); r(a.trim()); }); });

(async () => {
  const cutoff = Date.now() - days * 864e5;
  const old = (await store.listSessions()).filter(s => s.createdAt < cutoff).sort((a, b) => a.createdAt - b.createdAt);
  console.log(`Storage: ${storeKind}. Sessions older than ${days} days: ${old.length}\n`);
  for (const s of old)
    console.log(`  ${s.code}  ${new Date(s.createdAt).toISOString().slice(0, 10)}  ${s.questions} questions  "${s.title}"`);
  if (!old.length) return process.exit(0);
  const answer = await ask(`\nPermanently delete these ${old.length} sessions and all their questions? This cannot be undone.\nType DELETE to approve, anything else to cancel: `);
  if (answer !== 'DELETE') { console.log('Cancelled. Nothing was deleted.'); return process.exit(0); }
  for (const s of old) { await store.deleteSession(s.code); console.log('Deleted', s.code); }
  setTimeout(() => process.exit(0), 700); // let the file store finish saving
})();
