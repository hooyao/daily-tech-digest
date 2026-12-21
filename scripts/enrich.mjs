import { parseArgs } from 'node:util';
import config from '../config.json' with { type:'json' };
import feeds from '../feeds.json' with { type:'json' };
import { load, saveNotes, validateNote } from './lib/archive.mjs';
import { localTime } from './lib/common.mjs';
import { summarize, resolveLuna } from './summarize.mjs';
import { render } from './render_site.mjs';

const byFeed = new Map(feeds.map(f => [f.id, f]));
const tier = row => byFeed.get(row.feed_id)?.tier ?? 3;
export function select(store, day) {
  const dates = [...store.months.values()].flatMap(m => m.cache.map(i => i.date));
  const date = day ?? dates.sort().at(-1);
  if (!date || !dates.includes(date)) throw new Error('No such edition to enrich');
  const { cache, enrichment } = store.months.get(date.slice(0,7));
  const candidates = [], already_published = [], counts = new Map();
  let chars = 0;
  const rows = cache.filter(i => i.date === date).sort((a,b) => tier(a)-tier(b) || b.published_at.localeCompare(a.published_at));
  for (const row of rows) {
    const { id, feed_id, source, title, excerpt, quality, truncated } = row;
    if (enrichment[id]) {
      if (!enrichment[id].skip) already_published.push(title);
      continue;
    }
    const feed = byFeed.get(feed_id);
    const used = counts.get(feed_id) ?? 0;
    const item = { id, source, kind:feed?.kind ?? 'secondary', title, excerpt, quality, truncated };
    const size = JSON.stringify(item).length;
    if (used >= (feed?.maxCandidates ?? 5) || candidates.length >= config.fetch.maxCandidates || chars + size > config.fetch.maxChars) continue;
    candidates.push(item);
    chars += size;
    counts.set(feed_id, used + 1);
  }
  return { date, already_published, candidates };
}

// Only short batch references cross the model boundary. Long-lived keys never come from the model.
const ref = index => `A${String(index + 1).padStart(2,'0')}`;
export function parseNotes(raw, candidates, generated_at, offset = 0, model) {
  let obj;
  try { obj = JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1')); }
  catch { throw new Error('Invalid Copilot JSON'); }
  if (!Array.isArray(obj?.items) || Object.keys(obj).length !== 1) throw new Error('Invalid Copilot response');
  const pending = new Map(candidates.map((i,index) => [ref(index), i]));
  const meta = { model, prompt_version:4, generated_at };
  const notes = {};
  for (const [order, item] of obj.items.entries()) {
    if (!item || Object.keys(item).sort().join(',') !== 'category,id,intro,tags,title') throw new Error('Invalid editorial fields');
    const { id, title, intro, category, tags } = item;
    const candidate = pending.get(id);
    if (!candidate) throw new Error(`Unknown or duplicate candidate ID at position ${order + 1}`);
    if (typeof intro !== 'string' || !Array.isArray(tags) || !tags.length) throw new Error('Invalid editorial copy');
    const hasExcerpt = candidate.quality !== 'title_only';
    // Presentation belongs to the reader: it ranks notes and fills the available columns.
    const note = { title, category, tags, order:offset + order, ...meta };
    if (hasExcerpt && intro.trim()) note.intro = intro;
    validateNote(note);
    notes[candidate.id] = note;
    pending.delete(id);
  }
  // Negative decisions are annotations too; the original article remains searchable.
  for (const {id} of pending.values()) notes[id] = { skip:true, ...meta };
  return notes;
}

export async function enrich({ path = 'archive', out = 'dist', date, edit = summarize, resolve = resolveLuna, dryRun = false } = {}) {
  const store = await load(path);
  const input = select(store, date);
  if (input.candidates.length) {
    const candidates = input.candidates.map((item,index) => ({ ...item, id:ref(index) }));
    const model = await resolve();
    console.log(`${model}: editing ${candidates.length} candidates`);
    const raw = await edit({ ...input, candidates }, model);
    const notes = parseNotes(raw, input.candidates, localTime(Date.now()), input.already_published.length, model);
    Object.assign(store.months.get(input.date.slice(0,7)).enrichment, notes);
  }
  await render(store, out);
  if (!dryRun && input.candidates.length) await saveNotes(path, store);
  return input.candidates.length;
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { archive:{type:'string'}, dist:{type:'string'}, date:{type:'string'}, 'dry-run':{type:'boolean'} } });
  const count = await enrich({ path:values.archive, out:values.dist, date:values.date, dryRun:values['dry-run'] });
  console.log(`Submitted ${count} candidates`);
}
