import { DatabaseSync } from 'node:sqlite';
import config from '../../config.json' with { type: 'json' };
import feeds from '../../feeds.json' with { type: 'json' };
import { validate } from '../build_digest.mjs';

export const defaultPath = 'archive/digest.sqlite';
const byFeed = new Map(feeds.map(f => [f.id, f]));
const schema = `
  CREATE TABLE feed_cache (feed_id TEXT PRIMARY KEY, validators TEXT NOT NULL) STRICT;
  CREATE TABLE issues (
    date TEXT PRIMARY KEY, generated_at TEXT NOT NULL, overview TEXT NOT NULL,
    sources TEXT NOT NULL, dropped_summary TEXT NOT NULL
  ) STRICT;
  CREATE TABLE articles (
    id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, feed_id TEXT NOT NULL,
    title_en TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, published_at TEXT NOT NULL,
    excerpt TEXT NOT NULL, quality TEXT NOT NULL, truncated INTEGER NOT NULL, discussions TEXT NOT NULL,
    reviewed INTEGER NOT NULL DEFAULT 0, issue_date TEXT REFERENCES issues(date),
    position INTEGER, pick INTEGER, category TEXT, editorial TEXT
  ) STRICT;
  CREATE INDEX issue_order ON articles(issue_date, position);
  CREATE INDEX pending ON articles(published_at DESC) WHERE reviewed = 0;
  CREATE TABLE identities (key TEXT PRIMARY KEY, article_id TEXT NOT NULL REFERENCES articles(id)) STRICT;
  PRAGMA user_version = 1;`;

export function openDatabase(path = defaultPath, readOnly = false) {
  const db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (!readOnly && version === 0) db.exec(`BEGIN; ${schema} COMMIT;`);
    else if (version !== 1) throw new Error(`Unsupported database version: ${version}`);
    return db;
  } catch (error) { db.close(); throw error; }
}

export function loadCache(db) {
  return Object.fromEntries(db.prepare('SELECT * FROM feed_cache').all().map(row => [row.feed_id, JSON.parse(row.validators)]));
}

function article(row) {
  const { id, url, title_en, source, kind, published_at, quality, excerpt } = row;
  return { id, url, title_en, source, kind, published_at, quality, excerpt,
    truncated: Boolean(row.truncated), discussions: JSON.parse(row.discussions) };
}

// Keep both canonical URL and feed-scoped GUID identities, including late community links.
export function ingest(db, batch, mode) {
  const cache = db.prepare('INSERT OR REPLACE INTO feed_cache VALUES (?, ?)');
  for (const [id, value] of Object.entries(batch.cache)) cache.run(id, JSON.stringify(value));
  const find = db.prepare('SELECT a.* FROM identities i JOIN articles a ON a.id=i.article_id WHERE i.key=?');
  const alias = db.prepare('INSERT OR IGNORE INTO identities VALUES (?, ?)');
  const upsert = db.prepare(`INSERT INTO articles
    (id,url,feed_id,title_en,source,kind,published_at,excerpt,quality,truncated,discussions)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    feed_id=excluded.feed_id, title_en=excluded.title_en, source=excluded.source, kind=excluded.kind,
    published_at=excluded.published_at, excerpt=excluded.excerpt, quality=excluded.quality,
    truncated=excluded.truncated, discussions=excluded.discussions`);
  let added = 0;
  for (const { item, feed, keys } of batch.groups) {
    let old;
    for (const key of keys) { old = find.get(key); if (old) break; }
    const id = old?.id ?? item.id;
    const links = new Map((old ? JSON.parse(old.discussions) : []).map(d => [d.url, d]));
    for (const d of item.discussions) links.set(d.url, d);
    const preferOld = old && (old.kind === 'primary' || (old.kind !== 'community' && item.kind === 'community') || old.feed_id === feed.id);
    const a = preferOld ? old : item;
    upsert.run(id, old?.url ?? item.url, preferOld ? old.feed_id : feed.id, a.title_en, a.source, a.kind,
      a.published_at, a.excerpt, a.quality, Number(a.truncated), JSON.stringify([...links.values()]));
    for (const key of keys) alias.run(key, id);
    if (!old) added++;
  }

  // Budget only the model input. Deferred links stay in SQLite, even if the next feed returns 304.
  const pending = db.prepare('SELECT * FROM articles WHERE reviewed=0 ORDER BY published_at DESC, id').all();
  if (mode === 'copilot') pending.sort((a,b) => byFeed.get(a.feed_id).tier - byFeed.get(b.feed_id).tier);
  const items = [], totals = new Map();
  let chars = 0;
  for (const row of pending) {
    const item = article(row);
    item.feed_id = row.feed_id;
    if (mode === 'copilot') {
      const limit = config.fetch;
      const count = totals.get(row.feed_id) ?? 0;
      const size = JSON.stringify(item).length;
      if (count >= byFeed.get(row.feed_id).maxCandidates || items.length >= limit.maxCandidates || chars + size > limit.maxChars) continue;
      totals.set(row.feed_id, count + 1);
      chars += size;
    }
    items.push(item);
  }
  const { date, generated_at, before, sources } = batch;
  return { date, generated_at, before, sources, after: batch.groups.length, seen: batch.groups.length - added,
    carried: pending.length - added, deferred: pending.length - items.length, items };
}

export function saveIssue(db, candidates, digest) {
  const reviewed = db.prepare('UPDATE articles SET reviewed=1 WHERE id=?');
  for (const item of candidates.items) reviewed.run(item.id);
  if (!digest) return;
  validate(digest);
  db.prepare(`INSERT INTO issues VALUES (?,?,?,?,?) ON CONFLICT(date) DO UPDATE SET
    generated_at=excluded.generated_at, overview=excluded.overview, sources=excluded.sources, dropped_summary=excluded.dropped_summary`)
    .run(digest.date, digest.generated_at, JSON.stringify(digest.overview), JSON.stringify(digest.sources), digest.dropped_summary);
  const select = db.prepare(`UPDATE articles SET issue_date=?,position=?,pick=?,category=?,editorial=?
    WHERE id=? AND (issue_date IS NULL OR issue_date=?)`);
  let position = 0;
  for (const group of [digest.top_picks, ...Object.values(digest.categories)]) {
    for (const i of group) {
      const { title_zh, tags, summary_zh, worth_reading_reason } = i;
      const copy = i.rss ? null : JSON.stringify({ title_zh, tags, summary_zh, worth_reading_reason });
      const result = select.run(digest.date, position++, Number(group === digest.top_picks), i.category, copy, i.id, digest.date);
      if (result.changes !== 1) throw new Error('Unknown or previously published article');
    }
  }
}

export function readIssue(db, date) {
  const issue = db.prepare('SELECT * FROM issues WHERE date=?').get(date);
  if (!issue) return null;
  const categories = Object.fromEntries(Object.keys(config.categories).map(k => [k, []]));
  const top_picks = [];
  for (const row of db.prepare('SELECT * FROM articles WHERE issue_date=? ORDER BY position').iterate(date)) {
    const { kind, excerpt, ...facts } = article(row);
    const copy = row.editorial ? JSON.parse(row.editorial) : { rss: true, excerpt, tags: [] };
    const group = row.pick ? top_picks : categories[row.category];
    group.push({ ...copy, ...facts, category: row.category });
  }
  return validate({ schema_version: 1, ...issue, overview: JSON.parse(issue.overview),
    sources: JSON.parse(issue.sources), categories, top_picks });
}
