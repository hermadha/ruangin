'use strict';
const {
  app, BrowserWindow, WebContentsView, Notification, ipcMain, session, shell, Menu, Tray, nativeImage, clipboard, net, screen, globalShortcut
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { CATALOG } = require('./catalog');
const { parseBadge, normalizeUrl, hashPin, verifyPin, colorFromName } = require('./util');
const { createIconService, bundledIconUrl } = require('./icons');
const { createUpdater, loadFeed } = require('./updater');
const { nativeForType, createRunner } = require('./native-apps');
const { createNativeUpdater } = require('./native-update');
const embed = require('./win-embed');
const {
  CHROMIUM_SWITCHES, preconnectOriginsFor, shouldBlockRequest, speedCssFor, cleanUserAgent, cleanupTempFiles
} = require('./speed');
const I18N = require('./ui/i18n');

/** Fungsi terjemah untuk bahasa yang dipilih; diganti saat bahasa diubah. */
let t = I18N.make('id');

// Ukuran ini harus sama dengan lebar rail dan tinggi topbar di ui/styles.css.
const SIDEBAR_W = 72;
const TOPBAR_H = 52;

const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.png');

// ---------- Hemat RAM: harus diatur sebelum Chromium mulai ----------
// Konfigurasi dibaca lebih awal karena beberapa pilihan hanya berlaku saat aplikasi dimulai.
const EARLY = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8')); } catch { return {}; }
})();
for (const [flag, val] of CHROMIUM_SWITCHES) {
  if (val !== undefined) app.commandLine.appendSwitch(flag, val);
  else app.commandLine.appendSwitch(flag);
}
// GPU mati secara bawaan: proses GPU memakan 130 MB lebih (makin besar untuk WhatsApp yang penuh gambar).
// Hanya menyala jika pengguna sendiri memilihnya di dialog Performa (gpuChosen).
const GPU_ON = EARLY.gpuChosen === true && EARLY.hardwareAccel === true;
if (!GPU_ON) app.disableHardwareAcceleration();

/** Pilihan menit untuk menidurkan aplikasi yang tidak dipakai. 0 = tidak pernah. */
const HIBERNATE_CHOICES = [0, 5, 10, 15, 30, 60];

const DEFAULTS = {
  version: 1,
  services: [],
  activeService: null,
  lang: null,           // 'id' | 'en'; null = ditentukan saat pertama dibuka
  dnd: false,
  theme: 'system',
  closeToTray: true,
  launchAtLogin: false,
  hibernateMin: 10,     // tidurkan aplikasi yang tidak "selalu aktif" setelah sekian menit tidak dipakai
  spellcheck: false,    // kamus ejaan dimuat terpisah untuk setiap sesi, jadi dimatikan secara bawaan
  speedMode: true,      // blokir telemetri non-esensial, preconnect WhatsApp Web, dan pangkas CSS berat
  hardwareAccel: false, // berlaku setelah Ruangin dimulai ulang
  gpuChosen: false,     // true setelah pengguna sendiri mengubah pilihan GPU
  lock: null,
  bounds: null,
  seeded: false,        // true setelah aplikasi bawaan (WhatsApp Web + Telegram) ditambahkan
  telegramLazyMigrated: false
};

