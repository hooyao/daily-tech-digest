import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync } from '../scripts/fetch_feeds.mjs';
import { openDatabase, readIssue } from '../scripts/lib/database.mjs';
import { render } from '../scripts/render_site.mjs';

const date = '2026-11-30';
const now = Date.parse(date + 'T00:00:00Z');
const story = id => ({ id, title: `Story ${id} <script>`, url: `https://example.org/${id}`, body: 'Short excerpt', published_at: new Date(now).toISOString() });
const source = (...entries) => [{ status: { id: 'airbnb', http: 200, redirects: [] }, validators: { etag: 'v1' }, entries }];
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'digest-db-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { path: join(dir, 'digest.sqlite'), out: join(dir, 'dist'), now, collect: async () => source(story('a')) };
}

test('RSS works without AI, stores one article, merges later discussions and rebuilds offline', async t => {
  const options = await workspace(t);
  options.edit = () => assert.fail('RSS should never call Copilot');
  assert.equal((await sync(options)).added, 1);
  const rerun = await sync({ ...options, collect: async (_, cache) => {
    assert.equal(cache.airbnb.etag, 'v1');
    const [hn] = source({ ...story('a'), comments: 'https://news.ycombinator.com/item?id=23', points: 155, commentCount: 31 });
    hn.status.id = 'hn';
    return [hn];
  } });
  assert.equal(rerun.added, 0);
  assert.equal((await sync({ ...options, collect: async () => source(story('b')) })).added, 1);
  const db = openDatabase(options.path, true);
  try {
    const d = readIssue(db, date);
    assert.equal(d.overview.selected, 2);
    assert.equal(d.categories.systems[0].discussions[0].points, 155);
    assert.equal(db.prepare('SELECT count(*) AS n FROM articles').get().n, 2);
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally { db.close(); }
  const before = await readFile(options.path);
  const page = join(options.out, 'index.html');
  const first = await readFile(page, 'utf8');
  assert.match(first, /Story a &lt;script&gt;/);
  assert.doesNotMatch(first, /值得点开|undefined/);
  await rm(options.out, { recursive: true });
  await render(options.path, options.out);
  assert.equal(await readFile(page, 'utf8'), first);
  assert.deepEqual(await readFile(options.path), before);
});

test('dry run and failed model, feed or render do not advance the database', async t => {
  const opts = await workspace(t);
  await sync({ ...opts, dryRun: true });
  await assert.rejects(readFile(opts.path), { code: 'ENOENT' });
  await sync(opts);
  const before = await readFile(opts.path);
  const next = { ...opts, now: now + 1000, collect: async () => source(story('b')) };
  await sync({ ...next, dryRun: true });
  assert.deepEqual(await readFile(opts.path), before);
  await assert.rejects(sync({ ...next, mode: 'copilot', edit: async () => 'invalid' }), /Invalid Copilot/);
  await assert.rejects(sync({ ...next, collect: async () => [{status:{ id:'hn', error:'timeout' },entries:[]}] }), /failed feeds/);
  const file = join(opts.out, 'not-a-directory');
  await writeFile(file, 'blocked');
  await assert.rejects(sync({ ...next, out: file }));
  assert.deepEqual(await readFile(opts.path), before);
  assert.equal((await sync(next)).added, 1);
});

test('over-budget links survive 304; rejected links are not repeatedly charged', async t => {
  const opts = await workspace(t);
  const skip = async () => '{"items":[],"dropped_summary":"无相关链接"}';
  const batch = await sync({ ...opts, mode: 'copilot', edit: skip,
    collect: async () => source(...Array.from({length:11}, (_, i) => story(String(i)))) });
  assert.equal(batch.ready, false);
  assert.equal(batch.candidates.deferred, 1);
  const repeat = await sync({ ...opts, collect: async () => [{ status:{ id:'airbnb', http:304, redirects:[] }, validators:{ etag:'v1' }, entries:[] }] });
  assert.equal(repeat.added, 1);
  assert.equal(repeat.candidates.carried, 1);
  const db = openDatabase(opts.path, true);
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM articles WHERE reviewed=1 AND issue_date IS NULL').get().n, 10);
  } finally { db.close(); }
});
