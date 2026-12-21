import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical } from '../scripts/lib/common.mjs';
import { prepare, sync } from '../scripts/fetch_feeds.mjs';
import { openDatabase, ingest, saveIssue, readIssue } from '../scripts/lib/database.mjs';
import { build, validate } from '../scripts/build_digest.mjs';
import { render } from '../scripts/render_site.mjs';
import { createSearch } from '../assets/archive.js';

const dates = ['2026-11-30', '2026-12-01', '2026-12-21'];
function sample(date, slug = 'original') {
  const published_at = date + 'T00:00:00Z';
  const entry = { id: slug, title: 'A <script>alert(1)</script> & "B"', url: `https://example.org/${slug}?id=1&utm_source=HN`, published_at, body: 'Z'.repeat(5000) };
  const source = (id, extra) => ({ status: { id, http: 200, redirects: [] }, entries: [{ ...entry, ...extra }] });
  const results = [source('hn', { comments: 'https://news.ycombinator.com/item?id=123', points: 150, commentCount: 30 }),
    source('lobsters', { comments: 'https://lobste.rs/s/test', body: 'Comments' }), source('airbnb', { url: `https://example.org/${slug}?id=1` })];
  const now = Date.parse(published_at);
  const db = openDatabase(':memory:');
  const candidates = ingest(db, prepare(results, {}, now, 7), 'copilot');
  db.close();
  const decision = { id: candidates.items[0].id, category: 'systems', top_pick: true, tags: ['DB', 'C#'],
    title_zh: `测试 ${date} <script>`, summary_zh: '正文包含 & 和 <script>。不能执行。', worth_reading_reason: '测试链接。' };
  const summary = { items: [decision], dropped_summary: '无' };
  const digest = build(candidates, '```json\n' + JSON.stringify(summary) + '\n```');
  return { results, candidates, now, decision, summary, digest };
}

test('URL identity removes known trackers, preserves business arguments and refuses unsafe schemes', () => {
  assert.equal(canonical('https://EXAMPLE.org:443/a?id=7&utm_medium=web&ref=hn#top'), 'https://example.org/a?id=7');
  assert.notEqual(canonical('https://example.org/a?ref=1'), canonical('https://example.org/a?ref=2'));
  for (const url of ['javascript:alert(1)', 'data:text/html,foo', '//example.org', 'https://user@example.org']) assert.throws(() => canonical(url));
});

test('three sources merge into a primary article with two discussions; SQLite suppresses reruns', () => {
  const { results, candidates, now, digest } = sample(dates[0]);
  assert.equal(candidates.before, 3);
  assert.equal(candidates.after, 1);
  const item = digest.top_picks[0];
  assert.equal(item.source, 'Airbnb Tech Blog');
  assert.equal(item.discussions.length, 2);
  assert.equal(item.discussions[0].comments, 30);
  assert.equal(item.discussions[1].points, null);
  assert.equal(item.truncated, true);
  assert.ok(!('excerpt' in item));
  const db = openDatabase(':memory:');
  const batch = prepare(results, {}, now, 7);
  saveIssue(db, ingest(db, batch, 'copilot'), digest);
  assert.equal(ingest(db, batch, 'copilot').items.length, 0);
  assert.deepEqual(readIssue(db, dates[0]), digest);
  db.close();
});

test('same-day run retains prior selections and empty editorial result skips publication', () => {
  const prior = sample(dates[0]).digest;
  const { candidates, summary } = sample(dates[0], 'extra');
  summary.items[0].top_pick = false;
  const next = build(candidates, JSON.stringify(summary), prior);
  assert.equal(next.overview.selected, 2);
  assert.deepEqual(next.top_picks, prior.top_picks);
  assert.equal(next.categories.systems.length, 1);
  assert.equal(build(candidates, '{"items":[],"dropped_summary":"信息不足"}', prior), null);
});