// ---------- Penyimpanan ----------
class Store {
  constructor(file, defaults) {
    this.file = file;
    this.timer = null;
    try {
      this.data = { ...structuredClone(defaults), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch {
      this.data = structuredClone(defaults);
    }
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }
  flush() {
    clearTimeout(this.timer);
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('Gagal menyimpan konfigurasi:', err);
    }
  }
}

// ---------- Status ----------
let store;
let updater = null;
let nativeUpdater = null; // pembaru aplikasi native (WhatsApp/ZapFast) tanpa memasang ulang Ruangin
let iconSvc; // pencari dan perapi logo aplikasi
let catalogReady = Promise.resolve();
let catalogDone = false;
const faviconBusy = new Set();
let hist; // riwayat pemakaian: { entries: { [HIST_KEY]: [{ id, name, url, start, ms }] } }
let win = null;
let tray = null;
let quitting = false;
let locked = false;
let overlayOpen = false;
let failedUnlocks = 0;
let lockedUntil = 0;
const views = new Map(); // id -> WebContentsView
const rt = new Map();    // id -> { badge, loading, title, url, canBack, canForward, playing }
const lastSeen = new Map(); // id -> waktu terakhir aplikasi ini ditinggalkan
const lastUrl = new Map();  // id -> alamat terakhir sebelum ditidurkan, untuk dilanjutkan saat dibangunkan
let hiddenSince = 0;        // waktu jendela disembunyikan ke tray atau diminimalkan
let pushTimer = null;

const newId = () => crypto.randomUUID().slice(0, 8);
const svcById = (id) => store.data.services.find((s) => s.id === id);
const sessionFor = (id) => session.fromPartition('persist:svc-' + id);

// ---------- Aplikasi native (sidecar) ----------
// Program desktop yang berjalan sebagai proses sendiri (mis. ZapFast), bukan halaman web.
// Aplikasi seperti ini tidak punya WebContentsView: Ruangin mengurus siklus hidupnya, lalu
// menempelkan jendelanya ke area konten (Windows) atau membiarkannya sebagai jendela sendiri.
let nativeRunner = null;
const isNative = (svc) => !!(svc && svc.native && nativeForType(svc.native));
const embedded = new Map(); // id layanan -> HWND jendela anak yang sudah ditempel
const embedTimers = new Map(); // id layanan -> timer percobaan penempelan
const installing = new Set(); // id layanan yang exe-nya sedang diunduh
const installTries = new Map(); // id layanan -> berapa kali unduhan otomatis dicoba
const trimTimers = new Map(); // id layanan -> timer pemangkasan RAM saat berpindah tab
const nativeDebug = (...args) => { if (process.env.RUANGIN_DEBUG_NATIVE) console.error('[native]', ...args); };

function nativeRt(id, patch) {
  const svc = svcById(id);
  if (!svc) return;
  const cur = rt.get(id) || {
    badge: 0, loading: false, title: svc.name, url: '', canBack: false, canForward: false, playing: false,
    native: true, running: false, missing: false, installing: false, progress: 0, error: null
  };
  Object.assign(cur, patch, { native: true });
  rt.set(id, cur);
}

// ---------- Penempelan jendela native (Windows) ----------
// Area konten Ruangin dalam piksel fisik: SetWindowPos untuk jendela anak memakai piksel,
// sedangkan ukuran jendela Electron memakai DIP.
function contentRectPixels() {
  const [w, h] = win.getContentSize();
  const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
  const x = Math.round(SIDEBAR_W * scale);
  const y = Math.round(TOPBAR_H * scale);
  const cr = embed.clientRect(parentHwnd());
  if (cr && cr.w > 0 && cr.h > 0) {
    return {
      x,
      y,
      w: Math.max(0, cr.w - x),
      h: Math.max(0, cr.h - y)
    };
  }
  return {
    x,
    y,
    w: Math.max(0, Math.round((w - SIDEBAR_W) * scale)),
    h: Math.max(0, Math.round((h - TOPBAR_H) * scale))
  };
}

function parentHwnd() {
  try {
    const buf = win.getNativeWindowHandle();
    return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
  } catch { return null; }
}

/** Tempelkan jendela aplikasi native ke area konten; dicoba berkali-kali sampai jendelanya ada. */
function tryEmbed(id, attempt = 0) {
  if (!win || win.isDestroyed() || !embed.available()) { nativeDebug('embed tidak tersedia'); return; }
  const svc = svcById(id);
  if (!svc || !isNative(svc)) return;
  const cur = embedded.get(id);
  if (cur && embed.isWindow(cur)) { placeEmbedded(); return; }
  const pid = nativeRunner?.pid(id);
  const hwnd = pid ? embed.findByPid(pid) : null;
  const parent = hwnd && parentHwnd();
  const show = id === store.data.activeService && !overlayOpen && !locked && win.isVisible() && !win.isMinimized();
  nativeDebug('coba tempel', { id, attempt, pid, hwnd: hwnd ? String(hwnd) : null, parent: parent ? String(parent) : null, show });
  if (hwnd && parent && embed.attach(hwnd, parent, contentRectPixels(), { show })) {
    clearTimeout(embedTimers.get(id));
    embedTimers.delete(id);
    embedded.set(id, hwnd);
    syncViews();
    syncNativeFocusWatch();
    return;
  }
  if (attempt >= 80) {
    clearTimeout(embedTimers.get(id));
    embedTimers.delete(id);
    nativeDebug('menyerah menempel', id);
    return;
  }
  clearTimeout(embedTimers.get(id));
  embedTimers.set(id, setTimeout(() => tryEmbed(id, attempt + 1), attempt < 20 ? 150 : 350));
}

function detachEmbedded(id) {
  clearTimeout(embedTimers.get(id));
  embedTimers.delete(id);
  const hwnd = embedded.get(id);
  if (hwnd) {
    if (embed.isWindow(hwnd)) embed.detach(hwnd);
    embedded.delete(id);
    syncNativeFocusWatch();
  }
}

/** Ikuti ukuran/tampil-sembunyi jendela anak sesuai aplikasi yang sedang aktif. */
function placeEmbedded() {
  if (!win || win.isDestroyed()) return;
  const active = store.data.activeService;
  for (const [id, hwnd] of embedded) {
    if (!embed.isWindow(hwnd)) { embedded.delete(id); continue; }
    const show = id === active && !overlayOpen && !locked && win.isVisible() && !win.isMinimized();
    if (show) embed.place(hwnd, contentRectPixels(), { show: true });
    else embed.hide(hwnd);
  }
}

// ---------- Pintasan saat jendela native memegang fokus ----------
// Ketika ZapFast yang menerima ketikan, jendela Ruangin tidak melihat tombolnya. Selama fokus
// ada di jendela native, pintasan penting Ruangin didaftarkan sementara sebagai global shortcut
// dan dilepas lagi begitu fokus pindah, supaya tidak merampas tombol aplikasi lain.
const NATIVE_SHORTCUTS = [
  ['CommandOrControl+K', () => { showWindow(); sendUI('palette'); }],
  ['CommandOrControl+L', () => { showWindow(); lockNow(); }],
  ['CommandOrControl+Shift+D', () => setDnd(!store.data.dnd)],
  ['CommandOrControl+Tab', () => cycleService(1)],
  ['CommandOrControl+Shift+Tab', () => cycleService(-1)]
];
let nativeShortcutsOn = false;
let nativeShortcutTimer = null;
let lastForeground = null;

function nativeFocused() {
  for (const hwnd of embedded.values()) {
    if (embed.ownsForeground(hwnd)) return true;
  }
  return false;
}

function setNativeShortcuts(on) {
  if (on === nativeShortcutsOn) return;
  nativeShortcutsOn = on;
  for (const [accelerator, handler] of NATIVE_SHORTCUTS) {
    try {
      if (on) {
        const ok = globalShortcut.register(accelerator, handler);
        if (!ok) nativeDebug('akselerator ditolak', accelerator);
      } else {
        globalShortcut.unregister(accelerator);
      }
    } catch { /* akselerator sedang dipakai aplikasi lain */ }
  }
  nativeDebug('pintasan native', on ? 'aktif' : 'lepas');
}

/** Dipanggil berkala: sewa pintasan hanya selama fokus berada di jendela native. */
function watchNativeFocus() {
  if (process.env.RUANGIN_DEBUG_NATIVE) {
    const fore = embed.foregroundHwnd();
    if (String(fore) !== lastForeground) {
      lastForeground = String(fore);
      nativeDebug('fokus sekarang', lastForeground, 'native=', nativeFocused());
    }
  }
  if (!embedded.size) { setNativeShortcuts(false); return; }
  setNativeShortcuts(nativeFocused());
}

/** Aktifkan polling fokus hanya saat ada jendela native tertempel dan Ruangin terlihat. */
function syncNativeFocusWatch() {
  const active = embedded.size > 0 && !windowHidden();
  if (active) {
    if (!nativeShortcutTimer) nativeShortcutTimer = setInterval(watchNativeFocus, 400);
  } else {
    if (nativeShortcutTimer) {
      clearInterval(nativeShortcutTimer);
      nativeShortcutTimer = null;
    }
    setNativeShortcuts(false);
  }
}

// ---------- Jalankan / unduh aplikasi native ----------
/** Unduh berkas lewat Electron net (mengikuti proxy sistem) ke `dest`, dengan progres 0..1. */
async function downloadFile(url, dest, onProgress) {
  const tmp = dest + '.part';
  let out = null;
  try {
    const res = await net.fetch(url, { redirect: 'follow', headers: { 'user-agent': 'ruangin' } });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    const total = Number(res.headers.get('content-length') || 0);
    let got = 0;
    out = fs.createWriteStream(tmp);
    const streamErr = new Promise((_, reject) => out.once('error', reject));
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      got += buf.length;
      if (total) onProgress?.(got / total);
      if (!out.write(buf)) {
        await Promise.race([
          new Promise((resolve) => out.once('drain', resolve)),
          streamErr
        ]);
      }
    }
    await new Promise((resolve, reject) => {
      out.once('error', reject);
      out.end(resolve);
    });
    fs.renameSync(tmp, dest);
  } catch (err) {
    if (out) { try { out.destroy(); } catch { /* abaikan */ } }
    try { fs.unlinkSync(tmp); } catch { /* sudah hilang */ }
    throw err;
  }
}

