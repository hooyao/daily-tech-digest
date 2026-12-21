import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { Parser } from 'htmlparser2';

import config from '../../config.json' with { type: 'json' };

// Feed responses may include the original article; only index description/summary.
const xml = new XMLParser({
  ignoreAttributes: false, parseTagValue: false,
  updateTag: name => name === 'content:encoded' || name === 'content' ? false : name
});
const list = value => value == null ? [] : [].concat(value);
const text = value => typeof value === 'string' ? value : typeof value?.['#text'] === 'string' ? value['#text'] : '';
const hidden = new Set(['script', 'style', 'noscript', 'template']);
const blocks = new Set(['br', 'div', 'p', 'li', 'section', 'pre', 'blockquote', 'tr', 'h1', 'h2', 'h3']);

export function plainText(html) {
  let skip = 0;
  let result = '';
  const parser = new Parser({
    onopentag(name) {
      if (hidden.has(name)) skip++;
      if (blocks.has(name)) result += ' ';
    },
    onclosetag(name) {
      if (hidden.has(name)) skip--;
      if (blocks.has(name)) result += ' ';
    },
    ontext(value) { if (!skip) result += value; }
  });
  parser.end(html);
  return result.replace(/\s+/gu, ' ').trim();
}

export function parseFeed(body) {
  if (/<!DOCTYPE\b/i.test(body)) throw new Error('HTML or unsupported DTD');
  const valid = XMLValidator.validate(body);
  if (valid !== true) throw new Error(`Invalid XML: ${valid.err.code} at line ${valid.err.line}`);
  const doc = xml.parse(body);
  const atom = doc.feed != null;
  if (!atom && !doc.rss?.channel) throw new Error('Not RSS or Atom');
  const rows = list(atom ? doc.feed.entry : doc.rss.channel.item);
  const entries = rows.map(row => {
    const link = list(row.link).find(l => !l?.['@_rel'] || l['@_rel'] === 'alternate');
    const summary = plainText(text(atom ? row.summary : row.description));
    const date = Date.parse(text(row.published) || text(row.pubDate) || text(row['dc:date']) || text(row.updated));
    return {
      id: text(row.guid) || text(row.id),
      title: text(row.title),
      url: link?.['@_href'] ?? text(link),
      published_at: Number.isFinite(date) ? new Date(date).toISOString() : null,
      comments: text(row.comments),
      body: summary.slice(0, config.fetch.excerptChars),
      truncated: summary.length > config.fetch.excerptChars
    };
  });
  return { format: atom ? 'Atom' : 'RSS', fields: Object.keys(rows[0] ?? {}), entries };
}

// Keep the original hnrss thresholds without making additional requests for each story.
export function parseHackerNews(body, feed) {
  const { hits, nbHits } = JSON.parse(body);
  if (!Array.isArray(hits)) throw new Error('Missing HN hits');
  const entries = [];
  for (const hit of hits) {
    if (typeof hit.objectID !== 'string' || !/^\d+$/.test(hit.objectID) || typeof hit.title !== 'string' || !Number.isFinite(Date.parse(hit.created_at)) ||
        !Number.isInteger(hit.points) || !(hit.num_comments === null || Number.isInteger(hit.num_comments))) {
      throw new Error('Invalid HN story');
    }
    if (hit.points < feed.minPoints || (hit.num_comments ?? 0) < feed.minComments) continue;
    const comments = `https://news.ycombinator.com/item?id=${hit.objectID}`;
    entries.push({
      id: hit.objectID, title: hit.title, url: hit.url || comments, comments,
      points: hit.points, commentCount: hit.num_comments,
      published_at: new Date(hit.created_at).toISOString(), body: ''
    });
  }
  return { format: 'HN JSON', fields: Object.keys(hits[0] ?? {}), entries, received: hits.length, available: nbHits };
}

const maxBytes = 8 * 1024 * 1024;
const userAgent = 'DailyTechDigest/0.1 (+https://github.com/hooyao/daily-tech-digest)';

// The caller decides when to commit validators. Never reuse a failed response's headers.
export async function requestFeed(feed, cache = {}) {
  const status = { id: feed.id, http: null, redirects: [] };
  const headers = { 'User-Agent': userAgent, Accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml, */*;q=0.5' };
  if (feed.format === 'hn-algolia') headers.Accept = 'application/json';
  if (cache.etag) headers['If-None-Match'] = cache.etag;
  if (cache.lastModified) headers['If-Modified-Since'] = cache.lastModified;
  const signal = AbortSignal.timeout(15_000);
  let url = new URL(feed.url);
  try {
    for (;;) {
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Expected HTTPS feed');
      const r = await fetch(url, { headers, signal, redirect: 'manual' });
      status.http = r.status;
      if ([301, 302, 303, 307, 308].includes(r.status)) {
        await r.body?.cancel();
        const target = r.headers.get('location');
        if (!target || status.redirects.length >= 5) throw new Error('Invalid or excessive redirects');
        url = new URL(target, url);
        status.redirects.push({ http: r.status, to: url.href });
        continue;
      }
      if (r.status === 304 && (cache.etag || cache.lastModified)) return { status, validators: cache, entries: [] };
      if (!r.ok) {
        await r.body?.cancel();
        throw new Error(`HTTP ${r.status}`);
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of r.body) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw new Error('Feed exceeds 8 MiB');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      const { format, fields, entries, received, available } = feed.format === 'hn-algolia'
        ? parseHackerNews(body, feed) : parseFeed(body);
      const validators = { etag: r.headers.get('etag'), lastModified: r.headers.get('last-modified') };
      return { status: { ...status, format, count: entries.length, received, available }, validators, fields, entries };
    }
  } catch (error) {
    return { status: { ...status, error: error.cause?.code ?? error.message }, entries: [] };
  }
}

export async function collectFeeds(feeds, cache = {}) {
  const queue = feeds.entries();
  const results = [];
  async function worker() {
    for (const [index, feed] of queue) results[index] = await requestFeed(feed, cache[feed.id]);
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return results;
}
