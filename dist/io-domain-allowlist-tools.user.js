// ==UserScript==
// @name         IO Domain Allowlist Tools
// @namespace    bluecore.cam
// @author       Aditya Anmol
// @version      1.5.0
// @description  Bulk Add domains to the InsiderOne Domain Allowlist, and flag template domains that are not allowlisted in IO email editors (Architect, email templates, drag-and-drop).
// @match        https://*.inone.useinsider.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==
/* IO Bulk Domain Allowlist: injects a "Bulk Add" CTA next to "+ Add Domains"
   on Settings > Security, and opens IO's own Add Domains modal pre-filled
   through its `values` URL parameter (base64 of a comma-separated list). */
(function () {
  'use strict';
  if (window.__ioBulkAdd) return;
  window.__ioBulkAdd = true;

  const QKEY = 'ioBulkAddQueue';
  const DOMAIN = /^(?=.{1,253}$)(?:(?!-)[a-z0-9-]{1,63}(?<!-)\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
  const store = {
    get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { sessionStorage.removeItem(k); } catch (e) {} },
    lget(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    lset(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const b64 = s => btoa(unescape(encodeURIComponent(s)));

  function normalize(t) {
    let s = t.trim().toLowerCase().replace(/^["'<(\[]+|["'>)\],.]+$/g, '');
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[\/?#]/)[0];
    /* www. is never stored: www.united.com is matched and added as united.com */
    return s.replace(/^[^@]*@/, '').replace(/:\d+$/, '').replace(/\.$/, '').replace(/^www\./, '');
  }

  /* Tolerates Markdown links [a.com](https://a.com), HTML/Slack <links|text>,
     quotes, brackets, bullets and numbering copied from docs, sheets or Slack. */
  function tokenize(raw) {
    return raw
      .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (m, t, u) => ' ' + (/\.[a-z]{2,}/i.test(t) ? t : u) + ' ')
      .replace(/[\[\](){}<>"'`]/g, ' ')
      .split(/[\s,;|]+/)
      .map(t => t.replace(/^(?:[-*\u2022\u00b7]+|\d+[.)])/, ''))
      .filter(t => /[a-z]/i.test(t));
  }

  function parse(raw, mode) {
    const seen = new Set(), bad = [], clean = []; let dup = 0;
    for (const t of tokenize(raw)) {
      const d = normalize(t);
      if (!DOMAIN.test(d)) { bad.push(t); continue; }
      let list = [d];
      for (const x of list) { if (seen.has(x)) { dup++; continue; } seen.add(x); clean.push(x); }
    }
    return { clean, bad, dup };
  }

  function lev(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  /* Flags a rare parent domain that is 1 to 2 letters away from a common one
     (e.g. blomingtribute.com vs bloomingtribute.com). Still included, just flagged. */
  function typos(clean) {
    const base = d => d.split('.').slice(-2).join('.'), n = {};
    clean.forEach(d => { const b = base(d); n[b] = (n[b] || 0) + 1; });
    const common = Object.keys(n).filter(b => n[b] >= 3);
    const out = [];
    clean.forEach(d => {
      const b = base(d); if (n[b] > 1) return;
      const m = common.find(c => c !== b && lev(b, c) <= 2);
      if (m) out.push({ d, m });
    });
    return out;
  }

  function linkFor(list) {
    return location.origin + '/settings?openAddModal=true&type=domain&values=' +
      encodeURIComponent(b64(list.join(','))) + '#security';
  }

  /* Fallback only, used when the user picks "Load with page reload".
     Hard navigation. IO is a single-page app: its router can swallow a
     same-origin URL change without reloading, so the Add Domains modal never
     reads `values`. If the document has not unloaded shortly after we ask,
     write the URL into history and force a real reload. */
  function go(url) {
    let left = false;
    window.addEventListener('pagehide', () => { left = true; }, { once: true });
    console.info('[IO Bulk Add] loading batch into Add Domains modal');
    try { location.assign(url); } catch (e) { left = false; }
    setTimeout(() => {
      if (left) return;
      console.info('[IO Bulk Add] router kept the page, forcing reload');
      try { history.replaceState(history.state, '', url); } catch (e) {}
      location.reload();
    }, 900);
  }

  /* ---------- Direct chip entry (primary path, no reload) ----------
     Opens IO's own "+ Add Domains" drawer and types each domain into its chip
     input the way a person would: set the value, then press the separator key
     the drawer documents (Comma, Enter, Tab or Space). The first key that
     makes the chip counter go up is reused for the rest. */
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const tick = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

  function chipInput() {
    const list = [...document.querySelectorAll('input.new-tag, input[placeholder*="Domain URL" i]')];
    return list.find(el => el.offsetParent !== null) || null;
  }
  function drawerOf(input) {
    let el = input;
    while (el && el !== document.body) {
      if (/\d+\s*\/\s*1000/.test(el.innerText || '')) return el;
      el = el.parentElement;
    }
    return input.parentElement;
  }
  function chipCount(input) {
    const m = (drawerOf(input).innerText || '').match(/(\d+)\s*\/\s*1000/);
    return m ? +m[1] : -1;
  }
  function key(el, k) {
    const codes = { Enter: 13, Tab: 9, ',': 188, ' ': 32 };
    const code = { Enter: 'Enter', Tab: 'Tab', ',': 'Comma', ' ': 'Space' }[k];
    for (const type of ['keydown', 'keypress', 'keyup']) {
      const ev = new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true, composed: true });
      Object.defineProperty(ev, 'keyCode', { get: () => codes[k] });
      Object.defineProperty(ev, 'which', { get: () => codes[k] });
      el.dispatchEvent(ev);
    }
  }
  function setVal(el, v) {
    valueSetter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }
  async function waitFor(fn, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(100); }
    return null;
  }

  async function addChips(domains, onProgress) {
    let input = chipInput();
    if (!input) {
      const add = findAddDomains();
      if (!add) throw new Error('Could not find the "+ Add Domains" button');
      add.click();
      input = await waitFor(chipInput, 6000);
      if (!input) throw new Error('The Add Domains drawer did not open');
    }
    input.focus();
    const keys = ['Enter', ',', 'Tab', ' '];
    let useKey = null, added = 0, skipped = [];
    for (const d of domains) {
      input = chipInput() || input;
      const before = chipCount(input);
      let ok = false;
      for (const k of (useKey ? [useKey] : keys)) {
        setVal(input, d);
        await tick();
        key(input, k);
        if (k === 'Tab' || k === ' ') input.dispatchEvent(new Event('blur'));
        await tick();
        input = chipInput() || input;
        const after = chipCount(input);
        if (after > before || (before < 0 && input.value === '')) { ok = true; useKey = k; break; }
        if (useKey) break;
      }
      if (!ok) {
        if (!useKey) throw new Error('IO did not accept typed domains');
        skipped.push(d);
        setVal(input, '');
      } else added++;
      if (onProgress) onProgress(added, domains.length);
    }
    console.info('[IO Bulk Add] chips added:', added, 'key:', useKey, 'not accepted by IO:', skipped);
    return { added, skipped };
  }

  /* ---------- Domains already in the allowlist ----------
     IO rejects an Add if a domain is already in the allowlist. The Security
     page loads the allowlist from IO's own API, so find those requests in the
     page's resource log, ask the same endpoints for a large page, and collect
     every domain-shaped string in the JSON. Best effort: diagnostics go to the
     console so the endpoint can be pinned if this finds nothing. */
  async function existingDomains() {
    const found = new Set();
    /* Known endpoint (confirmed on the panel): flat JSON array of allowlisted domains. */
    try {
      const r = await fetch('/api/architect/v3/allowlist/domain', { credentials: 'include', headers: { Accept: 'application/json' } });
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list)) {
          list.forEach(v => { const d = normalize(String(v)); if (DOMAIN.test(d)) found.add(d); });
          console.info('[IO Bulk Add] allowlist from architect API:', found.size, 'domains');
          if (found.size) return found;
        }
      }
    } catch (e) { console.info('[IO Bulk Add] architect allowlist API unavailable, falling back'); }
    const urls = [...new Set(performance.getEntriesByType('resource').map(e => e.name))]
      .filter(u => u.startsWith(location.origin) && /allow|white-?list|domain|security/i.test(u) &&
                   !/\.(js|css|png|jpe?g|svg|gif|woff2?|ttf|map)(\?|$)/i.test(u));
    const big = ['limit', 'perPage', 'per_page', 'pageSize', 'page_size', 'size', 'take', 'length', 'count'];
    const first = { page: '1', offset: '0', start: '0', skip: '0' };
    const walk = v => {
      if (typeof v === 'string') { if (v.includes('@')) return; const d = normalize(v); if (DOMAIN.test(d)) found.add(d); }
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    for (const raw of urls) {
      const variants = [raw];
      try {
        const u = new URL(raw); let changed = false;
        for (const k of big) if (u.searchParams.has(k)) { u.searchParams.set(k, '1000'); changed = true; }
        for (const k in first) if (u.searchParams.has(k)) { u.searchParams.set(k, first[k]); changed = true; }
        if (changed) variants.unshift(u.href);
      } catch (e) {}
      for (const v of variants) {
        try {
          const r = await fetch(v, { credentials: 'include', headers: { Accept: 'application/json' } });
          if (!r.ok) continue;
          const before = found.size;
          walk(await r.json());
          console.info('[IO Bulk Add] allowlist source', v, '->', found.size - before, 'domains');
          break;
        } catch (e) { /* not JSON or not GET */ }
      }
    }
    /* Also whatever the table currently shows. */
    document.querySelectorAll('[role="row"], tr, [class*="row"]').forEach(row => {
      (row.innerText || '').split(/\s+/).forEach(t => { if (t.includes('@')) return; const d = normalize(t); if (DOMAIN.test(d)) found.add(d); });
    });
    found.delete(location.host);
    if (!urls.length) console.info('[IO Bulk Add] no allowlist request seen yet; open the Verified and Unverified tabs once, then retry');
    return found;
  }

  /* ---------- Shadow-DOM UI ---------- */
  /* Light theme matched to the IO panel: white surfaces, grey hairlines,
     IO primary blue for actions, the page's own font (read at runtime). */
  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;min-width:0;font-family:var(--io-font)}
  .ov{position:fixed;inset:0;background:rgba(29,36,51,.45);display:flex;align-items:center;justify-content:center;z-index:2147483646;padding:16px}
  .dlg{width:min(900px,100%);max-height:calc(100vh - 32px);display:flex;flex-direction:column;background:#fff;color:#2c3546;border-radius:4px;box-shadow:0 12px 40px rgba(29,36,51,.25);font-size:14px;line-height:1.5}
  .hd{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:18px 24px;border-bottom:1px solid #e3e6eb}
  h2{margin:0;font-weight:600;font-size:20px;line-height:1.3;color:#2c3546}
  .sub{color:#5f6b7a;margin:0 0 16px;font-size:14px}
  .x{background:none;border:0;color:#5f6b7a;font-size:24px;line-height:1;cursor:pointer;width:36px;height:36px;border-radius:4px}
  .x:hover{background:#f1f3f6;color:#2c3546}
  .bd-wrap{padding:20px 24px;overflow:auto}
  .grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:20px}
  @media(max-width:760px){.grid{grid-template-columns:minmax(0,1fr)}}
  label{display:block;font-weight:600;margin:0 0 6px;font-size:13px;color:#2c3546}
  .hint{color:#5f6b7a;font-size:12px;margin:6px 0 0}
  textarea,select{width:100%;color:#2c3546;background:#fff;border:1px solid #c9ced6;border-radius:4px;padding:9px 12px;font-size:14px;font-family:var(--io-font)}
  select{height:40px;padding:0 10px}
  textarea{min-height:240px;resize:vertical;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px}
  textarea:hover,select:hover{border-color:#9aa3b0}
  textarea:focus,select:focus{outline:none;border-color:#0a2ecc;box-shadow:0 0 0 3px rgba(10,46,204,.15)}
  button:focus-visible{outline:2px solid #0a2ecc;outline-offset:2px}
  .row{display:flex;gap:12px;flex-wrap:wrap;margin-top:14px}.row>div{flex:1 1 140px}
  button.b{min-height:40px;padding:0 16px;border-radius:4px;border:1px solid #c9ced6;background:#fff;color:#2c3546;font-weight:500;font-size:14px;cursor:pointer;white-space:nowrap;font-family:var(--io-font)}
  button.b:hover{background:#f4f6f9}
  button.s{background:#dae1fb;border-color:#dae1fb;color:#0a2ecc}
  button.s:hover{background:#c9d3f8}
  button.p{background:#0a2ecc;border-color:#0a2ecc;color:#fff}
  button.p:hover{background:#0825a8}
  button.b:disabled{background:#eef0f3;border-color:#eef0f3;color:#9aa3b0;cursor:not-allowed}
  .stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border:1px solid #e3e6eb;border-radius:4px;margin-bottom:12px}
  .st{padding:10px 12px;border-left:1px solid #e3e6eb}.st:first-child{border-left:0}
  .st b{display:block;font-size:22px;font-weight:600;line-height:1.2;color:#2c3546}.st span{font-size:12px;color:#5f6b7a}
  .ok b{color:#12805c}.dp b{color:#b45309}.bd b{color:#d1293d}
  .panel{border:1px solid #e3e6eb;border-radius:4px;padding:0 12px}
  .bt{display:flex;gap:8px;align-items:center;justify-content:space-between;border-top:1px solid #e3e6eb;padding:10px 0}
  .bt:first-child{border-top:0}
  .bt strong{font-weight:600}
  .bt small{display:block;color:#5f6b7a;font-size:12px;overflow-wrap:anywhere}
  .empty{color:#5f6b7a;text-align:center;padding:28px 0;margin:0}
  details{margin-top:12px;border-radius:4px;padding:8px 12px}
  details.warn{background:#fff8eb;border:1px solid #fde2b5}
  details.err{background:#fff1f2;border:1px solid #fbd0d5}
  summary{cursor:pointer;font-weight:600;font-size:13px}
  details ul{margin:6px 0 0;padding-left:18px;max-height:120px;overflow:auto;font-size:12px;color:#3c4656}
  details code{font-family:ui-monospace,Menlo,monospace}
  .ft{display:flex;justify-content:flex-end;gap:10px;padding:14px 24px;border-top:1px solid #e3e6eb}
  .bar{position:fixed;left:88px;bottom:24px;width:min(560px,calc(100vw - 112px));z-index:2147483647;background:#fff;color:#2c3546;border:1px solid #e3e6eb;border-left:4px solid #0a2ecc;border-radius:4px;box-shadow:0 8px 28px rgba(29,36,51,.18);padding:12px 14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:14px}
  .bar strong{color:#0a2ecc}
  `;

  let host, root;
  function ensureRoot() {
    if (root) return root;
    host = document.createElement('div');
    host.id = 'io-bulk-add-root';
    document.body.appendChild(host);
    root = host.attachShadow({ mode: 'open' });
    /* Use IO's own design-system font: read it from IO's buttons/inputs, not body. */
    const ioEl = findAddDomains() || document.querySelector('[class*="in-single-button"], [class*="in-text-input"], input, button');
    const font = (ioEl && getComputedStyle(ioEl).fontFamily) || getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
    host.style.setProperty('--io-font', font);
    root.innerHTML = `<style>${CSS}</style><div id="slot"></div><div id="bar"></div>`;
    return root;
  }

  function openModal(prefill) {
    const r = ensureRoot();
    const slot = r.getElementById('slot');
    slot.innerHTML = `
    <div class="ov" id="ov">
      <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="t">
        <div class="hd"><h2 id="t">Bulk Add Domains</h2><button class="x" id="x" aria-label="Close">&times;</button></div>
        <div class="bd-wrap">
          <p class="sub">Paste any list. It is cleaned, deduped, checked against the current allowlist, then typed into the Add Domains drawer as chips, without reloading the page. You review and click Add.</p>
          <div class="grid">
            <div>
              <label for="raw">Domain URLs</label>
              <textarea id="raw" spellcheck="false" placeholder="example.com, shop.example.com&#10;https://www.another-site.com/path"></textarea>
              <p class="hint">Separate by comma, new line, space, semicolon or pipe. Links, Markdown, bullets, protocols, paths and ports are handled. www. is dropped: www.united.com is added as united.com.</p>
              <div class="row">
                <div><label for="size">Domains per batch</label>
                  <select id="size"><option>100</option><option selected>200</option><option>500</option><option value="1000">1000 (modal max)</option></select></div>
              </div>
            </div>
            <div aria-live="polite">
              <div class="stats">
                <div class="st ok"><b id="sv">0</b><span>Ready</span></div>
                <div class="st dp"><b id="sd">0</b><span>Duplicates</span></div>
                <div class="st bd"><b id="sb">0</b><span>Invalid</span></div>
                <div class="st"><b id="sx">-</b><span>Already in IO</span></div>
              </div>
              <p class="hint" id="exStatus" style="margin:-4px 0 10px">Checking the current allowlist...</p>
              <div class="panel" id="list"><p class="empty">Paste domains to see batches.</p></div>
              <details class="warn" id="typoBox" hidden open><summary id="typoSum">Possible typos (still included)</summary><ul id="typoList"></ul></details>
              <details class="warn" id="exBox" hidden><summary id="exSum">Already in the allowlist (skipped)</summary><ul id="exList"></ul></details>
              <details class="err" id="badBox" hidden><summary>Invalid entries (skipped)</summary><ul id="badList"></ul></details>
            </div>
          </div>
        </div>
        <div class="ft"><button class="b" id="cancel">Cancel</button><button class="b p" id="go" disabled>Load into IO</button></div>
      </div>
    </div>`;
    const $ = id => r.getElementById(id);
    const sizeSel = $('size');
    sizeSel.value = store.lget('ioBulkAddSize') || '200';
    let batches = [], existing = null;
    existingDomains().then(set => {
      existing = set;
      $('exStatus').textContent = set.size
        ? `Found ${set.size} domains already in this panel's allowlist. They are skipped so IO does not reject the batch.`
        : 'Could not read the current allowlist. If IO rejects the batch, a domain is probably already added.';
      render();
    }).catch(() => { $('exStatus').textContent = 'Could not read the current allowlist.'; });

    function render() {
      const parsed = parse($('raw').value);
      const { bad, dup } = parsed;
      const already = existing ? parsed.clean.filter(d => existing.has(d)) : [];
      const clean = existing ? parsed.clean.filter(d => !existing.has(d)) : parsed.clean;
      $('sx').textContent = existing ? already.length : '-';
      $('exBox').hidden = !already.length;
      $('exSum').textContent = `Already in the allowlist (${already.length}, skipped)`;
      $('exList').innerHTML = already.map(d => `<li>${esc(d)}</li>`).join('');
      const size = +sizeSel.value; batches = [];
      for (let i = 0; i < clean.length; i += size) batches.push(clean.slice(i, i + size));
      $('sv').textContent = clean.length; $('sd').textContent = dup; $('sb').textContent = bad.length;
      $('badBox').hidden = !bad.length;
      $('badList').innerHTML = bad.slice(0, 500).map(b => `<li>${esc(b)}</li>`).join('');
      const ty = typos(clean);
      $('typoBox').hidden = !ty.length;
      $('typoSum').textContent = `Possible typo${ty.length > 1 ? 's' : ''} (${ty.length}, still included)`;
      $('typoList').innerHTML = ty.map(t => `<li><code>${esc(t.d)}</code>: did you mean <code>${esc(t.m)}</code>?</li>`).join('');
      $('list').innerHTML = batches.length ? batches.map((b, i) =>
        `<div class="bt"><div><strong>Batch ${i + 1}: ${b.length} domain${b.length > 1 ? 's' : ''}</strong><small>${esc(b[0])}${b.length > 1 ? ' to ' + esc(b[b.length - 1]) : ''}</small></div><button class="b s" data-i="${i}">Load</button></div>`
      ).join('') : '<p class="empty">Paste domains to see batches.</p>';
      $('go').disabled = !batches.length;
      $('go').textContent = batches.length > 1 ? `Load batch 1 of ${batches.length} into IO` : 'Load into IO';
    }
    function start(i) {
      console.info('[IO Bulk Add] Load clicked for batch', i + 1, 'of', batches.length);
      store.lset('ioBulkAddSize', sizeSel.value);
      close();
      runBatch({ host: location.host, batches, current: i });
    }
    $('raw').addEventListener('input', render);
    sizeSel.addEventListener('change', render);
    $('go').addEventListener('click', () => start(0));
    $('list').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) start(+b.dataset.i); });
    const close = () => { slot.innerHTML = ''; document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    $('x').addEventListener('click', close);
    $('cancel').addEventListener('click', close);
    $('ov').addEventListener('mousedown', e => { if (e.target.id === 'ov') close(); });
    document.addEventListener('keydown', onKey, true);
    if (prefill) { $('raw').value = prefill; render(); }
    setTimeout(() => $('raw').focus(), 0);
  }

  /* Runs one batch: types chips into IO's drawer; falls back to the URL route. */
  async function runBatch(q) {
    const batch = q.batches[q.current];
    store.set(QKEY, q);
    showBar(q, `Adding ${batch.length} domains to the Add Domains drawer...`, false);
    try {
      const res = await addChips(batch, (n, t) => setBarText(`Adding domains: <strong>${n} of ${t}</strong>...`));
      const extra = res.skipped.length ? ` IO did not accept ${res.skipped.length}: ${res.skipped.slice(0, 5).map(esc).join(', ')}${res.skipped.length > 5 ? '...' : ''}.` : '';
      showBar(q, `<strong>${res.added} domains</strong> added as chips (batch ${q.current + 1} of ${q.batches.length}). Review them and click <b>Add</b> in the drawer.${extra}`, true);
    } catch (e) {
      /* No automatic reload: offer it as an explicit fallback instead. */
      console.warn('[IO Bulk Add] direct entry failed:', e.message);
      showBar(q, `Could not type the domains into the drawer (${esc(e.message)}).`, false);
      const bar = root.getElementById('bar').firstElementChild;
      const btn = document.createElement('button');
      btn.className = 'b p'; btn.textContent = 'Load with page reload';
      btn.addEventListener('click', () => { q.viaUrl = true; store.set(QKEY, q); go(linkFor(batch)); });
      const x = document.createElement('button');
      x.className = 'b'; x.textContent = 'Close';
      x.addEventListener('click', () => { store.del(QKEY); root.getElementById('bar').innerHTML = ''; });
      bar.append(btn, x);
    }
  }

  function setBarText(html) {
    const t = root && root.getElementById('barText');
    if (t) t.innerHTML = html;
  }
  function showBar(q, html, actions) {
    const r = ensureRoot(), bar = r.getElementById('bar');
    const n = q.batches.length, i = q.current, last = i >= n - 1;
    bar.innerHTML = `<div class="bar" role="status"><span id="barText">${html}</span>
      ${actions && !last ? `<button class="b p" id="next">Add batch ${i + 2}</button>` : ''}
      ${actions ? `<button class="b" id="done">${last ? 'Done' : 'Stop'}</button>` : ''}</div>`;
    const nx = r.getElementById('next');
    if (nx) nx.addEventListener('click', () => runBatch(Object.assign({}, q, { current: i + 1, viaUrl: false })));
    const dn = r.getElementById('done');
    if (dn) dn.addEventListener('click', () => { store.del(QKEY); bar.innerHTML = ''; });
  }

  /* After a URL-route reload: confirm the chips actually arrived. */
  async function renderQueueBar() {
    const q = store.get(QKEY);
    if (!q || q.host !== location.host || !q.batches || !q.batches.length) return;
    if (!/openAddModal=true/.test(location.search)) { store.del(QKEY); return; }
    const batch = q.batches[q.current];
    const input = await waitFor(chipInput, 8000);
    const count = input ? chipCount(input) : -1;
    if (input && count >= batch.length) {
      showBar(q, `<strong>${count} domains</strong> loaded as chips (batch ${q.current + 1} of ${q.batches.length}). Review them and click <b>Add</b>.`, true);
    } else if (input) {
      showBar(q, `Only ${Math.max(count, 0)} of ${batch.length} arrived from the link. Typing them in now...`, false);
      try {
        const have = new Set((drawerOf(input).innerText || '').toLowerCase().split(/\s+/));
        const res = await addChips(batch.filter(d => !have.has(d)), (n, t) => setBarText(`Adding domains: <strong>${n} of ${t}</strong>...`));
        showBar(q, `<strong>${chipCount(chipInput() || input)} domains</strong> in the drawer. Review them and click <b>Add</b>.${res.skipped.length ? ` IO did not accept ${res.skipped.length}.` : ''}`, true);
      } catch (e) {
        showBar(q, `Could not load the domains into IO (${esc(e.message)}). Use "Copy" from Bulk Add and paste manually.`, true);
      }
    } else {
      showBar(q, `The Add Domains drawer did not open from the link. Close this and use <b>Bulk Add</b> again.`, true);
    }
  }

  /* ---------- CTA injection ---------- */
  function findAddDomains() {
    const els = document.querySelectorAll('button, a, [role="button"]');
    for (const el of els) {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^\+?\s*Add Domains?$/i.test(t) && el.offsetParent !== null) return el;
    }
    return null;
  }

  function inject() {
    if (!/\/settings/.test(location.pathname)) return;
    const add = findAddDomains();
    if (!add || document.querySelector('[data-io-bulk-add]')) return;

    /* IO wraps the button in tooltip + full-width wrappers (w-1, flex block).
       Climb to the outermost ancestor that holds only this button, so our CTA
       sits beside the whole group instead of inside a 100%-wide wrapper. */
    const ctl = 'button, input, select, textarea, a[href]';
    let anchor = add;
    while (anchor.parentElement && anchor.parentElement !== document.body &&
           anchor.parentElement.querySelectorAll(ctl).length === 1) {
      anchor = anchor.parentElement;
    }
    const row = anchor.parentElement;

    const btn = add.cloneNode(false);
    btn.removeAttribute('id');
    btn.removeAttribute('href');
    btn.setAttribute('type', 'button');
    btn.setAttribute('data-io-bulk-add', '1');
    btn.className = add.className;
    btn.style.width = 'auto';
    btn.style.whiteSpace = 'nowrap';
    btn.style.height = add.offsetHeight + 'px';
    btn.innerHTML = '<span style="display:inline-flex;align-items:center;gap:6px">' +
      '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">' +
      '<path d="M2 4h8M2 8h8M2 12h5M12.5 9.5v5M10 12h5"/></svg>Bulk Add</span>';
    btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openModal(); }, true);
    const wrap = document.createElement('div');
    wrap.setAttribute('data-io-bulk-add-wrap', '1');
    wrap.style.cssText = 'display:inline-flex;align-items:center;flex:none;margin-left:8px;vertical-align:middle;';
    wrap.appendChild(btn);
    anchor.insertAdjacentElement('afterend', wrap);

    /* Hand-off from the editor's Allowlist check: open Bulk Add pre-filled. */
    try {
      const pf = JSON.parse(localStorage.getItem('ioBulkAddPrefill') || 'null');
      if (pf && Date.now() - pf.at < 10 * 60 * 1000 && Array.isArray(pf.domains)) {
        localStorage.removeItem('ioBulkAddPrefill');
        setTimeout(() => openModal(pf.domains.join('\n')), 300);
      }
    } catch (e) {}

    /* If the row is not a flex row, keep the original group and ours on one line. */
    const disp = getComputedStyle(row).display;
    if (!/flex/.test(disp)) {
      anchor.style.display = 'inline-flex';
      anchor.style.verticalAlign = 'middle';
    } else if (getComputedStyle(row).flexWrap !== 'nowrap') {
      row.style.flexWrap = 'nowrap';
    }
  }

  let pending = false;
  const domObserver = new MutationObserver(() => {
    if (pending) return; pending = true;
    requestAnimationFrame(() => { pending = false; inject(); });
  });

  const boot = () => {
    domObserver.observe(document.body, { childList: true, subtree: true });
    inject(); renderQueueBar();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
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
