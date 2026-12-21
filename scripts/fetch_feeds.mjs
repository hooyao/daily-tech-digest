import { parseArgs } from 'node:util';
import { appendFile } from 'node:fs/promises';
import feeds from '../feeds.json' with { type: 'json' };
import config from '../config.json' with { type: 'json' };
import { collectFeeds } from './lib/feeds.mjs';
import { day, localTime, hash, canonical, webUrl, writeJSON } from './lib/common.mjs';
import { load, saveFeeds, shard, validate } from './lib/archive.mjs';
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

export function ingest(store, batch) {
  const identities = validate(store);
  const added = [];
  for (const { keys, feed, item } of batch.groups) {
    let row = keys.map(k => identities.get(k)).find(Boolean);
    const { id, url, title_en:title, source, published_at, excerpt, quality, truncated, discussions } = item;
    const facts = { feed_id:feed.id, source, title, published_at, excerpt, quality, truncated };
    if (!row) {
      row = { id, date:batch.date, ...facts, url, discussions:[], aliases:[] };
      shard(store, batch.date.slice(0,7)).cache.push(row);
      identities.set(id, row);
      added.push(row);
    } else {
      // A later primary feed may supersede a community submission, never the reverse.
      const previous = feeds.find(f => f.id === row.feed_id);
      if (row.feed_id === feed.id || (feed.kind === 'primary' && previous?.kind !== 'primary') ||
          (feed.kind !== 'community' && previous?.kind === 'community')) Object.assign(row, facts);
    }
    for (const key of keys) {
      if (identities.has(key)) continue;
      row.aliases.push(key);
      identities.set(key, row);
    }
    const links = new Map(row.discussions.map(d => [d.url,d]));
    for (const d of discussions) links.set(d.url,d);
    row.discussions = [...links.values()];
  }
  Object.assign(store.feeds, batch.cache);
  if (added.length) {
    const { date, generated_at, sources, before } = batch;
    shard(store,date.slice(0,7)).status[date] = { generated_at, sources,
      overview:{ before, after:batch.groups.length, added:added.length } };
  }
  validate(store);
  return added;
}

export async function sync({ path = 'archive', days, dryRun = false, out = 'dist',
  diagnostics, collect = collectFeeds, now = Date.now() } = {}) {
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > limits.keepDays)) throw new Error('days must be 1–90');
  const store = await load(path);
  const cache = Object.fromEntries(feeds.map(f => {
    const saved = store.feeds[f.id];
    return [f.id, saved?.days === (days ?? null) ? saved : {}];
  }));
  const batch = prepare(await collect(feeds, cache), store.feeds, now, days);
  if (diagnostics) await writeJSON(diagnostics, { date:batch.date, sources:batch.sources, items:batch.groups.map(g => g.item) });
  if (!batch.sources.length || batch.sources.filter(s => !s.error).length < batch.sources.length / 2) throw new Error('Too many failed feeds');
  const added = ingest(store,batch).length;
  const ready = store.months.size > 0;
  if (ready) await render(store, out);
  if (!dryRun) await saveFeeds(path, store);
  return { batch, ready, added };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    days: { type: 'string' }, archive: { type: 'string' }, out: { type: 'string' }, dist: { type: 'string' },
    'no-mark-seen': { type: 'boolean' }, 'dry-run': { type: 'boolean' }
  }});
  const { batch, ready, added } = await sync({
    days: values.days === undefined ? undefined : Number(values.days),
    path: values.archive, diagnostics: values.out, out: values.dist, dryRun: values['dry-run'] || values['no-mark-seen']
  });
  console.table(batch.sources.map(({ id, http, count, invalid, error }) => ({ id, http, count, invalid, error })));
  console.log(`${batch.before} in window → ${batch.groups.length} unique; ${added} added`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
}
