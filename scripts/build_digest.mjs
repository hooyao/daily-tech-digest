import config from '../config.json' with { type: 'json' };
import feeds from '../feeds.json' with { type: 'json' };
import { webUrl } from './lib/common.mjs';

const assert = (ok, field) => { if (!ok) throw new Error(`Invalid ${field}`); };
const str = (v, limit = 2000) => typeof v === 'string' && v.trim() && v.length <= limit;
const number = n => Number.isSafeInteger(n) && n >= 0;
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (obj, fields) => record(obj) && Object.keys(obj).length === fields.split(' ').length && fields.split(' ').every(k => Object.hasOwn(obj, k));
export const itemsOf = d => [...d.top_picks, ...Object.values(d.categories).flat()];

function validateText(i) {
  assert(str(i.id, 64) && str(i.title_zh, 250) && str(i.summary_zh) && str(i.worth_reading_reason, 500), 'editorial text');
  assert(Array.isArray(i.tags) && i.tags.length >= 1 && i.tags.length <= 3 && i.tags.every(t => str(t, 40)), 'tags');
  assert(typeof i.category === 'string' && Object.hasOwn(config.categories, i.category), 'category');
}
export function validate(d) {
  assert(d.schema_version === 1 && /^\d{4}-\d\d-\d\d$/.test(d.date) && new Date(d.date).toISOString().startsWith(d.date), 'date');
  assert(str(d.generated_at) && d.generated_at.slice(0, 10) === d.date && /^T\d\d:\d\d:\d\d\+08:00$/.test(d.generated_at.slice(10)) && Number.isFinite(Date.parse(d.generated_at)), 'generated_at');
  assert(Array.isArray(d.top_picks) && record(d.categories) && keys(d.categories, Object.keys(config.categories).sort().join(' ')), 'groups');
  for (const [key, group] of Object.entries(d.categories)) assert(Array.isArray(group) && group.every(i => i.category === key), 'category list');
  const items = itemsOf(d);
  assert(items.length > 0 && new Set(items.map(i => i.id)).size === items.length, 'empty or duplicate items');
  for (const i of items) {
    if (i.rss === true) {
      assert(str(i.id, 64) && typeof i.excerpt === 'string' && i.excerpt.length <= 2000 &&
        Array.isArray(i.tags) && Object.hasOwn(config.categories, i.category), 'RSS entry');
    } else validateText(i);
    assert(str(i.title_en, 500) && str(i.source) && str(i.published_at) && Number.isFinite(Date.parse(i.published_at)), 'article metadata');
    assert(['title_only', 'paywalled', 'excerpt'].includes(i.quality) && typeof i.truncated === 'boolean', 'quality');
    webUrl(i.url);
    assert(Array.isArray(i.discussions), 'discussions');
    for (const link of i.discussions) {
      webUrl(link.url);
      assert(['hn', 'lobsters'].includes(link.platform) && [link.points, link.comments].every(n => n === null || number(n)), 'discussion');
    }
  }
  assert(Array.isArray(d.sources) && d.sources.length, 'sources');
  for (const s of d.sources) {
    assert(str(s.id) && (s.http === null || number(s.http)) && number(s.count) && number(s.invalid) && typeof s.paywall === 'boolean', 'source status');
    assert((s.error === undefined || str(s.error)) && Array.isArray(s.redirects) && str(s.since) && Number.isFinite(Date.parse(s.since)), 'source detail');
    for (const r of s.redirects) { webUrl(r.to); assert(number(r.http), 'redirect'); }
  }
  const o = d.overview;
  assert(record(o) && ['before','after','selected','dropped','success','failed','seen','deferred','added'].every(k => number(o[k])), 'overview');
  assert(o.success + o.failed === d.sources.length && o.failed === d.sources.filter(s => s.error).length &&
    o.after <= o.before && number(o.carried ?? 0) && o.after + (o.carried ?? 0) === o.seen + o.deferred + o.dropped + o.added && o.added <= o.selected &&
    o.selected === items.length && str(o.since) && str(d.dropped_summary), 'stats');
  return d;
}

function decisions(raw) {
  const text = raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
  let summary;
  try { summary = JSON.parse(text); } catch { throw new Error('Invalid Copilot JSON'); }
  assert(keys(summary, 'dropped_summary items') && Array.isArray(summary.items) && str(summary.dropped_summary), 'model response');
  return summary;
}

// In RSS mode, publish the source's own title and snippet, not synthetic translations.
export function build(c, raw, prior = null) {
  const rss = raw === null;
  const summary = rss ? { items: c.items, dropped_summary: '按订阅源分类，合并重复链接，未使用 AI 筛选。' } : decisions(raw);
  const byId = new Map(c.items.map(i => [i.id, i]));
  if (prior) { validate(prior); assert(prior.date === c.date, 'prior date'); }
  const used = new Set(prior ? itemsOf(prior).map(i => i.id) : []);
  const categories = prior ? structuredClone(prior.categories) : Object.fromEntries(Object.keys(config.categories).map(k => [k, []]));
  const top_picks = prior ? [...prior.top_picks] : [];
  for (const decision of summary.items) {
    assert(byId.has(decision.id) && !used.has(decision.id), 'unknown or duplicate candidate ID');
    used.add(decision.id);
    const { excerpt, kind, feed_id, ...facts } = byId.get(decision.id);
    if (rss) {
      const category = feeds.find(f => f.id === feed_id)?.category;
      assert(Object.hasOwn(categories, category), 'feed category');
      categories[category].push({ ...facts, rss: true, excerpt, category, tags: [] });
      continue;
    }
    assert(keys(decision, 'category id summary_zh tags title_zh top_pick worth_reading_reason') && typeof decision.top_pick === 'boolean', 'decision');
    validateText(decision);
    const { top_pick, ...copy } = decision;
    const target = top_pick && kind === 'primary' && facts.quality === 'excerpt' && top_picks.length < 5 ? top_picks : categories[decision.category];
    target.push({ ...copy, ...facts });
  }
  if (!summary.items.length) return null;
  const failed = c.sources.filter(s => s.error).length;
  const overview = { since: c.sources.map(s => s.since).sort()[0], success: c.sources.length - failed, failed,
    before: c.before, after: c.after, seen: c.seen, carried: c.carried ?? 0, deferred: c.deferred, added: summary.items.length,
    selected: used.size, dropped: c.items.length - summary.items.length };
  return validate({ schema_version: 1, date: c.date, generated_at: c.generated_at, overview,
    top_picks, categories, dropped_summary: summary.dropped_summary, sources: c.sources });
}
