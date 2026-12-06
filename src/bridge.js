'use strict';
/**
 * Ruangin 0.4.0, jembatan terakhir versi Electron. Ruangin 0.3.x memperbarui dirinya ke versi
 * ini, lalu jembatan mengunduh installer Ruangin native terbaru dari rilis GitHub, memeriksa
 * tanda tangan checksums.txt dan SHA-256-nya, menjalankannya senyap, dan keluar. Installer
 * itu menghapus Ruangin Electron (termasuk jembatan ini) dan membuka Ruangin baru; data
 * WhatsApp tetap di folder ZapFast dan diadopsi Ruangin baru tanpa memindai QR lagi.
 */
const { app, BrowserWindow, Menu, net, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { REPO, pickRelease, trustedHash } = require('./bridge-core');

const DOWNLOAD_PAGE = `https://github.com/${REPO}/releases/latest`;
const RETRY_MS = 5 * 60_000;
const ACTION = 'https://ruangin.invalid/';

let win = null;
let busy = false;
let retryTimer = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => { Menu.setApplicationMenu(null); open(); run(); });
  app.on('window-all-closed', () => app.quit());
}

const PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 14px/1.5 "Segoe UI", system-ui, sans-serif; background: #14161a; color: #e8eaf0;
         display: flex; align-items: center; justify-content: center; height: 100vh; user-select: none; }
  main { width: 360px; text-align: center; }
  h1 { font-size: 18px; margin: 0 0 6px; }
  p { margin: 0 0 16px; color: #a3a8b8; min-height: 42px; }
  .bar { height: 6px; border-radius: 3px; background: #2a2e37; overflow: hidden; }
  .bar i { display: block; height: 100%; width: 0; background: #6d7cff; transition: width .2s; }
  .bar.wait i { width: 30%; animation: slide 1.2s ease-in-out infinite; }
  @keyframes slide { from { margin-left: -30%; } to { margin-left: 100%; } }
  nav { margin-top: 18px; display: none; gap: 8px; justify-content: center; }
  nav.on { display: flex; }
  a { padding: 7px 14px; border-radius: 8px; background: #6d7cff; color: #fff; text-decoration: none; }
  a.alt { background: #2a2e37; color: #e8eaf0; }
</style></head><body><main>
  <h1>Ruangin pindah ke versi baru</h1>
  <p id="msg">Menyiapkan...</p>
  <div class="bar wait" id="bar"><i id="fill"></i></div>
  <nav id="nav"><a href="${ACTION}retry">Coba lagi</a><a class="alt" href="${ACTION}download">Unduh manual</a></nav>
</main><script>
  function render(s) {
    document.getElementById('msg').textContent = s.text;
    const bar = document.getElementById('bar');
    bar.style.visibility = s.error ? 'hidden' : 'visible';
    bar.className = s.percent == null ? 'bar wait' : 'bar';
    document.getElementById('fill').style.width = s.percent == null ? '' : s.percent + '%';
    document.getElementById('nav').className = s.error ? 'on' : '';
  }
</script></body></html>`;

function open() {
  win = new BrowserWindow({
    width: 460, height: 260, resizable: false, maximizable: false, fullscreenable: false,
    title: 'Ruangin', backgroundColor: '#14161a', icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (url === ACTION + 'retry') run();
    else if (url === ACTION + 'download') shell.openExternal(DOWNLOAD_PAGE);
  });
  win.on('closed', () => { win = null; });
}

let last = { text: 'Menyiapkan...' };
function show(state) {
  last = state;
  if (!win) return;
  // Halaman yang masih dimuat menerima keadaan terakhir begitu siap.
  const send = () => win && win.webContents.executeJavaScript(`render(${JSON.stringify(last)})`).catch(() => {});
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

async function getJson(url) {
  const res = await net.fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'ruangin-bridge' } });
  if (!res.ok) throw new Error(`GitHub menjawab ${res.status}.`);
  return res.json();
}

async function getBuffer(url) {
  const res = await net.fetch(url, { headers: { 'user-agent': 'ruangin-bridge' } });
  if (!res.ok) throw new Error(`Unduhan gagal (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

/** Unduh ke `file` sambil menghitung SHA-256; kembalikan hash hex. */
async function download(url, file, size, onPercent) {
  const res = await net.fetch(url, { headers: { 'user-agent': 'ruangin-bridge' } });
  if (!res.ok || !res.body) throw new Error(`Unduhan gagal (${res.status}).`);
  const total = Number(res.headers.get('content-length')) || size || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(file);
  const done = new Promise((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); });
  let got = 0;
  let shown = -1;
  try {
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      hash.update(buf);
      got += buf.length;
      if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
      const pct = total ? Math.min(100, Math.floor((got / total) * 100)) : null;
      if (pct !== shown) { shown = pct; onPercent(pct); }
    }
  } finally {
    out.end();
  }
  await done;
  return hash.digest('hex');
}

/**
 * Jalankan installer lewat `cmd /c start`, bukan sebagai proses anak jembatan: installer
 * menutup pohon proses Ruangin.exe lama dengan taskkill /T, yang tidak boleh ikut
 * menghentikan installer itu sendiri.
 */
function launch(file) {
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${file}" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`], {
    detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
  });
  child.unref();
}

function fail(text) {
  show({ text, error: true });
  clearTimeout(retryTimer);
  retryTimer = setTimeout(run, RETRY_MS);
}

async function run() {
  if (busy) return;
  busy = true;
  clearTimeout(retryTimer);
  try {
    show({ text: 'Mencari Ruangin terbaru...' });
    const release = pickRelease(await getJson(`https://api.github.com/repos/${REPO}/releases?per_page=20`));
    if (!release) {
      fail('Ruangin baru belum tersedia. Ruangin mencoba lagi dalam beberapa menit.');
      return;
    }
    show({ text: `Memeriksa Ruangin ${release.version}...` });
    const [sums, sig] = await Promise.all([getBuffer(release.checksums), getBuffer(release.signature)]);
    const expected = trustedHash(sums, sig, release.setup.name);

    const dir = path.join(app.getPath('temp'), 'ruangin-pindah');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, release.setup.name);
    const actual = await download(release.setup.url, file, release.setup.size, (percent) =>
      show({ text: `Mengunduh Ruangin ${release.version}...`, percent }));
    if (actual !== expected) {
      fs.rmSync(file, { force: true });
      throw new Error('Installer yang diunduh tidak cocok dengan checksums.txt.');
    }

    show({ text: 'Memasang Ruangin baru. Jendela ini akan tertutup sendiri.', percent: 100 });
    launch(file);
    setTimeout(() => app.exit(0), 300);
  } catch (e) {
    fail(`Gagal memasang Ruangin baru: ${String((e && e.message) || e).slice(0, 160)}`);
  } finally {
    busy = false;
  }
}