/** Baca berkas teks kecil (checksums.txt) lewat Electron net. */
function fetchText(url) {
  return new Promise((resolve, reject) => {
    const req = net.request({ method: 'GET', url, redirect: 'follow' });
    req.on('response', (res) => {
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      let body = '';
      res.on('data', (c) => { body += c.toString('utf8'); });
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Baca JSON kecil (mis. rilis terbaru GitHub) lewat Electron net. */
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = net.request({
      method: 'GET',
      url,
      redirect: 'follow',
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'ruangin' }
    });
    req.on('response', (res) => {
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      let body = '';
      res.on('data', (c) => { body += c.toString('utf8'); });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Unduh exe sekali saja, lalu jalankan. */
async function installNative(id) {
  const svc = svcById(id);
  if (!svc || !nativeRunner || installing.has(id)) return false;
  installing.add(id);
  nativeRt(id, { installing: true, progress: 0, error: null, missing: true });
  pushState();
  try {
    await nativeRunner.install(svc.type, {
      download: downloadFile,
      getText: fetchText,
      getJson: fetchJson,
      onProgress: (p) => {
        const cur = rt.get(id);
        const pct = Math.max(0, Math.min(1, p || 0));
        if (!cur) return;
        // Cukup segarkan UI saat persennya berubah, bukan setiap potongan data.
        if (Math.round(pct * 100) === Math.round((cur.progress || 0) * 100)) return;
        nativeRt(id, { progress: pct });
        pushState();
      }
    });
    installTries.delete(id);
    nativeRt(id, { installing: false, progress: 1, missing: false });
    return startNative(id);
  } catch (err) {
    nativeRt(id, { installing: false, missing: true, error: err?.message || 'install' });
    pushState();
    return false;
  } finally {
    installing.delete(id);
  }
}

/** Jalankan aplikasi native; bila sudah berjalan dan tertempel, cukup sinkronkan posisinya. */
function startNative(id, { manual = false } = {}) {
  const svc = svcById(id);
  if (!svc || !nativeRunner) return false;
  if (manual) installTries.delete(id);
  try {
    // Pembaruan yang tertunda dipasang dulu: saat aplikasi belum berjalan exe-nya bisa
    // ditukar, jadi versi baru terpakai tanpa memasang ulang Ruangin.
    nativeUpdater?.applyIfIdle(svc.type);
    if (nativeRunner.isRunning(id)) {
      const curHwnd = embedded.get(id);
      if (curHwnd && embed.isWindow(curHwnd)) {
        nativeRt(id, { running: true, missing: false, error: null, title: svc.name });
        syncViews();
        pushState();
        return true;
      }
      if (!embedTimers.has(id)) nativeRunner.surface(svc.type);
    } else {
      nativeRunner.start(id, svc.type);
    }
    lastSeen.set(id, Date.now());
    nativeRt(id, { running: true, missing: false, error: null, title: svc.name });
  } catch (err) {
    // Exe belum ada: unduh dulu dari rilis resmi, lalu jalankan.
    nativeRt(id, { running: false, missing: true, error: err?.message || null });
    pushState();
    // Unduh otomatis, tetapi jangan berulang tanpa henti bila pemasangan tetap gagal.
    const tries = installTries.get(id) || 0;
    if (err?.message === 'missing' && (manual || tries < 2)) {
      installTries.set(id, tries + 1);
      installNative(id);
    }
    return false;
  }
  pushState();
  tryEmbed(id);
  return true;
}

function stopNative(id) {
  clearTimeout(trimTimers.get(id));
  trimTimers.delete(id);
  detachEmbedded(id);
  const stopped = nativeRunner ? nativeRunner.stop(id) : false;
  rt.delete(id);
  pushState();
  return stopped;
}

function sendUI(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function snapshot() {
  const c = store.data;
  return {
    config: { ...c, lock: undefined, hasLock: !!c.lock },
    update: updater ? updater.state : { status: 'idle' },
    nativeUpdate: nativeUpdater ? nativeUpdater.state : {},
    rt: Object.fromEntries(rt),
    locked,
    version: app.getVersion()
  };
}

function pushState() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    sendUI('state', snapshot());
    updateAggregate();
  }, 40);
}

function totalUnread() {
  let n = 0;
  for (const s of store.data.services) {
    const b = rt.get(s.id)?.badge || 0;
    if (b > 0) n += b;
  }
  return n;
}

function updateAggregate() {
  const n = totalUnread();
  // Judul jendela sengaja tetap "Ruangin": jumlah belum dibaca sudah tampil di lencana ikon taskbar.
  if (win && !win.isDestroyed() && win.getTitle() !== 'Ruangin') win.setTitle('Ruangin');
  if (tray) tray.setToolTip(n > 0 ? t('tray.unread', { n }) : 'Ruangin');
  try { app.setBadgeCount(n); } catch { /* tidak semua platform mendukung */ }
}

// ---------- Tampilan layanan ----------
const NOTIF_PATCH = `(() => { try {
  if (window.__ruangPatched) return; window.__ruangPatched = true;
  const Orig = window.Notification; if (!Orig) return;
  function N(title, opts) {
    if (window.__ruangMuted) return { close() {}, addEventListener() {}, removeEventListener() {}, onclick: null, onshow: null, onclose: null, onerror: null };
    return new Orig(title, opts);
  }
  N.prototype = Orig.prototype;
  Object.defineProperty(N, 'permission', { get: () => Orig.permission });
  Object.defineProperty(N, 'maxActions', { get: () => Orig.maxActions });
  N.requestPermission = (...a) => Orig.requestPermission(...a);
  window.Notification = N;
} catch (e) {} })();`;

const ALLOWED_PERMISSIONS = new Set([
  'notifications', 'media', 'mediaKeySystem', 'fullscreen', 'clipboard-sanitized-write',
  'clipboard-read', 'openExternal', 'speaker-selection'
]);

function setupSession(ses, svcUrl) {
  if (ses.__ruangReady) return;
  ses.__ruangReady = true;
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent(), app.getName()));
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  ses.webRequest.onBeforeRequest((details, cb) => {
    cb({ cancel: store.data.speedMode !== false && shouldBlockRequest(details.url) });
  });
  if (store.data.speedMode !== false && typeof ses.preconnect === 'function') {
    for (const origin of preconnectOriginsFor(svcUrl)) {
      try { ses.preconnect({ url: origin, numSockets: 2 }); } catch { /* abaikan */ }
    }
  }
}

function isMuted(svc) {
  return !!(svc && (svc.muted || store.data.dnd));
}

function applyMute(id) {
  const v = views.get(id);
  const svc = svcById(id);
  if (!v || !svc || v.webContents.isDestroyed()) return;
  const muted = isMuted(svc);
  v.webContents.setAudioMuted(!!svc.muted);
  v.webContents.executeJavaScript(`window.__ruangMuted = ${muted ? 'true' : 'false'}`, true).catch(() => {});
}

/** Ikon resmi dari katalog untuk aplikasi yang halamannya tidak menyajikan logonya sendiri. */
function pinnedFor(url) {
  try {
    const host = new URL(url).hostname;
    const c = CATALOG.find((x) => x.iconHints && new URL(x.url).hostname === host);
    return c ? c.iconHints : [];
  } catch { return []; }
}

function setIcon(id, dataUrl, src) {
  const s = svcById(id);
  if (!s || !dataUrl || s.icon === dataUrl) return;
  s.icon = dataUrl;
  if (src) s.iconSrc = src;
  store.save();
  pushState();
}

/** Cari logo dari ikon umum situs tanpa menunggu halaman terbuka. */
function fillIcon(id) {
  const s = svcById(id);
  if (!s) return;
  const local = bundledIconUrl(s.type);
  if (local) {
    if (s.icon !== local || s.iconSrc !== 'bundled') setIcon(id, local, 'bundled');
    return;
  }
  if (s.icon) return;
  iconSvc.forUrl(s.url, [], pinnedFor(s.url)).then((d) => { if (d && !svcById(id)?.icon) setIcon(id, d, pinnedFor(s.url).length ? 'page' : 'site'); }).catch(() => {});
}

function prefetchCatalog() {
  const queue = CATALOG.filter((c) => !c.native && !bundledIconUrl(c.type));
  if (!queue.length) { catalogDone = true; return Promise.resolve(); }
  const worker = async () => { for (let c; (c = queue.shift());) await iconSvc.forUrl(c.url, [], c.iconHints || []).catch(() => null); };
  return Promise.all([worker(), worker(), worker(), worker()]).then(() => { catalogDone = true; });
}

function openExternalSafe(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

function ensureView(id) {
  if (views.has(id)) return views.get(id);
  const svc = svcById(id);
  if (!svc || !win) return null;
  if (isNative(svc)) { startNative(id); return null; }

  const ses = sessionFor(id);
  setupSession(ses, svc.url);
  ses.setSpellCheckerEnabled(!!store.data.spellcheck);
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: !!store.data.spellcheck,
      // Seperti tab latar di Chrome: timer diperlambat saat tidak terlihat. Koneksi dan notifikasi tetap jalan.
      backgroundThrottling: true
    }
  });
  view.setVisible(false);
  win.contentView.addChildView(view);
  views.set(id, view);
  lastSeen.set(id, Date.now());
  const resume = lastUrl.get(id);
  lastUrl.delete(id);
  rt.set(id, { badge: 0, loading: true, title: '', url: resume || svc.url, canBack: false, canForward: false, playing: false });

  const wc = view.webContents;
  const patch = (obj) => {
    const cur = rt.get(id);
    if (!cur) return;
    Object.assign(cur, obj);
    pushState();
  };
  const navState = () => patch({
    url: wc.getURL(),
    canBack: wc.navigationHistory.canGoBack(),
    canForward: wc.navigationHistory.canGoForward()
  });

  wc.on('page-title-updated', (_e, title) => {
    const cur = rt.get(id);
    if (!cur) return;
    const badge = parseBadge(title);
    const s = svcById(id);
    if (badge > cur.badge && !isMuted(s) && win && !win.isFocused()) {
      win.flashFrame(true);
      win.once('focus', () => win && !win.isDestroyed() && win.flashFrame(false));
    }
    patch({ title, badge });
  });
  wc.on('page-favicon-updated', (_e, favicons) => {
    // Ikon yang diumumkan halaman yang sedang berjalan adalah sumber paling tepat; dipakai sekali per aplikasi.
    const s = svcById(id);
    if (!s || s.iconSrc === 'page' || s.iconSrc === 'bundled' || faviconBusy.has(id)) return;
    const list = (favicons || []).filter((u) => /^(https?:\/\/|data:image\/)/i.test(u) && u.length < 20000);
    if (!list.length) return;
    faviconBusy.add(id);
    iconSvc.forUrl(s.url, list)
      .then((d) => { if (d) setIcon(id, d, 'page'); })
      .catch(() => {})
      .finally(() => faviconBusy.delete(id));
  });
  wc.on('did-start-loading', () => patch({ loading: true }));
  wc.on('did-stop-loading', () => { patch({ loading: false }); navState(); });
  wc.on('did-navigate', navState);
  wc.on('did-navigate-in-page', navState);
  // Aplikasi yang sedang memutar suara/video atau dalam panggilan tidak boleh ditidurkan.
  wc.on('media-started-playing', () => { const cur = rt.get(id); if (cur) cur.playing = true; });
  wc.on('media-paused', () => { const cur = rt.get(id); if (cur) cur.playing = false; });
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 1000);
  });
  wc.on('dom-ready', () => {
    const s = svcById(id);
    if (!s) return;
    wc.setZoomFactor(s.zoom || 1);
    wc.executeJavaScript(NOTIF_PATCH, true).catch(() => {});
    applyMute(id);
    if (store.data.speedMode !== false) {
      const speedCss = speedCssFor(s.url);
      if (speedCss) wc.insertCSS(speedCss).catch(() => {});
    }
    if (s.css) wc.insertCSS(String(s.css).slice(0, 20000)).catch(() => {});
  });
  wc.on('before-input-event', (event, input) => handleShortcut(event, input));
  wc.on('context-menu', (_e, p) => {
    const items = [];
    if (p.misspelledWord && p.dictionarySuggestions.length) {
      for (const sug of p.dictionarySuggestions.slice(0, 5)) {
        items.push({ label: sug, click: () => wc.replaceMisspelling(sug) });
      }
      items.push({ type: 'separator' });
    }
    if (p.linkURL) {
      items.push(
        { label: t('ctx.openLink'), click: () => openExternalSafe(p.linkURL) },
        { label: t('ctx.copyLink'), click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' }
      );
    }
    if (p.hasImageContents) items.push({ label: t('ctx.copyImage'), click: () => wc.copyImageAt(p.x, p.y) });
    if (p.isEditable) {
      items.push(
        { role: 'cut', label: t('ctx.cut') }, { role: 'copy', label: t('ctx.copy') },
        { role: 'paste', label: t('ctx.paste') }, { role: 'selectAll', label: t('ctx.selectAll') }
      );
    } else if (p.selectionText) {
      items.push({ role: 'copy', label: t('ctx.copy') });
    }
    items.push({ type: 'separator' }, { label: t('ctx.reload'), click: () => wc.reload() });
    Menu.buildFromTemplate(items).popup();
  });
  wc.setWindowOpenHandler(({ url, features, disposition }) => {
    // Jendela popup (mis. login OAuth) dibuka di dalam aplikasi dengan sesi yang sama.
    if (disposition === 'new-window' && features && /^https?:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520, height: 720, autoHideMenuBar: true,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
        }
      };
    }
    openExternalSafe(url);
    return { action: 'deny' };
  });

  layoutView(view);
  wc.loadURL(resume || svc.url).catch(() => { /* kegagalan dimuat ditampilkan oleh Chromium */ });
  return view;
}

