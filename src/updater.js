'use strict';
/**
 * Pembaruan otomatis. Memeriksa saat aplikasi dibuka dan berkala, mengunduh di latar belakang,
 * lalu memberi tahu pengguna dan memasang saat aplikasi dimulai ulang (atau saat ditutup).
 * `autoUpdater` disuntikkan agar mudah diuji.
 */
const fs = require('fs');

const HOUR = 3600_000;

/** Baca src/update-config.json. Hasil null berarti sumber pembaruan belum diisi. */
function loadFeed(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (c.provider === 'github' && /^[\w.-]+$/.test(c.owner || '') && /^[\w.-]+$/.test(c.repo || '')) {
      return { provider: 'github', owner: c.owner, repo: c.repo };
    }
    if (c.provider === 'generic' && /^https:\/\/[^\s]+$/.test(c.url || '')) {
      return { provider: 'generic', url: c.url.replace(/\/?$/, '/') };
    }
  } catch { /* belum ada atau rusak */ }
  return null;
}

function createUpdater({ autoUpdater, feed, enabled, currentVersion, onState, notifyReady, firstCheckMs = 20_000, everyMs = 4 * HOUR }) {
  let state = { status: 'idle', version: currentVersion };
  let timer = null;
  let started = false;
  const set = (patch) => { state = { ...state, ...patch }; onState?.(state); };

  const reason = !enabled ? 'dev' : !feed ? 'nofeed' : null;
  if (reason) state = { status: 'disabled', reason, version: currentVersion };

  if (!reason) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    try { autoUpdater.setFeedURL(feed); } catch (e) { state = { status: 'disabled', reason: 'nofeed', version: currentVersion, error: String(e.message || e) }; }
    autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: undefined }));
    autoUpdater.on('update-available', (i) => set({ status: 'downloading', next: i.version, percent: 0 }));
    autoUpdater.on('update-not-available', () => set({ status: 'current', next: undefined, checkedAt: Date.now() }));
    autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', (i) => {
      set({ status: 'ready', next: i.version, percent: 100 });
      notifyReady?.(i.version);
    });
    autoUpdater.on('error', (e) => set({ status: 'error', error: String(e && e.message ? e.message : e).split('\n')[0].slice(0, 200) }));
  }

  const usable = () => state.status !== 'disabled';

  async function check() {
    if (!usable() || ['checking', 'downloading', 'ready'].includes(state.status)) return state;
    try { await autoUpdater.checkForUpdates(); } catch (e) { set({ status: 'error', error: String(e.message || e).split('\n')[0].slice(0, 200) }); }
    return state;
  }

  function start() {
    if (started || !usable()) return;
    started = true;
    setTimeout(check, firstCheckMs).unref?.();
    timer = setInterval(check, everyMs);
    timer.unref?.();
  }

  function install() {
    if (state.status !== 'ready') return false;
    autoUpdater.quitAndInstall(false, true);
    return true;
  }

  return { start, check, install, get state() { return state; }, stop() { clearInterval(timer); } };
}

module.exports = { createUpdater, loadFeed };
