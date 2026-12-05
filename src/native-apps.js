'use strict';
// Aplikasi native (sidecar): program desktop yang dijalankan Ruangin sebagai proses anak,
// bukan halaman web di dalam WebContentsView. Yang pertama adalah ZapFast, klien WhatsApp
// native (Rust) dari github.com/crmne/zapfast.
//
// ZapFast hanya boleh berjalan satu instance per pengguna; membuka exe-nya lagi saat sudah
// berjalan akan memunculkan jendela yang ada (protokol single-instance bawaan ZapFast),
// jadi "buka jendela" cukup dengan menjalankan exe sekali lagi.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

/** Alamat dasar aset rilis GitHub: https://github.com/<owner/repo>/releases/download/v<versi>. */
function releaseBase(repo, version) {
  return `https://github.com/${repo}/releases/download/v${String(version).replace(/^v/i, '')}`;
}

/** Daftar aplikasi native yang dikenal. Kunci = `type` di katalog. */
const NATIVE_APPS = {
  zapfast: {
    key: 'zapfast',
    exe: 'zapfast.exe',
    // Path exe relatif terhadap folder aplikasi; ZapFast berupa satu exe di akar folder.
    exeRel: 'zapfast.exe',
    dir: 'zapfast',
    // Hanya exe yang disimpan setelah ekstraksi; sisanya (zip, folder pembungkus) dibuang.
    keepTree: false,
    // --start-hidden sengaja tidak dipakai: jendela ZapFast adalah tempat melihat chat.
    args: [],
    // Rilis resmi yang diunduh saat exe belum ada di komputer.
    release: {
      version: '0.21.3',
      base: 'https://github.com/crmne/zapfast/releases/download/v0.21.3',
      zip: 'zapfast-v0.21.3-x86_64-pc-windows-msvc.zip',
      checksums: 'checksums.txt',
      // Pembaruan otomatis: rilis terbaru dibaca dari GitHub, lalu aset zip Windows
      // dipilih dari namanya. Tanpa `api`, aplikasi ini hanya dipasang sekali.
      repo: 'crmne/zapfast',
      api: 'https://api.github.com/repos/crmne/zapfast/releases/latest',
      asset: 'zapfast-v{version}-x86_64-pc-windows-msvc.zip',
      assetPattern: 'x86_64-pc-windows-msvc\\.zip$'
    }
  },
  telegram: {
    key: 'telegram',
    exe: 'Telegram.exe',
    // Rilis portable Telegram berupa folder "Telegram/" berisi exe dan modul pendampingnya.
    exeRel: path.join('Telegram', 'Telegram.exe'),
    dir: 'telegram',
    keepTree: true,
    // -workdir membuat data akun tersimpan di folder aplikasi, bukan di %APPDATA% pengguna.
    args: ['-workdir', '{dir}/data'],
    release: {
      version: '7.5.0',
      base: 'https://github.com/telegramdesktop/tdesktop/releases/download/v7.5.0',
      zip: 'td-portable-win-x64-7.5.0.zip',
      checksums: null
    }
  }
};

/** Definisi aplikasi native untuk sebuah `type`, atau null untuk aplikasi web biasa. */
function nativeForType(type) {
  return Object.prototype.hasOwnProperty.call(NATIVE_APPS, type) ? NATIVE_APPS[type] : null;
}

/**
 * Lokasi exe yang dicoba, berurutan: override pengembang, folder unduhan di data pengguna,
 * `extraResources` saat dipaketkan, lalu `vendor/` saat dijalankan dari kode sumber.
 */
function candidates(def, opts = {}) {
  const list = [];
  const rel = def.exeRel || def.exe;
  if (process.env.RUANGIN_NATIVE_EXE) list.push(process.env.RUANGIN_NATIVE_EXE);
  if (opts.exePath) list.push(opts.exePath);
  if (opts.nativeRoot) list.push(path.join(opts.nativeRoot, def.dir, rel));
  if (opts.resourcesPath) list.push(path.join(opts.resourcesPath, 'native', def.dir, rel));
  if (opts.rootDir) list.push(path.join(opts.rootDir, 'vendor', def.dir, rel));
  return list;
}