// ---------- Tidurkan aplikasi (hibernasi) ----------
// Aplikasi yang ditidurkan dibuang dari RAM sepenuhnya (prosesnya ditutup), tetapi sesi login tetap tersimpan
// di disk. Saat diklik lagi, aplikasi dimuat ulang di halaman terakhirnya.
function isBusy(id) {
  const v = views.get(id);
  if (!v || v.webContents.isDestroyed()) return false;
  return v.webContents.isCurrentlyAudible() || !!rt.get(id)?.playing;
}

function hibernate(id) {
  if (isNative(svcById(id))) return stopNative(id);
  const v = views.get(id);
  if (!v) return false;
  if (!v.webContents.isDestroyed()) {
    const u = v.webContents.getURL();
    if (/^https?:\/\//i.test(u)) lastUrl.set(id, u);
  }
  destroyView(id);
  pushState();
  return true;
}

function windowHidden() {
  return !win || win.isDestroyed() || !win.isVisible() || win.isMinimized();
}

/** Dijalankan tiap menit: tidurkan aplikasi yang tidak "selalu aktif" dan sudah lama tidak dipakai. */
function sweepIdle() {
  const min = Number(store.data.hibernateMin) || 0;
  if (!min || !win || win.isDestroyed()) return;
  const now = Date.now();
  const limit = min * 60e3;
  const runningNativeIds = nativeRunner
    ? store.data.services.filter((s) => isNative(s) && nativeRunner.isRunning(s.id)).map((s) => s.id)
    : [];
  const candidates = new Set([...views.keys(), ...runningNativeIds]);
  for (const id of candidates) {
    const svc = svcById(id);
    if (!svc || svc.keepAlive !== false || isBusy(id)) continue;
    let since;
    if (id === store.data.activeService) {
      // Aplikasi yang sedang dibuka hanya ditidurkan jika jendela Ruangin sendiri sedang disembunyikan.
      if (!windowHidden() || !hiddenSince) continue;
      since = hiddenSince;
    } else {
      since = lastSeen.get(id) || now;
    }
    if (now - since >= limit) hibernate(id);
  }
}

/**
 * Minta Chromium membuang cache yang bisa dibuat ulang (gambar terurai, font, dsb.) dan menjalankan
 * pengumpul sampah JavaScript. Halaman tetap hidup; hanya RAM sisa yang dikembalikan.
 */
async function trimMemory(wc) {
  if (!wc || wc.isDestroyed() || wc.isDevToolsOpened()) return;
  const dbg = wc.debugger;
  if (dbg.isAttached()) return; // sedang dipakai alat lain
  try {
    dbg.attach('1.3');
    await dbg.sendCommand('Memory.simulatePressureNotification', { level: 'critical' });
    await dbg.sendCommand('HeapProfiler.collectGarbage');
  } catch { /* halaman sedang berpindah atau ditutup */ } finally {
    try { if (dbg.isAttached()) dbg.detach(); } catch { /* sudah lepas */ }
  }
}

/** Jadwalkan pemangkasan RAM beberapa detik setelah pengguna meninggalkan sebuah tab. */
function scheduleTrim(id, delayMs = 20_000) {
  clearTimeout(trimTimers.get(id));
  const timer = setTimeout(async () => {
    trimTimers.delete(id);
    if (!win || win.isDestroyed() || id === store.data.activeService) return;
    const svc = svcById(id);
    if (!svc) return;
    const v = views.get(id);
    if (v && !v.webContents.isDestroyed() && !isBusy(id)) {
      await trimMemory(v.webContents);
      const pid = v.webContents.getOSProcessId();
      if (pid) embed.trimWorkingSet(pid);
    } else if (isNative(svc) && nativeRunner?.isRunning(id)) {
      const pid = nativeRunner.pid(id);
      if (pid) embed.trimWorkingSet(pid);
    }
  }, delayMs);
  timer.unref?.();
  trimTimers.set(id, timer);
}

/** Rapikan RAM aplikasi di latar; saat jendela disembunyikan, termasuk aplikasi aktif, aplikasi native, dan antarmuka. */
async function trimBackground() {
  if (!win || win.isDestroyed()) return;
  const hidden = windowHidden();
  const busyPids = new Set();
  for (const [id, v] of views) {
    if (v.webContents.isDestroyed()) continue;
    if (isBusy(id)) {
      const pid = v.webContents.getOSProcessId();
      if (pid) busyPids.add(pid);
      continue;
    }
    if (hidden || id !== store.data.activeService) {
      await trimMemory(v.webContents);
      const pid = v.webContents.getOSProcessId();
      if (pid) embed.trimWorkingSet(pid);
    }
  }
  if (nativeRunner) {
    for (const s of store.data.services) {
      if (!isNative(s) || !nativeRunner.isRunning(s.id)) continue;
      if (hidden || s.id !== store.data.activeService) {
        const pid = nativeRunner.pid(s.id);
        if (pid) embed.trimWorkingSet(pid);
      }
    }
  }
  if (hidden) {
    await trimMemory(win.webContents);
    for (const m of app.getAppMetrics()) {
      if (m.pid && !busyPids.has(m.pid)) embed.trimWorkingSet(m.pid);
    }
  }
}

/** Bangunkan aplikasi aktif jika ia sempat ditidurkan saat jendela disembunyikan. */
function wakeActive() {
  hiddenSince = 0;
  const id = store.data.activeService;
  const svc = id ? svcById(id) : null;
  if (svc && !views.has(id) && !(isNative(svc) && nativeRunner?.isRunning(id))) ensureView(id);
  syncViews();
  syncNativeFocusWatch();
  pushState();
}

function destroyView(id) {
  clearTimeout(trimTimers.get(id));
  trimTimers.delete(id);
  const v = views.get(id);
  if (v) {
    try { win?.contentView.removeChildView(v); } catch { /* sudah terlepas */ }
    if (!v.webContents.isDestroyed()) v.webContents.close();
    views.delete(id);
  }
  rt.delete(id);
}

function layoutView(view) {
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  view.setBounds({ x: SIDEBAR_W, y: TOPBAR_H, width: Math.max(0, w - SIDEBAR_W), height: Math.max(0, h - TOPBAR_H) });
}

function syncViews() {
  if (!win || win.isDestroyed()) return;
  const active = store.data.activeService;
  for (const [id, view] of views) {
    layoutView(view);
    const show = id === active && !overlayOpen && !locked;
    view.setVisible(show);
  }
  placeEmbedded();
}

function activeView() {
  const id = store.data.activeService;
  return id ? views.get(id) : null;
}

function activate(id) {
  const svc = svcById(id);
  if (!svc) return;
  endUsage();
  clearTimeout(trimTimers.get(id));
  trimTimers.delete(id);
  const prev = store.data.activeService;
  if (prev && prev !== id) {
    lastSeen.set(prev, Date.now());
    scheduleTrim(prev, 20_000);
  }
  store.data.activeService = id;
  ensureView(id);
  syncViews();
  beginUsage();
  const v = views.get(id);
  if (v && !overlayOpen && !locked) v.webContents.focus();
  store.save();
  pushState();
}

/** Pindah ke aplikasi berikutnya/sebelumnya di rail. */
function cycleService(dir) {
  const list = store.data.services;
  if (!list.length) return;
  const i = list.findIndex((s) => s.id === store.data.activeService);
  activate(list[(i + (dir > 0 ? 1 : -1) + list.length) % list.length].id);
}

function setDnd(on) {
  store.data.dnd = !!on;
  for (const id of views.keys()) applyMute(id);
  store.save();
  pushState();
  buildTray();
}

// ---------- Pintasan keyboard ----------
function handleShortcut(event, input) {
  if (input.type !== 'keyDown' || locked) return;
  const ctrl = input.control || input.meta;
  const key = (input.key || '').toLowerCase();
  const act = (fn) => { event.preventDefault(); fn(); };
  const list = store.data.services;

  if (ctrl && !input.alt) {
    if (key === 'k' && !input.shift) return act(() => sendUI('palette'));
    if (key === 'l' && !input.shift) return act(() => lockNow());
    if (key === 'd' && input.shift) return act(() => setDnd(!store.data.dnd));
    if (key === 'r') return act(() => navActive(input.shift ? 'hard' : 'reload'));
    if (key === 'i' && input.shift) return act(() => navActive('devtools'));
    if (key === '=' || key === '+') return act(() => zoomActive(+0.1));
    if (key === '-') return act(() => zoomActive(-0.1));
    if (key === '0') return act(() => zoomActive(0));
    if (key === 'tab') return act(() => cycleService(input.shift ? -1 : 1));
    if (/^[1-9]$/.test(key)) return act(() => { const s = list[Number(key) - 1]; if (s) activate(s.id); });
  }
  if (key === 'f5') return act(() => navActive('reload'));
  if (key === 'f12') return act(() => navActive('devtools'));
  if (input.alt && key === 'arrowleft') return act(() => navActive('back'));
  if (input.alt && key === 'arrowright') return act(() => navActive('forward'));
}

function zoomActive(delta) {
  const svc = svcById(store.data.activeService);
  const v = activeView();
  if (!svc || !v) return;
  const next = delta === 0 ? 1 : Math.min(3, Math.max(0.5, Math.round(((svc.zoom || 1) + delta) * 10) / 10));
  svc.zoom = next;
  v.webContents.setZoomFactor(next);
  store.save();
  pushState();
}

function navActive(dir) {
  const v = activeView();
  if (!v || v.webContents.isDestroyed()) return;
  const wc = v.webContents;
  if (dir === 'back') { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); }
  else if (dir === 'forward') { if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); }
  else if (dir === 'reload') wc.reload();
  else if (dir === 'hard') wc.reloadIgnoringCache();
  else if (dir === 'home') { const s = svcById(store.data.activeService); if (s) wc.loadURL(s.url).catch(() => {}); }
  else if (dir === 'devtools') wc.toggleDevTools();
}

