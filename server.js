#!/usr/bin/env node
'use strict';
// linklet — 零依赖短链服务（仅 Node 内置模块）
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = parseInt(process.env.PORT || '3000', 10);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');

if (!ADMIN_TOKEN) {
  console.error('错误：必须设置 ADMIN_TOKEN 环境变量');
  process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'linklet.sqlite'));
db.exec(`
CREATE TABLE IF NOT EXISTS links (
  slug TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_click_at TEXT,
  last_user_agent TEXT
);
`);

const SLUG_RE = /^[A-Za-z0-9_-]{4,16}$/;
const RANDOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomSlug(len = 6) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += RANDOM_ALPHABET[bytes[i] % RANDOM_ALPHABET.length];
  return s;
}

function validHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === 'http:' || u.protocol === 'https:';
}

function slugExists(slug) {
  return db.prepare('SELECT 1 FROM links WHERE slug = ?').get(slug) !== undefined;
}

function createLink(url, customSlug) {
  if (customSlug !== undefined && customSlug !== null && customSlug !== '') {
    if (!SLUG_RE.test(customSlug)) return { error: 'slug 须为 4-16 位字母数字或 -_ ' };
    if (slugExists(customSlug)) return { error: 'slug 已存在' };
    const slug = customSlug;
    db.prepare('INSERT INTO links (slug, url, created_at) VALUES (?, ?, ?)')
      .run(slug, url, new Date().toISOString());
    return { slug };
  }
  for (let i = 0; i < 20; i++) {
    const slug = randomSlug();
    if (!slugExists(slug)) {
      db.prepare('INSERT INTO links (slug, url, created_at) VALUES (?, ?, ?)')
        .run(slug, url, new Date().toISOString());
      return { slug };
    }
  }
  return { error: '生成 slug 失败，请重试' };
}

function recordClick(slug, ua) {
  db.prepare(`UPDATE links SET clicks = clicks + 1, last_click_at = ?, last_user_agent = ? WHERE slug = ?`)
    .run(new Date().toISOString(), ua || '', slug);
}

function getLink(slug) {
  return db.prepare('SELECT * FROM links WHERE slug = ?').get(slug);
}

function listLinks() {
  return db.prepare('SELECT * FROM links ORDER BY created_at DESC').all();
}

function deleteLink(slug) {
  return db.prepare('DELETE FROM links WHERE slug = ?').run(slug).changes > 0;
}

// ---- 会话 ----
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const sessions = new Map(); // sid -> expiresAt
setInterval(() => {
  const now = Date.now();
  for (const [sid, exp] of sessions) if (exp < now) sessions.delete(sid);
}, 3600 * 1000).unref();

function newSession() {
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, Date.now() + SESSION_TTL_MS);
  return sid;
}

function parseCookies(req) {
  const out = {};
  const h = req.headers.cookie;
  if (!h) return out;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isAuthed(req) {
  const sid = parseCookies(req).linklet_session;
  if (!sid) return false;
  const exp = sessions.get(sid);
  if (!exp || exp < Date.now()) { sessions.delete(sid); return false; }
  return true;
}

// ---- HTTP 基础 ----
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
  res.end(body);
}
function sendJSON(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJSON(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return null; }
}

function shortUrl(slug) { return `${BASE_URL}/s/${slug}`; }

