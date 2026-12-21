import { parseArgs } from 'node:util';
import { appendFile } from 'node:fs/promises';
import feeds from '../feeds.json' with { type: 'json' };
import config from '../config.json' with { type: 'json' };
import { collectFeeds } from './lib/feeds.mjs';
import { day, localTime, hash, canonical, webUrl, readJSON, writeJSON } from './lib/common.mjs';

const limits = config.fetch;
function windowStart(last, now, days) {
  if (days) return now - days * day;
  if (!last) return now - limits.firstDays * day;
  return Math.min(last - limits.overlapHours * day / 24, now - limits.minimumHours * day / 24);
}

export function select(results, previous, now, days) {
  const state = { schema_version: 1, feeds: { ...previous.feeds }, seen: {} };
  for (const [id, at] of Object.entries(previous.seen ?? {})) {
    if (at > now - limits.keepDays * day) state.seen[id] = at;
  }
  const groups = new Map();
  const generated_at = localTime(now);
  const sources = [];
  let before = 0;
  for (const { status, validators, entries } of results) {
    const feed = feeds.find(f => f.id === status.id);
    const start = windowStart(state.feeds[feed.id]?.last, now, days);
    const source = { ...status, count: entries.length, since: localTime(start), invalid: 0, paywall: false };
    sources.push(source);
    if (status.error) continue;
    let hasFuture = false;
    for (const entry of entries) {
      if (!entry.title?.trim() || !entry.published_at) { source.invalid++; continue; }
      const published = Date.parse(entry.published_at);
      if (published > now) { hasFuture = true; continue; }
      if (published < start) continue;
      let url;
      try { url = canonical(entry.url); }
      catch { source.invalid++; continue; }
      before++;
      const id = hash(url);
      const key = hash(`${feed.id}:${entry.id || url}`);
      const group = groups.get(id) ?? { id, keys: [id], discussions: [], origins: [] };
      group.keys.push(key);
      group.origins.push(feed.id);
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
        const length = limits.excerptChars[feed.tier - 1];
        group.feed = feed;
        group.item = { id, title_en: entry.title.slice(0, 500), url, source: feed.name, kind: feed.kind,
          published_at: entry.published_at, discussions: group.discussions,
          quality: paywall ? 'paywalled' : (feed.kind === 'community' || body.length < 60) ? 'title_only' : 'excerpt',
          truncated: body.length > length, excerpt: body.slice(0, length) };
      }
      groups.set(id, group);
    }
    if (entries.length && source.invalid >= entries.length) source.error = 'No usable entries';
    else state.feeds[feed.id] = { ...(hasFuture ? {} : validators), last: now, days: days ?? null };
  }
  const items = [];
  const totals = new Map();
  let chars = 0, seen = 0, deferred = 0;
  const sorted = [...groups.values()].sort((a, b) => a.feed.tier - b.feed.tier || b.item.published_at.localeCompare(a.item.published_at));
  for (const { keys, item, feed, origins } of sorted) {
    if (keys.some(k => state.seen[k])) { seen++; continue; }
    const count = totals.get(feed.id) ?? 0;
    const size = JSON.stringify(item).length;
    if (count >= feed.maxCandidates || items.length >= limits.maxCandidates || chars + size > limits.maxChars) {
      deferred++;
      // Do not let a 304 hide a deferred item on the next run.
      for (const origin of origins) state.feeds[origin] = { last: previous.feeds?.[origin]?.last ?? 0 };
      continue;
    }
    for (const key of keys) state.seen[key] = now;
    totals.set(feed.id, count + 1);
    chars += size;
    items.push(item);
  }
  const candidates = { date: generated_at.slice(0, 10), generated_at, sources, before, after: groups.size, seen, deferred, items };
  return { candidates, state };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    days: { type: 'string' }, out: { type: 'string', default: 'data/candidates.json' },
    state: { type: 'string', default: 'archive/state.json' }, 'no-mark-seen': { type: 'boolean' }, 'dry-run': { type: 'boolean' }
  }});
  const days = values.days === undefined ? undefined : Number(values.days);
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > limits.keepDays)) throw new Error('days must be 1–90');
  const previous = await readJSON(values.state, { schema_version: 1, feeds: {}, seen: {} });
  if (previous.schema_version !== 1 || !previous.seen || !previous.feeds ||
      Object.values(previous.seen).some(at => !Number.isSafeInteger(at)) ||
      Object.values(previous.feeds).some(s => !Number.isSafeInteger(s.last))) throw new Error('Unsupported state');
  const now = Date.now();
  const cache = Object.fromEntries(feeds.map(f => {
    const saved = previous.feeds[f.id];
    return [f.id, saved?.days === (days ?? null) ? saved : {}];
  }));
  const { candidates, state } = select(await collectFeeds(feeds, cache), previous, now, days);
  await writeJSON(values.out, candidates);
  console.table(candidates.sources.map(({ id, http, count, invalid, error }) => ({ id, http, count, invalid, error })));
  console.log(`In window ${candidates.before} → unique ${candidates.after} → candidates ${candidates.items.length}; seen ${candidates.seen}, deferred ${candidates.deferred}`);
  if (candidates.sources.filter(s => !s.error).length < feeds.length / 2) throw new Error('Too many failed feeds');
  if (!values['no-mark-seen'] && !values['dry-run']) await writeJSON('data/pending-state.json', state);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `count=${candidates.items.length}\n`);
}
