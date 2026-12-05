'use strict';
// Uji asap (smoke test): menjalankan aplikasi sungguhan dengan profil sementara dan situs lokal,
// lalu memeriksa UI lewat Chrome DevTools Protocol. Jalankan: node test/smoke.js
// Di Linux tanpa layar: xvfb-run -a node test/smoke.js
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const PORT_SITE = 8765;
const PORT_CDP = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) { const r = await fetch(url); return r.json(); }

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

(async () => {
  // PNG 64x64 merah-jingga polos (ikon sangat kecil sengaja ditolak oleh pencari logo)
  const PNG = (() => {
    const zlib = require('zlib');
    const N = 64;
    const raw = Buffer.alloc((N * 4 + 1) * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const o = y * (N * 4 + 1) + 1 + x * 4; raw[o] = 230; raw[o + 1] = 90; raw[o + 2] = 40; raw[o + 3] = 255; }
    const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  })();
  const site = http.createServer((req, res) => {
    if (req.url.startsWith('/ico.png')) { res.setHeader('content-type', 'image/png'); return res.end(PNG); }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><title>(3) Situs Uji</title><link rel="icon" href="/ico.png"><body>halo</body>');
  }).listen(PORT_SITE, '127.0.0.1');

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-smoke-'));
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    services: [{ id: 't1', type: 'custom', name: 'Uji', url: `http://127.0.0.1:${PORT_SITE}/`, color: '#336699', muted: false, keepAlive: true, zoom: 1, css: '' }],
    activeService: 't1',
    lang: 'id'
  }));

  const electron = require('electron');
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  // Terminal berbasis Electron (mis. app yang menyematkan Node) bisa mewariskan ini;
  // bila tetap ada, electron.exe berjalan sebagai Node biasa dan UI tidak pernah dimuat.
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ['.', '--no-sandbox', `--user-data-dir=${userData}`, `--remote-debugging-port=${PORT_CDP}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  let ok = false;
  try {
    let targets = [];
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try { targets = await getJson(`http://127.0.0.1:${PORT_CDP}/json`); } catch { continue; }
      if (targets.some((t) => t.url.includes('ui/index.html')) && targets.some((t) => t.url.startsWith(`http://127.0.0.1:${PORT_SITE}`))) break;
    }
    const ui = targets.find((t) => t.url.includes('ui/index.html'));
    const svc = targets.find((t) => t.url.startsWith(`http://127.0.0.1:${PORT_SITE}`));
    assert.ok(ui, 'target UI tidak ditemukan');
    assert.ok(svc, 'layanan tidak dimuat');

    const c = await cdp(ui.webSocketDebuggerUrl);
    await sleep(800);
    assert.equal(await c.evaluate("document.querySelectorAll('.svc').length"), 1, 'tombol layanan');
    for (let i = 0; i < 20 && !(await c.evaluate("!!document.querySelector('.badge')")); i++) await sleep(300);
    assert.equal(await c.evaluate("document.querySelector('.badge')?.textContent"), '3', 'badge dari judul halaman');
    assert.equal(await c.evaluate("document.querySelector('.title b').textContent"), 'Uji');

    // tambah layanan lewat IPC, lalu pastikan ada dua
    await c.evaluate("api.invoke('svc:add', { type: 'custom', name: 'Dua', url: 'http://127.0.0.1:8765/?b' })");
    await sleep(600);
    assert.equal(await c.evaluate("document.querySelectorAll('.svc').length"), 2, 'layanan kedua');

    // ikon (favicon) situs tampil di rail
    for (let i = 0; i < 20 && !(await c.evaluate("!!document.querySelector('.svc .logo img')")); i++) await sleep(300);
    assert.ok(await c.evaluate("!!document.querySelector('.svc .logo img')"), 'favicon tampil di rail');

    // katalog kini berisi dua aplikasi native, bukan daftar layanan web
    await c.evaluate("document.querySelector('.ibtn[title=\"Tambah aplikasi\"]').click()");
    for (let i = 0; i < 40 && (await c.evaluate("document.querySelectorAll('.modal .tile').length")) < 2; i++) await sleep(300);
    assert.deepEqual(
      await c.evaluate("[...document.querySelectorAll('.modal .tile b')].map((b) => b.textContent)"),
      ['WhatsApp', 'Telegram'], 'katalog dua aplikasi native'
    );
    await c.evaluate("document.querySelector('.modal header .ibtn').click()");
    await sleep(200);
    assert.equal(await c.evaluate("getComputedStyle(document.querySelector('.svc')).borderTopWidth"), '0px', 'tanpa border');
    // logo di rail: persegi tepat, di tengah tombol, tanpa kotak/garis/latar tambahan
    const geo = await c.evaluate(`(() => { const b = document.querySelector('.svc'), l = b.querySelector('.logo'), i = l.querySelector('img'); const R = (e) => e.getBoundingClientRect(); const cs = getComputedStyle(l);
      return { lw: R(l).width, lh: R(l).height, iw: R(i).width, ih: R(i).height, dx: (R(l).x + R(l).width / 2) - (R(b).x + R(b).width / 2), dy: (R(l).y + R(l).height / 2) - (R(b).y + R(b).height / 2), ix: R(i).x - R(l).x, iy: R(i).y - R(l).y, bg: getComputedStyle(b).backgroundColor, bw: cs.borderRightWidth, pad: cs.paddingTop }; })()`);
    assert.deepEqual([geo.lw, geo.lh, geo.iw, geo.ih], [36, 36, 36, 36], 'logo rail 36x36 penuh');
    assert.ok(Math.abs(geo.dx) <= 0.5 && Math.abs(geo.dy) <= 0.5, 'logo di tengah tombol ' + JSON.stringify(geo));
    assert.deepEqual([geo.ix, geo.iy, geo.bw, geo.pad], [0, 0, '0px', '0px'], 'gambar menempel di kotak logo, tanpa garis atau padding');
    assert.equal(geo.bg, 'rgba(0, 0, 0, 0)', 'tombol tanpa kotak latar');

    // riwayat (tanpa akun) dan fitur akun sudah tidak ada
    const hist = await c.evaluate("api.invoke('history:get')");
    assert.ok(Array.isArray(hist.stats) && Array.isArray(hist.recent), 'riwayat');
    assert.equal(await c.evaluate("!!document.querySelector('.ibtn.acct')"), false, 'tombol akun sudah dihapus');
    assert.equal(await c.evaluate("Promise.resolve().then(() => api.invoke('account:signin')).then(() => false, () => true)"), true, 'saluran akun ditolak');

    // pembaruan: nonaktif saat pengembangan, tetapi dialog dan pengaturan tersedia
    const upd = await c.evaluate("api.invoke('update:check')");
    assert.equal(upd.status, 'disabled', 'pembaruan nonaktif di mode pengembangan');
    assert.equal(await c.evaluate("api.invoke('update:install')"), false, 'tidak ada yang dipasang');
    await c.evaluate("document.querySelector('.ibtn[title=\"Pengaturan\"]').click()");
    await sleep(300);
    assert.ok(await c.evaluate("document.querySelector('.modal [data-upd]')?.textContent.includes('aplikasi yang sudah dipasang')"), 'status pembaruan di pengaturan');
    await c.evaluate("document.querySelector('.modal header .ibtn').click()");
    await sleep(200);

    // dialog tambah: setelah memilih aplikasi harus ada tombol Tambah
    await c.evaluate("document.querySelector('.ibtn[title=\"Tambah aplikasi\"]').click()");
    await sleep(300);
    await c.evaluate("document.querySelector('.modal .tile').click()");
    await sleep(200);
    assert.equal(await c.evaluate("document.querySelector('.modal footer .btn.primary')?.textContent"), 'Tambah', 'tombol Tambah');
    await c.evaluate("document.querySelector('.modal header .ibtn').click()");
    await sleep(200);

    // URL berbahaya harus ditolak
    const rejected = await c.evaluate("api.invoke('svc:add', { type: 'custom', name: 'X', url: 'javascript:alert(1)' }).then(() => false, () => true)");
    assert.equal(rejected, true, 'URL javascript: harus ditolak');

    // saluran IPC di luar daftar putih ditolak oleh preload
    const blocked = await c.evaluate("Promise.resolve().then(() => api.invoke('app:rahasia')).then(() => false, () => true)");
    assert.equal(blocked, true);

    // dialog dan Jangan Ganggu
    await c.evaluate("document.querySelector('.ibtn[title=\"Tambah aplikasi\"]').click()");
    await sleep(300);
    assert.ok(await c.evaluate("!!document.querySelector('.modal .tile')"), 'dialog tambah aplikasi');
    await c.evaluate("document.querySelector('.modal header .ibtn').click()");
    await c.evaluate("api.invoke('dnd:set', true)");
    await sleep(300);
    assert.ok(await c.evaluate("document.querySelector('.ibtn.warn').classList.contains('on')"), 'DND aktif');

    // pastikan notifikasi layanan dibisukan saat DND
    const cs = await cdp((await getJson(`http://127.0.0.1:${PORT_CDP}/json`)).find((t) => t.url.startsWith(`http://127.0.0.1:${PORT_SITE}`)).webSocketDebuggerUrl);
    assert.equal(await cs.evaluate('window.__ruangMuted'), true, 'flag bisu di halaman');
    assert.equal(await cs.evaluate('navigator.userAgent.includes("Electron")'), false, 'UA tidak membocorkan Electron');

    // kunci PIN: atur, kunci, salah, benar
    await c.evaluate("api.invoke('lock:set', { pin: '2468' })");
    await c.evaluate("api.invoke('lock:now')");
    await sleep(300);
    assert.ok(await c.evaluate("!!document.getElementById('lock-screen')"), 'layar kunci tampil');
    const bad = await c.evaluate("api.invoke('lock:unlock', { pin: '0000' })");
    assert.equal(bad.ok, false, 'PIN salah ditolak');
    const good = await c.evaluate("api.invoke('lock:unlock', { pin: '2468' })");
    assert.equal(good.ok, true, 'PIN benar diterima');
    await sleep(300);
    assert.ok(await c.evaluate("!document.getElementById('lock-screen')"), 'layar kunci hilang');
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
    assert.ok(cfg.lock && !JSON.stringify(cfg).includes('2468'), 'PIN tidak disimpan sebagai teks biasa');

    // ganti bahasa ke English lalu kembali
    await c.evaluate("api.invoke('settings:set', { lang: 'en' })");
    await sleep(300);
    assert.ok(await c.evaluate("!!document.querySelector('.ibtn[title=\"Settings\"]')"), 'UI berbahasa Inggris');
    assert.equal(await c.evaluate("document.documentElement.lang"), 'en');
    assert.equal(await c.evaluate("api.invoke('svc:update', { id: 'tidak-ada', patch: {} }).then(() => '', (e) => e.message)").then((m) => m.endsWith('App not found')), true, 'galat dari proses utama ikut berbahasa Inggris');
    await c.evaluate("api.invoke('settings:set', { lang: 'id' })");
    await sleep(300);
    assert.ok(await c.evaluate("!!document.querySelector('.ibtn[title=\"Pengaturan\"]')"), 'kembali ke bahasa Indonesia');

    const shot = await c.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(os.tmpdir(), 'ruangin-smoke.png'), Buffer.from(shot.result.data, 'base64'));

    const saved = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
    await sleep(500);
    console.log('layanan tersimpan:', saved.services.length >= 1);
    ok = true;
    console.log('SMOKE OK');
  } catch (err) {
    console.error('SMOKE GAGAL:', err.message);
    console.error(log.split('\n').filter((l) => !/dbus|GPU|vaapi|gles|angle/i.test(l)).slice(-15).join('\n'));
  } finally {
    child.kill();
    site.close();
    await sleep(300);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* Electron kadang masih menutup berkas */ }
    process.exit(ok ? 0 : 1);
  }
})();
