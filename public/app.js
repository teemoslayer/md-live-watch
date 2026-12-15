/* md-live-watch 前端：实时渲染 + 改动高亮 + 代码块复制 */
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;

const OPT_KEY = 'mdw:opt';
const opt = Object.assign({ autoJump: false, autoSwitch: false, lineNo: true, showDel: true, wide: false, theme: 'light', side: true }, JSON.parse(localStorage.getItem(OPT_KEY) || '{}'));
const saveOpt = () => localStorage.setItem(OPT_KEY, JSON.stringify(opt));

const S = {
  session: '', path: null, isMd: true, ext: '.md', versions: [], latest: 0, showV: 0, follow: true, baseSel: 'ack',
  mode: 'preview', cache: new Map(), shown: null /* {path, text} 上次渲染的内容 */,
  changes: [], cur: -1, files: [], loading: null, again: false,
  navBack: [], trail: [], pendingNav: null, dirState: new Map(),
  scheme: null, schemeRoot: null, activeSec: null, targets: [],
};
let codeStore = [];
const oldRawStore = new Map();

// ---------- 工具 ----------
async function api(p) {
  const r = await fetch(p, { cache: 'no-store' });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const ackKey = p => `mdw:ack:${S.session}:${p.toLowerCase()}`;
const getAck = p => { const v = sessionStorage.getItem(ackKey(p)); return v == null ? null : Number(v); };
const setAck = (p, v) => sessionStorage.setItem(ackKey(p), String(v));
const visKey = () => `mdw:vis:${S.session}`;
function getVisitedSet() {
  try { return new Set(JSON.parse(sessionStorage.getItem(visKey()) || '[]')); } catch { return new Set(); }
}
function markVisited(p) {
  if (!p || !S.session) return;
  const s = getVisitedSet(); s.add(p.toLowerCase());
  try { sessionStorage.setItem(visKey(), JSON.stringify([...s])); } catch { }
}
const isVisited = p => p && getVisitedSet().has(p.toLowerCase());

// 「已落地」标记：localStorage 持久化，key = 小写规范化路径，value = 时间戳
const DONE_KEY = 'mdw:done';
function loadDoneMap() {
  try {
    const v = JSON.parse(localStorage.getItem(DONE_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
const doneMap = loadDoneMap();
const doneKey = p => String(p || '').toLowerCase();
const isDone = p => { const k = doneKey(p); return !!k && Object.prototype.hasOwnProperty.call(doneMap, k); };
function saveDone() { try { localStorage.setItem(DONE_KEY, JSON.stringify(doneMap)); } catch { } }
function setDone(p, on) {
  const k = doneKey(p); if (!k) return;
  if (on) doneMap[k] = Date.now(); else delete doneMap[k];
  saveDone();
}
function clearDoneFor(paths) {
  let n = 0;
  for (const p of paths || []) {
    const k = doneKey(p);
    if (k && Object.prototype.hasOwnProperty.call(doneMap, k)) { delete doneMap[k]; n++; }
  }
  if (n) saveDone();
  return n;
}
// 大纲「章节已落地」：localStorage，key = 方案路径小写::章节标识
const SEC_DONE_KEY = 'mdw:secDone';
function loadSecDoneMap() {
  try {
    const v = JSON.parse(localStorage.getItem(SEC_DONE_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
const secDoneMap = loadSecDoneMap();
const secKeyOf = (rootPath, skey) => String(rootPath || '').toLowerCase() + '::' + String(skey || '');
const isSecDone = (rootPath, skey) => {
  const k = secKeyOf(rootPath, skey);
  return !!k && k !== '::' && Object.prototype.hasOwnProperty.call(secDoneMap, k);
};
function saveSecDone() { try { localStorage.setItem(SEC_DONE_KEY, JSON.stringify(secDoneMap)); } catch { } }
function setSecDone(rootPath, skey, on) {
  const k = secKeyOf(rootPath, skey);
  if (!k || k === '::') return;
  if (on) secDoneMap[k] = Date.now(); else delete secDoneMap[k];
  saveSecDone();
}
// 子文件 → 所属主方案（sessionStorage，刷新/重启后仍能继续显示同一套大纲）
const ROOT_MAP_KEY = 'mdw:rootMap';
function loadRootMap() {
  try {
    const v = JSON.parse(sessionStorage.getItem(ROOT_MAP_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function saveRootMap(m) { try { sessionStorage.setItem(ROOT_MAP_KEY, JSON.stringify(m)); } catch { } }
function setSchemeRootMap(subPath, rootPath) {
  if (!subPath || !rootPath) return;
  const m = loadRootMap(); m[String(subPath).toLowerCase()] = rootPath; saveRootMap(m);
}
function getSchemeRootMap(subPath) { return subPath ? (loadRootMap()[String(subPath).toLowerCase()] || null) : null; }
const baseName = p => String(p || '').split(/[\\/]/).pop() || '';
const isMdName = p => /\.(md|markdown|mdx)$/i.test(String(p || ''));
const hhmmss = t => new Date(t).toTimeString().slice(0, 8);
function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return '刚刚'; if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'; return new Date(t).toLocaleDateString();
}
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), ms);
}

// ---------- Markdown & 代码块 ----------
function splitHtmlLines(html) {
  const lines = []; const stack = []; let cur = '';
  const re = /(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+|<)/g; let m;
  while ((m = re.exec(html))) {
    if (m[1]) { stack.push(m[1]); cur += m[1]; }
    else if (m[2]) { stack.pop(); cur += m[2]; }
    else if (m[3]) { cur += '</span>'.repeat(stack.length); lines.push(cur); cur = stack.join(''); }
    else cur += m[4];
  }
  lines.push(cur);
  return lines;
}

function highlight(text, lang) {
  try {
    if (lang && hljs.getLanguage(lang)) return { html: hljs.highlight(text, { language: lang, ignoreIllegals: true }).value, lang };
    if (!lang && text.length < 20000) { const r = hljs.highlightAuto(text); return { html: r.value, lang: r.language || 'text' }; }
  } catch { }
  return { html: esc(text), lang: lang || 'text' };
}

function renderCode(text, info, oldText) {
  text = text || '';
  const lang = (info || '').trim().split(/\s+/)[0].toLowerCase();
  const id = codeStore.push(text) - 1;
  if (lang === 'mermaid') {
    return `<div class="code mm"><div class="code-h"><span class="lang">mermaid</span><span class="sp"></span>
      <button class="cbtn" data-src="${id}">源码</button><button class="cbtn copy" data-copy="${id}">复制</button></div>
      <pre class="mermaid">${esc(text)}</pre><pre class="mm-src" hidden>${esc(text)}</pre></div>`;
  }
  const hl = highlight(text, lang);
  const hlLines = splitHtmlLines(hl.html);
  const rows = []; let addN = 0, delN = 0;
  if (oldText != null) {
    const nl = s => s.endsWith('\n') ? s : s + '\n';
    let n = 0;
    for (const p of Diff.diffLines(nl(oldText), nl(text))) {
      const ls = p.value.replace(/\n$/, '').split('\n');
      if (p.removed) { delN += ls.length; if (opt.showDel) ls.forEach(l => rows.push(`<span class="ln del"><span class="no">−</span><span class="tx">${esc(l) || ' '}</span></span>`)); continue; }
      for (let k = 0; k < ls.length; k++) {
        if (p.added) addN++;
        rows.push(`<span class="ln${p.added ? ' add' : ''}"><span class="no">${n + 1}</span><span class="tx">${hlLines[n] ?? ''}${hlLines[n] ? '' : ' '}</span></span>`);
        n++;
      }
    }
  } else {
    hlLines.forEach((h, i) => rows.push(`<span class="ln"><span class="no">${i + 1}</span><span class="tx">${h || ' '}</span></span>`));
  }
  const lineCount = text.split('\n').length;
  const stat = oldText != null && (addN || delN) ? `<span class="cadd">+${addN}</span><span class="cdel">−${delN}</span>` : '';
  return `<div class="code${opt.lineNo ? '' : ' nono'}"><div class="code-h"><span class="lang">${esc(hl.lang)}</span><span class="cnt">${lineCount} 行</span>${stat}<span class="sp"></span>
    <button class="cbtn fold">折叠</button><button class="cbtn copy" data-copy="${id}">复制</button></div>
    <pre class="hljs"><code>${rows.join('')}</code></pre></div>`;
}

marked.use({ gfm: true, renderer: { code(code, info) { return renderCode(typeof code === 'object' ? code.text : code, typeof code === 'object' ? code.lang : info, null); } } });

function lex(md) {
  const toks = marked.lexer(md || '');
  const links = toks.links || {};
  const list = toks.filter(t => t.type !== 'space');
  list.links = links;
  return list;
}
const tkey = t => (t.raw || '').replace(/\s+$/, '');

function parseOne(tok, links) { const a = [tok]; a.links = links; return marked.parser(a); }

function diffTokens(ot, nt) {
  const out = [];
  const parts = Diff.diffArrays(ot.map(tkey), nt.map(tkey));
  let oi = 0, ni = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p.added && !p.removed) { for (let c = 0; c < p.count; c++) out.push({ s: 'same', tok: nt[ni], ni: ni++, oi: oi++ }); }
    else if (p.removed) {
      const rem = ot.slice(oi, oi + p.count); oi += p.count;
      const nx = parts[i + 1];
      if (nx && nx.added) {
        const add = nt.slice(ni, ni + nx.count);
        const m = Math.min(rem.length, add.length);
        add.forEach((t, j) => out.push(j < m ? { s: 'mod', tok: t, old: rem[j], ni: ni + j } : { s: 'add', tok: t, ni: ni + j }));
        if (rem.length > m) out.push({ s: 'del', toks: rem.slice(m) });
        ni += nx.count; i++;
      } else out.push({ s: 'del', toks: rem });
    } else { for (let c = 0; c < p.count; c++) out.push({ s: 'add', tok: nt[ni], ni: ni++ }); }
  }
  return out;
}

// 上次显示 -> 本次显示 的映射（用于保持滚动位置 & 标出"刚刚到达"的改动）
function mapPrev(prevText, nt) {
  const pt = lex(prevText);
  const parts = Diff.diffArrays(pt.map(tkey), nt.map(tkey));
  const map = new Map(); const fresh = new Set(); let oi = 0, ni = 0;
  for (const p of parts) {
    if (!p.added && !p.removed) { for (let c = 0; c < p.count; c++) map.set(oi++, ni++); }
    else if (p.removed) { for (let c = 0; c < p.count; c++) map.set(oi++, ni); }
    else { for (let c = 0; c < p.count; c++) fresh.add(ni++); }
  }
  return { map, fresh };
}

// ---------- 渲染：预览模式 ----------
function renderPreview(baseText, showText) {
  codeStore = []; oldRawStore.clear();
  const nt = lex(showText), ot = lex(baseText);
  const blocks = diffTokens(ot, nt);
  let prev = null;
  if (S.shown && S.shown.path === S.path && S.shown.text !== showText) prev = mapPrev(S.shown.text, nt);
  const anchor = captureAnchor();
  const html = [];
  for (const b of blocks) {
    if (b.s === 'del') {
      const inner = b.toks.map(t => t.type === 'code' ? renderCode(t.text, t.lang, null) : parseOne(t, ot.links)).join('');
      html.push(`<div class="blk s-del chg"><div class="badge del">删除了 ${b.toks.length} 块 <button class="mini tdel">展开</button></div><div class="delbody" hidden>${inner}</div></div>`);
      continue;
    }
    const t = b.tok;
    const inner = t.type === 'code' ? renderCode(t.text, t.lang, b.s === 'mod' && b.old.type === 'code' ? b.old.text : null) : parseOne(t, nt.links);
    let badge = '';
    if (b.s === 'add') badge = '<div class="badge add">新增</div>';
    if (b.s === 'mod') { oldRawStore.set(b.ni, b.old.raw); badge = `<div class="badge mod">已更新 <button class="mini peek" data-i="${b.ni}">看改了啥</button></div>`; }
    const fresh = prev && prev.fresh.has(b.ni) ? ' fresh' : '';
    html.push(`<div class="blk s-${b.s}${b.s !== 'same' ? ' chg' : ''}${fresh}" data-i="${b.ni}">${badge}${inner}</div>`);
  }
  const doc = $('#doc');
  doc.className = 'md' + (opt.wide ? ' wide' : '');
  doc.innerHTML = html.join('') || '<p class="empty">（空文件）</p>';
  fixLinksAndAssets();
  runMermaid();
  buildToc();
  S.changes = $$('#doc .chg');
  const freshEls = $$('#doc .fresh');
  if (opt.autoJump && freshEls.length && !S.pendingNav) { freshEls[0].scrollIntoView({ block: 'center' }); S.cur = S.changes.indexOf(freshEls[0]); }
  else if (!S.pendingNav) restoreAnchor(anchor, prev);
  const c = { add: $$('#doc .s-add').length, mod: $$('#doc .s-mod').length, del: $$('#doc .s-del').length };
  return { n: S.changes.length, text: S.changes.length ? `${S.changes.length} 处改动 · +${c.add} ~${c.mod} −${c.del}` : '无改动', fresh: freshEls.length };
}

function renderCodeFile(meta, baseText, showText) {
  codeStore = []; oldRawStore.clear();
  const extMap = { '.diff': 'diff', '.patch': 'diff', '.mjs': 'js', '.cjs': 'js', '.tsx': 'ts', '.jsx': 'js', '.htm': 'html', '.jsp': 'html', '.yml': 'yaml', '.ps1': 'powershell', '.sh': 'bash', '.bat': 'dos', '.cmd': 'dos', '.txt': '' };
  const lang = extMap[meta.ext] || (meta.ext ? meta.ext.slice(1) : 'text');
  const oldT = baseText !== showText ? baseText : null;
  const doc = $('#doc');
  doc.className = 'md' + (opt.wide ? ' wide' : '');
  doc.innerHTML = renderCode(showText, lang, oldT);
  S.changes = $$('#doc .ln.add, #doc .ln.del');
  const addN = $$('#doc .ln.add').length, delN = $$('#doc .ln.del').length;
  return { n: S.changes.length, text: S.changes.length ? `${S.changes.length} 行改动 · +${addN} −${delN}` : '无改动', fresh: 0 };
}

function fixLinksAndAssets() {
  for (const img of $$('#doc img')) {
    const src = (img.getAttribute('src') || '').trim();
    if (!src || /^(https?:|data:|blob:|\/api\/)/i.test(src)) continue;
    img.src = `/api/asset?base=${enc(S.path || '')}&src=${enc(src)}`;
  }
  for (const a of $$('#doc a[href]')) {
    const href = (a.getAttribute('href') || '').trim();
    if (/^https?:\/\//i.test(href) && !href.startsWith(location.origin + '/')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  }
}

function captureAnchor() {
  const main = $('#main'); const top = main.getBoundingClientRect().top;
  for (const el of $$('#doc .blk[data-i]')) {
    const r = el.getBoundingClientRect();
    if (r.bottom > top + 4) return { i: Number(el.dataset.i), off: r.top - top, st: main.scrollTop };
  }
  return { i: null, st: main.scrollTop };
}
function restoreAnchor(a, prev) {
  const main = $('#main');
  if (a.i == null || !prev) { main.scrollTop = a.st; return; }
  const ni = prev.map.has(a.i) ? prev.map.get(a.i) : a.i;
  const el = $(`#doc .blk[data-i="${ni}"]`) || $(`#doc .blk[data-i="${ni - 1}"]`);
  if (!el) { main.scrollTop = a.st; return; }
  main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top - a.off;
}

function runMermaid() {
  const nodes = $$('#doc pre.mermaid');
  if (!nodes.length) return;
  if (!window.mermaid) { setTimeout(runMermaid, 300); return; }
  try {
    mermaid.initialize({ startOnLoad: false, theme: opt.theme === 'dark' ? 'dark' : 'default', securityLevel: 'loose' });
    mermaid.run({ nodes }).catch(() => { });
  } catch { }
}

// ---------- 渲染：红绿 Diff 模式 ----------
function renderDiff(baseText, showText) {
  const parts = Diff.diffLines(baseText.endsWith('\n') ? baseText : baseText + '\n', showText.endsWith('\n') ? showText : showText + '\n');
  const rows = []; let o = 1, n = 1, hunks = 0, add = 0, del = 0;
  parts.forEach((p, idx) => {
    const ls = p.value.replace(/\n$/, '').split('\n');
    if (p.added || p.removed) {
      const first = !(parts[idx - 1] && (parts[idx - 1].added || parts[idx - 1].removed));
      ls.forEach((l, k) => {
        const cls = p.added ? 'add' : 'del';
        rows.push(`<tr class="${cls}${first && k === 0 ? ' chg' : ''}"><td class="no">${p.removed ? o : ''}</td><td class="no">${p.added ? n : ''}</td><td class="sg">${p.added ? '+' : '−'}</td><td class="tx">${esc(l) || ' '}</td></tr>`);
        if (p.added) { n++; add++; } else { o++; del++; }
      });
      if (first) hunks++;
      return;
    }
    const ctx = 3; const L = ls.length;
    const isFirst = idx === 0, isLast = idx === parts.length - 1;
    const keepHead = isFirst ? 0 : ctx, keepTail = isLast ? 0 : ctx;
    const row = (l) => `<tr><td class="no">${o++}</td><td class="no">${n++}</td><td class="sg"></td><td class="tx">${esc(l) || ' '}</td></tr>`;
    if (L <= keepHead + keepTail + 2) { ls.forEach(l => rows.push(row(l))); return; }
    ls.slice(0, keepHead).forEach(l => rows.push(row(l)));
    const hidden = ls.slice(keepHead, L - keepTail);
    const hiddenRows = hidden.map(row).join('');
    rows.push(`<tr class="fold-row"><td colspan="4"><button class="mini unfold">⋯ 展开 ${hidden.length} 行未改动</button><template>${hiddenRows}</template></td></tr>`);
    ls.slice(L - keepTail).forEach(l => rows.push(row(l)));
  });
  const doc = $('#doc');
  doc.className = 'diffview' + (opt.wide ? ' wide' : '');
  doc.innerHTML = hunks ? `<table class="dt">${rows.join('')}</table>` : '<p class="empty">两个版本内容一致</p>';
  S.changes = $$('#doc tr.chg');
  return { n: hunks, text: hunks ? `${hunks} 处改动 · +${add} −${del} 行` : '无改动', fresh: 0 };
}

// ---------- 锚点与大纲 ----------
function slugify(s, collapse = false) {
  let r = String(s || '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-');
  if (collapse) r = r.replace(/-+/g, '-').replace(/^-|-$/g, '');
  return r;
}

function visibleDocHeadings() {
  return $$('#doc h1, #doc h2, #doc h3, #doc h4').filter(h => !h.closest('.delbody'));
}

function buildToc() {
  const allHs = $$('#doc h1, #doc h2, #doc h3, #doc h4, #doc h5, #doc h6').filter(h => !h.closest('.delbody'));
  const used = new Set($$('#doc [id]').map(el => el.id).filter(Boolean));
  allHs.forEach((h, i) => {
    h.dataset.hid = 'h-' + i;
    h.dataset.plain = h.textContent.trim();
    h.dataset.slug = slugify(h.dataset.plain, false);
    h.dataset.slugc = slugify(h.dataset.plain, true);
    if (!h.id) {
      const base = h.dataset.slug || ('h-' + i);
      let id = base, n = 1;
      while (used.has(id)) id = `${base}-${n++}`;
      h.id = id;
      used.add(id);
    }
  });
}

function spy() {
  if (!S.scheme || !S.path || !S.isMd || S.mode === 'diff') return;
  if (String(S.scheme.rootPath || '').toLowerCase() !== S.path.toLowerCase()) return;
  // 程序化滚动（大纲跳转 / 顶栏下一项）期间不要把主动选中的章节改掉
  if (Date.now() < (S.spyLock || 0)) return;
  const top = $('#main').getBoundingClientRect().top + 60;
  let act = null;
  for (const h of visibleDocHeadings()) {
    if (h.getBoundingClientRect().top <= top) act = h.dataset.skey || act; else break;
  }
  if (act && act !== S.activeSec) { S.activeSec = act; updateSchemeActive(); }
}

function updateSchemeActive() {
  const rootView = S.scheme && S.path && S.isMd && S.mode !== 'diff' && S.scheme.rootPath.toLowerCase() === S.path.toLowerCase();
  $$('#toc .ts-row.sec').forEach(row => row.classList.toggle('on', !!rootView && row.dataset.skey === S.activeSec));
}

// 正文标题旁的小打卡图标：与大纲章节状态保持一致
function applyHeadingSkeys() {
  const scheme = S.scheme;
  if (!scheme || !scheme.rootIsMd || !S.path || !S.isMd || S.mode === 'diff') return;
  if (S.path.toLowerCase() !== scheme.rootPath.toLowerCase()) return;
  const hs = visibleDocHeadings();
  const secs = scheme.sectionsDocOrder || [];
  hs.forEach((h, i) => {
    const sec = secs[i];
    if (!sec) return;
    h.dataset.skey = sec.skey;
    let ic = h.querySelector('.hchk');
    if (!ic) {
      ic = document.createElement('span');
      ic.className = 'hchk fchk';
      ic.dataset.secToggle = '1';
      h.appendChild(ic);
    }
    ic.dataset.skey = sec.skey;
    const done = isSecDone(scheme.rootPath, sec.skey);
    ic.classList.toggle('done', done);
    ic.classList.toggle('todo', !done);
    ic.textContent = done ? '☑' : '☐';
    ic.title = done ? '已落地 · 点击取消' : '标为已落地';
  });
}

function scrollEl(el, block = 'start') {
  const main = $('#main');
  S.spyLock = Date.now() + 800;
  const mr = main.getBoundingClientRect(), er = el.getBoundingClientRect();
  const y = block === 'center'
    ? main.scrollTop + (er.top - mr.top) - mr.height / 2 + er.height / 2
    : main.scrollTop + (er.top - mr.top) - 16;
  main.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse');
}

function findAnchorTarget(rawHash) {
  let raw = String(rawHash || '').replace(/^#/, '');
  if (!raw) return null;
  let dec = raw;
  try { dec = decodeURIComponent(raw); } catch { }
  for (const cand of [dec, raw]) {
    const byId = document.getElementById(cand);
    if (byId && $('#doc').contains(byId)) return byId;
    for (const el of $$('#doc [id], #doc a[name]')) {
      if (el.id === cand || el.getAttribute('name') === cand) return el;
    }
  }
  const heads = $$('#doc h1, #doc h2, #doc h3, #doc h4, #doc h5, #doc h6').filter(h => !h.closest('.delbody'));
  const bySkey = heads.find(h => h.dataset.skey && (h.dataset.skey === dec || h.dataset.skey === raw));
  if (bySkey) return bySkey;
  const q1 = slugify(dec, false), q2 = slugify(dec, true), qLow = dec.trim().toLowerCase();
  const hs = heads;
  return hs.find(h => h.dataset.slug === q1 || h.dataset.slugc === q2 || h.id.toLowerCase() === qLow)
    || hs.find(h => q2 && (h.dataset.slugc === q2 || slugify((h.dataset.plain || h.textContent).replace(/^[\d一二三四五六七八九十]+[、.．)\s]+/, ''), true) === q2))
    || hs.find(h => qLow.length >= 3 && (h.dataset.plain || h.textContent).toLowerCase().includes(qLow));
}

function scrollToNav(nav) {
  if (!nav) return;
  if (nav.lineStart != null) {
    $$('#doc .ln.focus').forEach(el => el.classList.remove('focus'));
    let first = null;
    const end = nav.lineEnd ?? nav.lineStart;
    for (const ln of $$('#doc .ln')) {
      const no = Number(ln.querySelector('.no')?.textContent);
      if (no >= nav.lineStart && no <= end) {
        ln.classList.add('focus');
        if (!first) first = ln;
      }
    }
    if (first) scrollEl(first, 'center');
    else toast(`未找到第 ${nav.lineStart} 行`);
    return;
  }
  if (nav.hash) {
    if (nav.hash === '#') { $('#main').scrollTo({ top: 0, behavior: 'smooth' }); return; }
    const target = findAnchorTarget(nav.hash);
    if (target) {
      if (target.dataset && target.dataset.skey) { S.activeSec = target.dataset.skey; updateSchemeActive(); }
      scrollEl(target, 'start');
    }
    else toast('未找到页内锚点：' + decodeSafe(nav.hash));
    return;
  }
  if (nav.scrollTop != null) $('#main').scrollTop = nav.scrollTop;
}

function decodeSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

// ---------- 文件层级树 & 面包屑 ----------
const pathSegs = p => String(p || '').split(/[\\/]+/).filter(Boolean);
const dirOf = p => { const s = pathSegs(p); s.pop(); return s.length === 1 && /^[a-zA-Z]:$/.test(s[0]) ? s[0] + '\\' : s.join('\\'); };
const joinSegs = segs => (segs.length === 1 && /^[a-zA-Z]:$/.test(segs[0])) ? segs[0] + '\\' : segs.join('\\');

function findLinkSection(linkEl) {
  const blk = linkEl.closest('.blk');
  if (!blk) return null;
  const hs = $$('#doc h1, #doc h2, #doc h3, #doc h4');
  let found = null;
  for (const h of hs) {
    if (h.compareDocumentPosition(blk) & Node.DOCUMENT_POSITION_FOLLOWING || h.closest('.blk') === blk) found = h;
    else break;
  }
  return found ? { section: found.textContent.trim(), sectionHash: '#' + found.id } : null;
}

function renderBreadcrumbs() {
  const fp = $('#fpath');
  if (!S.path) { fp.innerHTML = ''; return; }
  const parts = [];
  if (S.trail.length > 0) {
    S.trail.forEach((t, i) => {
      parts.push(`<button class="crumb doc" data-trail="${i}" title="${esc(t.path)}">📄 ${esc(t.name)}</button>`);
      if (t.section) {
        parts.push(`<span class="crumb-sep">›</span><button class="crumb sec" data-trail-sec="${i}" title="返回该章节：${esc(t.section)}">${esc(t.section)}</button>`);
      }
      parts.push('<span class="crumb-sep">›</span>');
    });
    const baseDir = dirOf(S.trail[S.trail.length - 1].path);
    const lowPath = S.path.toLowerCase(), lowBase = baseDir.toLowerCase();
    if (lowPath.startsWith(lowBase + '\\') || lowPath.startsWith(lowBase + '/')) {
      const rel = S.path.slice(baseDir.length + 1).split(/[\\/]+/).filter(Boolean);
      let curDir = baseDir;
      for (let i = 0; i < rel.length - 1; i++) {
        curDir += '\\' + rel[i];
        parts.push(`<button class="crumb dir" data-dir="${esc(curDir)}" title="${esc(curDir)}">📁 ${esc(rel[i])}</button><span class="crumb-sep">›</span>`);
      }
      parts.push(`<span class="crumb cur" title="${esc(S.path)}">${esc(rel[rel.length - 1])}</span>`);
    } else {
      const segs = pathSegs(S.path);
      if (segs.length >= 2) {
        const pd = joinSegs(segs.slice(0, -1));
        parts.push(`<button class="crumb dir" data-dir="${esc(pd)}" title="${esc(pd)}">📁 ${esc(segs[segs.length - 2])}</button><span class="crumb-sep">›</span>`);
      }
      parts.push(`<span class="crumb cur" title="${esc(S.path)}">${esc(segs[segs.length - 1] || S.path)}</span>`);
    }
  } else {
    const segs = pathSegs(S.path);
    for (let i = 0; i < segs.length - 1; i++) {
      const d = joinSegs(segs.slice(0, i + 1));
      parts.push(`<button class="crumb dir" data-dir="${esc(d)}" title="打开目录：${esc(d)}">${esc(segs[i])}</button><span class="crumb-sep">›</span>`);
    }
    parts.push(`<span class="crumb cur" title="${esc(S.path)}">${esc(segs[segs.length - 1] || S.path)}</span>`);
  }
  fp.innerHTML = parts.join('');
  fp.scrollLeft = fp.scrollWidth;
}

function buildFileTree(entries) {
  if (!entries.length) return null;
  const dirLists = entries.map(e => pathSegs(e.path).slice(0, -1));
  let prefixLen = dirLists[0].length;
  for (let i = 1; i < dirLists.length; i++) {
    let j = 0;
    while (j < prefixLen && j < dirLists[i].length && dirLists[0][j].toLowerCase() === dirLists[i][j].toLowerCase()) j++;
    prefixLen = j;
  }
  if (prefixLen > 0 && dirLists.every(d => d.length === prefixLen)) prefixLen--;
  const rootDir = joinSegs(dirLists[0].slice(0, prefixLen));
  const root = { name: rootDir || '工作区', dirPath: rootDir, dirs: new Map(), items: [] };
  for (const e of entries) {
    const segs = pathSegs(e.path);
    let node = root;
    let curPath = rootDir;
    for (let i = prefixLen; i < segs.length - 1; i++) {
      curPath = curPath ? (curPath.endsWith('\\') ? curPath + segs[i] : curPath + '\\' + segs[i]) : segs[i];
      const k = segs[i].toLowerCase();
      if (!node.dirs.has(k)) node.dirs.set(k, { name: segs[i], dirPath: curPath, dirs: new Map(), items: [] });
      node = node.dirs.get(k);
    }
    node.items.push(e);
  }
  return root;
}

function countTreeUnseen(node) {
  let total = node.items.length, unseen = 0;
  for (const f of node.items) { if (isUnseen(f)) unseen++; }
  for (const d of node.dirs.values()) { const c = countTreeUnseen(d); total += c.total; unseen += c.unseen; }
  return { total, unseen };
}

const sortTreeFiles = (a, b) => {
  const am = /\.md$/i.test(a.name) ? 0 : 1, bm = /\.md$/i.test(b.name) ? 0 : 1;
  return am !== bm ? am - bm : a.name.localeCompare(b.name, 'zh-CN');
};
const sortTreeDirs = (a, b) => a.name.localeCompare(b.name, 'zh-CN');

function renderTreeNode(node, depth) {
  const html = [];
  const filesSorted = [...node.items].sort(sortTreeFiles);
  for (const f of filesSorted) {
    const active = S.path && f.path.toLowerCase() === S.path.toLowerCase();
    const unseen = isUnseen(f);
    const ver = f.v > 1 ? `v${f.v}` : '';
    html.push(`<a class="file${active ? ' on' : ''}" data-path="${esc(f.path)}" title="${esc(f.path)}">
      ${unseen ? '<i class="nb" title="有未读变动"></i>' : ''}<span class="fn">${esc(f.name)}</span>${ver ? `<span class="fm">${ver}</span>` : ''}</a>`);
  }
  const dirsSorted = [...node.dirs.values()].sort(sortTreeDirs);
  for (const d of dirsSorted) {
    const c = countTreeUnseen(d);
    const key = d.dirPath.toLowerCase();
    const hasActive = S.path && (S.path.toLowerCase().startsWith(key + '\\') || S.path.toLowerCase().startsWith(key + '/'));
    const st = S.dirState.get(key);
    const open = st ? st === 'open' : (hasActive || (depth === 0 && dirsSorted.length <= 4));
    html.push(`<div class="fdir${open ? '' : ' closed'}" data-dir="${esc(key)}">
      <div class="fdir-h" title="${esc(d.dirPath)}"><span class="arr">▾</span><span class="dname">📁 ${esc(d.name)}</span>${c.unseen ? `<span class="dcnt unread" title="未读更新 ${c.unseen} 个">● ${c.unseen}</span>` : ''}</div>
      <div class="fdir-c">${renderTreeNode(d, depth + 1)}</div>
    </div>`);
  }
  return html.join('');
}

function renderFileTreeHtml(entries, headerText) {
  const root = buildFileTree(entries);
  if (!root) return '<div class="muted">还没有文件</div>';
  const c = countTreeUnseen(root);
  const label = headerText || pathSegs(root.dirPath).pop() || root.name;
  return `<div class="tree-hdr"><span title="${esc(root.dirPath)}">📂 ${esc(label)}</span><span class="tree-stat" title="未读更新文件数">${c.unseen ? `未读 ${c.unseen}` : ''}</span></div>` +
    `<div class="ftree">${renderTreeNode(root, 0)}</div>`;
}

function fileEntry(p) {
  const k = doneKey(p);
  return S.files.find(f => f.path.toLowerCase() === k) || null;
}
function isUnseen(f) {
  const ack = getAck(f.path);
  return ack != null ? f.v > ack : f.v > 1;
}
const isMainFile = f => !!(f && (f.source === 'scan' || f.source === 'manual' || f.explicit === true || (f.source == null && isMdName(f.path))));
function mainFiles() { return (S.files || []).filter(isMainFile); }
function updateFilesBadge() {
  const cur = S.path ? S.path.toLowerCase() : '';
  const n = mainFiles().filter(f => f.path.toLowerCase() !== cur && isUnseen(f)).length;
  $('#filesBadge').textContent = n ? String(n) : '';
}

// ---------- 方案大纲树（章节 + 外链子文件） ----------
let schemeSeq = 0;

function tokenPlainText(tok) {
  if (!tok) return '';
  if (typeof tok === 'string') return tok;
  if (Array.isArray(tok.tokens) && tok.tokens.length) return tok.tokens.map(tokenPlainText).join('');
  if (tok.type === 'br') return ' ';
  if (tok.type === 'image') return tok.text || '';
  return tok.text != null ? String(tok.text) : '';
}

function collectTokenLinks(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) { for (const x of obj) collectTokenLinks(x, out); return; }
  if (obj.type === 'link' && obj.href) { out.push({ href: obj.href, text: tokenPlainText(obj) || obj.href }); return; }
  if (obj.type === 'html' && obj.raw) {
    const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(obj.raw))) out.push({ href: m[1], text: m[2].replace(/<[^>]+>/g, '').trim() || m[1] });
    return;
  }
  if (obj.tokens) collectTokenLinks(obj.tokens, out);
  if (obj.items) collectTokenLinks(obj.items, out);
  if (obj.header) collectTokenLinks(obj.header, out);
  if (obj.rows) collectTokenLinks(obj.rows, out);
}

function isLocalPreviewHref(href) {
  const h = String(href || '').trim();
  if (!h || h.startsWith('#')) return false;
  if (/^(https?:|mailto:|tel:|javascript:|data:|blob:)/i.test(h)) return false;
  return true;
}

function parseSchemeMarkdown(text, rootPath) {
  const tokens = marked.lexer(text || '');
  const rootNodes = [];
  const stack = [];
  const sectionsDocOrder = [];
  const links = [];
  const slugCounts = new Map();
  let headingNo = 0;
  const makeSkey = title => {
    const base = slugify(title, true) || ('h-' + (headingNo++));
    const n = slugCounts.get(base) || 0;
    slugCounts.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  for (const tok of tokens) {
    if (tok.type === 'heading' && tok.depth <= 4) {
      const title = tokenPlainText(tok).trim() || '未命名章节';
      const node = { type: 'section', depth: tok.depth, title, skey: makeSkey(title), subfiles: [], children: [], parent: null };
      while (stack.length && stack[stack.length - 1].depth >= node.depth) stack.pop();
      if (stack.length) { node.parent = stack[stack.length - 1]; stack[stack.length - 1].children.push(node); }
      else rootNodes.push(node);
      stack.push(node);
      sectionsDocOrder.push(node);
      continue;
    }
    const found = [];
    collectTokenLinks(tok, found);
    for (const l of found) {
      if (!isLocalPreviewHref(l.href)) continue;
      links.push({ href: l.href.trim(), section: stack.length ? stack[stack.length - 1] : null });
    }
  }
  const hrefs = [...new Set(links.map(l => l.href))].slice(0, 250);
  return { rootPath, rootNodes, sectionsDocOrder, orphans: [], links, hrefs };
}

function attachResolvedLinks(parsed, results) {
  const byHref = new Map();
  for (const r of results || []) if (r && r.href) byHref.set(r.href, r);
  const seen = new Set([String(parsed.rootPath || '').toLowerCase()]);
  for (const l of parsed.links) {
    const r = byHref.get(l.href);
    if (!r || r.kind !== 'viewable' || !r.path) continue;
    const k = String(r.path).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    const node = {
      type: 'file', path: r.path, name: baseName(r.path),
      hash: r.hash || '', lineStart: r.lineStart == null ? null : r.lineStart,
      lineEnd: r.lineEnd == null ? null : r.lineEnd,
      parentSkey: l.section ? l.section.skey : null,
      parentTitle: l.section ? l.section.title : '',
    };
    if (l.section) l.section.subfiles.push(node); else parsed.orphans.push(node);
  }
}

function finalizeScheme(rootPath, rootIsMd, parsed) {
  const scheme = {
    rootPath, rootName: baseName(rootPath), rootIsMd,
    sections: parsed ? parsed.rootNodes : [],
    sectionsDocOrder: parsed ? parsed.sectionsDocOrder : [],
    orphans: parsed ? parsed.orphans : [],
    flat: [], byPath: new Map(), hasSubfiles: false, unit: '节',
  };
  if (parsed && rootIsMd) {
    if (!scheme.sections.length) {
      const syn = { type: 'section', depth: 1, title: '全文', skey: '__all__', subfiles: [], children: [], parent: null };
      syn.subfiles.push(...scheme.orphans.splice(0));
      scheme.sections.push(syn);
    }
    const walk = n => {
      scheme.flat.push(n);
      for (const f of n.subfiles) scheme.flat.push(f);
      for (const c of n.children) walk(c);
    };
    for (const f of scheme.orphans) scheme.flat.push(f);
    for (const s of scheme.sections) walk(s);
  }
  for (const n of scheme.flat) if (n.type === 'file') scheme.byPath.set(n.path.toLowerCase(), n);
  scheme.hasSubfiles = [...scheme.byPath.values()].length > 0;
  scheme.unit = (rootIsMd && !scheme.hasSubfiles) ? '节' : '项';
  return scheme;
}

function fallbackSchemeForFile(p) {
  const node = { type: 'file', path: p, name: baseName(p), parentSkey: null, parentTitle: '' };
  return {
    rootPath: p, rootName: baseName(p), rootIsMd: false,
    sections: [], sectionsDocOrder: [], orphans: [node], flat: [node],
    byPath: new Map([[String(p).toLowerCase(), node]]), hasSubfiles: false, unit: '项',
  };
}

function schemeNodeDone(scheme, n) {
  return n.type === 'section' ? isSecDone(scheme.rootPath, n.skey) : isDone(n.path);
}
const schemeNodeName = n => (n.type === 'section' ? n.title : n.name);
function findSecNode(list, skey) {
  for (const s of list || []) {
    if (s.skey === skey) return s;
    const c = findSecNode(s.children, skey);
    if (c) return c;
  }
  return null;
}

function renderSchemeOutline() {
  const scheme = S.scheme;
  const toc = $('#toc');
  if (!scheme) { toc.innerHTML = '<div class="muted">加载大纲…</div>'; return; }
  const isRootView = !!(S.path && S.isMd && S.mode !== 'diff' && S.path.toLowerCase() === scheme.rootPath.toLowerCase());
  const flat = scheme.flat || [];
  let doneN = 0;
  for (const n of flat) if (schemeNodeDone(scheme, n)) doneN++;
  const renderFileRow = (f, parentDepth) => {
    const active = S.path && f.path.toLowerCase() === S.path.toLowerCase();
    const done = isDone(f.path);
    const ent = fileEntry(f.path);
    const unseen = ent ? isUnseen(ent) : false;
    const pad = 6 + parentDepth * 14;
    return `<div class="ts-row sub${active ? ' on' : ''}" data-path="${esc(f.path)}" style="padding-left:${pad}px">
      <span class="fchk ${done ? 'done' : 'todo'}" data-sub-toggle="1" data-path="${esc(f.path)}" title="${done ? '已落地 · 点击取消' : '标为已落地'}">${done ? '☑' : '☐'}</span>
      ${unseen ? '<i class="nb" title="有未读变动"></i>' : ''}
      <a href="#" class="ts-link" data-sub-link="1" data-path="${esc(f.path)}" title="${esc(f.path)}${f.lineStart ? ` · 第 ${f.lineStart} 行` : ''}">${esc(f.name)}</a>
    </div>`;
  };
  const renderSec = n => {
    const done = isSecDone(scheme.rootPath, n.skey);
    const active = isRootView && S.activeSec === n.skey;
    const pad = 6 + (n.depth - 1) * 14;
    let out = `<div class="ts-row sec l${n.depth}${active ? ' on' : ''}" data-skey="${esc(n.skey)}" style="padding-left:${pad}px">
      <span class="fchk ${done ? 'done' : 'todo'}" data-sec-toggle="1" data-skey="${esc(n.skey)}" title="${done ? '已落地 · 点击取消' : '标为已落地'}">${done ? '☑' : '☐'}</span>
      <a href="#" class="ts-link" data-sec-link="1" data-skey="${esc(n.skey)}" title="${esc(n.title)}">${esc(n.title)}</a>
    </div>`;
    for (const f of n.subfiles) out += renderFileRow(f, n.depth);
    for (const c of n.children) out += renderSec(c);
    return out;
  };
  let html = `<div class="tree-hdr"><span title="${esc(scheme.rootPath)}">📄 ${esc(scheme.rootName)}</span><span class="tree-stat" title="当前方案大纲完成进度">已落地 ${doneN}/${flat.length} ${esc(scheme.unit)}</span></div><div class="outline-tree">`;
  for (const f of scheme.orphans) html += renderFileRow(f, 0);
  for (const s of scheme.sections) html += renderSec(s);
  html += '</div>';
  toc.innerHTML = html;
}

function toggleSchemeSection(skey) {
  const scheme = S.scheme;
  if (!scheme || !skey) return;
  const sec = (scheme.sectionsDocOrder || []).find(s => s.skey === skey) || findSecNode(scheme.sections, skey);
  const on = !isSecDone(scheme.rootPath, skey);
  setSecDone(scheme.rootPath, skey, on);
  applyHeadingSkeys();
  renderSchemeOutline();
  toast(on ? `已标为已落地：${sec ? sec.title : ''}` : '已取消落地标记');
}

function toggleSchemeSub(p) {
  if (!p) return;
  const f = fileEntry(p);
  const unseen = f ? isUnseen(f) : false;
  const on = unseen ? true : !isDone(p);
  setDone(p, on);
  if (on) {
    let v = f ? f.v : 0;
    if (S.path && p.toLowerCase() === S.path.toLowerCase()) v = Math.max(v, S.latest || 0);
    if (v) setAck(p, v);
  }
  renderSchemeOutline();
  refreshFiles();
  toast(on ? '已标为已落地 ✓' : '已取消落地标记');
}

function openSchemeSection(skey) {
  const scheme = S.scheme;
  if (!scheme || !skey || !scheme.rootIsMd) return;
  const sameDoc = !!(S.path && S.isMd && S.mode !== 'diff' && S.path.toLowerCase() === scheme.rootPath.toLowerCase());
  if (sameDoc) {
    const el = visibleDocHeadings().find(h => h.dataset.skey === skey);
    if (el) { S.activeSec = skey; updateSchemeActive(); scrollEl(el, 'start'); return; }
  }
  S.mode = 'preview'; $('#btnMode').textContent = 'Diff'; S.shown = null;
  openFile(scheme.rootPath, { hash: '#' + skey, setTrail: [] });
}

function openSchemeSub(p) {
  const scheme = S.scheme;
  if (!p) return;
  if (S.path && S.path.toLowerCase() === p.toLowerCase()) return;
  const node = scheme && scheme.byPath ? scheme.byPath.get(p.toLowerCase()) : null;
  const root = scheme ? scheme.rootPath : null;
  const sameRootView = !!(root && S.path && S.path.toLowerCase() === root.toLowerCase());
  const rootSection = { section: node ? node.parentTitle || '' : '', sectionHash: node && node.parentSkey ? '#' + node.parentSkey : '' };
  const opts = {
    lineStart: node && node.lineStart != null ? node.lineStart : undefined,
    lineEnd: node && node.lineEnd != null ? node.lineEnd : undefined,
    hash: node && node.hash ? node.hash : undefined,
  };
  if (root) {
    let trail;
    if (sameRootView) {
      trail = [{ path: root, name: baseName(root), section: rootSection.section, sectionHash: rootSection.sectionHash, scrollTop: $('#main').scrollTop }];
    } else {
      trail = S.trail.map(x => ({ ...x }));
      if (!trail.length) trail = [{ path: root, name: baseName(root), section: rootSection.section, sectionHash: rootSection.sectionHash, scrollTop: 0 }];
      else if (trail.length === 1 && trail[0].path.toLowerCase() === root.toLowerCase()) {
        trail[0] = { ...trail[0], section: rootSection.section, sectionHash: rootSection.sectionHash };
      }
    }
    openFile(p, { ...opts, setTrail: trail });
  } else {
    openFile(p, opts);
  }
}

function currentSchemeItem() {
  const scheme = S.scheme;
  if (!scheme || !S.path || !scheme.flat || !scheme.flat.length) return null;
  const curKey = S.path.toLowerCase();
  if (scheme.rootIsMd && curKey === scheme.rootPath.toLowerCase()) {
    const secs = (scheme.sectionsDocOrder && scheme.sectionsDocOrder.length) ? scheme.sectionsDocOrder : scheme.sections;
    const sk = S.activeSec || (secs[0] && secs[0].skey);
    return (secs || []).find(n => n.skey === sk) || (secs && secs[0]) || null;
  }
  return (scheme.byPath && scheme.byPath.get(curKey)) || null;
}

function markDoneAndNext() {
  if (!S.path) return;
  const scheme = S.scheme;
  if (!scheme || !scheme.flat || !scheme.flat.length) {
    setDone(S.path, true); setAck(S.path, S.latest);
    renderSchemeOutline();
    refreshFiles();
    toast('已标为已落地 ✓');
    return;
  }
  const cur = currentSchemeItem();
  if (!cur) { toast('当前文档不在方案大纲内'); return; }
  const curName = schemeNodeName(cur);
  const curIdx = scheme.flat.indexOf(cur);
  if (cur.type === 'section') setSecDone(scheme.rootPath, cur.skey, true);
  else {
    setDone(cur.path, true);
    if (cur.path.toLowerCase() === S.path.toLowerCase()) setAck(cur.path, S.latest);
    else { const f = fileEntry(cur.path); if (f) setAck(cur.path, f.v); }
  }
  applyHeadingSkeys();
  renderSchemeOutline();
  refreshFiles();
  let next = null;
  if (curIdx >= 0) {
    for (let step = 1; step <= scheme.flat.length; step++) {
      const n = scheme.flat[(curIdx + step + scheme.flat.length) % scheme.flat.length];
      if (n === cur) continue;
      if (!schemeNodeDone(scheme, n)) { next = n; break; }
    }
  }
  if (!next) { toast('本方案已全部落地 🎉', 3000); return; }
  if (next.type === 'section') {
    toast(`已落地：${curName} → ${next.title}`);
    openSchemeSection(next.skey);
  } else {
    toast(`已落地：${curName} → ${next.name}`);
    openSchemeSub(next.path);
  }
}

function clearSchemeMarks() {
  const scheme = S.scheme;
  const root = scheme ? scheme.rootPath : (S.schemeRoot || S.path);
  let n = 0;
  if (root) {
    const prefix = String(root).toLowerCase() + '::';
    for (const k of Object.keys(secDoneMap)) if (k.startsWith(prefix)) { delete secDoneMap[k]; n++; }
    if (n) saveSecDone();
  }
  const paths = new Set();
  if (root) paths.add(root);
  if (scheme && scheme.flat) for (const x of scheme.flat) if (x.type === 'file') paths.add(x.path);
  if (S.path) paths.add(S.path);
  n += clearDoneFor([...paths]);
  return n;
}

async function refreshSchemeOutline() {
  const seq = ++schemeSeq;
  const rootPath = S.schemeRoot;
  if (!rootPath || !isMdName(rootPath)) {
    const p = rootPath || S.path;
    S.scheme = p ? fallbackSchemeForFile(p) : null;
    S.activeSec = null;
    renderSchemeOutline();
    if (S.scheme) $('#btnDoneNext').disabled = false;
    return;
  }
  let rootText = '';
  const sameDisplay = S.path && S.path.toLowerCase() === rootPath.toLowerCase() && S.isMd && S.mode !== 'diff' && S.shown && S.shown.path.toLowerCase() === rootPath.toLowerCase();
  if (sameDisplay) rootText = S.shown.text;
  else {
    try {
      const j = await api(`/api/file?path=${enc(rootPath)}`);
      if (seq !== schemeSeq) return;
      rootText = j.content;
    } catch { return; }
  }
  const parsed = parseSchemeMarkdown(rootText, rootPath);
  let resolvedFiles = null;
  if (parsed.hrefs.length) {
    try {
      const r = await fetch('/api/resolveBatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: rootPath, hrefs: parsed.hrefs }),
      });
      if (r.ok) {
        const j = await r.json();
        if (seq !== schemeSeq) return;
        if (Array.isArray(j.files)) { S.files = j.files; resolvedFiles = j.files; }
        attachResolvedLinks(parsed, j.results || []);
      }
    } catch { }
  }
  if (seq !== schemeSeq) return;
  const scheme = finalizeScheme(rootPath, true, parsed);
  S.scheme = scheme;
  if (resolvedFiles) renderFilesPane();
  if (S.path && S.isMd && S.mode !== 'diff' && S.path.toLowerCase() === rootPath.toLowerCase()) {
    if (!scheme.sectionsDocOrder.some(n => n.skey === S.activeSec)) S.activeSec = scheme.sectionsDocOrder[0]?.skey || null;
  }
  applyHeadingSkeys();
  renderSchemeOutline();
  $('#btnDoneNext').disabled = false;
}

function renderFilesPane(targets) {
  if (targets) S.targets = targets;
  const box = $('#files');
  const tg = S.targets && S.targets.length ? `<div class="muted small">监视中：${S.targets.map(t => esc(t)).join('<br>')}</div>` : '';
  box.innerHTML = tg + renderFileTreeHtml(mainFiles(), '文件层级');
  updateFilesBadge();
}

async function refreshFiles() {
  try {
    const st = await api('/api/state');
    S.files = st.files;
    renderFilesPane(st.targets);
    if (S.scheme) renderSchemeOutline();
  } catch { }
}

// ---------- 主流程 ----------
async function getText(p, v) {
  const k = p.toLowerCase() + '@' + v;
  if (S.cache.has(k)) return S.cache.get(k);
  const j = await api(`/api/file?path=${enc(p)}&v=${v}`);
  S.cache.set(p.toLowerCase() + '@' + j.v, j.content);
  return j.content;
}

function resolveBase() {
  if (S.baseSel === 'prev') return Math.max(1, S.showV - 1);
  if (S.baseSel === 'ack') return Math.min(getAck(S.path) ?? S.showV, S.showV);
  return Math.min(Number(S.baseSel), S.showV);
}

function resolveSchemeRoot(path, mdFile) {
  if (!path) return null;
  if (S.trail.length) return S.trail[0].path;
  if (mdFile) return path;
  const mapped = getSchemeRootMap(path);
  return mapped || null;
}

async function load() {
  if (!S.path) return welcome();
  if (S.loading) { S.again = true; return S.loading; }
  S.loading = (async () => {
    try {
      const meta = await api(`/api/file?path=${enc(S.path)}`);
      S.path = meta.path; S.isMd = meta.isMd !== false; S.ext = meta.ext || '.md';
      const schemeRoot = resolveSchemeRoot(meta.path, S.isMd);
      if (schemeRoot && schemeRoot.toLowerCase() !== meta.path.toLowerCase()) {
        if (!S.trail.length) S.trail = [{ path: schemeRoot, name: baseName(schemeRoot), section: '', sectionHash: '', scrollTop: 0 }];
        setSchemeRootMap(meta.path, schemeRoot);
      }
      S.schemeRoot = schemeRoot;
      const schemeKey = String(schemeRoot || meta.path || '').toLowerCase();
      if (!S.scheme || String(S.scheme.rootPath || '').toLowerCase() !== schemeKey) {
        S.scheme = null;
        S.activeSec = null;
        $('#toc').innerHTML = '<div class="muted">加载大纲…</div>';
      }
      markVisited(meta.path);
      S.versions = meta.versions; S.latest = meta.latest;
      S.cache.set(meta.path.toLowerCase() + '@' + meta.v, meta.content);
      if (getAck(S.path) == null) setAck(S.path, meta.latest);
      S.showV = S.follow ? meta.latest : Math.min(S.showV || meta.latest, meta.latest);
      if (!S.versions.some(x => x.v === S.showV)) S.showV = meta.latest;
      const showText = await getText(S.path, S.showV);
      let baseV = resolveBase();
      if (!S.versions.some(x => x.v === baseV)) baseV = S.versions[0].v;
      const baseText = await getText(S.path, baseV);
      fillSelects(baseV);
      const r = S.mode === 'diff'
        ? renderDiff(baseText, showText)
        : (S.isMd ? renderPreview(baseText, showText) : renderCodeFile(meta, baseText, showText));
      S.shown = { path: S.path, text: showText };
      $('#chgCount').textContent = r.text;
      $('#chgCount').classList.toggle('has', r.n > 0);
      $('#fname').textContent = meta.name + (meta.missing ? '（文件已被删除）' : '');
      renderBreadcrumbs();
      document.title = (r.n ? `● ${r.n} · ` : '') + meta.name;
      if (S.cur >= S.changes.length) S.cur = -1;
      await refreshSchemeOutline();
      refreshFiles();
      if (S.pendingNav) {
        const nav = S.pendingNav;
        S.pendingNav = null;
        scrollToNav(nav);
      }
      return r;
    } catch (e) {
      $('#doc').innerHTML = `<p class="err">打开失败：${esc(e.message)}</p>`;
    } finally {
      S.loading = null;
      if (S.again) { S.again = false; load(); }
    }
  })();
  return S.loading;
}

function fillSelects(baseV) {
  const vs = [...S.versions].reverse();
  $('#selShow').innerHTML = vs.map(x => `<option value="${x.v}"${x.v === S.showV ? ' selected' : ''}>v${x.v}${x.v === S.latest ? ' 最新' : ''} · ${hhmmss(x.time)}${x.v > 1 ? ` (+${x.added} −${x.removed})` : ''}</option>`).join('');
  const ack = getAck(S.path);
  $('#selBase').innerHTML =
    `<option value="ack"${S.baseSel === 'ack' ? ' selected' : ''}>上次已阅 v${Math.min(ack, S.showV)}</option>` +
    `<option value="prev"${S.baseSel === 'prev' ? ' selected' : ''}>上一版 v${Math.max(1, S.showV - 1)}</option>` +
    S.versions.filter(x => x.v <= S.showV).map(x => `<option value="${x.v}"${String(S.baseSel) === String(x.v) ? ' selected' : ''}>v${x.v} · ${hhmmss(x.time)}</option>`).join('');
}

function updateBackBtn() {
  const b = $('#btnBack');
  const prev = S.navBack[S.navBack.length - 1];
  b.disabled = !prev;
  b.title = prev ? `返回：${prev.path.split(/[\\/]/).pop()} (Alt+←)` : '返回上一文档 (Alt+←)';
}

function goBack() {
  const prev = S.navBack.pop();
  updateBackBtn();
  if (!prev) return;
  if (prev.mode && prev.mode !== S.mode) {
    S.mode = prev.mode;
    $('#btnMode').textContent = S.mode === 'diff' ? '预览' : 'Diff';
  }
  openFile(prev.path, { push: false, scrollTop: prev.scrollTop, setTrail: prev.trail || [] });
}

function openFile(p, navOpts = {}) {
  if (!p) return;
  if (navOpts.push !== false && S.path && S.path.toLowerCase() !== p.toLowerCase()) {
    S.navBack.push({ path: S.path, scrollTop: $('#main').scrollTop, mode: S.mode, trail: S.trail.map(x => ({ ...x })) });
    if (S.navBack.length > 50) S.navBack.shift();
    updateBackBtn();
  }
  if (navOpts.setTrail != null) {
    S.trail = navOpts.setTrail;
  } else if (navOpts.drill && S.path && S.path.toLowerCase() !== p.toLowerCase()) {
    S.trail.push({
      path: S.path,
      name: S.path.split(/[\\/]/).pop(),
      section: navOpts.section || '',
      sectionHash: navOpts.sectionHash || '',
      scrollTop: $('#main').scrollTop,
    });
  } else if (!navOpts.keepTrail) {
    S.trail = [];
  }
  S.path = p; S.follow = true; S.baseSel = 'ack'; S.shown = null; S.cur = -1;
  $('#btnDoneNext').disabled = true;
  S.pendingNav = (navOpts.hash || navOpts.lineStart != null || navOpts.scrollTop != null)
    ? { hash: navOpts.hash, lineStart: navOpts.lineStart, lineEnd: navOpts.lineEnd, scrollTop: navOpts.scrollTop }
    : null;
  history.replaceState(null, '', '?path=' + enc(p));
  $('#main').scrollTop = 0;
  load();
}

async function openPath(p) {
  try {
    const r = await api(`/api/open?path=${enc(p)}`);
    if (r.file) openFile(r.file); else toast('该目录下还没有 .md 文件，已开始监视');
    refreshFiles();
  } catch (e) { toast('打开失败：' + e.message, 4000); }
}

function welcome() {
  $('#btnDoneNext').disabled = true;
  $('#doc').className = 'md';
  $('#doc').innerHTML = `<div class="welcome"><h1>MD 实时监视器</h1>
  <p>在左上角输入框粘贴一个 <code>.md</code> 文件或文件夹路径回车即可开始监视。</p>
  <ul><li>右键 .md 文件 / 文件夹 →「用 MD 实时监视器打开」</li><li>或把文件拖到桌面的「MD 实时监视器」图标上</li></ul>
  <p>Agent 每次保存文件，这里会自动刷新，并高亮自你上次点「已阅」以来改过的地方。</p>
  <p class="muted">快捷键：J/K 下一处/上一处改动 · A 已阅 · D 切换 Diff · B 侧边栏</p></div>`;
}

function go(step) {
  if (!S.changes.length) return toast('没有改动');
  S.cur = (S.cur + step + S.changes.length) % S.changes.length;
  const el = S.changes[S.cur];
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse');
  $('#chgCount').textContent = $('#chgCount').textContent.replace(/^(\d+\/)?/, `${S.cur + 1}/`);
}

function ack() {
  if (!S.path) return;
  setAck(S.path, S.showV); S.baseSel = 'ack'; S.shown = null; load(); toast('已标记为已阅');
}

// ---------- SSE ----------
function connect() {
  const es = new EventSource('/api/events');
  es.onopen = () => $('#dot').className = 'dot ok';
  es.onerror = () => $('#dot').className = 'dot bad';
  es.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.type === 'hello') {
      if (S.session && m.session !== S.session) { location.reload(); return; }
      S.session = m.session; init2();
    } else if (m.type === 'change' || m.type === 'new') {
      if (S.path && m.path.toLowerCase() === S.path.toLowerCase()) {
        load().then(r => toast(`v${m.v} 已更新 · +${m.added || 0} −${m.removed || 0} 行` + (r && r.fresh ? ` · ${r.fresh} 块新变化` : '')));
      } else {
        refreshFiles();
        if (S.schemeRoot && m.path.toLowerCase() === S.schemeRoot.toLowerCase()) refreshSchemeOutline();
        if (opt.autoSwitch || !S.path) openFile(m.path);
        else toast(`${m.path.split(/[\\/]/).pop()} 有更新（在大纲/文件里查看）`);
      }
    } else if (m.type === 'open') {
      if (m.path) openFile(m.path);
      document.title = '▶ ' + document.title;
    } else if (m.type === 'files') refreshFiles();
  };
}

let inited = false;
async function init2() {
  if (inited) return; inited = true;
  const q = new URLSearchParams(location.search).get('path');
  if (q) return openPath(q);
  await refreshFiles();
  const first = mainFiles().find(f => f.explicit) || mainFiles()[0] || S.files[0];
  if (first) openFile(first.path); else welcome();
}

// ---------- 事件绑定 ----------
function applyOpt() {
  document.documentElement.dataset.theme = opt.theme;
  $('#hl-light').disabled = opt.theme === 'dark';
  $('#hl-dark').disabled = opt.theme !== 'dark';
  document.body.classList.toggle('noside', !opt.side);
  $$('#menu [data-opt]').forEach(i => i.checked = !!opt[i.dataset.opt]);
}

$('#btnSide').onclick = () => { opt.side = !opt.side; saveOpt(); applyOpt(); };
$('#btnBack').onclick = goBack;
$('#btnTheme').onclick = () => { opt.theme = opt.theme === 'dark' ? 'light' : 'dark'; saveOpt(); applyOpt(); S.shown = null; load(); };
$('#btnPrev').onclick = () => go(-1);
$('#btnNext').onclick = () => go(1);
$('#btnAck').onclick = ack;
$('#btnDoneNext').onclick = markDoneAndNext;
$('#btnMode').onclick = () => { S.mode = S.mode === 'diff' ? 'preview' : 'diff'; $('#btnMode').textContent = S.mode === 'diff' ? '预览' : 'Diff'; S.shown = null; S.cur = -1; load(); };
$('#selShow').onchange = e => { const v = Number(e.target.value); S.follow = v === S.latest; S.showV = v; S.shown = null; load(); };
$('#selBase').onchange = e => { S.baseSel = e.target.value; S.shown = null; load(); };
$('#btnMore').onclick = e => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
document.addEventListener('click', e => { if (!e.target.closest('#menu')) $('#menu').hidden = true; });
$('#menu').addEventListener('change', e => { const k = e.target.dataset.opt; if (!k) return; opt[k] = e.target.checked; saveOpt(); S.shown = null; load(); });
$('#menu').addEventListener('click', async e => {
  const a = e.target.dataset.act; if (!a) return;
  if (a === 'reveal' && S.path) api('/api/reveal?path=' + enc(S.path));
  if (a === 'vscode' && S.path) api('/api/vscode?path=' + enc(S.path));
  if (a === 'copyAll' && S.path) { await navigator.clipboard.writeText(await getText(S.path, S.showV)); toast('已复制全文'); }
  if (a === 'clearDone') {
    const n = clearSchemeMarks();
    applyHeadingSkeys();
    renderSchemeOutline();
    refreshFiles();
    toast(n ? `已清空本方案 ${n} 个完成标记` : '本方案没有完成标记');
  }
  if (a === 'quit' && confirm('退出后台服务？（版本历史会清空）')) { await api('/api/quit').catch(() => { }); document.body.innerHTML = '<p style="padding:40px">服务已退出，可以关闭此窗口。</p>'; }
  $('#menu').hidden = true;
});
$('#pathInput').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.value.trim()) { openPath(e.target.value.trim().replace(/^"|"$/g, '')); e.target.value = ''; } });
$$('.tabs button').forEach(b => b.onclick = () => {
  $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  $('#toc').hidden = b.dataset.tab !== 'toc'; $('#files').hidden = b.dataset.tab !== 'files';
  if (b.dataset.tab === 'files') refreshFiles();
});
$('#files').addEventListener('click', e => {
  const dirH = e.target.closest('.fdir-h');
  if (dirH) {
    const dir = dirH.closest('.fdir');
    const closed = dir.classList.toggle('closed');
    if (dir.dataset.dir) S.dirState.set(dir.dataset.dir.toLowerCase(), closed ? 'closed' : 'open');
    return;
  }
  const a = e.target.closest('.file');
  if (a) openFile(a.dataset.path);
});
$('#toc').addEventListener('click', e => {
  const secChk = e.target.closest('[data-sec-toggle]');
  if (secChk) { e.preventDefault(); e.stopPropagation(); toggleSchemeSection(secChk.dataset.skey); return; }
  const subChk = e.target.closest('[data-sub-toggle]');
  if (subChk) { e.preventDefault(); e.stopPropagation(); toggleSchemeSub(subChk.dataset.path); return; }
  const secLink = e.target.closest('[data-sec-link]');
  if (secLink) { e.preventDefault(); openSchemeSection(secLink.dataset.skey); return; }
  const subLink = e.target.closest('[data-sub-link]');
  if (subLink) { e.preventDefault(); openSchemeSub(subLink.dataset.path); return; }
});
$('#fpath').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.trail != null) {
    const idx = Number(b.dataset.trail), t = S.trail[idx];
    if (t) openFile(t.path, { scrollTop: t.scrollTop, setTrail: S.trail.slice(0, idx) });
  } else if (b.dataset.trailSec != null) {
    const idx = Number(b.dataset.trailSec), t = S.trail[idx];
    if (t) openFile(t.path, { hash: t.sectionHash, setTrail: S.trail.slice(0, idx) });
  } else if (b.dataset.dir) {
    openPath(b.dataset.dir);
    $$('.tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === 'files'));
    $('#toc').hidden = true; $('#files').hidden = false;
  }
});
$('#main').addEventListener('scroll', () => { cancelAnimationFrame(spy._r); spy._r = requestAnimationFrame(spy); });