test('reject malformed output, invented links, unknown or duplicate IDs and incomplete snapshots', () => {
  const { candidates, decision, digest } = sample(dates[0]);
  assert.throws(() => build(candidates, 'invalid'));
  for (const items of [[decision, decision], [{...decision,id:'invented'}], [{...decision,url:'https://example.org'}], [{...decision,tags:null}]]) {
    assert.throws(() => build(candidates, JSON.stringify({items,dropped_summary:'无'})));
  }
  const item = digest.top_picks[0];
  for (const bad of [{ url: 'javascript:alert(1)' }, { summary_zh: undefined }, { discussions: [{ url:'data:text/plain,foo' }] }]) {
    assert.throws(() => validate({ ...digest, top_picks: [{ ...item, ...bad }] }));
  }
});

test('search requires all keywords and category to match one link, not merely one issue', () => {
  const a = { date: dates[1], category: 'ai', title: '模型', source: 'Blog', text: '训练 LLM' };
  const b = { date: dates[1], category: 'systems', title: '缓存', source: 'Forum', text: '存储' };
  const search = createSearch([a, b]);
  assert.deepEqual(search({ query: '模型 缓存' }), []);
  assert.deepEqual(search({ query: '训练', category: 'systems' }), []);
  assert.deepEqual(search({ query: '模型 ＬＬＭ', category: 'ai' }), [a]);
});

test('single issue and cross-month archive have complete, safe project-relative navigation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'daily-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir,'digest.sqlite'), out = join(dir,'dist');
  const page = path => readFile(join(out,path,'index.html'),'utf8');
  for (const date of dates) {
    const { now, results, summary } = sample(date, date);
    await sync({ path: src, out, now, mode: 'copilot', collect: async () => results, edit: async () => JSON.stringify(summary) });
    await render(src, out);
    if (date === dates[0]) assert.doesNotMatch(await page(''), /← 上一期|下一期 →/);
  }
  const home = await page('');
  assert.match(home, /测试 2026-12-21 &lt;script&gt;/);
  assert.match(home, /摘要截断/);
  assert.match(home, /<header>[\s\S]*<details id="info">[\s\S]*过滤说明[\s\S]*源状态[\s\S]*<\/header>/);
  assert.doesNotMatch(home.split('<main>')[1], /过滤说明|源状态|源正常|<table>/);
  assert.doesNotMatch(home, /<script>alert|refresh/i);
  const archive = await page('archive');
  assert.deepEqual([...archive.matchAll(/data-date="([^"]+)"/g)].map(m => m[1]), dates.toReversed());
  assert.equal((archive.match(/class="month"/g) ?? []).length, 2);
  assert.doesNotMatch(archive, /测试 2026|<strong>|id="info"/);
  const rows = JSON.parse(await readFile(join(out, 'archive/index.json'), 'utf8'));
  assert.ok(!JSON.stringify(rows).includes('ZZZZ'));
  assert.equal(rows[0].url, `https://example.org/${dates[2]}?id=1`);
  const search = createSearch(rows);
  assert.deepEqual(search({ from: dates[1], to: dates[1], query: '不能执行 Airbnb c#', category: 'systems' }), [rows[1]]);
  assert.deepEqual(search({ from: dates[1] }).map(r => r.date), dates.slice(1).reverse());
  assert.deepEqual(search({ to: dates[0] }), [rows[2]]);
  assert.equal(search({ category: 'ai' }).length, 0);
  const middle = await page('digests/2026-12-01');
  assert.match(middle, /2026-11-30\/">← 上一期/);
  assert.match(middle, /2026-12-21\/">下一期 →/);
  for (const path of ['', 'archive/', ...dates.map(d => `digests/${d}/`)]) {
    const html = await page(path);
    for (const [,target] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^https?:/.test(target)) continue;
      const url = new URL(target, 'https://example.org/project/' + path);
      assert.ok(url.pathname.startsWith('/project/'));
      await stat(join(out, url.pathname.slice(9), url.pathname.endsWith('/') ? 'index.html' : ''));
    }
  }
  const db = openDatabase(src);
  db.prepare('UPDATE articles SET url=? WHERE issue_date=?').run('javascript:alert(1)', dates[2]);
  db.close();
  await assert.rejects(render(src,out));
  assert.equal(await page(''),home);
});
