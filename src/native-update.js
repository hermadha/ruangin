'use strict';
// Pembaruan aplikasi native (sidecar) tanpa memasang ulang Ruangin.
//
// Alurnya: tanya rilis terbaru di GitHub -> bandingkan dengan versi yang terpasang ->
// unduh + periksa checksum ke folder sementara (<nativeRoot>/.staging) -> begitu aplikasi
// itu tidak sedang berjalan, exe-nya ditukar. Bila sedang berjalan, pertukaran ditunda
// sampai aplikasi itu ditutup atau Ruangin dibuka lagi, karena Windows mengunci exe
// yang sedang dipakai. Dengan begitu pembaruan ZapFast (WhatsApp) ikut mengalir lewat
// pembaruan otomatis Ruangin, bukan menunggu pengguna memasang ulang.
const fs = require('fs');
const path = require('path');
const { NATIVE_APPS, MARKER, nativeForType, latestFromApi, cmpVersion, installedVersion, hasExe } = require('./native-apps');

const HOUR = 3600_000;

function stagingRoot(nativeRoot) {
  return path.join(nativeRoot, '.staging');
}

/** Folder sementara untuk satu versi rilis aplikasi, mis. .staging/zapfast-0.21.4. */
function stagingDir(nativeRoot, def, version) {
  return path.join(stagingRoot(nativeRoot), `${def.key}-${version}`);
}

/**
 * Unduhan yang sudah siap dipasang untuk aplikasi ini (versi tertinggi), atau null.
 * Isinya hanya dianggap siap bila exe hasil ekstraksi benar-benar ada.
 */
function stagedUpdate(nativeRoot, def) {
  let entries = [];
  try { entries = fs.readdirSync(stagingRoot(nativeRoot), { withFileTypes: true }); } catch { return null; }
  const rel = def.exeRel || def.exe;
  let best = null;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(`${def.key}-`)) continue;
    const version = entry.name.slice(def.key.length + 1);
    if (!/^\d+(\.\d+)*$/.test(version)) continue;
    const dir = path.join(stagingRoot(nativeRoot), entry.name);
    if (!fs.existsSync(path.join(dir, rel))) continue;
    if (!best || cmpVersion(version, best.version) > 0) best = { version, dir };
  }
  return best;
}

/**
 * Tukar exe (atau folder aplikasi ber-tree seperti Telegram/) terpasang dengan hasil unduhan
 * di folder sementara. Versi lama disimpan sebagai `.old` selama penyalinan; bila gagal,
 * versi lama dikembalikan dan folder data akun (mis. `data/`) tidak disentuh.
 */
function applyStaged({ def, dir, stagedDir: staged }) {
  const rel = def.exeRel || def.exe;
  const src = path.join(staged, rel);
  if (!fs.existsSync(src)) throw new Error('nostage');
  const parts = String(rel).split(/[\\/]+/).filter(Boolean);

  if (def.keepTree && parts.length > 1) {
    const topSub = parts[0];
    const stagedSub = path.join(staged, topSub);
    const dstSub = path.join(dir, topSub);
    const backupSub = `${dstSub}.old`;
    fs.mkdirSync(dir, { recursive: true });
    const hadOld = fs.existsSync(dstSub);
    if (hadOld) {
      try { fs.rmSync(backupSub, { recursive: true, force: true }); } catch { /* sisa percobaan sebelumnya */ }
      fs.renameSync(dstSub, backupSub);
    }
    try {
      fs.cpSync(stagedSub, dstSub, { recursive: true });
    } catch (err) {
      try { fs.rmSync(dstSub, { recursive: true, force: true }); } catch { /* bersihkan parsial */ }
      if (hadOld) { try { fs.renameSync(backupSub, dstSub); } catch { /* biarkan .old */ } }
      throw err;
    }
    try { fs.copyFileSync(path.join(staged, MARKER), path.join(dir, MARKER)); } catch { /* penanda opsional */ }
    try { fs.rmSync(backupSub, { recursive: true, force: true }); } catch { /* masih terkunci sebentar */ }
    fs.rmSync(staged, { recursive: true, force: true });
    return path.join(dir, rel);
  }

  const dst = path.join(dir, rel);
  const backup = `${dst}.old`;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const hadOld = fs.existsSync(dst);
  if (hadOld) {
    try { fs.rmSync(backup, { force: true }); } catch { /* sisa percobaan sebelumnya */ }
    fs.renameSync(dst, backup);
  }
  try {
    fs.copyFileSync(src, dst);
  } catch (err) {
    if (hadOld) { try { fs.renameSync(backup, dst); } catch { /* biarkan .old */ } }
    throw err;
  }
  try { fs.copyFileSync(path.join(staged, MARKER), path.join(dir, MARKER)); } catch { /* penanda opsional */ }
  try { fs.rmSync(backup, { force: true }); } catch { /* masih terkunci sebentar */ }
  fs.rmSync(staged, { recursive: true, force: true });
  return dst;
}

const shortError = (err) => String(err && err.message ? err.message : err).split('\n')[0].slice(0, 120);

/**
 * Pengelola pembaruan aplikasi native.
 * runner: createRunner(); tools: { download, getText, getJson } dari proses utama;
 * isRunning(type): apakah aplikasi itu sedang berjalan; busy(): unduhan lain sedang jalan;
 * notify(type, version) dipanggil setelah versi baru benar-benar terpasang.
 */