// ---------- Riwayat pemakaian ----------
// Waktu dihitung hanya saat jendela terlihat, difokuskan, dan tidak terkunci.
let usage = null; // { id, start }
// Satu riwayat lokal. Kunci 'tamu' dipertahankan agar riwayat lama tetap terbaca.
const HIST_KEY = 'tamu';

function endUsage() {
  if (!usage) return;
  const { id, start } = usage;
  usage = null;
  const ms = Date.now() - start;
  const svc = svcById(id);
  if (!svc || ms < 1500 || !hist) return;
  const key = HIST_KEY;
  const list = hist.data.entries[key] || (hist.data.entries[key] = []);
  // Ikon tidak ikut disimpan: dulu setiap entri membawa salinan logo (puluhan KB) sehingga riwayat membengkak di RAM.
  list.push({ id, name: svc.name, url: svc.url, start, ms });
  if (list.length > 2000) list.splice(0, list.length - 2000);
  hist.save();
}

function beginUsage() {
  if (usage || locked || !win || win.isDestroyed()) return;
  if (!win.isVisible() || win.isMinimized() || !win.isFocused()) return;
  const id = store.data.activeService;
  if (id && svcById(id)) usage = { id, start: Date.now() };
}

// ---------- Kunci aplikasi ----------
function lockNow() {
  if (!store.data.lock) return false;
  endUsage();
  locked = true;
  syncViews();
  pushState();
  return true;
}

