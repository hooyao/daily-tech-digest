import test from 'node:test';
import assert from 'node:assert/strict';
import config from '../config.json' with { type: 'json' };
import feeds from '../feeds.json' with { type: 'json' };
import { parseFeed, parseHackerNews, requestFeed, collectFeeds } from '../scripts/lib/feeds.mjs';

const rss = `<rss><channel><item><title>R&amp;D</title><guid>001</guid>
  <link>https://example.org/p?a=1&amp;b=2</link><pubDate>Sat, 01 Feb 2025 10:00:00 +0800</pubDate>
  <description><![CDATA[<style>css</style><p>One <em>&amp;</em> two</p><script>alert(1)</script><p>Three</p>]]></description>
  <content:encoded><![CDATA[<p>Full article</p>]]></content:encoded>
  <comments>https://lobste.rs/s/example</comments></item></channel></rss>`;

test('source IDs are stable and each endpoint is requested only once', () => {
  assert.equal(feeds.length, 12);
  assert.equal(new Set(feeds.map(f => f.id)).size, feeds.length);
  assert.equal(new Set(feeds.map(f => f.url)).size, feeds.length);
  assert.equal(feeds.filter(f => f.id === 'hn').length, 1);
  for (const feed of feeds) assert.equal(new URL(feed.url).protocol, 'https:');
});

test('RSS ignores full content, cleans the description and retains discussion metadata', () => {
  const { format, entries } = parseFeed(rss);
  assert.equal(format, 'RSS');
  assert.deepEqual(entries, [{ id: '001', title: 'R&D', url: 'https://example.org/p?a=1&b=2',
    published_at: '2025-02-01T02:00:00.000Z', comments: 'https://lobste.rs/s/example', body: 'One & two Three', truncated: false }]);
});

test('Atom picks alternate URL, original publication time and HTML summary', () => {
  const { format, entries } = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:1</id>
    <title>Example</title><link rel="self" href="https://example.org/feed"/><link rel="alternate" href="https://example.org/post"/>
    <published>2025-02-01T00:00:00Z</published><updated>2025-03-01T00:00:00Z</updated>
    <summary type="html">&lt;p&gt;Text&lt;/p&gt;</summary><content>Full article</content></entry></feed>`);
  assert.equal(format, 'Atom');
  assert.equal(entries[0].published_at, '2025-02-01T00:00:00.000Z');
  assert.equal(entries[0].url, 'https://example.org/post');
  assert.equal(entries[0].body, 'Text');
});

test('no fallback to full content, even when summary is missing; descriptions are bounded', () => {
  const { entries } = parseFeed(`<rss><channel><item><content:encoded>Full text</content:encoded></item>
    <item><description>${'A'.repeat(5000)}</description></item></channel></rss>`);
  assert.equal(entries[0].body, '');
  assert.equal(entries[1].body.length, config.fetch.excerptChars);
  assert.equal(entries[1].truncated, true);
  assert.equal(parseFeed('<feed><entry><content>Body</content></entry></feed>').entries[0].body, '');
});

test('rejects HTML, DTDs and broken XML', () => {
  for (const body of ['<html>error</html>', '<!DOCTYPE rss><rss/>', '<rss><channel></rss>']) {
    assert.throws(() => parseFeed(body));
  }
});

test('HN enforces both thresholds, keeps discussion and never invents article content', () => {
  const feed = feeds.find(f => f.id === 'hn');
  const story = { objectID: '42', title: 'Post', story_text: 'Do not import article text', created_at: '2025-02-01T00:00:00Z', points: 100, num_comments: 25 };
  const hits = [story, { ...story, points: 99 }, { ...story, num_comments: 24 }];
  const { entries, received } = parseHackerNews(JSON.stringify({ hits }), feed);
  assert.equal(received, 3);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, 'https://news.ycombinator.com/item?id=42');
  assert.equal(entries[0].body, '');
  assert.equal(entries[0].commentCount, 25);
  assert.throws(() => parseHackerNews('{}', feed));
});

test('conditional request preserves validators on 304', async t => {
  const cache = { etag: '"abc"', lastModified: 'Mon, 21 Dec 2026 01:02:03 GMT' };
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 304 }));
  const result = await requestFeed(feeds[0], cache);
  const headers = mock.mock.calls[0].arguments[1].headers;
  assert.equal(headers['If-None-Match'], cache.etag);
  assert.equal(headers['If-Modified-Since'], cache.lastModified);
  assert.deepEqual(result.validators, cache);
  assert.equal(result.status.http, 304);
  assert.deepEqual(result.entries, []);
});

test('isolates individual failures and bounds concurrency without retrying HN', async t => {
  let active = 0, peak = 0;
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    peak = Math.max(++active, peak);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (url.href === feeds[0].url) throw new DOMException('timeout', 'TimeoutError');
    if (url.href === feeds[1].url) return new Response('<html/>', { headers: { etag: 'bad' } });
    if (url.hostname === 'hn.algolia.com') return new Response(null, { status: 502 });
    return new Response(rss, { headers: { etag: 'good' } });
  });
  const results = await collectFeeds(feeds);
  assert.equal(peak, 4);
  assert.equal(mock.mock.callCount(), feeds.length);
  assert.equal(results[0].status.error, 'timeout');
  assert.equal(results[1].validators, undefined);
  assert.equal(results[2].validators.etag, 'good');
  assert.equal(results.find(r => r.status.id === 'hn').status.error, 'HTTP 502');
});

test('captures redirect and rejects protocol downgrade', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.redirect('http://example.org/feed', 301));
  const { status } = await requestFeed(feeds[0]);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(status.redirects[0].http, 301);
  assert.match(status.error, /HTTPS/);
});