$('#doc').addEventListener('click', async e => {
  const t = e.target;
  const secChk = t.closest('.hchk[data-sec-toggle]');
  if (secChk) { e.preventDefault(); e.stopPropagation(); toggleSchemeSection(secChk.dataset.skey); return; }
  const link = t.closest('a[href]');
  if (link && !t.closest('button')) {
    const href = (link.getAttribute('href') || '').trim();
    if (!href || /^javascript:/i.test(href)) { e.preventDefault(); return; }
    if (/^(mailto:|tel:)/i.test(href)) return;
    if (href.startsWith('#')) { e.preventDefault(); scrollToNav({ hash: href }); return; }
    if (/^https?:\/\//i.test(href)) {
      if (href.startsWith(location.origin + '/')) {
        const u = new URL(href);
        const qp = u.searchParams.get('path');
        e.preventDefault();
        if (qp) openFile(qp, { hash: u.hash });
        else if (u.hash) scrollToNav({ hash: u.hash });
        return;
      }
      e.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    e.preventDefault();
    try {
      const r = await api(`/api/resolve?base=${enc(S.path || '')}&href=${enc(href)}`);
      if (r.kind === 'viewable') {
        if (S.path && r.path.toLowerCase() === S.path.toLowerCase()) {
          scrollToNav({ hash: r.hash, lineStart: r.lineStart, lineEnd: r.lineEnd });
        } else {
          const sec = S.isMd ? findLinkSection(link) : null;
          openFile(r.path, {
            hash: r.hash, lineStart: r.lineStart, lineEnd: r.lineEnd,
            drill: true, section: sec?.section || '', sectionHash: sec?.sectionHash || '',
          });
        }
      } else if (r.kind === 'dir') {
        openPath(r.path);
        $$('.tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === 'files'));
        $('#toc').hidden = true; $('#files').hidden = false;
      } else if (r.kind === 'external') {
        await api(`/api/openExternal?path=${enc(r.path)}`);
        toast('已用系统默认程序打开：' + r.path.split(/[\\/]/).pop());
      } else {
        toast('找不到链接目标：' + r.path, 3500);
      }
    } catch (err) {
      toast('跳转失败：' + err.message, 3500);
    }
    return;
  }
  if (t.classList.contains('copy')) {
    const txt = codeStore[Number(t.dataset.copy)] ?? '';
    try { await navigator.clipboard.writeText(txt); } catch { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
    t.textContent = '已复制 ✓'; t.classList.add('done'); setTimeout(() => { t.textContent = '复制'; t.classList.remove('done'); }, 1500);
  } else if (t.classList.contains('fold')) {
    const c = t.closest('.code'); c.classList.toggle('folded'); t.textContent = c.classList.contains('folded') ? '展开' : '折叠';
  } else if (t.dataset.src != null) {
    const c = t.closest('.code'); const s = c.querySelector('.mm-src'); s.hidden = !s.hidden;
  } else if (t.classList.contains('tdel')) {
    const b = t.closest('.blk').querySelector('.delbody'); b.hidden = !b.hidden; t.textContent = b.hidden ? '展开' : '收起';
  } else if (t.classList.contains('peek')) {
    const blk = t.closest('.blk'); let box = blk.querySelector('.wdiff');
    if (box) { box.remove(); t.textContent = '看改了啥'; return; }
    const oldRaw = oldRawStore.get(Number(t.dataset.i)) || '';
    const newTok = lex(await getText(S.path, S.showV))[Number(t.dataset.i)];
    const newRaw = newTok ? newTok.raw : '';
    const parts = Diff.diffWordsWithSpace(oldRaw, newRaw);
    box = document.createElement('pre'); box.className = 'wdiff';
    box.innerHTML = parts.map(p => p.added ? `<ins>${esc(p.value)}</ins>` : p.removed ? `<del>${esc(p.value)}</del>` : esc(p.value)).join('');
    t.closest('.badge').after(box); t.textContent = '收起对比';
  } else if (t.classList.contains('unfold')) {
    const tr = t.closest('tr'); tr.insertAdjacentHTML('afterend', t.nextElementSibling.innerHTML); tr.remove();
  }
});

document.addEventListener('keydown', e => {
  if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return; }
  if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); markDoneAndNext(); return; }
  if (e.target.matches('input,select,textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.shiftKey && e.key === 'Enter') { e.preventDefault(); markDoneAndNext(); return; }
  const k = e.key.toLowerCase();
  if (k === 'j' || k === 'n') go(1);
  else if (k === 'k' || k === 'p') go(-1);
  else if (k === 'a') ack();
  else if (k === 'd') $('#btnMode').click();
  else if (k === 'b') $('#btnSide').click();
});

applyOpt();
connect();