function createNativeUpdater({
  runner, nativeRoot, tools = {}, isRunning, busy, onState, notify,
  firstCheckMs = 30_000, everyMs = 6 * HOUR
} = {}) {
  const states = new Map();
  const timers = [];
  const types = Object.keys(NATIVE_APPS).filter((type) => NATIVE_APPS[type].release && NATIVE_APPS[type].release.api);

  const set = (key, patch) => {
    const next = { status: 'idle', ...(states.get(key) || {}), ...patch };
    states.set(key, next);
    onState?.(key, next);
    return next;
  };

  function dirFor(def) {
    return path.join(nativeRoot, def.dir);
  }

  /**
   * Pasang unduhan yang tertunda bila aplikasi tidak sedang berjalan.
   * Dipanggil saat memulai aplikasi native dan pada pemeriksaan berkala.
   */
  function applyIfIdle(type) {
    const def = nativeForType(type);
    if (!def || !nativeRoot) return false;
    const staged = stagedUpdate(nativeRoot, def);
    if (!staged) return false;
    if (isRunning?.(type)) return false;
    const dir = dirFor(def);
    const current = installedVersion(def, dir);
    // Versi terpasang sudah sama atau lebih baru (mis. dipasang manual): buang unduhan lama.
    if (current && cmpVersion(staged.version, current) <= 0) {
      fs.rmSync(staged.dir, { recursive: true, force: true });
      set(type, { status: 'current', current });
      return false;
    }
    try {
      applyStaged({ def, dir, stagedDir: staged.dir });
    } catch (err) {
      set(type, { status: 'error', error: shortError(err) });
      return false;
    }
    set(type, { status: 'applied', current: staged.version, next: undefined, percent: 100, appliedAt: Date.now() });
    notify?.(type, staged.version);
    return true;
  }

  /** Periksa satu aplikasi, unduh versi baru bila ada, lalu pasang bila tidak sedang berjalan. */
  async function check(type) {
    const def = nativeForType(type);
    if (!def || !def.release || !def.release.api || !nativeRoot) return { status: 'disabled' };
    if (typeof tools.getJson !== 'function') return set(type, { status: 'disabled', error: 'noJson' });
    if (busy?.()) return set(type, { status: 'busy' });

    const prev = states.get(type) || {};
    if (prev.status === 'checking' || prev.status === 'downloading') return prev;

    set(type, { status: 'checking', error: undefined });
    let latest;
    try {
      latest = latestFromApi(await tools.getJson(def.release.api), def);
    } catch (err) {
      return set(type, { status: 'error', error: shortError(err) });
    }
    if (!latest) return set(type, { status: 'error', error: 'noRelease' });

    const dir = dirFor(def);
    let current = installedVersion(def, dir);
    if (!current && !hasExe(def, dir)) {
      // Belum ada unduhan di folder data, tetapi exe bawaan installer (resources/native atau
      // vendor/) dipakai: versinya adalah versi yang dipatok katalog. Tanpa ini pengguna
      // installer tidak pernah diperbarui, dan versi yang sama tidak perlu diunduh ulang.
      const exe = runner?.exeFor?.(type);
      if (exe && path.resolve(exe) !== path.resolve(path.join(dir, def.exeRel || def.exe))) {
        current = def.release.version;
      } else {
        // Aplikasi yang belum pernah dipasang ditangani pemasangan biasa (unduh sekali saat
        // dipakai), bukan pembaruan: jangan unduh di latar belakang untuk aplikasi yang tidak dipakai.
        return set(type, { status: 'absent', checkedAt: Date.now() });
      }
    }
    if (current && cmpVersion(current, latest.version) >= 0) {
      // Unduhan tertunda untuk versi lama tidak berguna lagi.
      if (stagedUpdate(nativeRoot, def)) applyIfIdle(type);
      return set(type, { status: 'current', current, next: undefined, checkedAt: Date.now() });
    }

    set(type, { status: 'downloading', current, next: latest.version, percent: 0 });
    const stage = stagingDir(nativeRoot, def, latest.version);
    try {
      await runner.install(type, {
        ...tools,
        // Cukup segarkan UI saat persennya berubah, bukan setiap potongan data.
        onProgress: (p) => {
          const pct = Math.round(Math.max(0, Math.min(1, p || 0)) * 100);
          if (pct === (states.get(type) || {}).percent) return;
          set(type, { percent: pct });
        }
      }, { release: latest, dir: stage });
    } catch (err) {
      // Unduhan yang gagal tidak boleh meninggalkan folder setengah jadi.
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* sudah bersih */ }
      return set(type, { status: 'error', next: latest.version, error: shortError(err) });
    }

    set(type, { status: 'ready', next: latest.version, percent: 100 });
    applyIfIdle(type);
    return states.get(type);
  }

  /** Periksa semua aplikasi native yang punya sumber rilis. */
  async function checkAll() {
    const out = {};
    for (const type of types) out[type] = await check(type);
    return out;
  }

  function start() {
    if (!nativeRoot || !types.length) return;
    setTimeout(() => { for (const type of types) check(type); }, firstCheckMs).unref?.();
    const timer = setInterval(() => {
      for (const type of types) { if (!applyIfIdle(type)) check(type); }
    }, everyMs);
    timer.unref?.();
    timers.push(timer);
  }

  function stop() {
    for (const timer of timers) clearInterval(timer);
    timers.length = 0;
  }

  return {
    start, stop, check, checkAll, applyIfIdle,
    types,
    get state() { return Object.fromEntries(states); }
  };
}

module.exports = { createNativeUpdater, stagedUpdate, applyStaged, stagingDir, stagingRoot };
