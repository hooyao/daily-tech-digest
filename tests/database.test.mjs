import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync } from '../scripts/fetch_feeds.mjs';
import { enrich } from '../scripts/enrich.mjs';
import { load, validate } from '../scripts/lib/archive.mjs';
import { render } from '../scripts/render_site.mjs';

const now = Date.parse('2026-11-30T15:55:00Z');
const story = id => ({ id, title:`Story ${id} <script>`, url:`https://example.org/${id}`, body:'Short excerpt', published_at:new Date(now).toISOString() });
const source = (id, ...entries) => ({ status:{ id, http:200, redirects:[] }, validators:{etag:'v1'}, entries });
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(),'digest-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return { path:join(dir,'archive'), out:join(dir,'dist'), now, collect:async () => [source('airbnb',story('a'))] };
}
async function snapshot(root) {
  const files = await readdir(root, {recursive:true});
  return Object.fromEntries(await Promise.all(files.filter(f => f.endsWith('.json')).map(async name => [name,await readFile(join(root,name),'utf8')])));
}

test('URL and GUID aliases span months, primary wins and late discussion updates keep the collection date', async t => {
  const opts = await workspace(t);
  const hn = { ...story('a'), url:'https://example.org/a?utm_source=hn', comments:'https://news.ycombinator.com/item?id=23', points:155, commentCount:31 };
  const lob = { ...story('a'), comments:'https://lobste.rs/s/abc' };
  assert.equal((await sync({ ...opts, collect:async () => [source('hn',hn),source('lobsters',lob),source('airbnb',story('a'))] })).added,1);
  const result = await sync({ ...opts, now:now+600000, collect:async (_,cache) => {
    assert.equal(cache.airbnb.etag, 'v1');
    return [source('hn',{...hn,points:211}),source('airbnb',{...story('a'),url:'https://example.org/alias'},story('b'))];
  } });
  assert.equal(result.added,1);
  const store = await load(opts.path);
  assert.equal(store.months.size,2);
  const old = store.months.get('2026-11').cache;
  assert.equal(old.length,1);
  assert.equal(old[0].date, '2026-11-30');
  assert.equal(old[0].source,'Airbnb Tech Blog');
  assert.equal(old[0].discussions.length,2);
  assert.equal(old[0].discussions[0].points,211);
  assert.equal(store.months.get('2026-12').cache[0].date,'2026-12-01');
  assert.equal((await sync(opts)).added,0);
});

test('dry runs, failed feeds and failed renders do not advance the archive', async t => {
  const opts = await workspace(t);
  await sync({ ...opts, dryRun:true });
  await assert.rejects(readdir(opts.path), {code:'ENOENT'});
  await sync(opts);
  const before = await snapshot(opts.path);
  const next = { ...opts, now:now+1000, collect:async () => [source('airbnb',story('b'))] };
  await sync({ ...next,dryRun:true });
  await assert.rejects(sync({ ...next, collect:async () => [{status:{id:'hn',error:'timeout'},entries:[]}] }),/failed feeds/);
  const blocked = join(opts.out,'not-a-directory');
  await writeFile(blocked,'blocked');
  await assert.rejects(sync({ ...next,out:blocked }));
  assert.deepEqual(await snapshot(opts.path),before);
  assert.equal((await sync(next)).added,1);
  assert.equal((await load(opts.path)).months.get('2026-11').cache.length,2);
});

test('enrichment and rebuild never alter feed-owned files, including rejected and deferred links', async t => {
  const opts = await workspace(t);
  await sync({ ...opts,collect:async () => [source('airbnb',...Array.from({length:11},(_,i) => story(String(i))))] });
  const before = await snapshot(opts.path);
  opts.resolve = async () => 'gpt-6-luna';
  const edit = async ({ candidates }) => JSON.stringify({items:[{ id:candidates[0].id, title:'示例', intro:'导读', category:'systems', tags:['存储'] }]});
  await assert.rejects(enrich({...opts,edit:async ()=>'not JSON'}),/Invalid Copilot/);
  await enrich({...opts,edit,dryRun:true});
  assert.deepEqual(await snapshot(opts.path),before);
  assert.equal(await enrich({...opts,edit}),10);
  assert.equal(await enrich({...opts,edit}),1);
  assert.equal(await enrich({...opts,edit:async () => assert.fail('no repeated billing')}),0);
  const after = await snapshot(opts.path);
  for (const name of Object.keys(before)) assert.equal(after[name],before[name]);
  const data = (await load(opts.path)).months.get('2026-11');
  assert.equal(data.cache.length,11);
  assert.equal(Object.values(data.enrichment).filter(note => note.skip).length,9);
  const original = await snapshot(opts.out);
  await rm(opts.out,{recursive:true});
  await render(opts.path,opts.out);
  assert.deepEqual(await snapshot(opts.out),original);
  assert.deepEqual(await snapshot(opts.path),after);
  const notes = await readFile(join(opts.path,'enrichment/2026/11.json'),'utf8');
  await sync({...opts,collect:async () => [source('airbnb',story('new'))]});
  assert.equal(await readFile(join(opts.path,'enrichment/2026/11.json'),'utf8'),notes);
});

test('unknown IDs, unsafe URLs and duplicate identity mappings invalidate a shard', async t => {
  const opts = await workspace(t);
  await sync(opts);
  const store = await load(opts.path), month = store.months.get('2026-11');
  month.enrichment.unknown = {title:'bad'};
  assert.throws(()=>validate(store),/unknown note ID/);
  delete month.enrichment.unknown;
  const row = month.cache[0];
  row.discussions.push({url:'javascript:alert(1)'});
  assert.throws(()=>validate(store),/URL/);
  row.discussions.pop();
  row.aliases.push(row.id);
  assert.throws(()=>validate(store),/duplicate identity/);
});
