#!/usr/bin/env node
/*
 * md-live-watch — Agent 文档实时监视器（零依赖，Node 标准库）
 * 用法：node server.js [文件或目录] [--no-browser] [--browser=default]
 * 已有实例在运行时：把目标交给已有实例并退出（单实例）。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const PORT_FILE = path.join(ROOT, '.port');
const BASE_PORT = Number(process.env.MDW_PORT) || 7788;
const MD_EXTS = new Set(['.md', '.markdown', '.mdx']);
const VIEW_EXTS = new Set([...MD_EXTS, '.txt', '.diff', '.patch', '.java', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.sql', '.json', '.xml', '.html', '.htm', '.jsp', '.css', '.scss', '.less', '.py', '.sh', '.bat', '.cmd', '.ps1', '.yml', '.yaml', '.properties', '.ini', '.conf', '.log', '.csv', '.vue', '.go', '.rs', '.c', '.cpp', '.h', '.hpp', '.groovy', '.kt', '.gradle', '.ftl', '.vm']);
const SCAN_EXTS = new Set([...MD_EXTS]);
const SKIP_DIRS = new Set(['node_modules', '.git', '.obsidian', '.idea', '.vscode', 'target', 'dist', 'build', '.trash', '__pycache__']);
const MAX_VERSIONS = 100;
const MAX_DIR_FILES = 800;
const MAX_FILE_BYTES = 3 * 1024 * 1024;
const IDLE_EXIT_MS = 90 * 60 * 1000; // 没有页面连接 90 分钟后自动退出
const SESSION = crypto.randomBytes(4).toString('hex');

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('--')));
const posArgs = args.filter(a => !a.startsWith('--'));

const targets = new Set();      // 被监视的文件/目录（绝对路径）
const files = new Map();        // 文件绝对路径 -> entry
const clients = new Set();      // SSE 连接
let idleSince = Date.now();
let tickNo = 0;

const norm = p => path.resolve(String(p).trim().replace(/^"+|"+$/g, ''));
const isMd = p => MD_EXTS.has(path.extname(p).toLowerCase());
const isViewable = p => VIEW_EXTS.has(path.extname(p).toLowerCase());
const isScan = p => SCAN_EXTS.has(path.extname(p).toLowerCase());
const key = p => p.toLowerCase();

function readText(p) {
  let s = fs.readFileSync(p, 'utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s.replace(/\r\n/g, '\n');
}

function lineStats(a, b) {
  const cnt = new Map();
  for (const l of a.split('\n')) cnt.set(l, (cnt.get(l) || 0) + 1);
  let added = 0;
  for (const l of b.split('\n')) {
    const c = cnt.get(l);
    if (c) cnt.set(l, c - 1); else added++;
  }
  let removed = 0;
  for (const c of cnt.values()) removed += c;
  return { added, removed };
}

function track(p, source) {
  const k = key(p);
  let e = files.get(k);
  if (e) {
    if (source === 'manual') { e.explicit = true; e.source = 'manual'; }
    return e;
  }
  const st = fs.statSync(p);
  if (!st.isFile()) throw new Error('不是文件: ' + p);
  if (st.size > MAX_FILE_BYTES) throw new Error('文件过大（>3MB）: ' + p);
  const content = readText(p);
  e = {
    path: p, explicit: source === 'manual', source: source || 'view', sig: st.mtimeMs + ':' + st.size, pend: null, mtime: st.mtimeMs, missing: false,
    versions: [{ v: 1, time: Date.now(), content, added: 0, removed: 0 }],
  };
  files.set(k, e);
  return e;
}

function checkFile(e) {
  let st;
  try { st = fs.statSync(e.path); } catch { if (!e.missing) { e.missing = true; broadcast({ type: 'files' }); } return; }
  if (e.missing) { e.missing = false; }
  const sig = st.mtimeMs + ':' + st.size;
  if (sig === e.sig) return;
  if (sig !== e.pend) { e.pend = sig; return; } // 等一个周期，确认写入已稳定（防抖）
  e.sig = sig; e.pend = null; e.mtime = st.mtimeMs;
  if (st.size > MAX_FILE_BYTES) return;
  let content;
  try { content = readText(e.path); } catch { return; }
  const last = e.versions[e.versions.length - 1];
  if (content === last.content) return;
  const { added, removed } = lineStats(last.content, content);
  const v = last.v + 1;
  e.versions.push({ v, time: Date.now(), content, added, removed });
  if (e.versions.length > MAX_VERSIONS) e.versions.splice(1, 1); // 保留 v1 作为基线
  broadcast({ type: 'change', path: e.path, v, added, removed });
}

function walk(dir, out, depth) {
  if (depth > 8 || out.length >= MAX_DIR_FILES) return;
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of list) {
    if (out.length >= MAX_DIR_FILES) return;
    const fp = path.join(dir, d.name);
    if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name) && !d.name.startsWith('.')) walk(fp, out, depth + 1); }
    else if (d.isFile() && isScan(d.name)) out.push(fp);
  }
}

function scanDirs(initial) {
  let added = false;
  for (const t of targets) {
    let st;
    try { st = fs.statSync(t); } catch { continue; }
    if (!st.isDirectory()) continue;
    const found = [];
    walk(t, found, 0);
    for (const fp of found) {
      if (files.has(key(fp))) continue;
      try { track(fp, 'scan'); added = true; if (!initial) broadcast({ type: 'new', path: fp }); } catch { }
    }
  }
  if (added) broadcast({ type: 'files' });
}

function tick() {
  tickNo++;
  for (const e of files.values()) {
    if (e.explicit || tickNo % 3 === 0) checkFile(e);
  }
  if (tickNo % 6 === 0) scanDirs(false);
  if (clients.size === 0 && Date.now() - idleSince > IDLE_EXIT_MS) process.exit(0);
}

function openTarget(t) {
  const p = norm(t);
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    targets.add(p);
    scanDirs(true);
    const inDir = [...files.values()].filter(e =>
      key(e.path).startsWith(key(p) + path.sep) && !e.missing && isMd(e.path) &&
      (e.source === 'scan' || e.source === 'manual'));
    inDir.sort((a, b) => b.mtime - a.mtime);
    return { file: inDir[0] ? inDir[0].path : null, target: p };
  }
  if (!isViewable(p)) throw new Error('不支持预览该文件类型: ' + path.extname(p));
  targets.add(p);
  track(p, 'manual');
  return { file: p, target: p };
}

function fileList() {
  return [...files.values()]
    .filter(e => !e.missing)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 400)
    .map(e => ({ path: e.path, name: path.basename(e.path), dir: path.dirname(e.path), mtime: e.mtime, v: e.versions[e.versions.length - 1].v, explicit: e.explicit, source: e.source }));
}

function broadcast(obj) {
  const data = `data: ${JSON.stringify(obj)}\n\n`;
  for (const res of clients) { try { res.write(data); } catch { } }
}

// ---------------- HTTP ----------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.json': 'application/json',
};

function parseHrefTarget(baseFile, rawHref) {
  let raw = String(rawHref || '').trim();
  let hash = '';
  const hi = raw.indexOf('#');
  if (hi >= 0) { hash = raw.slice(hi); raw = raw.slice(0, hi); }
  const qi = raw.indexOf('?');
  if (qi >= 0) raw = raw.slice(0, qi);

  let lineStart = null, lineEnd = null;
  const lm = hash.match(/^#L(\d+)(?:-L?(\d+))?$/i);
  if (lm) { lineStart = Number(lm[1]); lineEnd = lm[2] ? Number(lm[2]) : lineStart; }
  const cm = !lm && raw.match(/^(.+?):(\d+)(?:-(\d+))?$/);
  if (cm && !/^[a-zA-Z]:/.test(cm[1] + ':')) {
    raw = cm[1]; lineStart = Number(cm[2]); lineEnd = cm[3] ? Number(cm[3]) : lineStart;
  } else if (!lm) {
    const cmWin = raw.match(/^([a-zA-Z]:.+?):(\d+)(?:-(\d+))?$/);
    if (cmWin) { raw = cmWin[1]; lineStart = Number(cmWin[2]); lineEnd = cmWin[3] ? Number(cmWin[3]) : lineStart; }
  }

  const baseDir = baseFile ? path.dirname(norm(baseFile)) : process.cwd();
  const candidates = [];
  const pushCandidate = p => { if (p && !candidates.includes(p)) candidates.push(p); };

  if (/^file:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      let fp = decodeURIComponent(u.pathname);
      if (/^\/[a-zA-Z]:/.test(fp)) fp = fp.slice(1);
      if (u.host && u.host !== 'localhost') fp = '\\\\' + u.host + fp.replace(/\//g, '\\');
      pushCandidate(path.resolve(fp));
    } catch { }
  } else {
    const clean = raw.replace(/^<|>$/g, '');
    let dec = clean;
    try { dec = decodeURIComponent(clean); } catch { }
    for (const s of [dec, clean]) {
      if (!s) continue;
      if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('\\\\')) pushCandidate(path.resolve(s));
      else pushCandidate(path.resolve(baseDir, s));
    }
  }

  for (const c of [...candidates]) {
    if (!path.extname(c)) { pushCandidate(c + '.md'); pushCandidate(c + '.markdown'); }
  }

  for (const c of candidates) {
    try {
      const st = fs.statSync(c);
      if (st.isDirectory()) return { kind: 'dir', path: c, hash, lineStart, lineEnd };
      if (st.isFile()) {
        if (isViewable(c) && st.size <= MAX_FILE_BYTES) return { kind: 'viewable', path: c, isMd: isMd(c), hash, lineStart, lineEnd };
        return { kind: 'external', path: c, hash, lineStart, lineEnd };
      }
    } catch { }
  }
  return { kind: 'missing', path: candidates[0] || raw, hash, lineStart, lineEnd };
}

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function handle(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const q = u.searchParams;
  try {
    switch (u.pathname) {
      case '/api/ping':
        return sendJSON(res, 200, { app: 'md-live-watch', session: SESSION, clients: clients.size });
      case '/api/state':
        return sendJSON(res, 200, { session: SESSION, targets: [...targets], files: fileList() });
      case '/api/open': {
        const r = openTarget(q.get('path'));
        if (q.get('notify') === '1') broadcast({ type: 'open', path: r.file, target: r.target });
        broadcast({ type: 'files' });
        return sendJSON(res, 200, { ...r, clients: clients.size });
      }
      case '/api/file': {
        const p = norm(q.get('path'));
        if (!isViewable(p)) return sendJSON(res, 400, { error: '不支持预览该文件类型: ' + path.extname(p) });
        const e = track(p, 'view');
        checkFile(e);
        const last = e.versions[e.versions.length - 1];
        const want = q.get('v') ? Number(q.get('v')) : last.v;
        const ver = e.versions.find(x => x.v === want) || last;
        return sendJSON(res, 200, {
          path: e.path, name: path.basename(e.path), ext: path.extname(e.path).toLowerCase(), isMd: isMd(e.path),
          latest: last.v, v: ver.v, content: ver.content, missing: e.missing,
          versions: e.versions.map(x => ({ v: x.v, time: x.time, added: x.added, removed: x.removed })),
        });
      }
      case '/api/resolve': {
        return sendJSON(res, 200, parseHrefTarget(q.get('base'), q.get('href')));
      }
      case '/api/resolveBatch': {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 512 * 1024) req.destroy(); });
        req.on('end', () => {
          try {
            const { base, hrefs } = JSON.parse(body || '{}');
            const list = Array.isArray(hrefs) ? hrefs.slice(0, 250) : [];
            const results = [];
            let added = false;
            for (const href of list) {
              const r = parseHrefTarget(base, href);
              if (r.kind === 'viewable') {
                const existed = files.has(key(r.path));
                try { track(r.path, 'link'); if (!existed) added = true; } catch { }
              }
              results.push({ href, ...r });
            }
            if (added) broadcast({ type: 'files' });
            sendJSON(res, 200, { results, files: fileList() });
          } catch (err) {
            sendJSON(res, 400, { error: String(err.message || err) });
          }
        });
        return;
      }
      case '/api/openExternal': {
        const p = norm(q.get('path'));
        if (!fs.existsSync(p)) return sendJSON(res, 404, { error: '文件不存在' });
        spawn('explorer.exe', [p], { detached: true, stdio: 'ignore' }).unref();
        return sendJSON(res, 200, { ok: true });
      }
      case '/api/asset': {
        const r = parseHrefTarget(q.get('base'), q.get('src'));
        if (r.kind !== 'viewable' && r.kind !== 'external') { res.writeHead(404); return res.end('not found'); }
        const ext = path.extname(r.path).toLowerCase();
        if (!MIME[ext]) { res.writeHead(403); return res.end('forbidden'); }
        fs.readFile(r.path, (err, buf) => {
          if (err) { res.writeHead(404); return res.end('not found'); }
          res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-cache' });
          res.end(buf);
        });
        return;
      }
      case '/api/events': {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`retry: 1500\ndata: ${JSON.stringify({ type: 'hello', session: SESSION })}\n\n`);
        clients.add(res);
        const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { } }, 20000);
        req.on('close', () => { clearInterval(hb); clients.delete(res); if (clients.size === 0) idleSince = Date.now(); });
        return;
      }
      case '/api/reveal': {
        const p = norm(q.get('path'));
        spawn('explorer.exe', ['/select,', p], { detached: true, stdio: 'ignore' }).unref();
        return sendJSON(res, 200, { ok: true });
      }
      case '/api/vscode': {
        const p = norm(q.get('path'));
        spawn('cmd.exe', ['/c', 'code', p], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        return sendJSON(res, 200, { ok: true });
      }
      case '/api/quit':
        sendJSON(res, 200, { ok: true });
        setTimeout(() => process.exit(0), 200);
        return;
    }
    // 静态文件
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    const fp = path.join(PUB, rel);
    if (!fp.startsWith(PUB)) { res.writeHead(403); return res.end(); }
    fs.readFile(fp, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  } catch (err) {
    sendJSON(res, 400, { error: String(err.message || err) });
  }
}

// ---------------- 启动 / 单实例 ----------------
function getJSON(port, p) {
  return new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path: p, timeout: 1500 }, res => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', c => s += c);
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    r.on('error', reject);
    r.on('timeout', () => r.destroy(new Error('timeout')));
  });
}

function listen(server, port, tries = 15) {
  return new Promise((resolve, reject) => {
    server.once('error', err => {
      if (err.code === 'EADDRINUSE' && tries > 1) resolve(listen(server, port + 1, tries - 1));
      else reject(err);
    });
    server.listen(port, '127.0.0.1', () => resolve(port));
  });
}

function findEdge() {
  const c = [
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe'),
  ].filter(Boolean);
  return c.find(p => fs.existsSync(p));
}

function openBrowser(url) {
  const edge = !flags.has('--browser=default') && findEdge();
  if (edge) spawn(edge, ['--app=' + url, '--window-size=980,1080'], { detached: true, stdio: 'ignore' }).unref();
  else spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
}

const pageUrl = (port, t) => `http://127.0.0.1:${port}/` + (t ? `?path=${encodeURIComponent(t)}` : '');

async function main() {
  const target = posArgs[0] ? norm(posArgs[0]) : null;
  // 1) 已有实例：交给它
  let oldPort = null;
  if (!process.env.MDW_PORT) {
    try { oldPort = Number(fs.readFileSync(PORT_FILE, 'utf8')); } catch { }
  }
  for (const port of [...new Set([oldPort, BASE_PORT].filter(Boolean))]) {
    const info = await getJSON(port, '/api/ping').catch(() => null);
    if (info && info.app === 'md-live-watch') {
      let r = { clients: 0 };
      if (target) r = await getJSON(port, `/api/open?notify=1&path=${encodeURIComponent(target)}`).catch(() => ({ clients: 0 }));
      if (!r.clients && !flags.has('--no-browser')) openBrowser(pageUrl(port, target));
      console.log(`[md-live-watch] 已交给运行中的实例 http://127.0.0.1:${port}/`);
      return;
    }
  }
  // 2) 新启动
  const server = http.createServer(handle);
  const port = await listen(server, BASE_PORT);
  if (!process.env.MDW_PORT) { try { fs.writeFileSync(PORT_FILE, String(port)); } catch { } }
  if (target) { try { openTarget(target); } catch (e) { console.error(e.message); } }
  setInterval(tick, 300);
  console.log(`[md-live-watch] http://127.0.0.1:${port}/  session=${SESSION}`);
  if (!flags.has('--no-browser')) openBrowser(pageUrl(port, target));
}

main().catch(e => { console.error(e); process.exit(1); });