// ---------- Tray ----------
function buildTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('tray.open'), click: showWindow },
    { label: store.data.dnd ? t('pal.dndOff') : t('pal.dndOn'), click: () => setDnd(!store.data.dnd) },
    { type: 'separator' },
    { label: t('tray.quit'), click: () => { quitting = true; app.quit(); } }
  ]));
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- Jendela ----------
function createWindow() {
  const b = store.data.bounds;
  const icon = fs.existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : undefined;
  win = new BrowserWindow({
    width: b?.width || 1280, height: b?.height || 800, x: b?.x, y: b?.y,
    minWidth: 900, minHeight: 560,
    backgroundColor: '#14161a', title: 'Ruangin', icon, show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false
    }
  });
  if (b?.maximized) win.maximize();
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.webContents.on('before-input-event', (e, i) => handleShortcut(e, i));
  win.webContents.setWindowOpenHandler(({ url }) => { openExternalSafe(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  const saveBounds = () => {
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    const maximized = win.isMaximized();
    store.data.bounds = { ...(maximized ? store.data.bounds || {} : win.getBounds()), maximized };
    store.save();
  };
  win.on('resize', () => { syncViews(); saveBounds(); });
  win.on('move', saveBounds);
  win.on('blur', endUsage);
  win.on('focus', beginUsage);
  const onHidden = () => {
    endUsage();
    hiddenSince = Date.now();
    placeEmbedded();
    syncNativeFocusWatch();
    const at = hiddenSince;
    setTimeout(() => { if (hiddenSince === at && windowHidden()) trimBackground(); }, 30e3);
  };
  win.on('hide', onHidden);
  win.on('minimize', onHidden);
  win.on('show', wakeActive);
  win.on('restore', wakeActive);
  win.on('maximize', syncViews);
  win.on('unmaximize', syncViews);
  win.on('enter-full-screen', syncViews);
  win.on('leave-full-screen', syncViews);
  win.on('close', (e) => {
    if (!quitting && store.data.closeToTray && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => { win = null; });
}

// ---------- IPC ----------
function guard(handler) {
  return (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error('Pengirim tidak dikenal');
    return handler(...args);
  };
}
const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));

function cleanName(s, fallback) {
  const t = String(s ?? '').trim().slice(0, 40);
  return t || fallback;
}

function registerIpc() {
  handle('state:get', () => snapshot());
  handle('catalog:get', async () => {
    if (!catalogDone) await Promise.race([catalogReady, new Promise((r) => setTimeout(r, 8000))]);
    return CATALOG.map((c) => ({ ...c, icon: bundledIconUrl(c.type) || iconSvc.cached(c.url) }));
  });

  handle('svc:add', ({ type, name, url, keepAlive }) => {
    const entry = CATALOG.find((c) => c.type === type);
    const local = entry ? bundledIconUrl(entry.type) : null;
    if (entry && entry.native) {
      const svc = {
        id: newId(), type, native: type,
        name: cleanName(name, entry.name),
        url: '', icon: local, ...(local ? { iconSrc: 'bundled' } : {}),
        color: entry.color || colorFromName(entry.name),
        muted: false, keepAlive: keepAlive == null ? !!entry.bg : !!keepAlive, zoom: 1, css: ''
      };
      store.data.services.push(svc);
      activate(svc.id);
      return svc.id;
    }
    const finalUrl = normalizeUrl(url || entry?.url);
    if (!finalUrl) throw new Error(t('err.badUrl'));
    const svc = {
      id: newId(), type: entry ? type : 'custom',
      name: cleanName(name, entry?.name || new URL(finalUrl).hostname),
      url: finalUrl, icon: local || iconSvc.cached(finalUrl), ...(local ? { iconSrc: 'bundled' } : {}),
      color: entry?.color || colorFromName(name || finalUrl),
      // Hanya aplikasi pesan/email yang selalu aktif secara bawaan; sisanya boleh ditidurkan agar RAM lega.
      muted: false, keepAlive: keepAlive == null ? !!entry?.bg : !!keepAlive, zoom: 1, css: ''
    };
    store.data.services.push(svc);
    activate(svc.id);
    fillIcon(svc.id);
    return svc.id;
  });

  handle('svc:update', ({ id, patch }) => {
    const svc = svcById(id);
    if (!svc) throw new Error(t('err.notFound'));
    if ('name' in patch) svc.name = cleanName(patch.name, svc.name);
    if ('muted' in patch) svc.muted = !!patch.muted;
    if ('keepAlive' in patch) svc.keepAlive = !!patch.keepAlive;
    if (isNative(svc)) {
      // Aplikasi native tidak punya URL, zoom, atau CSS halaman.
      store.save();
      pushState();
      return;
    }
    if ('zoom' in patch) svc.zoom = Math.min(3, Math.max(0.5, Number(patch.zoom) || 1));
    if ('css' in patch) svc.css = String(patch.css || '').slice(0, 20000);
    let reload = false;
    if ('url' in patch) {
      const u = normalizeUrl(patch.url);
      if (!u) throw new Error(t('err.badUrl'));
      if (u !== svc.url) { svc.url = u; svc.icon = iconSvc.cached(u); delete svc.iconSrc; reload = true; fillIcon(id); }
    }
    const v = views.get(id);
    if (v && !v.webContents.isDestroyed()) {
      v.webContents.setZoomFactor(svc.zoom || 1);
      applyMute(id);
      if (reload || 'css' in patch) v.webContents.loadURL(svc.url).catch(() => {});
    } else if (svc.keepAlive) {
      // Baru dijadikan "selalu aktif" padahal sedang tidur: muat di latar supaya notifikasinya masuk lagi.
      ensureView(id);
      syncViews();
    }
    if (reload) lastUrl.delete(id);
    store.save();
    pushState();
  });

  handle('svc:sleep', (id) => {
    const svc = svcById(id);
    // Aplikasi native boleh ditidurkan walau sedang aktif: yang ditutup hanya jendelanya, datanya tetap.
    if (id === store.data.activeService && !windowHidden() && !isNative(svc)) throw new Error(t('err.sleepActive'));
    return hibernate(id);
  });
  handle('svc:sleepAll', () => {
    let n = 0;
    const runningNativeIds = nativeRunner
      ? store.data.services.filter((s) => isNative(s) && nativeRunner.isRunning(s.id)).map((s) => s.id)
      : [];
    const candidates = new Set([...views.keys(), ...runningNativeIds]);
    for (const id of candidates) {
      const svc = svcById(id);
      if (id === store.data.activeService || !svc || svc.keepAlive !== false || isBusy(id)) continue;
      if (hibernate(id)) n += 1;
    }
    return n;
  });

  // ----- Pemakaian RAM -----
  handle('perf:get', () => {
    const metrics = app.getAppMetrics();
    // KB. privateBytes (Windows) paling mendekati beban sebenarnya; di OS lain pakai working set.
    const kb = (m) => m.memory?.privateBytes || m.memory?.workingSetSize || 0;
    const byPid = new Map(metrics.map((m) => [m.pid, m]));
    const counted = new Set();
    const active = store.data.activeService;
    const apps = store.data.services.map((s) => {
      const v = views.get(s.id);
      const native = isNative(s);
      const awake = native ? !!(nativeRunner && nativeRunner.isRunning(s.id)) : !!v && !v.webContents.isDestroyed();
      let mb = 0;
      if (v && awake) {
        const pid = v.webContents.getOSProcessId();
        const m = byPid.get(pid);
        if (m && !counted.has(pid)) { mb = kb(m) / 1024; counted.add(pid); }
      } else if (native && awake && nativeRunner) {
        // Aplikasi native bukan proses Chromium, jadi RAM-nya dibaca dari sistem operasi.
        mb = embed.processMemoryMb(nativeRunner.pid(s.id)) || 0;
      }
      // RAM aplikasi native tidak termasuk hitungan Chromium di bawah.
      return { id: s.id, awake, mb, native, active: s.id === active, keepAlive: s.keepAlive !== false, busy: isBusy(s.id) };
    });
    const uiPid = win && !win.isDestroyed() ? win.webContents.getOSProcessId() : -1;
    let ui = 0, frames = 0, system = 0, total = 0;
    // RAM aplikasi native bukan bagian dari metrik Chromium, jadi ditambahkan ke total.
    const nativeMb = apps.reduce((sum, a) => sum + (a.native && a.awake ? a.mb : 0), 0);
    total += nativeMb;
    for (const m of metrics) {
      const mb = kb(m) / 1024;
      total += mb;
      if (counted.has(m.pid)) continue;
      if (m.pid === uiPid) ui += mb;
      else if (m.type === 'Tab') frames += mb; // bingkai dari situs lain di dalam aplikasi web (iklan, login, widget)
      else system += mb;
    }
    const procs = metrics.map((m) => ({ pid: m.pid, type: m.type, name: m.serviceName || m.name || '', mb: kb(m) / 1024 }));
    return { apps, ui, frames, system, total, procs, processes: metrics.length, hibernateMin: store.data.hibernateMin };
  });

  handle('svc:remove', async ({ id, clearData }) => {
    const svc = svcById(id);
    if (!svc) return;
    if (isNative(svc)) stopNative(id);
    destroyView(id);
    if (clearData) {
      const ses = sessionFor(id);
      await ses.clearStorageData().catch(() => {});
      await ses.clearCache().catch(() => {});
    }
    store.data.services = store.data.services.filter((s) => s.id !== id);
    if (store.data.activeService === id) {
      store.data.activeService = store.data.services[0]?.id || null;
      if (store.data.activeService) ensureView(store.data.activeService);
    }
    syncViews();
    store.save();
    pushState();
  });

  handle('svc:reorder', ({ ids }) => {
    if (!Array.isArray(ids)) return;
    const pos = new Map(ids.map((id, i) => [id, i]));
    const moved = store.data.services.filter((s) => pos.has(s.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id));
    let k = 0;
    store.data.services = store.data.services.map((s) => (pos.has(s.id) ? moved[k++] : s));
    store.save();
    pushState();
  });

  handle('svc:activate', (id) => activate(id));
  handle('svc:nav', (dir) => navActive(dir));

  // ----- Aplikasi native -----
  handle('native:focus', (id) => startNative(id, { manual: true }));
  handle('native:info', () => {
    const out = {};
    for (const s of store.data.services) {
      if (!isNative(s)) continue;
      out[s.id] = {
        exe: nativeRunner ? nativeRunner.exeFor(s.type) : null,
        running: !!(nativeRunner && nativeRunner.isRunning(s.id))
      };
    }
    return out;
  });

  handle('svc:clear', async (id) => {
    const svc = svcById(id);
    if (!svc) return;
    if (isNative(svc)) {
      stopNative(id);
      const workDir = nativeRunner?.workDirFor(svc.type);
      if (workDir) {
        await new Promise((r) => setTimeout(r, 400));
        try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* dipakai proses */ }
      }
      if (store.data.activeService === id) startNative(id);
      return;
    }
    const ses = sessionFor(id);
    await ses.clearStorageData().catch(() => {});
    await ses.clearCache().catch(() => {});
    views.get(id)?.webContents.loadURL(svc.url).catch(() => {});
  });

  handle('update:check', async () => (updater ? updater.check() : { status: 'disabled' }));
  handle('native:update-check', async (type) => (nativeUpdater ? nativeUpdater.check(type) : { status: 'disabled' }));
  handle('update:install', () => {
    if (!updater) return false;
    quitting = true; // jangan berhenti di tray
    const ok = updater.install();
    if (!ok) quitting = false;
    return ok;
  });

  // ----- Riwayat -----
  handle('history:get', () => {
    endUsage(); beginUsage(); // masukkan sesi yang sedang berjalan
    const list = hist.data.entries[HIST_KEY] || [];
    const agg = new Map();
    for (const e of list) {
      const a = agg.get(e.id) || { id: e.id, ms: 0, opens: 0, last: 0 };
      a.ms += e.ms; a.opens += 1; a.last = Math.max(a.last, e.start);
      a.name = e.name; a.icon = svcById(e.id)?.icon || null; a.color = svcById(e.id)?.color;
      agg.set(e.id, a);
    }
    return {
      stats: [...agg.values()].sort((a, b) => b.ms - a.ms),
      recent: list.slice(-100).reverse().map((e) => ({ ...e, icon: svcById(e.id)?.icon || null, color: svcById(e.id)?.color }))
    };
  });
  handle('history:clear', () => {
    endUsage();
    delete hist.data.entries[HIST_KEY];
    hist.save();
    beginUsage();
  });

  handle('dnd:set', (on) => setDnd(on));
  handle('overlay:set', (open) => { overlayOpen = !!open; syncViews(); });

  handle('settings:set', (patch) => {
    if (['system', 'light', 'dark'].includes(patch.theme)) store.data.theme = patch.theme;
    if ('closeToTray' in patch) store.data.closeToTray = !!patch.closeToTray;
    if ('launchAtLogin' in patch) {
      store.data.launchAtLogin = !!patch.launchAtLogin;
      app.setLoginItemSettings({ openAtLogin: store.data.launchAtLogin });
    }
    if ('hibernateMin' in patch && HIBERNATE_CHOICES.includes(Number(patch.hibernateMin))) {
      store.data.hibernateMin = Number(patch.hibernateMin);
    }
    if ('spellcheck' in patch) {
      store.data.spellcheck = !!patch.spellcheck;
      for (const id of views.keys()) sessionFor(id).setSpellCheckerEnabled(store.data.spellcheck);
    }
    if ('speedMode' in patch) store.data.speedMode = !!patch.speedMode;
    if ('hardwareAccel' in patch) { store.data.hardwareAccel = !!patch.hardwareAccel; store.data.gpuChosen = true; } // berlaku setelah mulai ulang
    if (I18N.LANGS.includes(patch.lang) && patch.lang !== store.data.lang) {
      store.data.lang = patch.lang;
      t = I18N.make(patch.lang);
      buildTray();
      updateAggregate();
    }
    store.save();
    pushState();
  });

  handle('lock:set', ({ pin, current }) => {
    if (!/^\d{4,12}$/.test(String(pin))) throw new Error(t('err.pinFormat'));
    if (store.data.lock && !verifyPin(current, store.data.lock)) throw new Error(t('err.pinOld'));
    store.data.lock = hashPin(pin);
    store.save();
    pushState();
  });
  handle('lock:remove', ({ pin }) => {
    if (store.data.lock && !verifyPin(pin, store.data.lock)) throw new Error(t('err.pin'));
    store.data.lock = null;
    locked = false;
    syncViews();
    store.save();
    pushState();
  });
  handle('lock:now', () => lockNow());
  handle('lock:unlock', ({ pin }) => {
    if (Date.now() < lockedUntil) return { ok: false, wait: Math.ceil((lockedUntil - Date.now()) / 1000) };
    if (!store.data.lock || verifyPin(pin, store.data.lock)) {
      failedUnlocks = 0;
      locked = false;
      syncViews();
      beginUsage();
      pushState();
      return { ok: true };
    }
    failedUnlocks += 1;
    if (failedUnlocks >= 5) { lockedUntil = Date.now() + 30000; failedUnlocks = 0; }
    return { ok: false, wait: Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000)) };
  });
}

