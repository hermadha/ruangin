'use strict';
(() => {
  const api = window.api;
  const I18N = window.RuanginI18n;
  let S = null;            // cuplikan status dari proses utama
  let catalog = [];
  let overlayCount = 0;
  let dragging = false;
  let focus = null;        // { mode: 'work' | 'break', endsAt, prevDnd }
  let lang = 'id';
  let t = I18N.make(lang); // fungsi terjemah untuk bahasa yang dipilih

  const appRoot = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');
  const toastRoot = document.getElementById('toast-root');

  function setLang(next) {
    if (!I18N.LANGS.includes(next)) next = 'id';
    if (next === lang) return;
    lang = next;
    t = I18N.make(lang);
    document.documentElement.lang = lang;
  }

  // ---------- Helper DOM ----------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in el) el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const PATHS = {
    back: '<path d="M15 5l-7 7 7 7"/>',
    forward: '<path d="M9 5l7 7-7 7"/>',
    reload: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
    bellOff: '<path d="M6 16V11a6 6 0 0 1 9-5.2M18 11v5l2 2H4"/><path d="M10 21h4"/><path d="M3 3l18 18"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    download: '<path d="M12 4v11M7 11l5 5 5-5"/><path d="M5 20h14"/>',
    volumeOff: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l4 6M21 9l-4 6"/>',
    gauge: '<path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-6"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-8 8"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'
  };
  function icon(name, extra) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'ic' + (extra ? ' ' + extra : ''));
    svg.innerHTML = PATHS[name] || '';
    return svg;
  }

  const initial = (name) => (String(name).trim()[0] || '?').toUpperCase();
  const hostOf = (u) => { try { return new URL(u).host; } catch { return u || ''; } };
  const fmtTime = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };
  const fmtDuration = (ms) => {
    const s = Math.round(ms / 1000);
    if (s < 1) return t('dur.lt1');
    const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60);
    const [H, M, Sec] = [t('dur.h'), t('dur.m'), t('dur.s')];
    if (hh) return `${hh}${H} ${mm}${M}`;
    if (mm) return `${mm}${M} ${s % 60}${Sec}`;
    return `${s}${Sec}`;
  };
  const fmtWhen = (ts) => new Date(ts).toLocaleString(lang === 'en' ? 'en-GB' : 'id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fmtMb = (mb) => (mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : Math.round(mb) + ' MB');
  const catName = (cat) => t('cat.' + cat);
  const cleanErr = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  /** Logo aplikasi: ikon asli situs; jika gagal dimuat, huruf berwarna. Tanpa border. */
  function logo(item, size) {
    const box = h('span', { class: 'logo ' + (size || '') });
    const letter = () => {
      box.classList.add('letter');
      box.style.background = item.color || 'var(--accent)';
      box.replaceChildren(document.createTextNode(initial(item.name)));
    };
    if (!item.icon) { letter(); return box; }
    const img = h('img', { src: item.icon, alt: '', draggable: false });
    img.addEventListener('error', letter);
    box.append(img);
    return box;
  }

  // ---------- Overlay (sembunyikan tampilan aplikasi saat dialog terbuka) ----------
  function pushOverlay() { if (++overlayCount === 1) api.invoke('overlay:set', true); }
  function popOverlay() { if (overlayCount > 0 && --overlayCount === 0) api.invoke('overlay:set', false); }

  function toast(text) {
    const el = h('div', { class: 'toast' }, text);
    toastRoot.append(el);
    setTimeout(() => el.remove(), 3200);
  }
  const call = async (channel, ...args) => {
    try { return await api.invoke(channel, ...args); }
    catch (err) { toast(cleanErr(err)); throw err; }
  };

  // ---------- Modal ----------
  function openModal({ title, body, footer, wide, onClose }) {
    pushOverlay();
    let closed = false;
    const bodyEl = h('div', { class: 'body' }, body);
    const footEl = h('footer', null, footer);
    const box = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-label': title },
      h('header', null, h('h3', null, title), h('button', { class: 'ibtn', title: t('common.close'), onclick: () => close() }, icon('x'))),
      bodyEl, footEl);
    const backdrop = h('div', { class: 'backdrop', onmousedown: (e) => { if (e.target === backdrop) close(); } }, box);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    modalRoot.append(backdrop);
    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      popOverlay();
      if (onClose) onClose();
    }
    return { close, bodyEl, footEl, box };
  }

  const field = (label, input) => h('label', { class: 'field' }, h('span', null, label), input);
  const hint = (text) => h('p', { class: 'hint' }, text);
  const check = (label, sub, checked, onchange) => {
    const input = h('input', { type: 'checkbox', checked, onchange: () => onchange(input.checked) });
    return h('label', { class: 'check' }, input, h('div', null, label, sub ? h('small', null, sub) : null));
  };

  function armedButton(label, onConfirm) {
    let timer = null;
    const btn = h('button', { class: 'btn danger', onclick: () => {
      if (btn.classList.contains('armed')) { clearTimeout(timer); onConfirm(); return; }
      btn.classList.add('armed');
      btn.textContent = t('common.confirm');
      timer = setTimeout(() => { btn.classList.remove('armed'); btn.textContent = label; }, 3000);
    } }, label);
    return btn;
  }

  // ---------- Dialog: tambah aplikasi ----------
  function openAddService() {
    let redraw = null;
    const m = openModal({ title: t('add.title'), wide: true, body: null, onClose: () => { redraw = null; } });
    // Logo katalog diunduh di latar belakang; segarkan daftar begitu siap.
    api.invoke('catalog:get').then((c) => { catalog = c; if (redraw) redraw(); }).catch(() => {});

    function showPicker() {
      const search = h('input', { class: 'input', type: 'text', placeholder: t('add.search'), oninput: () => draw() });
      const list = h('div');
      function draw() {
        const q = search.value.trim().toLowerCase();
        list.replaceChildren();
        const items = catalog.filter((c) => !q || c.name.toLowerCase().includes(q) || catName(c.cat).toLowerCase().includes(q));
        for (const cat of [...new Set(items.map((c) => c.cat))]) {
          list.append(h('div', { class: 'cat' }, catName(cat)), h('div', { class: 'grid' }, ...items.filter((c) => c.cat === cat).map((c) =>
            h('button', { class: 'tile', onclick: () => showForm(c) }, logo(c, 'md'), h('b', null, c.name)))));
        }
      }
      draw();
      redraw = draw;
      m.bodyEl.replaceChildren(search, list);
      m.footEl.replaceChildren();
      search.focus();
    }

    function showForm(entry) {
      redraw = null;
      // Aplikasi native (mis. ZapFast) tidak punya alamat web: cukup nama.
      if (entry && entry.native) {
        const err = h('div', { class: 'err' });
        const submit = async () => {
          err.textContent = '';
          try {
            await api.invoke('svc:add', { type: entry.type, keepAlive: !!entry.bg });
            m.close();
          } catch { err.textContent = t('add.nativeFail'); }
        };
        m.bodyEl.replaceChildren(
          h('div', { class: 'picked' }, logo(entry, 'lg'), h('b', null, entry.name)),
          h('p', { class: 'muted' }, t('add.nativeHint')), err);
        m.footEl.replaceChildren(
          h('button', { class: 'btn', onclick: showPicker }, t('common.back')),
          h('button', { class: 'btn primary', onclick: submit }, t('common.add')));
        return;
      }
      const name = h('input', { type: 'text', value: entry ? entry.name : '', placeholder: t('add.namePh') });
      const url = h('input', { type: 'text', value: entry ? entry.url : '', placeholder: t('add.urlPh') });
      const err = h('div', { class: 'err' });
      let keepAlive = !!(entry && entry.bg);
      const submit = async () => {
        err.textContent = '';
        try {
          await api.invoke('svc:add', { type: entry ? entry.type : 'custom', name: name.value, url: url.value, keepAlive });
          m.close();
        } catch { err.textContent = t('add.badUrl'); }
      };
      m.bodyEl.replaceChildren(
        entry ? h('div', { class: 'picked' }, logo(entry, 'lg'), h('b', null, entry.name)) : null,
        field(t('field.name'), name), field(t('field.url'), url), err,
        check(t('keep.label'), t('keep.sub'), keepAlive, (v) => { keepAlive = v; }),
        hint(t('add.hint')));
      m.footEl.replaceChildren(
        h('button', { class: 'btn', onclick: showPicker }, t('common.back')),
        h('button', { class: 'btn primary', onclick: submit }, t('common.add')));
      (entry ? name : url).focus();
      for (const el of [name, url]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    }
    showPicker();
  }

  // ---------- Dialog: ubah aplikasi ----------
  function openEditService(svc) {
    const draft = { muted: !!svc.muted, keepAlive: svc.keepAlive !== false };
    const name = h('input', { type: 'text', value: svc.name });
    const url = h('input', { type: 'text', value: svc.url });
    const zoom = h('select', null, ...[0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map((z) =>
      h('option', { value: z, selected: Math.abs(z - (svc.zoom || 1)) < 0.05 }, Math.round(z * 100) + '%')));
    const css = h('textarea', { value: svc.css || '', placeholder: t('edit.cssPh') });
    const err = h('div', { class: 'err' });
    const m = openModal({
      title: t('edit.title', { name: svc.name }),
      body: svc.native
        ? [
          field(t('field.name'), name),
          check(t('keep.label'), t('keep.sub'), draft.keepAlive, (v) => { draft.keepAlive = v; }), err
        ]
        : [
          field(t('field.name'), name), field(t('field.url'), url), field(t('field.zoom'), zoom),
          check(t('edit.mute'), t('edit.muteSub'), draft.muted, (v) => { draft.muted = v; }),
          check(t('keep.label'), t('keep.sub'), draft.keepAlive, (v) => { draft.keepAlive = v; }),
          field(t('edit.css'), css), err
        ],
      footer: [
        h('div', { class: 'left' },
          armedButton(t('edit.signOut'), async () => { await call('svc:clear', svc.id); m.close(); toast(t('edit.signedOut')); }),
          armedButton(t('edit.remove'), async () => { await call('svc:remove', { id: svc.id, clearData: true }); m.close(); })),
        h('button', { class: 'btn', onclick: () => m.close() }, t('common.cancel')),
        h('button', { class: 'btn primary', onclick: async () => {
          err.textContent = '';
          try {
            await api.invoke('svc:update', { id: svc.id, patch: { name: name.value, url: url.value, zoom: Number(zoom.value), muted: draft.muted, keepAlive: draft.keepAlive, css: css.value } });
            m.close();
          } catch { err.textContent = t('edit.badUrl'); }
        } }, t('common.save'))
      ]
    });
  }

  // ---------- Pembaruan ----------
  function updateText(u) {
    const v = S.version;
    switch (u?.status) {
      case 'checking': return t('upd.checking');
      case 'downloading': return t('upd.downloading', { v: u.next || '', p: u.percent || 0 });
      case 'ready': return t('upd.ready', { v: u.next });
      case 'current': return t('upd.current', { v });
      case 'error': return t('upd.error', { e: u.error || t('upd.unknown') });
      case 'disabled': return u.reason === 'dev' ? t('upd.dev') : t('upd.noFeed');
      default: return t('upd.version', { v });
    }
  }
  function refreshUpdateText() {
    for (const el of document.querySelectorAll('[data-upd]')) el.textContent = updateText(S.update);
  }
  function openUpdate() {
    const m = openModal({ title: t('upd.title'), body: null });
    const draw = () => {
      const cur = S.update || {};
      const ready = cur.status === 'ready';
      m.bodyEl.replaceChildren(
        h('p', { class: 'hint', 'data-upd': '' }, updateText(cur)),
        ready ? hint(t('upd.readyHint')) : null);
      m.footEl.replaceChildren(
        h('button', { class: 'btn', onclick: () => m.close() }, ready ? t('upd.later') : t('common.close')),
        ready
          ? h('button', { class: 'btn primary', onclick: () => call('update:install') }, t('upd.install'))
          : h('button', { class: 'btn primary', disabled: ['checking', 'downloading'].includes(cur.status), onclick: async () => { await call('update:check'); draw(); } }, t('upd.check')));
    };
    draw();
    m.redraw = draw;
    openUpdate.current = m;
  }

  // ---------- Dialog: riwayat ----------
  async function openHistory() {
    const m = openModal({ title: t('hist.title'), wide: true, body: null });
    m.bodyEl.replaceChildren(hint(t('common.loading')));
    let data;
    try { data = await api.invoke('history:get'); } catch (e) { m.bodyEl.replaceChildren(hint(cleanErr(e))); return; }
    const total = data.stats.reduce((n, s) => n + s.ms, 0);
    const row = (item, right, sub) => h('div', { class: 'row' }, logo(item, 'sm'),
      h('div', { class: 'grow' }, h('b', null, item.name), sub ? h('small', null, sub) : null), h('span', { class: 'right' }, right));
    m.bodyEl.replaceChildren(
      hint(t('hist.hint')),
      data.stats.length ? [
        h('div', { class: 'cat' }, t('hist.top', { t: fmtDuration(total) })),
        h('div', { class: 'hist' }, ...data.stats.slice(0, 10).map((s) => row(s, fmtDuration(s.ms), t('hist.opens', { n: s.opens, w: fmtWhen(s.last) })))),
        h('div', { class: 'cat' }, t('hist.recent')),
        h('div', { class: 'hist' }, ...data.recent.slice(0, 30).map((e) => row(e, fmtDuration(e.ms), fmtWhen(e.start))))
      ] : h('div', { class: 'empty-note' }, t('hist.empty')));
    m.footEl.replaceChildren(
      h('div', { class: 'left' }, armedButton(t('hist.clear'), async () => { await call('history:clear'); m.close(); toast(t('hist.cleared')); })),
      h('button', { class: 'btn primary', onclick: () => m.close() }, t('common.close')));
  }

  // ---------- Dialog: pengaturan ----------
  async function changeLang(next) {
    await call('settings:set', { lang: next });
    setLang(next);
    render();
  }

  function openSettings() {
    const c = S.config;
    const langSel = h('select', { onchange: async () => { await changeLang(langSel.value); m.close(); openSettings(); } },
      ...I18N.LANGS.map((code) => h('option', { value: code, selected: code === lang }, I18N.make(code)('lang.name'))));
    const theme = h('select', { onchange: () => call('settings:set', { theme: theme.value }) },
      ...[['system', t('theme.system')], ['dark', t('theme.dark')], ['light', t('theme.light')]].map(([v, label]) => h('option', { value: v, selected: v === c.theme }, label)));
    const m = openModal({
      title: t('set.title'), wide: true,
      body: [
        field(t('set.lang') + (lang === 'id' ? ' · Language' : ' · Bahasa'), langSel),
        field(t('set.theme'), theme),
        check(t('set.tray'), t('set.traySub'), c.closeToTray, (v) => call('settings:set', { closeToTray: v })),
        check(t('set.login'), null, c.launchAtLogin, (v) => call('settings:set', { launchAtLogin: v })),
        h('div', { class: 'cat' }, t('perf.title')),
        h('div', { class: 'row', style: { marginTop: '8px' } },
          h('span', { class: 'grow' }, t('set.perfSub')),
          h('button', { class: 'btn', onclick: () => { m.close(); openPerformance(); } }, t('common.open'))),
        h('div', { class: 'cat' }, t('set.lock')),
        h('div', { class: 'row', style: { marginTop: '8px' } },
          h('span', { class: 'grow' }, c.hasLock ? t('set.lockOn') : t('set.lockOff')),
          h('button', { class: 'btn', onclick: () => openPinDialog(c.hasLock ? 'change' : 'set') }, c.hasLock ? t('pin.change') : t('pin.set')),
          c.hasLock ? h('button', { class: 'btn danger', onclick: () => openPinDialog('remove') }, t('pin.remove')) : null),
        h('div', { class: 'cat' }, t('set.keys')),
        h('div', { class: 'kv', style: { marginTop: '10px' } },
          ...[['Ctrl+K', 'keys.palette'], ['Ctrl+1 … 9', 'keys.nth'], ['Ctrl+Tab', 'keys.next'],
            ['Ctrl+R / F5', 'keys.reload'], ['Alt+←/→', 'keys.backFwd'], ['Ctrl + / − / 0', 'keys.zoom'],
            ['Ctrl+Shift+D', 'keys.dnd'], ['Ctrl+L', 'keys.lock'], ['F12', 'keys.devtools']]
            .flatMap(([k, d]) => [h('kbd', null, k), h('span', null, t(d))])),
        h('div', { class: 'cat' }, t('upd.title')),
        h('div', { class: 'row', style: { marginTop: '8px' } },
          h('span', { class: 'grow', 'data-upd': '' }, updateText(S.update)),
          h('button', { class: 'btn', onclick: () => (S.update?.status === 'ready' ? call('update:install') : call('update:check').then(refreshUpdateText)) }, S.update?.status === 'ready' ? t('upd.install') : t('upd.check'))),
        hint(t('upd.version', { v: S.version }))
      ],
      footer: [h('button', { class: 'btn primary', onclick: () => m.close() }, t('common.done'))]
    });
  }

  // ---------- Dialog: performa & RAM ----------
  function openPerformance() {
    const c = S.config;
    let timer = null;
    const m = openModal({ title: t('perf.title'), wide: true, body: null, onClose: () => clearInterval(timer) });

    const sleepMin = h('select', { onchange: () => call('settings:set', { hibernateMin: Number(sleepMin.value) }) },
      ...[[0, t('perf.never')], [5, t('perf.min', { n: 5 })], [10, t('perf.min', { n: 10 })], [15, t('perf.min', { n: 15 })], [30, t('perf.min', { n: 30 })], [60, t('perf.hour')]]
        .map(([v, label]) => h('option', { value: v, selected: v === (c.hibernateMin ?? 10) }, label)));
    const totalEl = h('b', { class: 'big-num' }, '…');
    const procEl = h('small', null, '');
    const list = h('div', { class: 'hist' });
    const extra = h('div', { class: 'hist' });
    const rows = new Map(); // id -> { row, mbEl, stEl, sleepBtn, chk }
    let shapeKey = '';

    function build(data) {
      rows.clear();
      list.replaceChildren(...data.apps.map((a) => {
        const svc = S.config.services.find((s) => s.id === a.id);
        if (!svc) return null;
        const mbEl = h('span', { class: 'right' });
        const stEl = h('small');
        const chk = h('input', { type: 'checkbox', checked: a.keepAlive, onchange: () => call('svc:update', { id: a.id, patch: { keepAlive: chk.checked } }).then(refresh) });
        const sleepBtn = h('button', { class: 'btn sm', title: t('perf.sleepTitle'), onclick: async () => { await call('svc:sleep', a.id); refresh(); } }, icon('moon'), t('perf.sleep'));
        const row = h('div', { class: 'row' }, logo(svc, 'sm'),
          h('div', { class: 'grow' }, h('b', null, svc.name), stEl),
          h('label', { class: 'mini-check', title: t('keep.sub') }, chk, t('perf.alwaysOn')),
          sleepBtn, mbEl);
        rows.set(a.id, { row, mbEl, stEl, sleepBtn, chk });
        return row;
      }));
    }

    function status(a) {
      if (!a.awake) return t('perf.stAsleep');
      if (a.active) return t('perf.stActive');
      if (a.busy) return t('perf.stBusy');
      if (a.keepAlive) return t('perf.stKeep');
      const min = S.config.hibernateMin ?? 10;
      return min ? t('perf.stIdle', { n: min }) : t('perf.stBg');
    }

    async function refresh() {
      let data;
      try { data = await api.invoke('perf:get'); } catch { return; }
      if (!document.contains(m.bodyEl)) return;
      const key = data.apps.map((a) => a.id).join(',');
      if (key !== shapeKey) { shapeKey = key; build(data); }
      for (const a of data.apps) {
        const r = rows.get(a.id);
        if (!r) continue;
        r.mbEl.textContent = a.awake ? fmtMb(a.mb) : '0 MB';
        r.stEl.textContent = status(a);
        r.row.classList.toggle('asleep', !a.awake);
        r.sleepBtn.hidden = !a.awake || a.active;
        if (document.activeElement !== r.chk) r.chk.checked = a.keepAlive;
      }
      totalEl.textContent = fmtMb(data.total);
      procEl.textContent = t('perf.procs', { p: data.processes, a: data.apps.filter((a) => a.awake).length, t: data.apps.length });
      const misc = (name, mb, sub) => h('div', { class: 'row' }, h('span', { class: 'logo sm letter', style: { background: 'var(--panel)', color: 'var(--muted)' } }, '•'),
        h('div', { class: 'grow' }, h('b', null, name), h('small', null, sub)), h('span', { class: 'right' }, fmtMb(mb)));
      extra.replaceChildren(
        misc(t('perf.ui'), data.ui, t('perf.uiSub')),
        misc(t('perf.system'), data.system, t('perf.systemSub')),
        data.frames > 1 ? misc(t('perf.frames'), data.frames, t('perf.framesSub')) : null);
    }

    m.bodyEl.replaceChildren(
      h('div', { class: 'perf-head' }, h('div', null, h('small', null, t('perf.head')), totalEl, procEl)),
      hint(t('perf.tip')),
      field(t('perf.sleepAfter'), sleepMin),
      h('div', { class: 'cat' }, t('perf.apps')), list,
      h('div', { class: 'cat' }, t('perf.other')), extra,
      h('div', { class: 'cat' }, t('perf.advanced')),
      h('div', { style: { marginTop: '10px' } },
        check(t('perf.speed'), t('perf.speedSub'), c.speedMode !== false, (v) => call('settings:set', { speedMode: v })),
        check(t('perf.spell'), t('perf.spellSub'), !!c.spellcheck, (v) => call('settings:set', { spellcheck: v })),
        check(t('perf.gpu'), t('perf.gpuSub'), c.hardwareAccel !== false, (v) => { call('settings:set', { hardwareAccel: v }); toast(t('perf.restart')); })));
    m.footEl.replaceChildren(
      h('div', { class: 'left' }, h('button', { class: 'btn', onclick: async () => {
        const n = await call('svc:sleepAll');
        toast(n ? t('perf.slept', { n }) : t('perf.noneSlept'));
        refresh();
      } }, icon('moon'), t('perf.sleepAll'))),
      h('button', { class: 'btn primary', onclick: () => m.close() }, t('common.done')));
    refresh();
    timer = setInterval(refresh, 2000);
  }

  function openPinDialog(mode) {
    const cur = h('input', { type: 'password', inputMode: 'numeric', maxLength: 12, placeholder: t('pin.current') });
    const nu = h('input', { type: 'password', inputMode: 'numeric', maxLength: 12, placeholder: t('pin.digits') });
    const err = h('div', { class: 'err' });
    const m = openModal({
      title: mode === 'set' ? t('pin.set') : mode === 'change' ? t('pin.change') : t('pin.remove'),
      body: [mode !== 'set' ? field(t('pin.current'), cur) : null, mode !== 'remove' ? field(t('pin.new'), nu) : null, err],
      footer: [
        h('button', { class: 'btn', onclick: () => m.close() }, t('common.cancel')),
        h('button', { class: 'btn primary', onclick: async () => {
          try {
            if (mode === 'remove') await api.invoke('lock:remove', { pin: cur.value });
            else await api.invoke('lock:set', { pin: nu.value, current: cur.value });
            m.close(); toast(mode === 'remove' ? t('pin.removed') : t('pin.saved'));
          } catch (e) { err.textContent = cleanErr(e); }
        } }, t('common.save'))
      ]
    });
    (mode === 'set' ? nu : cur).focus();
  }

  // ---------- Palet perintah ----------
  let paletteOpen = false;
  function openPalette() {
    if (paletteOpen || S.locked) return;
    paletteOpen = true;
    pushOverlay();
    const input = h('input', { type: 'text', placeholder: t('pal.ph') });
    const ul = h('ul');
    let sel = 0;
    let shown = [];
    const actions = () => [
      { label: t('add.title'), run: openAddService },
      { label: S.config.dnd ? t('pal.dndOff') : t('pal.dndOn'), run: () => api.invoke('dnd:set', !S.config.dnd) },
      { label: focus ? t('pal.focusStop') : t('pal.focusStart'), run: () => (focus ? stopFocus() : startFocus()) },
      { label: t('hist.title'), run: openHistory },
      { label: t('set.title'), run: openSettings },
      { label: t('perf.title'), run: openPerformance },
      { label: t('pal.sleepAll'), run: async () => { const n = await call('svc:sleepAll'); toast(n ? t('perf.slept', { n }) : t('perf.noneSlept')); } },
      { label: t('pal.lang'), run: () => changeLang(lang === 'id' ? 'en' : 'id') },
      { label: t('pal.checkUpd'), run: openUpdate },
      ...(S.config.hasLock ? [{ label: t('pal.lock'), run: () => api.invoke('lock:now') }] : [])
    ];
    function draw() {
      const q = input.value.trim().toLowerCase();
      const svcs = S.config.services
        .filter((s) => !q || s.name.toLowerCase().includes(q))
        .map((s) => ({ svc: s, label: s.name, run: () => api.invoke('svc:activate', s.id) }));
      const acts = actions().filter((a) => !q || a.label.toLowerCase().includes(q));
      shown = [...svcs, ...acts];
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      ul.replaceChildren(...(shown.length ? shown.map((it, i) => h('li', { class: i === sel ? 'sel' : '', onmousemove: () => { sel = i; mark(); }, onmousedown: (e) => { e.preventDefault(); choose(i); } },
        it.svc ? logo(it.svc, 'xs') : h('span', { class: 'act' }, '›'), it.label)) : [h('div', { class: 'none' }, t('pal.none'))]));
    }
    const mark = () => [...ul.children].forEach((li, i) => li.classList.toggle('sel', i === sel));
    function choose(i) { const it = shown[i]; if (!it) return; close(); it.run(); }
    function close() {
      if (!paletteOpen) return;
      paletteOpen = false;
      backdrop.remove();
      popOverlay();
    }
    input.addEventListener('input', () => { sel = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); mark(); ul.children[sel]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); ul.children[sel]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    const backdrop = h('div', { class: 'backdrop top', onmousedown: (e) => { if (e.target === backdrop) close(); } }, h('div', { class: 'palette' }, input, ul));
    modalRoot.append(backdrop);
    draw();
    input.focus();
  }

  // ---------- Mode fokus ----------
  let focusTimer = null;
  function notify(title, body) {
    try { new Notification(title, { body, silent: false }); } catch { toast(body); }
  }
  function tickFocus() {
    if (!focus) {
      clearInterval(focusTimer);
      focusTimer = null;
      return;
    }
    const left = focus.endsAt - Date.now();
    if (left > 0) {
      const el = document.getElementById('focus-time');
      if (el) el.textContent = fmtTime(left);
      return;
    }
    if (focus.mode === 'work') {
      focus = { ...focus, mode: 'break', endsAt: Date.now() + 5 * 60e3 };
      api.invoke('dnd:set', focus.prevDnd);
      notify(t('focus.doneTitle'), t('focus.doneBody'));
    } else {
      focus = null;
      clearInterval(focusTimer);
      focusTimer = null;
      notify(t('focus.breakTitle'), t('focus.breakBody'));
    }
    render();
  }
  function startFocus() {
    focus = { mode: 'work', endsAt: Date.now() + 25 * 60e3, prevDnd: S.config.dnd };
    clearInterval(focusTimer);
    focusTimer = setInterval(tickFocus, 1000);
    api.invoke('dnd:set', true);
    toast(t('focus.started'));
    render();
  }
  function stopFocus() {
    clearInterval(focusTimer);
    focusTimer = null;
    if (!focus) return;
    const prev = focus.prevDnd;
    focus = null;
    api.invoke('dnd:set', prev);
    render();
  }

  // ---------- Render utama ----------
  function applyTheme() {
    const th = S.config.theme;
    if (th === 'light' || th === 'dark') document.documentElement.dataset.theme = th;
    else delete document.documentElement.dataset.theme;
  }

  function svcButton(svc, list) {
    const asleep = !S.rt[svc.id];
    const r = S.rt[svc.id] || { badge: 0, loading: false };
    const active = svc.id === S.config.activeService;
    const idx = list.indexOf(svc);
    const btn = h('button', {
      class: 'svc' + (active ? ' active' : '') + (r.loading && !r.title ? ' loading' : '') + (asleep && !active ? ' asleep' : ''),
      title: svc.name + (idx < 9 ? `  (Ctrl+${idx + 1})` : '') + (asleep && !active ? '\n' + t('svc.asleep') : ''),
      draggable: true,
      onclick: () => api.invoke('svc:activate', svc.id),
      oncontextmenu: (e) => { e.preventDefault(); openEditService(svc); },
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); api.invoke('svc:nav', 'reload'); } },
      ondragstart: (e) => { dragging = true; e.dataTransfer.setData('text/plain', svc.id); e.dataTransfer.effectAllowed = 'move'; },
      ondragend: () => { dragging = false; render(); },
      ondragover: (e) => { e.preventDefault(); btn.classList.add('drag-over'); },
      ondragleave: () => btn.classList.remove('drag-over'),
      ondrop: (e) => {
        e.preventDefault();
        const from = e.dataTransfer.getData('text/plain');
        dragging = false;
        if (!from || from === svc.id) return render();
        const ids = list.map((s) => s.id).filter((i) => i !== from);
        ids.splice(ids.indexOf(svc.id), 0, from);
        api.invoke('svc:reorder', { ids });
      }
    }, logo(svc, 'nav'),
    r.badge > 0 && !svc.muted ? h('span', { class: 'badge' }, r.badge > 99 ? '99+' : r.badge) : null,
    r.badge < 0 && !svc.muted ? h('span', { class: 'dot' }) : null,
    svc.muted ? h('span', { class: 'muted-mark', title: t('svc.muted') }, icon('volumeOff')) : null);
    return btn;
  }

  // Aplikasi native berjalan di jendelanya sendiri yang ditempel ke area ini; panel ini hanya
  // status dan tombol kendali, terlihat saat aplikasi belum berjalan.
  function nativePane(svc, ar) {
    const running = !!ar.running;
    const installing = !!ar.installing;
    const missing = !!ar.missing && !installing;
    const pct = Math.round(Math.max(0, Math.min(1, ar.progress || 0)) * 100);
    const state = installing ? t('native.installing', { p: pct })
      : running ? t('native.running')
        : missing ? t('native.missing') : t('native.stopped');
    return h('div', { class: 'native' },
      h('div', { class: 'native-card' },
        logo(svc, 'lg'),
        h('h2', null, svc.name),
        h('p', { class: 'native-state ' + (running ? 'on' : 'off') }, state),
        installing ? h('div', { class: 'native-bar' }, h('span', { style: { width: pct + '%' } })) : null,
        h('div', { class: 'native-actions' },
          h('button', {
            class: 'btn primary', disabled: installing,
            onclick: () => api.invoke('native:focus', svc.id)
          }, icon('external'), installing ? t('common.loading') : missing ? t('native.download') : t('native.open')),
          running ? h('button', { class: 'btn', onclick: () => api.invoke('svc:sleep', svc.id) }, icon('moon'), t('perf.sleep')) : null),
        missing ? h('p', { class: 'muted' }, ar.error && ar.error !== 'missing' ? `${t('native.errInstall')} (${ar.error})` : t('native.missingHint')) : null,
        running ? h('p', { class: 'muted' }, t('native.windowHint', { name: svc.name })) : null));
  }

  function render() {
    if (!S || dragging) return;
    applyTheme();
    const c = S.config;
    const list = c.services;
    const active = list.find((s) => s.id === c.activeService);
    const ar = active ? S.rt[active.id] || {} : {};
    const upd = S.update || {};

    const rail = h('nav', { class: 'rail' },
      h('div', { class: 'rail-list' }, ...list.map((s) => svcButton(s, list))),
      h('button', { class: 'ibtn', title: t('add.title'), onclick: openAddService }, icon('plus')),
      h('div', { class: 'spacer' }),
      h('button', { class: 'ibtn warn' + (c.dnd ? ' on' : ''), title: c.dnd ? t('rail.dndOn') : t('rail.dnd'), onclick: () => api.invoke('dnd:set', !c.dnd) }, icon(c.dnd ? 'bellOff' : 'bell')),
      h('button', { class: 'ibtn', title: t('hist.title'), onclick: openHistory }, icon('clock')),
      h('button', { class: 'ibtn', title: t('perf.title'), onclick: openPerformance }, icon('gauge')),
      c.hasLock ? h('button', { class: 'ibtn', title: t('rail.lock'), onclick: () => api.invoke('lock:now') }, icon('lock')) : null,
      ['downloading', 'ready'].includes(upd.status)
        ? h('button', { class: 'ibtn upd' + (upd.status === 'ready' ? ' ready' : ''), title: upd.status === 'ready' ? t('upd.railReady', { v: upd.next }) : t('upd.railDl', { p: upd.percent || 0 }), onclick: openUpdate }, icon('download'))
        : null,
      h('button', { class: 'ibtn', title: t('set.title'), onclick: openSettings }, icon('gear')));

    const focusPill = focus
      ? h('button', { class: 'pill ' + (focus.mode === 'work' ? 'focus-on' : 'break-on'), title: t('focus.stop'), onclick: stopFocus },
        icon('timer'), focus.mode === 'work' ? t('focus.label') : t('focus.break'), h('span', { id: 'focus-time' }, fmtTime(focus.endsAt - Date.now())))
      : h('button', { class: 'pill', title: t('focus.startTitle'), onclick: startFocus }, icon('timer'), t('focus.label'));

    const nav = (dir, ic, title, disabled) => h('button', { class: 'ibtn', title, disabled: !active || active.native || disabled, onclick: () => api.invoke('svc:nav', dir) }, icon(ic));
    const topbar = h('header', { class: 'topbar' },
      nav('back', 'back', t('nav.back'), !ar.canBack),
      nav('forward', 'forward', t('nav.forward'), !ar.canForward),
      nav('reload', 'reload', t('nav.reload'), false),
      h('div', { class: 'title' }, h('b', null, active ? active.name : 'Ruangin'), h('span', null, active ? (active.native ? t('native.sub') : hostOf(ar.url || active.url)) : '')),
      focusPill,
      h('button', { class: 'pill', onclick: openPalette, title: t('top.palette') }, icon('search'), t('top.search'), h('kbd', null, 'Ctrl+K')));

    let content;
    if (!list.length) {
      content = h('div', { class: 'empty' }, h('h2', null, t('empty.welcome')),
        h('p', null, t('empty.desc')),
        h('button', { class: 'btn primary', onclick: openAddService }, t('empty.addFirst')));
    } else if (!active) {
      content = h('div', { class: 'empty' }, h('h2', null, t('empty.pick')), h('p', null, t('empty.pickDesc')));
    } else if (active.native) {
      content = nativePane(active, ar);
    } else {
      content = h('div', null, ar.loading ? t('common.loading') : '');
    }

    appRoot.replaceChildren(rail, h('main', { class: 'main' }, topbar, h('div', { class: 'content' }, content)));
    renderLock();
  }

  // ---------- Layar kunci ----------
  function renderLock() {
    const existing = document.getElementById('lock-screen');
    if (!S.locked) { existing?.remove(); return; }
    if (existing) return;
    const pin = h('input', { class: 'input', type: 'password', inputMode: 'numeric', maxLength: 12, placeholder: 'PIN', autofocus: true });
    const msg = h('div', { class: 'err' });
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const res = await api.invoke('lock:unlock', { pin: pin.value });
      if (res.ok) return;
      pin.value = '';
      msg.textContent = res.wait ? t('lock.wait', { s: res.wait }) : t('lock.wrong');
      form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
    } }, icon('lock'), h('h2', null, t('lock.title')), h('p', null, t('lock.desc')), pin, msg,
    h('button', { class: 'btn primary', type: 'submit', style: { width: '100%' } }, t('common.open')));
    document.body.append(h('div', { class: 'lock', id: 'lock-screen' }, form));
    setTimeout(() => pin.focus(), 0);
  }

  // ---------- Mulai ----------
  function receive(s) {
    const was = S?.update?.status;
    S = s;
    setLang(s.config.lang);
    render();
    refreshUpdateText();
    if (openUpdate.current && document.contains(openUpdate.current.bodyEl)) openUpdate.current.redraw();
    if (s.update?.status === 'ready' && was && was !== 'ready') toast(t('upd.toast', { v: s.update.next }));
  }
  api.on('state', receive);
  api.on('palette', () => { if (S) openPalette(); });
  api.invoke('state:get').then(receive);
  api.invoke('catalog:get').then((c) => { catalog = c; }).catch(() => {});
})();
