import { mkdir, writeFile } from 'node:fs/promises';
import feeds from '../feeds.json' with { type: 'json' };
import { collectFeeds } from './lib/feeds.mjs';

const now = Date.now();
const day = 86_400_000;
const results = await collectFeeds(feeds);
const sources = results.map(({ status, validators, fields, entries }, i) => {
  const lengths = entries.map(e => e.body.length).sort((a, b) => a - b);
  const ages = entries.map(e => (now - Date.parse(e.published_at)) / day);
  const within = days => ages.filter(age => age >= 0 && age <= days).length;
  return {
    ...status, url: feeds[i].url, fields,
    cache: [validators?.etag && 'ETag', validators?.lastModified && 'Last-Modified'].filter(Boolean),
    usable: entries.filter(e => e.title && /^https?:\/\//i.test(e.url) && e.published_at).length,
    in24h: within(1), in7d: within(7),
    medianChars: lengths[Math.floor(lengths.length / 2)] ?? null,
    commentsUrl: entries.filter(e => /^https?:\/\//i.test(e.comments)).length,
    structuredScores: entries.filter(e => Number.isInteger(e.points)).length,
    paywallHints: entries.filter(e => /paid subscribers|subscribe to (?:continue|read|unlock)|upgrade to paid/i.test(e.body)).length
  };
});
await mkdir('data', { recursive: true });
await writeFile('data/probe.json', JSON.stringify({ at: new Date(now).toISOString(), sources }, null, 2) + '\n');
console.table(sources.map(s => ({ id: s.id, http: s.http, type: s.format, count: s.count,
  usable: s.usable, day: s.in24h, week: s.in7d, chars: s.medianChars,
  cache: s.cache.join('+'), info: s.error ?? s.redirects.map(r => `${r.http} ${r.to}`).join(' → ') })));
if (sources.some(s => s.error || (s.count > 0 && !s.usable))) process.exitCode = 1;
