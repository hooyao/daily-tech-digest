import { cp, mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { itemsOf } from './build_digest.mjs';
import { defaultPath, openDatabase, readIssue } from './lib/database.mjs';
import { writeJSON } from './lib/common.mjs';
import { archivePage, digestPage } from '../templates/site.mjs';

export async function render(src = defaultPath, out = 'dist') {
  // During sync read the open transaction. Standalone rebuilds open SQLite read-only.
  const ownConnection = typeof src === 'string';
  const db = ownConnection ? openDatabase(src, true) : src;
  const all = [];
  try {
    if (ownConnection) db.exec('BEGIN');
    for (const { date } of db.prepare('SELECT date FROM issues ORDER BY date DESC').all()) {
      all.push(readIssue(db, date));
    }
  } finally { if (ownConnection) db.close(); }
  if (!all.length) throw new Error('No issues in SQLite; run npm run sync first');
  const page = async (dir, html) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.html'), html);
  };
  await page(out, digestPage(all, 0, true));
  await writeFile(join(out, '.nojekyll'), '');
  await cp(new URL('../assets/', import.meta.url), join(out, 'assets'), { recursive: true });
  for (const [i, d] of all.entries()) await page(join(out, 'digests', d.date), digestPage(all, i, false));
  await page(join(out, 'archive'), archivePage(all));
  await writeJSON(join(out, 'archive/index.json'), all.flatMap(d => itemsOf(d).map(i => ({
    date: d.date, title: i.rss ? i.title_en : i.title_zh, source: i.source, category: i.category, url: i.url,
    text: i.rss ? i.excerpt : [i.title_en, i.summary_zh, i.worth_reading_reason, ...i.tags].join(' ')
  }))));
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { db: { type: 'string' }, out: { type: 'string' } } });
  await render(values.db, values.out);
}
