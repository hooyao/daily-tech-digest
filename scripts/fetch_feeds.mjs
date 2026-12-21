import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import feeds from '../feeds.json' with { type: 'json' };
import config from '../config.json' with { type: 'json' };
import { collectFeeds } from './lib/feeds.mjs';
import { day, localTime, hash, canonical, webUrl, writeJSON } from './lib/common.mjs';
import { defaultPath, openDatabase, loadCache, ingest, readIssue, saveIssue } from './lib/database.mjs';
import { build } from './build_digest.mjs';
import { summarize } from './summarize.mjs';
import { render } from './render_site.mjs';

const limits = config.fetch;
function windowStart(last, now, days) {
  if (days) return now - days * day;
  if (!last) return now - limits.firstDays * day;
  return Math.min(last - limits.overlapHours * day / 24, now - limits.minimumHours * day / 24);
}

export function prepare(results, previous, now, days) {
  const cache = {};
  const groups = new Map();
  const generated_at = localTime(now);
  const sources = [];
  let before = 0;
  for (const { status, validators, entries } of results) {
    const feed = feeds.find(f => f.id === status.id);
    const start = windowStart(previous[feed.id]?.last, now, days);
    const source = { ...status, count: entries.length, since: localTime(start), invalid: 0, paywall: false };
    sources.push(source);
    if (status.error) continue;
    let hasFuture = false;
    for (const entry of entries) {
      const published = Date.parse(entry.published_at);
      if (!entry.title?.trim() || !Number.isFinite(published)) { source.invalid++; continue; }
      if (published > now) { hasFuture = true; continue; }
      if (published < start) continue;
      let url;
      try { url = canonical(entry.url); }
      catch { source.invalid++; continue; }
      before++;
      const id = hash(url);
      const group = groups.get(id) ?? { keys: [id], discussions: [] };
      group.keys.push(hash(`${feed.id}:${entry.id || url}`));
      if (feed.kind === 'community' && entry.comments) {
        try {
          const link = webUrl(entry.comments).href;
          if (!group.discussions.some(d => d.url === link)) group.discussions.push({
            platform: feed.id, url: link, points: entry.points ?? null, comments: entry.commentCount ?? null
          });
        } catch { source.invalid++; }
      }
      const body = entry.body.replace(/^comments?$/i, '');
      const paywall = /paid subscribers only|subscribe to (?:continue|read|unlock)|upgrade to paid to read/i.test(body);
      source.paywall ||= paywall;
      const preferOriginal = group.feed?.kind === 'community' && feed.kind !== 'community';
      if (!group.item || preferOriginal || (feed.kind === 'primary' && group.feed.kind !== 'primary')) {
        group.feed = feed;
        group.item = { id, title_en: entry.title.slice(0, 500), url, source: feed.name, kind: feed.kind,
          published_at: entry.published_at, discussions: group.discussions,
          quality: paywall ? 'paywalled' : body ? 'excerpt' : 'title_only',
          truncated: entry.truncated || body.length > limits.excerptChars, excerpt: body.slice(0, limits.excerptChars) };
      }
      groups.set(id, group);
    }
    if (entries.length && source.invalid >= entries.length) source.error = 'No usable entries';
    else cache[feed.id] = { ...(hasFuture ? {} : validators), last: now, days: days ?? null };
  }
  return { date: generated_at.slice(0, 10), generated_at, sources, before, groups: [...groups.values()], cache };
}

export async function sync({ path = defaultPath, days, mode = 'rss', dryRun = false, out = 'dist',
  diagnostics, collect = collectFeeds, edit = summarize, now = Date.now() } = {}) {
  if (!['rss', 'copilot'].includes(mode)) throw new Error('Expected --mode rss or copilot');
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > limits.keepDays)) throw new Error('days must be 1–90');
  if (!dryRun) await mkdir(dirname(path), { recursive: true });
  const db = openDatabase(dryRun && !existsSync(path) ? ':memory:' : path);
  try {
    // One writer; readers keep seeing the last complete edition until render succeeds.
    db.exec('BEGIN IMMEDIATE');
    const previous = loadCache(db);
    const cache = Object.fromEntries(feeds.map(f => {
      const saved = previous[f.id];
      return [f.id, saved?.days === (days ?? null) ? saved : {}];
    }));
    const batch = prepare(await collect(feeds, cache), previous, now, days);
    const candidates = ingest(db, batch, mode);
    if (diagnostics) await writeJSON(diagnostics, candidates);
    if (!batch.sources.length || batch.sources.filter(s => !s.error).length < batch.sources.length / 2) {
      throw new Error('Too many failed feeds');
    }
    let issue = null;
    if (candidates.items.length) {
      const prior = readIssue(db, candidates.date);
      const raw = mode === 'copilot' ? await edit(candidates, prior) : null;
      if (mode === 'copilot' && typeof raw !== 'string') throw new Error('Missing Copilot response');
      issue = build(candidates, raw, prior);
      saveIssue(db, candidates, issue);
    }
    const ready = Boolean(db.prepare('SELECT 1 FROM issues LIMIT 1').get());
    if (ready) await render(db, out);
    db.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
    return { candidates, ready, added: issue?.overview.added ?? 0 };
  } finally { db.close(); } // SQLite rolls back uncommitted writes on error.
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    days: { type: 'string' }, mode: { type: 'string', default: process.env.DIGEST_MODE || 'rss' },
    db: { type: 'string' }, out: { type: 'string' }, dist: { type: 'string' },
    'no-mark-seen': { type: 'boolean' }, 'dry-run': { type: 'boolean' }
  }});
  const { candidates: c, ready, added } = await sync({
    days: values.days === undefined ? undefined : Number(values.days), mode: values.mode,
    path: values.db, diagnostics: values.out, out: values.dist, dryRun: values['dry-run'] || values['no-mark-seen']
  });
  console.table(c.sources.map(({ id, http, count, invalid, error }) => ({ id, http, count, invalid, error })));
  console.log(`${values.mode}: ${c.before} in window → ${c.after} unique; ${c.seen} seen, ${c.deferred} deferred, ${added} published`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
}
