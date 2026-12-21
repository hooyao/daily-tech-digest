'use strict';
const main = document.querySelector('main');
let params, route = 0;
const indexes = new Map();
const root = document.documentElement;
const info = document.querySelector('#info');
const theme = document.querySelector('#theme');
const read = async name => {
  if (window.editionFiles) return window.editionFiles[name];
  const response = await fetch(`./${name}`, { cache: name === 'manifest.json' ? 'no-cache' : 'default' });
  if (!response.ok) throw new Error(`Missing ${name}`);
  return response.json();
};
function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  node.className = cls;
  node.append(...children.filter(Boolean));
  return node;
}
function link(url, label, cls = '') {
  const a = el('a', cls, label);
  if (/^(https?:\/\/|\?)/i.test(url)) a.href = url;
  return a;
}
const longDate = date => new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', year:'numeric', month:'long', day:'numeric', weekday:'long' }).format(new Date(date));
const normalize = text => text.normalize('NFKC').toLowerCase();
const dark = () => root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
theme.onclick = () => {
  root.dataset.theme = dark() ? 'light' : 'dark';
  try { localStorage.setItem('theme', root.dataset.theme); } catch {}
};
function showInfo(sources) {
  info.hidden = false;
  const panel = info.querySelector('aside');
  panel.replaceChildren(el('strong', '', '本期来源'), el('p', '', '相同链接合并收录。头版选读之外的文章，也可以在本期目录里找到。'));
  for (const s of sources) panel.append(el('div', '', s.id, el('span', '', s.error || (s.http === 304 ? '无更新' : `${s.count} 条`))));
  if (info.onpointerenter) return;
  let preview = false;
  const close = () => { info.open = preview = false; };
  info.onpointerenter = e => { if (e.pointerType === 'mouse' && !info.open) info.open = preview = true; };
  info.onpointerleave = () => { if (preview) close(); };
  info.querySelector('summary').onclick = e => { if (preview) { e.preventDefault(); preview = false; } };
  for (const type of ['pointerdown','focusin']) document.addEventListener(type, e => { if (!info.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}

function articleLink(item) {
  const a = link(item.url, item.title);
  if (item.original && item.original !== item.title) {
    const subtitle = el('span','subtitle',item.original);
    subtitle.lang = 'en';
    a.append(subtitle);
  }
  return a;
}
function headline(item, tag) {
  return el(tag, '', articleLink(item));
}
function byline(item) {
  const source = item.discussions.length ? new URL(item.url).hostname.replace(/^www\./,'') : item.source;
  const p = el('div', 'byline', el('span', '', source));
  for (const d of item.discussions) {
    const name = d.platform === 'hn' ? 'HN' : 'Lobsters';
    p.append(link(d.url, d.comments == null ? `${name} 讨论` : `${name} · ${d.comments} 条评论`));
  }
  return p;
}
function editionTabs(manifest, date, active) {
  const nav = el('nav', 'sections');
  nav.setAttribute('aria-label', '本期栏目');
  const labels = { ai:'AI', systems:'系统', formal:'实践', industry:'行业', community:'社区' };
  const names = { ai:'AI 与模型', systems:'系统工程', formal:'形式化与实践', industry:'行业观察', community:'社区热议' };
  const issue = params.has('date') ? `&date=${date}` : '';
  const tab = (key, title, href) => {
    const a = link(href, title);
    if (labels[key]) {
      a.setAttribute('aria-label', title);
      a.replaceChildren(el('span','wide',title), el('span','short',labels[key]));
    }
    if (active === key) a.setAttribute('aria-current', 'page');
    nav.append(a);
  };
  tab('front', '推荐', issue ? `?date=${date}` : '?');
  tab('all', '本期全部', `?view=all${issue}`);
  for (const [key, name] of Object.entries(manifest.categories)) {
    if (!manifest.topics || manifest.topics[date].includes(key)) tab(key, names[key] || name, `?view=all${issue}&category=${encodeURIComponent(key)}`);
  }
  requestAnimationFrame(() => {
    const current = nav.querySelector('[aria-current]');
    if (current) nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
  });
  return nav;
}

function front(items, manifest) {
  const featured = items.filter(i => i.slot !== 'index');
  // Keep the editorial page in one language; the complete directory always includes every original.
  const translated = featured.filter(i => i.translated);
  const pool = translated.length ? translated : featured.length ? featured : items;
  const lead = pool.find(i => i.slot === 'lead') ?? pool.find(i => i.slot === 'read' && i.intro)
    ?? pool.find(i => i.translated && i.primary && i.intro) ?? pool.find(i => i.translated && i.intro)
    ?? pool.find(i => i.primary && i.intro) ?? pool.find(i => i.intro) ?? pool[0];
  const copy = el('div', 'lead-copy', el('div','eyebrow','今晨领读'), headline(lead, 'h1'),
    lead.intro && el('p', '', lead.intro), link(lead.url, lead.source, 'origin'));
  const hero = el('article','lead',copy);
  if (!lead.art || lead.art === 'coast.png') {
    const illustration = el('img', 'plate');
    illustration.src = window.plate || './coast.png';
    illustration.alt = '';
    hero.append(illustration);
  }
  const others = pool.filter(i => i !== lead);
  const reads = others.filter(i => i.slot === 'read' || i.slot === 'lead' || (!i.slot && !i.discussions.length)).slice(0,3);
  const briefs = others.filter(i => i.slot === 'brief' || (!i.slot && i.discussions.length)).slice(0,5);
  const columns = el('div','columns');
  if (reads.length) {
    const section = el('section', 'reads', el('h2', '', '值得一读'));
    for (const item of reads) section.append(el('article', '', headline(item, 'h3'), item.intro && el('p','',item.intro), byline(item)));
    columns.append(section);
  }
  if (briefs.length) {
    const section = el('section','briefs',el('h2', '', '社区短波'));
    for (const item of briefs) section.append(el('article', '', headline(item, 'h3'), byline(item)));
    columns.append(section);
  }
  const i = manifest.dates.indexOf(lead.date);
  const prev = manifest.dates[i+1], next = manifest.dates[i-1];
  return [editionTabs(manifest, lead.date, 'front'), hero, columns, el('div','all',prev && link(`?date=${prev}`, '上一期'),
    link(`?view=all&date=${lead.date}`, '翻阅本期全部文章  →'), next && link(`?date=${next}`, '下一期'))];
}

async function directory(manifest, date) {
  const daily = params.get('view') === 'all' || params.has('date');
  const title = daily ? '本期全部' : params.get('view') === 'search' ? '搜索晨报' : '往期晨报';
  document.title = `${title} · 技术晨报`;
  const form = el('form',daily ? 'issue-search' : '');
  const field = (type, name, label) => {
    const input = el('input','');
    input.type = type; input.name = name; input.setAttribute('aria-label',label);
    input.value = daily && type === 'date' ? date : (params.get(name) || '');
    return input;
  };
  const q = field('search', 'q', '搜索文章');
  q.placeholder = '搜索标题、内容或来源';
  const from = field('date', 'from', '开始日期'), to = field('date','to','结束日期');
  const category = el('select','',new Option('全部分类',''));
  category.name = 'category'; category.setAttribute('aria-label','分类');
  for (const [key, value] of Object.entries(manifest.categories)) category.add(new Option(value,key));
  category.value = params.get('category') || '';
  form.append(q);
  if (!daily) form.append(el('div','filters',from, el('span','','至'), to, category, link('?view=archive','重置')));
  const list = el('div','directory');
  const heading = daily ? editionTabs(manifest, date, category.value || 'all') : el('h1','',title);
  main.replaceChildren(heading, form, list);
  if (params.get('view') === 'search' && !daily) q.focus();
  let request = 0;
  async function update() {
    const current = ++request;
    const terms = normalize(q.value).split(/\s+/).filter(Boolean);
    const days = new Set(manifest.dates.filter(d => (!from.value || d >= from.value) && (!to.value || d <= to.value)));
    if (!terms.length && !category.value && !from.value && !to.value) {
      list.replaceChildren(...Array.from(days, d => link(`?date=${d}`, longDate(d), 'issue')));
      return;
    }
    if (from.value && to.value && from.value > to.value) { list.textContent = '开始日期不能晚于结束日期。'; return; }
    const matches = [];
    const months = new Set(Array.from(days, d => d.slice(0,7)));
    for (const month of months) {
      const name = manifest.months[month].search;
      if (!indexes.has(name)) indexes.set(name, read(name).catch(e => { indexes.delete(name); throw e; }));
      const rows = await indexes.get(name);
      if (current !== request) return;
      for (const row of rows) {
        if (days.has(row.date) && (!category.value || category.value === row.category) && terms.every(t => row.text.includes(t))) {
          matches.push(row);
        }
      }
    }
    if (!matches.length) { list.textContent = '没有找到相关文章。'; return; }
    if (daily) {
      const sections = [];
      for (const [key, label] of Object.entries(manifest.categories)) {
        const items = matches.filter(row => row.category === key);
        if (!items.length) continue;
        const entries = items.map(row => el('article','story',articleLink(row),el('small','',row.source)));
        sections.push(el('section','',el('h2','', label), ...entries));
      }
      list.replaceChildren(...sections);
    } else {
      list.replaceChildren();
      let offset = 0;
      const more = el('button','more','继续阅读');
      more.onclick = () => {
        more.remove();
        for (const row of matches.slice(offset, offset + 50)) list.append(el('article','',articleLink(row),
          el('small','',row.source,'  ·  ',link(`?date=${row.date}`,row.date))));
        offset += 50;
        if (offset < matches.length) list.append(more);
      };
      more.onclick();
    }
  }
  form.onsubmit = e => e.preventDefault();
  form.oninput = () => {
    if (!window.editionFiles) {
      for (const [k,v] of new FormData(form)) v ? params.set(k,v) : params.delete(k);
      history.replaceState(null, '', `?${params}`);
    }
    update().catch(() => { list.textContent = '暂时无法搜索，请刷新重试。'; });
  };
  await update();
}
async function openPaper() {
  const token = ++route;
  params = new URLSearchParams(location.search);
  info.open = false;
  info.hidden = true;
  const manifest = await read('manifest.json');
  if (route !== token) return;
  const date = params.get('date') || manifest.latest;
  if (!manifest.dates.includes(date)) { main.replaceChildren('没有找到这期晨报。',link('?', '返回最新一期')); return; }
  const time = document.querySelector('#edition');
  time.dateTime = date;
  time.textContent = longDate(date).replace('星期','  星期');
  if (['view','q','category','from','to'].some(k => params.has(k))) return directory(manifest, date);
  document.title = `技术晨报 · ${date}`;
  const meta = manifest.months[date.slice(0,7)];
  const [cache, notes, translations] = await Promise.all([
    read(meta.cache), read(meta.enrichment).catch(() => ({})),
    meta.translations ? read(meta.translations).catch(() => ({})) : {}
  ]);
  if (token !== route) return;
  const items = cache.filter(i => i.date === date).map(row => {
    const note = notes[row.id] || {};
    // A Chinese source title can be unchanged by translation and still be eligible for the lead.
    const translatedTitle = meta.translations ? translations[row.id] : note.title;
    return { ...row, original:row.title, title:translatedTitle ?? row.title, intro:note.intro || row.excerpt,
      primary:manifest.primary.includes(row.feed_id), translated:Boolean(translatedTitle), art:note.art, slot:note.slot, order:note.order ?? Infinity };
  }).sort((a, b) => a.order - b.order || Number(b.primary) - Number(a.primary) || b.published_at.localeCompare(a.published_at));
  main.replaceChildren(...front(items, manifest));
  read(meta.status).then(status => { if (token === route) showInfo(status[date]); }).catch(() => {});
}
function navigate() {
  openPaper().catch(() => { main.textContent = '暂时无法打开本期晨报，请稍后再试。'; });
}
if (!window.editionFiles) {
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="?"]');
    if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    history.pushState(null,'',a.href);
    scrollTo(0,0);
    navigate();
  });
  window.addEventListener('popstate',navigate);
}
navigate();