// ---- 页面 ----
const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0d1117;color:#e6edf3;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.card{width:min(560px,92vw);background:#161b22;border:1px solid #30363d;border-radius:12px;padding:32px}
h1{margin:0 0 4px;font-size:26px;letter-spacing:1px}
p.sub{margin:0 0 24px;color:#8b949e;font-size:14px}
.row{display:flex;gap:8px}
input[type=text],input[type=url]{flex:1;background:#0d1117;border:1px solid #30363d;border-radius:8px;padding:10px 12px;color:#e6edf3;font-size:14px}
input:focus{outline:none;border-color:#58a6ff}
button,.btn{background:#238636;border:none;border-radius:8px;color:#fff;padding:10px 16px;font-size:14px;cursor:pointer;text-decoration:none;display:inline-block}
button:hover{background:#2ea043}
.msg{margin-top:16px;font-size:14px;color:#8b949e;word-break:break-all}
.msg a{color:#58a6ff}
table{width:100%;border-collapse:collapse;margin-top:16px;font-size:13px}
th,td{text-align:left;padding:8px;border-bottom:1px solid #30363d;word-break:break-all}
th{color:#8b949e;font-weight:600}
.small{font-size:12px;color:#8b949e}
.adminwrap{align-items:flex-start;padding:40px 0}
.topbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}
.danger{background:#b62324;padding:4px 10px;font-size:12px}
`;

function page(title, body) {
  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} - linklet</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

const homePage = (authed) => page('linklet', `
<div class="card">
  <h1>linklet</h1>
  <p class="sub">极简短链服务</p>
  <form id="f" class="row">
    <input type="url" id="url" placeholder="粘贴长 URL（http/https）" required>
    <button type="submit">缩短</button>
  </form>
  <div class="row" style="margin-top:8px">
    <input type="text" id="slug" placeholder="自定义 slug（可选，4-16 位）">
  </div>
  <div class="msg" id="msg"></div>
  ${authed ? `<p class="small" style="margin-top:24px"><a class="btn" href="/admin">管理入口</a></p>` : ''}
</div>
<script>
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('msg');
  msg.textContent = '提交中…';
  const body = { url: document.getElementById('url').value };
  const s = document.getElementById('slug').value.trim();
  if (s) body.slug = s;
  try {
    const r = await fetch('/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': ${JSON.stringify(ADMIN_TOKEN)} }, body: JSON.stringify(body) });
    const j = await r.json();
    if (r.ok && j.short_url) msg.innerHTML = '短链：<a href="' + j.short_url + '">' + j.short_url + '</a>';
    else msg.textContent = j.error || ('失败 ' + r.status);
  } catch (err) { msg.textContent = '请求失败：' + err.message; }
});
</script>`);

const adminLoginPage = (error = '') => page('登录', `
<div class="card">
  <h1>linklet 管理</h1>
  <p class="sub">请输入管理密码（ADMIN_TOKEN）</p>
  <form method="POST" action="/admin/login" id="lf">
    <input type="password" name="token" placeholder="ADMIN_TOKEN" required autofocus>
    <button type="submit">登录</button>
    ${error ? `<p class="msg" style="color:#f85149">${error}</p>` : ''}
  </form>
</div>
<script>
document.getElementById('lf').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.querySelector('input[name=token]');
  const fd = new FormData(e.target);
  fetch('/admin/login', { method: 'POST', headers: { 'X-Admin-Token': fd.get('token') }, body: fd }).then(r => {
    if (r.ok || r.status === 302) location.href = '/admin';
    else location.href = '/admin?error=1';
  });
});
</script>`);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const adminPage = (links) => page('管理', `
<div class="card adminwrap">
  <div class="topbar">
    <h1>短链管理</h1>
    <form method="POST" action="/admin/logout" id="lof"></form>
    <a class="btn danger" href="#" onclick="event.preventDefault();logout()">退出登录</a>
  </div>
  <form id="nf" class="row">
    <input type="url" id="nurl" placeholder="长 URL（http/https）" required>
    <input type="text" id="nslug" placeholder="slug（可选）" style="max-width:160px">
    <button type="submit">新建</button>
  </form>
  <div class="msg" id="nmsg"></div>
  <table>
    <tr><th>短链</th><th>目标 URL</th><th>点击数</th><th>最近点击</th><th>最近 UA</th><th></th></tr>
    ${links.length === 0 ? '<tr><td colspan="6" class="small">暂无短链</td></tr>' : links.map(l => `
    <tr data-slug="${esc(l.slug)}">
      <td><a href="${esc(shortUrl(l.slug))}" target="_blank">${esc(shortUrl(l.slug))}</a></td>
      <td>${esc(l.url)}</td>
      <td class="clicks">${l.clicks}</td>
      <td class="small">${esc(l.last_click_at || '-')}</td>
      <td class="small">${esc((l.last_user_agent || '-').slice(0, 40))}</td>
      <td><button class="danger" onclick="del('${esc(l.slug)}')">删除</button></td>
    </tr>`).join('')}
  </table>
</div>
<script>
const TOKEN = ${JSON.stringify(ADMIN_TOKEN)};
async function del(slug) {
  if (!confirm('删除 ' + slug + '？')) return;
  const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': TOKEN }, body: JSON.stringify({ slug }) });
  if (r.ok) { const row = document.querySelector('tr[data-slug="' + CSS.escape(slug) + '"]'); if (row) row.remove(); }
}
document.getElementById('nf').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('nmsg');
  const body = { url: document.getElementById('nurl').value };
  const s = document.getElementById('nslug').value.trim();
  if (s) body.slug = s;
  const r = await fetch('/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': TOKEN }, body: JSON.stringify(body) });
  const j = await r.json();
  if (r.ok) location.reload(); else msg.textContent = j.error || '失败';
});
function logout() {
  fetch('/admin/logout', { method: 'POST', headers: { 'X-Admin-Token': TOKEN } }).then(() => location.href = '/admin');
}
</script>`);

// ---- 路由 ----
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    // 首页
    if (p === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      return send(res, 200, homePage(isAuthed(req)));
    }

    // 跳转
    const m = p.match(/^\/s\/([A-Za-z0-9_-]+)$/);
    if (m) {
      const link = getLink(m[1]);
      if (!link) {
        return send(res, 404, page('404', `<div class="card"><h1>404</h1><p class="sub">短链不存在</p><p><a href="/">返回首页</a></p></div>`));
      }
      recordClick(m[1], req.headers['user-agent'] || '');
      return redirect(res, link.url);
    }

    // 创建 API（需 token）
    if (p === '/api/create' && req.method === 'POST') {
      if (req.headers['x-admin-token'] !== ADMIN_TOKEN) return sendJSON(res, 401, { error: '未授权' });
      const body = await readJSON(req);
      if (!body || typeof body.url !== 'string') return sendJSON(res, 400, { error: '缺少 url' });
      if (!validHttpUrl(body.url)) return sendJSON(res, 400, { error: 'URL 必须是 http/https' });
      const r = createLink(body.url, body.slug);
      if (r.error) return sendJSON(res, 400, { error: r.error });
      return sendJSON(res, 200, { slug: r.slug, short_url: shortUrl(r.slug) });
    }

    // 管理
    if (p === '/admin' || p === '/admin/') {
      if (req.method !== 'GET') return send(res, 405, 'Method Not Allowed');
      if (!isAuthed(req)) return redirect(res, '/admin/login');
      return send(res, 200, adminPage(listLinks()));
    }
    if (p === '/admin/login') {
      if (req.method === 'GET') {
        if (isAuthed(req)) return redirect(res, '/admin');
        return send(res, 200, adminLoginPage(u.searchParams.get('error') ? '密码错误' : ''));
      }
      if (req.method === 'POST') {
        // 表单提交：用 X-Admin-Token 头校验（CSRF 简化策略）
        if (req.headers['x-admin-token'] !== ADMIN_TOKEN) return redirect(res, '/admin?error=1');
        const sid = newSession();
        return send(res, 302, '', {
          Location: '/admin',
          'Set-Cookie': `linklet_session=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
        });
      }
      return send(res, 405, 'Method Not Allowed');
    }
    if (p === '/admin/logout' && req.method === 'POST') {
      const sid = parseCookies(req).linklet_session;
      if (sid) sessions.delete(sid);
      return send(res, 302, '', { Location: '/admin/login', 'Set-Cookie': 'linklet_session=; Path=/; Max-Age=0' });
    }
    // 管理删除 API（token 或已登录会话均可）
    if (p === '/api/delete' && req.method === 'POST') {
      const ok = req.headers['x-admin-token'] === ADMIN_TOKEN || isAuthed(req);
      if (!ok) return sendJSON(res, 401, { error: '未授权' });
      const body = await readJSON(req);
      if (!body || typeof body.slug !== 'string') return sendJSON(res, 400, { error: '缺少 slug' });
      return sendJSON(res, deleteLink(body.slug) ? 200 : 404, { ok: true });
    }

    return send(res, 404, page('404', `<div class="card"><h1>404</h1><p class="sub">页面不存在</p><p><a href="/">返回首页</a></p></div>`));
  } catch (err) {
    console.error(err);
    return sendJSON(res, 500, { error: '内部错误' });
  }
});

server.listen(PORT, () => {
  console.log(`linklet 已启动: ${BASE_URL} (port ${PORT}, data: ${DATA_DIR})`);
});
