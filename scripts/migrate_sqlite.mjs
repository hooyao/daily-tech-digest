// One-time, read-only bridge from the original SQLite archive. Never used by sync or render.
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readJSON } from './lib/common.mjs';
import { archive, shard, validate, saveFeeds, saveNotes, load } from './lib/archive.mjs';

export async function migrate(path, root, notes = {}) {
  if (['cache','enrichment','state.json','status'].some(f => existsSync(join(root, f)))) throw new Error('Refusing to overwrite an existing archive');
  const db = new DatabaseSync(path, { readOnly: true });
  const store = archive();
  let total = 0;
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || db.prepare('PRAGMA user_version').get().user_version !== 1) throw new Error('Invalid SQLite archive');
    for (const row of db.prepare('SELECT * FROM feed_cache').all()) store.feeds[row.feed_id] = JSON.parse(row.validators);
    for (const issue of db.prepare('SELECT * FROM issues ORDER BY date').all()) {
      shard(store, issue.date.slice(0,7)).status[issue.date] = { generated_at: issue.generated_at, sources: JSON.parse(issue.sources), overview: JSON.parse(issue.overview) };
    }
    const keys = db.prepare('SELECT key FROM identities WHERE article_id=? AND key<>? ORDER BY key');
    for (const row of db.prepare('SELECT * FROM articles ORDER BY issue_date, position').all()) {
      const { id, url, issue_date:date, feed_id, source, title_en:title, published_at, excerpt, quality } = row;
      if (!date) throw new Error('Legacy article without collection date; resolve before migration');
      const data = shard(store, date.slice(0,7));
      data.cache.push({ id, date, feed_id, source, title, url, published_at, excerpt, quality, truncated: Boolean(row.truncated),
        discussions: JSON.parse(row.discussions), aliases: keys.all(id,id).map(k => k.key) });
      if (row.editorial) {
        const copy = JSON.parse(row.editorial);
        data.enrichment[id] = { title:copy.title_zh, intro:copy.summary_zh, category:row.category, tags:copy.tags, order:row.position };
      }
      total++;
    }
    const ids = validate(store);
    if (ids.size !== db.prepare('SELECT count(*) AS n FROM identities').get().n) throw new Error('Identity count mismatch');
    for (const [order, [id, note]] of Object.entries(notes).entries()) {
      const row = ids.get(id);
      if (row?.id !== id) throw new Error('Unknown editorial ID');
      store.months.get(row.date.slice(0,7)).enrichment[id] = { ...note, order };
    }
  } finally { db.close(); }
  await saveFeeds(root, store);
  await saveNotes(root, store);
  if (!isDeepStrictEqual(store, await load(root))) throw new Error('JSON round trip mismatch');
  console.log(`Verified ${total} articles, ${validate(store).size} identities, ${Object.keys(store.feeds).length} feeds`);
}
if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals:true, options:{ notes:{ type:'string' } } });
  if (positionals.length !== 2) throw new Error('Usage: node scripts/migrate_sqlite.mjs source.sqlite target/ [--notes file.json]');
  await migrate(...positionals, values.notes ? await readJSON(values.notes) : {});
}