/** Path exe yang benar-benar ada, atau null bila belum dipasang. */
function resolveExe(def, opts = {}) {
  for (const p of candidates(def, opts)) {
    try {
      if (p && fs.statSync(p).isFile()) return p;
    } catch { /* coba kandidat berikutnya */ }
  }
  return null;
}

/** Alamat unduhan untuk satu berkas rilis. */
function releaseUrl(def, name) {
  return def.release ? `${def.release.base}/${name}` : null;
}

/** "v0.21.3" -> [0, 21, 3]; bagian yang bukan angka diabaikan. */
function versionParts(v) {
  return String(v || '').trim().replace(/^v/i, '').split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
}

/** Bandingkan dua versi rilis: -1 (a lebih lama), 0 (sama), 1 (a lebih baru). */
function cmpVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const diff = (x[i] || 0) - (y[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/** Deskriptor rilis untuk satu versi tertentu (unduhan + checksum), atau null. */
function releaseFor(def, version) {
  const r = def && def.release;
  if (!r) return null;
  const v = String(version || r.version || '').trim().replace(/^v/i, '');
  if (!/^\d+(\.\d+)*$/.test(v)) return null;
  if (v === r.version) return r;
  if (!r.repo || !r.asset) return null;
  return { ...r, version: v, zip: r.asset.replace('{version}', v), base: releaseBase(r.repo, v) };
}

/** Rilis terbaru dari JSON GitHub `/releases/latest`, atau null bila tak ada aset yang cocok. */
function latestFromApi(json, def) {
  const r = def && def.release;
  const tag = String(json && json.tag_name || '').trim().replace(/^v/i, '');
  if (!r || !r.repo || !/^\d+(\.\d+)*$/.test(tag)) return null;
  const names = (json.assets || []).map((a) => String(a && a.name || ''));
  const pattern = new RegExp(r.assetPattern || '');
  // Hanya aset yang benar-benar ada di rilis itu; rilis tanpa zip Windows dilewati.
  const zip = names.find((n) => pattern.test(n));
  if (!zip) return null;
  return { ...r, version: tag, zip, base: releaseBase(r.repo, tag) };
}

/** Nama berkas penanda versi yang benar-benar terpasang di sebuah folder aplikasi. */
const MARKER = 'installed.json';

function markerFile(dir) {
  return path.join(dir, MARKER);
}

/** Isi penanda versi terpasang, atau null. */
function readInstalled(dir) {
  try {
    const info = JSON.parse(fs.readFileSync(markerFile(dir), 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch { return null; }
}

function writeInstalled(dir, info) {
  try {
    fs.writeFileSync(markerFile(dir), JSON.stringify({ ...info, at: Date.now() }, null, 2));
  } catch { /* penanda hanya dipakai pembaruan; kegagalan menulisnya tidak fatal */ }
}

/**
 * Versi yang tercatat terpasang di folder aplikasi, atau null bila belum pernah dicatat.
 * Exe dari versi lama bisa ada tanpa penanda; pemanggil memakai null itu untuk memutuskan
 * apakah perlu memastikan versinya sekali (lihat src/native-update.js).
 */
function installedVersion(def, dir) {
  const info = readInstalled(dir);
  return info && info.version ? String(info.version) : null;
}

/** Apakah exe aplikasi ini sudah ada di folder terpasang. */
function hasExe(def, dir) {
  try { return fs.statSync(path.join(dir, def.exeRel || def.exe)).isFile(); } catch { return false; }
}

/** Baris "<sha256>  <nama berkas>" dari checksums.txt -> hash untuk berkas itu (atau null). */
function parseChecksums(text, file) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === file) return m[1].toLowerCase();
  }
  return null;
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Cari sebuah berkas di dalam folder (zip rilis membungkus exe dalam satu subfolder). */
function findFile(dir, name) {
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.toLowerCase() === name.toLowerCase()) return p;
    }
  }
  return null;
}

