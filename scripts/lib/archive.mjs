import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash, readJSON, webUrl } from './common.mjs';
import config from '../../config.json' with { type: 'json' };

export const archive = () => ({ feeds: {}, months: new Map() });
export function shard(store, month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid month');
  if (!store.months.has(month)) store.months.set(month, { cache: [], enrichment: {}, translations: {}, status: {} });
  return store.months.get(month);
}
const file = (root, kind, month) => join(root, kind, month.slice(0,4), `${month.slice(5)}.json`);
const check = (ok, field) => { if (!ok) throw new Error(`Invalid archive ${field}`); };
const str = (v, max) => typeof v === 'string' && v.trim() && v.length <= max;
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const key = v => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v);
const validDate = day => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
export function validateNote(note) {
  check(obj(note) && Object.keys(note).every(k => ['title','intro','category','tags','slot','order','art','model','generated_at','prompt_version','skip'].includes(k)), 'note fields');
  check(note.skip === true || str(note.title, 250), 'note title');
  if ('intro' in note) check(str(note.intro, 500), 'intro');
  if ('category' in note) check(typeof note.category === 'string' && Object.hasOwn(config.categories, note.category), 'category');
  if ('tags' in note) check(Array.isArray(note.tags) && note.tags.length <= 3 && note.tags.every(t => str(t, 40)), 'tags');
  if ('slot' in note) check(['lead','read','brief'].includes(note.slot), 'slot');
  if ('order' in note) check(Number.isSafeInteger(note.order) && note.order >= 0, 'order');
  if ('art' in note) check(note.art === 'coast.png', 'art');
}

export function validateTranslation(t) {
  check(obj(t) && Object.keys(t).every(k => ['title','terms','model','source_hash','generated_at'].includes(k)), 'translation fields');
  // Name-only titles can stay unchanged, but must match the recorded source hash.
  check(str(t.title, 500) && (/\p{Script=Han}/u.test(t.title) || hash(t.title) === t.source_hash), 'Chinese title');
  check(Array.isArray(t.terms) && t.terms.length >= 1 && t.terms.length <= 10 && t.terms.every(w => str(w, 80)), 'title terms');
  check(key(t.source_hash) && str(t.model, 100) && str(t.generated_at, 50) && Number.isFinite(Date.parse(t.generated_at)), 'translation metadata');
}

// Reconstruct the permanent URL/GUID lookup from the shards instead of maintaining a second database.
export function validate(store) {
  const ids = new Map();
  for (const [month, { cache, enrichment, translations, status }] of store.months) {
    check(Array.isArray(cache) && obj(enrichment) && obj(translations) && obj(status), 'month');
    const inMonth = new Set();
    for (const row of cache) {
      check(validDate(row.date) && row.date.startsWith(month) && Object.hasOwn(status, row.date), 'issue date');
      webUrl(row.url);
      check(key(row.id) && row.id === hash(row.url) && !ids.has(row.id), 'duplicate or mismatched URL');
      check(str(row.title, 500) && str(row.source, 150) && str(row.feed_id, 80) && typeof row.excerpt === 'string' && row.excerpt.length <= 320, 'feed metadata');
      check(str(row.published_at, 50) && Number.isFinite(Date.parse(row.published_at)) && typeof row.truncated === 'boolean' && ['title_only','paywalled','excerpt'].includes(row.quality), 'article metadata');
      check(Array.isArray(row.discussions) && Array.isArray(row.aliases), 'article lists');
      for (const d of row.discussions) {
        webUrl(d.url);
        check(['hn','lobsters'].includes(d.platform) && [d.points,d.comments].every(n => n === null || (Number.isSafeInteger(n) && n >= 0)), 'discussion');
      }
      for (const id of [row.id, ...row.aliases]) {
        check(key(id) && !ids.has(id), 'duplicate identity');
        ids.set(id, row);
      }
      inMonth.add(row.id);
    }
    for (const [id, note] of Object.entries(enrichment)) {
      check(inMonth.has(id), 'unknown note ID');
      validateNote(note);
    }
    for (const [id, translation] of Object.entries(translations)) {
      check(inMonth.has(id), 'unknown translation ID');
      validateTranslation(translation);
    }
    for (const [date, details] of Object.entries(status)) {
      check(validDate(date) && date.startsWith(month) && Array.isArray(details.sources), 'source status');
      for (const s of details.sources) check(str(s.id, 80) && Number.isSafeInteger(s.count) && s.count >= 0, 'feed count');
    }
  }
  return ids;
}

export async function load(root = 'archive') {
  const store = archive();
  const state = await readJSON(join(root,'state.json'), null);
  const years = await readdir(join(root,'cache')).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
  if (!state && !years.length) return store;
  check(state?.version === 1 && obj(state.feeds) && Object.values(state.feeds).every(s => Number.isSafeInteger(s.last)), 'state');
  store.feeds = state.feeds;
  for (const year of years.sort()) {
    check(/^\d{4}$/.test(year), 'year');
    for (const name of (await readdir(join(root,'cache',year))).sort()) {
      check(/^\d\d\.json$/.test(name), 'filename');
      const month = `${year}-${name.slice(0,2)}`;
      const data = shard(store, month);
      data.cache = await readJSON(file(root,'cache',month));
      data.status = await readJSON(file(root,'status',month));
      data.enrichment = await readJSON(file(root,'enrichment',month), {});
      data.translations = await readJSON(file(root,'translations',month), {});
    }
  }
  validate(store);
  return store;
}

// Atomic per-file replacement; the remote archive advances as one fast-forward Git commit.
async function replace(path, value) {
  const content = JSON.stringify(value, null, 2) + '\n';
  try { if (await readFile(path, 'utf8') === content) return; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  await mkdir(dirname(path), { recursive:true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(tmp, content); await rename(tmp, path); }
  finally { await rm(tmp, { force:true }); }
}
export async function saveFeeds(root, store) {
  validate(store);
  for (const [month, data] of store.months) {
    await replace(file(root,'status',month), data.status);
    await replace(file(root,'cache',month), data.cache);
  }
  await replace(join(root,'state.json'), { version:1, feeds:store.feeds });
}
export async function saveTranslations(root, store) {
  validate(store);
  for (const [month, data] of store.months) {
    if (Object.keys(data.translations).length) await replace(file(root,'translations',month), data.translations);
  }
}
export async function saveNotes(root, store) {
  validate(store);
  for (const [month, data] of store.months) {
    if (Object.keys(data.enrichment).length) await replace(file(root,'enrichment',month), data.enrichment);
  }
}
