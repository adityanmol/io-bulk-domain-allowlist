/* IO Allowlist Check for IO's email editors:
   - Architect HTML editor      /architect/.../editor          (CodeMirror)
   - Email template HTML editor /email/templates/<id>          (CodeMirror)
   - Drag-and-drop (Stripo)     /email/<id>/design/editor      (StripoEditorApi)
   Reads the template, extracts every domain it uses
   and compares it with the panel's allowlist (/api/architect/v3/allowlist/domain).
   Shows a pill next to the editor's bottom bar and a panel listing what is missing. */
(function () {
  'use strict';
  if (window.__ioAllowlistCheck) return;
  window.__ioAllowlistCheck = true;

  const isEditor = () => /\/architect\/.*\/editor|\/email\/templates\/\d+|\/email\/\d+\/design\/editor/.test(location.pathname);
  const isStripo = () => !!window.StripoEditorApi && !document.querySelector('.cm-content');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TLD = '(?:com|org|net|io|email|co|us|ca|info|biz|uk|de|fr|au|in|me|app|shop|store|xyz)';
  let allow = null, allowAt = 0, lastLen = -1, lastHash = 0, results = null, open = false;

  /* CodeMirror HTML editors first; otherwise the Stripo drag-and-drop editor's
     compiled HTML + CSS via StripoEditorApi.actionsApi.getTemplateData. */
  function getDoc() {
    const c = document.querySelector('.cm-content');
    if (c) {
      const t = c.cmTile || c.cmView;
      try { if (t && t.view) return Promise.resolve(t.view.state.doc.toString()); } catch (e) {}
      return Promise.resolve([...document.querySelectorAll('.cm-line')].map(e => e.innerText).join('\n'));
    }
    const api = window.StripoEditorApi && window.StripoEditorApi.actionsApi;
    if (api && api.getTemplateData) {
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), 4000);
        try {
          api.getTemplateData(d => { clearTimeout(timer); resolve(d ? (d.html || '') + '\n' + (d.css || '') : null); });
        } catch (e) { clearTimeout(timer); resolve(null); }
      });
    }
    return Promise.resolve(null);
  }
  function hash(s) { let h = 0; for (let i = 0; i < s.length; i += 7) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

  async function loadAllow(force) {
    if (allow && !force && Date.now() - allowAt < 60000) return allow;
    const r = await fetch('/api/architect/v3/allowlist/domain', { credentials: 'include', headers: { Accept: 'application/json' } });
    const list = await r.json();
    allow = new Set(list.map(s => String(s).toLowerCase().trim().replace(/^www\./, '')));
    allowAt = Date.now();
    return allow;
  }

  function scan(doc) {
    const lineAt = (() => { const starts = [0]; for (let i = 0; i < doc.length; i++) if (doc[i] === '\n') starts.push(i + 1);
      return i => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= i) lo = m; else hi = m - 1; } return lo + 1; }; })();
    const found = new Map();
    const add = (d, i, kind) => {
      d = d.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(d)) return;
      if (/\.(png|jpe?g|gif|svg|css|js|html?|webp)$/.test(d)) return;
      let e = found.get(d); if (!e) found.set(d, e = { d, kinds: new Set(), lines: new Set() });
      e.kinds.add(kind); e.lines.add(lineAt(i));
    };
    let m;
    const urlRe = /(?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})/gi;
    while ((m = urlRe.exec(doc))) {
      const before = doc.slice(Math.max(0, m.index - 40), m.index);
      add(m[1], m.index, /href\s*=\s*["']?$/i.test(before) ? 'Link' : /(src|background)\s*=\s*["']?$|url\(\s*["']?$/i.test(before) ? 'Image' : 'URL');
    }
    const mailRe = new RegExp('@((?:[a-z0-9-]+\\.)+' + TLD + ')\\b', 'gi');
    while ((m = mailRe.exec(doc))) add(m[1], m.index, 'Email address');
    const textRe = new RegExp('(?<![\\w@/.-])(www\\.(?:[a-z0-9-]+\\.)+' + TLD + ')\\b', 'gi');
    while ((m = textRe.exec(doc))) add(m[1], m.index, 'Text mention');
    return [...found.values()];
  }

  function classify(rows, al) {
    const parent = d => [...al].filter(a => d.endsWith('.' + a)).sort((a, b) => b.length - a.length)[0];
    return rows.map(r => {
      const p = al.has(r.d) ? null : parent(r.d);
      return Object.assign(r, { status: al.has(r.d) ? 'in' : 'missing', parent: p });
    }).sort((a, b) => (a.status === b.status ? a.d.localeCompare(b.d) : a.status === 'missing' ? -1 : 1));
  }

  /* ---------- UI ---------- */
  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;font-family:var(--io-font)}
  .pill{position:fixed;right:24px;bottom:76px;z-index:2147483646;display:flex;align-items:center;gap:8px;min-height:36px;padding:0 14px;border-radius:18px;border:1px solid #e3e6eb;background:#fff;color:#2c3546;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 4px 16px rgba(29,36,51,.12)}
  .pill:hover{background:#f4f6f9}
  .dot{width:9px;height:9px;border-radius:50%;background:#9aa3b0}
  .ok .dot{background:#12805c}.bad .dot{background:#d1293d}
  .wide .pill{right:auto;left:50%;transform:translateX(-50%);bottom:20px}
  .wide .pnl{right:auto;left:50%;transform:translateX(-50%);bottom:64px}
  .pnl{position:fixed;right:24px;bottom:120px;z-index:2147483646;width:min(460px,calc(100vw - 48px));max-height:min(560px,calc(100vh - 160px));display:flex;flex-direction:column;background:#fff;color:#2c3546;border:1px solid #e3e6eb;border-radius:4px;box-shadow:0 12px 40px rgba(29,36,51,.22);font-size:13px;line-height:1.45}
  .hd{display:flex;justify-content:space-between;align-items:center;padding:12px 16px;border-bottom:1px solid #e3e6eb}
  .hd b{font-size:15px}
  .x{background:none;border:0;font-size:20px;color:#5f6b7a;cursor:pointer;width:32px;height:32px;border-radius:4px}
  .x:hover{background:#f1f3f6}
  .bd{overflow:auto;padding:10px 16px}
  .sum{color:#5f6b7a;margin:0 0 10px}
  h4{margin:12px 0 6px;font-size:12px;font-weight:600;color:#5f6b7a}
  .row{display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-top:1px solid #f0f2f5}
  .row:first-of-type{border-top:0}
  .d{font-family:ui-monospace,Menlo,monospace;font-size:12px;overflow-wrap:anywhere}
  .meta{color:#5f6b7a;font-size:12px;text-align:right;white-space:nowrap}
  .tag{display:inline-block;padding:0 6px;border-radius:3px;font-size:11px;margin-left:4px}
  .t-miss{background:#fff1f2;color:#b42335}.t-par{background:#fff8eb;color:#9a5b00}.t-in{background:#eaf7f1;color:#12805c}
  .ft{display:flex;gap:8px;justify-content:flex-end;padding:10px 16px;border-top:1px solid #e3e6eb}
  button.b{min-height:34px;padding:0 12px;border-radius:4px;border:1px solid #c9ced6;background:#fff;color:#2c3546;font-size:13px;font-weight:500;cursor:pointer}
  button.b:hover{background:#f4f6f9}
  button.p{background:#0a2ecc;border-color:#0a2ecc;color:#fff}button.p:hover{background:#0825a8}
  details summary{cursor:pointer;color:#5f6b7a;font-size:12px;margin-top:10px}
  `;
  let host, root;
  function ensure() {
    if (root && host.isConnected) return root;
    host = document.createElement('div'); host.id = 'io-allowlist-check';
    const ioEl = document.querySelector('[class*="in-single-button"], button');
    host.style.setProperty('--io-font', (ioEl && getComputedStyle(ioEl).fontFamily) || getComputedStyle(document.body).fontFamily);
    document.body.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div id="wrap"><div id="pill"></div><div id="pnl"></div></div>`;
    return root;
  }
  function teardown() { if (host) { host.remove(); host = root = null; } results = null; lastLen = -1; }

  function renderPill() {
    const r0 = ensure(); r0.getElementById('wrap').className = isStripo() ? 'wide' : '';
    const r = r0, miss = results ? results.filter(x => x.status === 'missing') : null;
    const cls = !results ? '' : miss.length ? 'bad' : 'ok';
    const txt = !results ? 'Checking allowlist...' : miss.length ? `${miss.length} domain${miss.length > 1 ? 's' : ''} not in allowlist` : 'All domains allowlisted';
    r.getElementById('pill').innerHTML = `<button class="pill ${cls}" id="pb" title="IO Allowlist check"><span class="dot"></span>${txt}</button>`;
    r.getElementById('pb').onclick = () => { open = !open; renderPanel(); };
  }

  const rowHtml = x => `<div class="row"><div class="d">${esc(x.d)}${x.status === 'missing' ? (x.parent ? `<span class="tag t-par">parent ${esc(x.parent)} listed</span>` : '<span class="tag t-miss">not listed</span>') : '<span class="tag t-in">listed</span>'}</div>
    <div class="meta">${esc([...x.kinds].join(', '))}${isStripo() ? `<br>${x.lines.size} use${x.lines.size > 1 ? 's' : ''}` : `<br>line ${[...x.lines].slice(0, 4).join(', ')}${x.lines.size > 4 ? '...' : ''}`}</div></div>`;

  function renderPanel() {
    const r = ensure(), p = r.getElementById('pnl');
    if (!open || !results) { p.innerHTML = ''; return; }
    const miss = results.filter(x => x.status === 'missing'), ok = results.filter(x => x.status === 'in');
    p.innerHTML = `<div class="pnl" role="dialog" aria-label="Allowlist check">
      <div class="hd"><b>Allowlist check</b><button class="x" id="cx" aria-label="Close">&times;</button></div>
      <div class="bd">
        <p class="sum">${results.length} domains found in this template, ${miss.length} not in the panel's allowlist (${allow.size} allowlisted).</p>
        ${miss.length ? `<h4>Not in allowlist</h4>${miss.map(rowHtml).join('')}` : '<p class="sum">Every domain used here is allowlisted.</p>'}
        <details><summary>Allowlisted (${ok.length})</summary>${ok.map(rowHtml).join('')}</details>
      </div>
      <div class="ft"><button class="b" id="rf">Re-check</button>${miss.length ? `<button class="b" id="cp">Copy missing</button><button class="b p" id="ad">Add missing to allowlist</button>` : ''}</div>
    </div>`;
    r.getElementById('cx').onclick = () => { open = false; renderPanel(); };
    r.getElementById('rf').onclick = () => check(true);
    const cp = r.getElementById('cp');
    if (cp) cp.onclick = () => navigator.clipboard.writeText(miss.map(x => x.d).join('\n')).then(() => { cp.textContent = 'Copied'; }).catch(() => { cp.textContent = 'Copy blocked'; });
    const ad = r.getElementById('ad');
    if (ad) ad.onclick = () => {
      try { localStorage.setItem('ioBulkAddPrefill', JSON.stringify({ at: Date.now(), domains: miss.map(x => x.d) })); } catch (e) {}
      window.open(location.origin + '/settings?bulkAdd=1#security', '_blank');
    };
  }

  let busy = false;
  async function check(force) {
    if (!isEditor()) { teardown(); return; }
    if (busy) return;
    busy = true;
    try { await runCheck(force); } finally { busy = false; }
  }
  async function runCheck(force) {
    const doc = await getDoc();
    if (doc == null) return;
    const h = hash(doc);
    if (!force && doc.length === lastLen && h === lastHash) return;
    lastLen = doc.length; lastHash = h;
    try {
      const al = await loadAllow(force);
      results = classify(scan(doc), al);
      const miss = results.filter(x => x.status === 'missing').map(x => x.d);
      console.info('[IO Allowlist Check]', results.length, 'domains,', miss.length, 'missing:', miss);
    } catch (e) {
      console.warn('[IO Allowlist Check] failed:', e.message);
    }
    renderPill(); renderPanel();
  }

  /* CodeMirror is cheap to read every 2s; Stripo compiles the email, so every 5s. */
  (function loop() { check(false).finally(() => setTimeout(loop, isStripo() ? 5000 : 2000)); })();
})();