/** Ekstrak zip memakai tar bawaan Windows 10/11; cadangannya PowerShell Expand-Archive. */
function extractZip(zipPath, dir) {
  const tar = spawn('tar', ['-xf', zipPath, '-C', dir], { stdio: 'ignore', windowsHide: true });
  return new Promise((resolve) => {
    tar.on('error', () => resolve(false));
    tar.on('exit', (code) => resolve(code === 0));
  }).then((ok) => {
    if (ok) return true;
    const ps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`],
    { stdio: 'ignore', windowsHide: true });
    return new Promise((resolve) => {
      ps.on('error', () => resolve(false));
      ps.on('exit', (code) => resolve(code === 0));
    });
  });
}

/**
 * Pembuat pengelola proses. Satu instance dipakai proses utama Ruangin.
 * onExit(id, info) dipanggil saat aplikasi native berhenti (termasuk saat ditutup pengguna).
 * onProgress(id, fraction) dipanggil selama unduhan pemasangan.
 */
function createRunner({ rootDir, resourcesPath, nativeRoot, onExit, onProgress } = {}) {
  const procs = new Map(); // id layanan -> ChildProcess
  const opts = { rootDir, resourcesPath, nativeRoot };
  function installDirFor(def) {
    return path.join(opts.nativeRoot || opts.rootDir || '.', def.dir);
  }

  /** Argumen peluncuran; {dir} diganti folder aplikasi (mis. -workdir Telegram). */
  function argsFor(def) {
    const dir = installDirFor(def);
    return (def.args || []).map((a) => String(a).replace('{dir}', dir));
  }

  function exeFor(type) {
    const def = nativeForType(type);
    return def ? resolveExe(def, opts) : null;
  }

  function isRunning(id) {
    return procs.has(id);
  }

  function pid(id) {
    return procs.get(id)?.pid || null;
  }

  /** Jalankan aplikasi native untuk layanan `id`. Melempar Error('missing') bila exe tidak ada. */
  function start(id, type) {
    if (procs.has(id)) return { pid: procs.get(id).pid, spawned: false };
    const def = nativeForType(type);
    if (!def) throw new Error('missing');
    const exe = resolveExe(def, opts);
    if (!exe) throw new Error('missing');
    const child = spawn(exe, argsFor(def), {
      detached: true,          // tidak ikut mati saat jendela utama Ruangin ditutup ke tray
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
    procs.set(id, child);
    const done = (info) => {
      if (procs.get(id) !== child) return;
      procs.delete(id);
      onExit?.(id, { ...info, type });
    };
    child.once('error', (err) => done({ reason: 'error', error: err.message }));
    child.once('exit', (code, signal) => done({ reason: 'exit', code, signal }));
    return { pid: child.pid, spawned: true };
  }

  /**
   * Minta instance yang sudah berjalan memunculkan jendelanya: cukup jalankan exe sekali lagi,
   * karena aplikasi native (ZapFast) memakai kunci single-instance dan meneruskan permintaan
   * "show" ke proses yang memegang kunci. Proses kedua keluar sendiri, jadi tidak dilacak.
   */
  function surface(type) {
    const def = nativeForType(type);
    if (!def) return false;
    const exe = resolveExe(def, opts);
    if (!exe) return false;
    try {
      const child = spawn(exe, argsFor(def), { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  /** Tutup aplikasi native. Paksa dengan taskkill bila belum berhenti. */
  function stop(id) {
    const child = procs.get(id);
    if (!child) return false;
    try {
      if (process.platform === 'win32' && child.pid) {
        // taskkill menutup seluruh pohon proses anak (mis. WebView/updater ZapFast).
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        child.kill('SIGTERM');
      }
    } catch { /* proses sudah hilang */ }
    return true;
  }

  function stopAll() {
    for (const id of [...procs.keys()]) stop(id);
  }

  /**
   * Unduh dan pasang exe rilis resmi ke `options.dir` (bawaan: folder aplikasi).
   * tools: { download(url, dest, onProgress), getText(url), extract(zip, dir) } disediakan
   * proses utama karena hanya di sana tersedia Electron `net`; `extract` opsional untuk uji.
   * options: { release, dir } — `release` dipakai pembaruan untuk memasang versi lain ke
   * folder sementara tanpa menyentuh exe yang sedang berjalan.
   */
  async function install(type, tools = {}, options = {}) {
    const def = nativeForType(type);
    const release = options.release || (def && def.release);
    if (!def || !release) throw new Error('noRelease');
    if (!opts.nativeRoot && !options.dir) throw new Error('noNativeRoot');
    const dir = options.dir || installDirFor(def);
    const { download, getText } = tools;
    if (typeof download !== 'function') throw new Error('noDownload');
    const report = tools.onProgress || onProgress;
    const source = { release };

    fs.mkdirSync(dir, { recursive: true });
    const zipPath = path.join(dir, release.zip);
    await download(releaseUrl(source, release.zip), zipPath, (p) => report?.(p));

    // Checksum resmi memastikan berkas yang diunduh utuh dan memang dari rilis itu.
    if (typeof getText === 'function' && release.checksums) {
      let expected = null;
      try { expected = parseChecksums(await getText(releaseUrl(source, release.checksums)), release.zip); } catch { /* lanjut tanpa checksum */ }
      if (expected && sha256File(zipPath) !== expected) {
        try { fs.unlinkSync(zipPath); } catch { /* sudah hilang */ }
        throw new Error('checksum');
      }
    }

    const ok = typeof tools.extract === 'function'
      ? await tools.extract(zipPath, dir)
      : await extractZip(zipPath, dir);
    if (!ok) throw new Error('extract');
    try { fs.unlinkSync(zipPath); } catch { /* zip sudah hilang */ }

    // Aplikasi satu-exe: cari exe di hasil ekstraksi lalu ratakan ke akar folder.
    // Aplikasi ber-folder (Telegram): pertahankan seluruh isi, exe ada di path tetap.
    let target;
    if (def.keepTree) {
      target = path.join(dir, def.exeRel || def.exe);
      if (!fs.existsSync(target)) throw new Error('extract');
      writeInstalled(dir, { type: def.key, version: release.version, zip: release.zip });
      return target;
    }
    const found = findFile(dir, def.exeRel || def.exe);
    if (!found) throw new Error('extract');
    target = path.join(dir, def.exeRel || def.exe);
    if (path.resolve(found) !== path.resolve(target)) fs.copyFileSync(found, target);

    // Bersihkan sisa ekstraksi: hanya exe dan penanda versi yang disimpan.
    for (const entry of fs.readdirSync(dir)) {
      const p = path.join(dir, entry);
      if (path.resolve(p) === path.resolve(target) || entry === MARKER) continue;
      try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* dipakai proses lain */ }
    }
    // Penanda dipakai pembaruan berikutnya: exe 0.21.3 yang dipasang tidak akan
    // diunduh ulang hanya karena katalog masih mematok versi lama.
    writeInstalled(dir, { type: def.key, version: release.version, zip: release.zip, sha256: sha256File(target) });
    return target;
  }

  return { exeFor, isRunning, pid, start, surface, stop, stopAll, install, count: () => procs.size };
}

module.exports = {
  NATIVE_APPS, MARKER, nativeForType, candidates, resolveExe, releaseUrl, releaseBase, releaseFor,
  latestFromApi, cmpVersion, versionParts, parseChecksums, findFile, installedVersion, hasExe,
  readInstalled, writeInstalled, createRunner
};