// ---------- Mulai ----------
function start() {
  app.setAppUserModelId('com.ruangin.app');
  cleanupTempFiles(app.getPath('userData'));
  store = new Store(path.join(app.getPath('userData'), 'config.json'), DEFAULTS);
  hist = new Store(path.join(app.getPath('userData'), 'history.json'), { entries: {} });
  // Riwayat versi lama menyimpan salinan logo di setiap entri; buang supaya file dan RAM kembali kecil.
  let slimmed = false;
  for (const list of Object.values(hist.data.entries || {})) {
    for (const e of list) if ('icon' in e) { delete e.icon; slimmed = true; }
  }
  // Fitur akun Google sudah dihapus: riwayat per akun digabung jadi satu riwayat lokal.
  const keys = Object.keys(hist.data.entries || {});
  if (keys.some((k) => k !== HIST_KEY)) {
    const merged = keys.flatMap((k) => hist.data.entries[k] || []).sort((a, b) => a.start - b.start).slice(-2000);
    hist.data.entries = { [HIST_KEY]: merged };
    slimmed = true;
  }
  if (slimmed) hist.save();
  if ('account' in store.data || 'oauth' in store.data) {
    delete store.data.account;
    delete store.data.oauth;
    store.save();
  }
  if (!HIBERNATE_CHOICES.includes(Number(store.data.hibernateMin))) store.data.hibernateMin = DEFAULTS.hibernateMin;
  // Pilihan GPU yang belum pernah diubah pengguna (termasuk "nyala" bawaan versi lama) ikut bawaan baru: mati.
  if (!store.data.gpuChosen && store.data.hardwareAccel !== false) { store.data.hardwareAccel = false; store.save(); }
  // Bahasa: pengguna lama (sudah punya konfigurasi) tetap bahasa Indonesia; instalasi baru mengikuti bahasa Windows.
  if (!I18N.LANGS.includes(store.data.lang)) {
    const fresh = !Object.keys(EARLY).length;
    store.data.lang = fresh && !/^id\b/i.test(app.getLocale()) ? 'en' : 'id';
    store.save();
  }
  t = I18N.make(store.data.lang);
  iconSvc = createIconService({ net, nativeImage, cacheDir: path.join(app.getPath('userData'), 'icons') });
  // Aplikasi native (sidecar): exe dicari di folder unduhan data pengguna, lalu resources/ (paket)
  // atau vendor/ (kode sumber). Bila belum ada, exe diunduh dari rilis resmi.
  nativeRunner = createRunner({
    rootDir: path.join(__dirname, '..'),
    resourcesPath: app.isPackaged ? process.resourcesPath : null,
    nativeRoot: path.join(app.getPath('userData'), 'native'),
    onExit: (id) => { detachEmbedded(id); nativeRt(id, { running: false }); pushState(); }
  });
  // Migrasi layanan ZapFast lama ke WhatsApp Web yang dioptimasi, dan rapikan ikon alamat web.
  let migrated = false;
  for (const sv of store.data.services) {
    if (sv.type === 'zapfast') {
      sv.type = 'whatsapp';
      delete sv.native;
      sv.url = 'https://web.whatsapp.com';
      sv.color = '#25D366';
      sv.icon = null;
      delete sv.iconSrc;
      migrated = true;
    }
    if (sv.type === 'telegram' && (sv.native || !sv.url)) {
      delete sv.native;
      sv.url = 'https://web.telegram.org/k/';
      sv.color = '#2a8fc7';
      sv.icon = bundledIconUrl('telegram');
      sv.iconSrc = 'bundled';
      migrated = true;
    }
    if (sv.icon && !sv.icon.startsWith('data:') && !sv.icon.startsWith('../assets/logos/')) { sv.icon = null; delete sv.iconSrc; }
    const local = bundledIconUrl(sv.type);
    if (local && (sv.iconSrc !== 'bundled' || sv.icon !== local)) {
      sv.icon = local;
      sv.iconSrc = 'bundled';
      migrated = true;
    } else if (!sv.icon && sv.url) {
      sv.icon = iconSvc.cached(sv.url);
    }
    if (!store.data.telegramLazyMigrated && sv.type === 'telegram' && sv.keepAlive !== false) {
      sv.keepAlive = false;
      migrated = true;
    }
  }
  if (!store.data.telegramLazyMigrated) {
    store.data.telegramLazyMigrated = true;
    migrated = true;
  }
  if (migrated) store.save();
  catalogReady = prefetchCatalog();
  updater = createUpdater({
    autoUpdater: app.isPackaged ? require('electron-updater').autoUpdater : null,
    feed: loadFeed(path.join(__dirname, 'update-config.json')),
    enabled: app.isPackaged,
    currentVersion: app.getVersion(),
    onState: () => pushState(),
    notifyReady: (v) => {
      if (Notification.isSupported() && !store.data.dnd) {
        const n = new Notification({ title: t('upd.notifTitle'), body: t('upd.notifBody', { v }) });
        n.on('click', showWindow);
        n.show();
      }
    }
  });
  updater.start();
  // Aplikasi native ikut diperbarui sendiri: ZapFast (WhatsApp) diperiksa 30 detik setelah
  // dibuka lalu tiap 6 jam. Versi baru diunduh di latar belakang dan dipasang saat aplikasi
  // itu tidak berjalan, jadi tidak perlu memasang ulang Ruangin.
  nativeUpdater = createNativeUpdater({
    runner: nativeRunner,
    nativeRoot: path.join(app.getPath('userData'), 'native'),
    tools: { download: downloadFile, getText: fetchText, getJson: fetchJson },
    isRunning: (type) => store.data.services.some((s) => s.type === type && nativeRunner.isRunning(s.id)),
    busy: () => installing.size > 0,
    onState: () => pushState(),
    notify: (type, version) => {
      if (!Notification.isSupported() || store.data.dnd) return;
      const name = CATALOG.find((c) => c.type === type)?.name || type;
      const n = new Notification({ title: t('native.updTitle'), body: t('native.updBody', { name, v: version }) });
      n.on('click', showWindow);
      n.show();
    }
  });
  if (store.data.services.some(isNative)) nativeUpdater.start();
  Menu.setApplicationMenu(null);
  locked = !!store.data.lock;

  // Instalasi baru langsung berisi dua aplikasi bawaan: WhatsApp Web (dioptimasi) dan Telegram Desktop resmi.
  if (!store.data.services.length && !store.data.seeded) {
    for (const entry of CATALOG) {
      const local = bundledIconUrl(entry.type);
      const svc = {
        id: newId(),
        type: entry.type,
        name: entry.name,
        url: entry.native ? '' : entry.url,
        icon: local || (entry.native ? null : iconSvc.cached(entry.url)),
        ...(local ? { iconSrc: 'bundled' } : {}),
        color: entry.color,
        muted: false,
        keepAlive: !!entry.bg,
        zoom: 1,
        css: ''
      };
      if (entry.native) svc.native = entry.native;
      store.data.services.push(svc);
    }
    store.data.activeService = store.data.services[0]?.id || null;
    store.data.seeded = true;
    store.save();
  }

  createWindow();
  registerIpc();

  // Jika monitor berganti atau skalanya berubah, jendela native ditempatkan ulang.
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) {
    screen.on(ev, () => syncViews());
  }

  try {
    if (fs.existsSync(ICON_PATH)) {
      tray = new Tray(nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 }));
      tray.on('click', showWindow);
      buildTray();
    }
  } catch (err) {
    console.error('Tray tidak tersedia:', err.message);
  }

  win.webContents.once('did-finish-load', () => {
    const { services, activeService } = store.data;
    const first = svcById(activeService) || services[0];
    if (first) {
      store.data.activeService = first.id;
      ensureView(first.id);
    }
    syncViews();
    // Aplikasi lain dimuat bertahap supaya notifikasinya tetap hidup tanpa membebani CPU saat startup.
    services.filter((s) => s.id !== first?.id && s.keepAlive !== false).forEach((s, i) => {
      setTimeout(() => { if (svcById(s.id)) { ensureView(s.id); syncViews(); } }, 800 * (i + 1));
    });
    pushState();
    beginUsage();
    for (const sv of store.data.services) fillIcon(sv.id);
  });
  setInterval(sweepIdle, 60e3);
  setInterval(trimBackground, 5 * 60e3);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => {
    quitting = true;
    endUsage();
    hist?.flush();
    store?.flush();
    clearInterval(nativeShortcutTimer);
    setNativeShortcuts(false);
    for (const id of [...embedded.keys()]) detachEmbedded(id);
    nativeRunner?.stopAll();
  });
  app.on('window-all-closed', () => { if (quitting || !tray) app.quit(); });
  app.on('activate', showWindow);
  app.whenReady().then(start);
}
