'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { NATIVE_APPS, nativeForType, resolveExe, releaseUrl, parseChecksums, findFile, createRunner } = require('../src/native-apps');

test('nativeForType hanya mengenal aplikasi native terdaftar (Telegram)', () => {
  assert.equal(nativeForType('telegram').exe, 'Telegram.exe');
  assert.equal(nativeForType('zapfast'), null);
  assert.equal(nativeForType('whatsapp'), null);
  assert.equal(nativeForType(undefined), null);
});

test('parseChecksums membaca baris sha256sum', () => {
  const txt = [
    '00c4b9665e45312829572993ea2dd01cfa698ae0489326a777975ece51c0c147  td-portable-win-x64-7.5.0.zip',
    'ef058d12c5ef4f856facfcc0dca4bb7aabee69745c96670747031c508270c2f9  tsetup-x64.7.5.0.exe',
    ''
  ].join('\n');
  assert.equal(parseChecksums(txt, 'td-portable-win-x64-7.5.0.zip'),
    '00c4b9665e45312829572993ea2dd01cfa698ae0489326a777975ece51c0c147');
  assert.equal(parseChecksums(txt, 'tidak-ada.zip'), null);
  assert.equal(parseChecksums('', 'a.zip'), null);
});

test('releaseUrl menyusun alamat rilis Telegram', () => {
  assert.equal(releaseUrl(NATIVE_APPS.telegram, 'td-portable-win-x64-7.5.0.zip'),
    'https://github.com/telegramdesktop/tdesktop/releases/download/v7.5.0/td-portable-win-x64-7.5.0.zip');
  assert.equal(releaseUrl({}, 'x'), null);
});

test('findFile menemukan exe di dalam subfolder hasil ekstrak', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-find-'));
  const sub = path.join(dir, 'Telegram');
  fs.mkdirSync(sub, { recursive: true });
  const exe = path.join(sub, 'Telegram.exe');
  fs.writeFileSync(exe, 'x');
  assert.equal(findFile(dir, 'telegram.exe'), exe);
  assert.equal(findFile(dir, 'tidak-ada.exe'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('resolveExe mencari vendor/ dan resources/native untuk Telegram', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-native-'));
  const dir = path.join(root, 'vendor', 'telegram', 'Telegram');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(resolveExe(NATIVE_APPS.telegram, { rootDir: root }), null);
  const exe = path.join(dir, 'Telegram.exe');
  fs.writeFileSync(exe, 'x');
  assert.equal(resolveExe(NATIVE_APPS.telegram, { rootDir: root }), exe);

  const res = path.join(root, 'resources');
  const packed = path.join(res, 'native', 'telegram', 'Telegram', 'Telegram.exe');
  fs.mkdirSync(path.dirname(packed), { recursive: true });
  fs.writeFileSync(packed, 'x');
  assert.equal(resolveExe(NATIVE_APPS.telegram, { resourcesPath: res }), packed);

  // Unduhan di data pengguna didahulukan atas salinan bawaan.
  const nativeRoot = path.join(root, 'downloaded');
  const dl = path.join(nativeRoot, 'telegram', 'Telegram', 'Telegram.exe');
  fs.mkdirSync(path.dirname(dl), { recursive: true });
  fs.writeFileSync(dl, 'x');
  assert.equal(resolveExe(NATIVE_APPS.telegram, { nativeRoot, resourcesPath: res }), dl);
  fs.rmSync(root, { recursive: true, force: true });
});

test('install menjaga struktur folder Telegram dan menolak checksum salah', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-install-'));
  const runner = createRunner({ nativeRoot: root });
  const okTarget = await runner.install('telegram', {
    download: async (_url, dest) => { fs.writeFileSync(dest, 'zip-ok'); },
    extract: async (_zip, dir) => {
      const sub = path.join(dir, 'Telegram');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, 'Telegram.exe'), 'tg-exe');
      fs.writeFileSync(path.join(sub, 'Updater.exe'), 'tg-upd');
      return true;
    }
  });
  assert.equal(okTarget, path.join(root, 'telegram', 'Telegram', 'Telegram.exe'));
  assert.equal(fs.existsSync(path.join(root, 'telegram', 'Telegram', 'Updater.exe')), true);

  const badZip = path.join(root, 'telegram', 'bad.zip');
  const expected = crypto.createHash('sha256').update('valid').digest('hex');
  await assert.rejects(
    () => runner.install('telegram', {
      download: async (_url, dest) => { fs.writeFileSync(dest, 'corrupt'); },
      getText: async () => `${expected}  bad.zip\n`
    }, { release: { version: '7.6.0', base: 'https://example.com', zip: 'bad.zip', checksums: 'checksums.txt' } }),
    /checksum/
  );
  assert.equal(fs.existsSync(badZip), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('runner melacak proses yang dijalankan dan berhenti', async () => {
  const prev = process.env.RUANGIN_NATIVE_EXE;
  // Node tanpa argumen dipakai sebagai pengganti exe: langsung keluar setelah stdin tertutup.
  process.env.RUANGIN_NATIVE_EXE = process.execPath;
  let exited = null;
  const runner = createRunner({ rootDir: os.tmpdir(), onExit: (id) => { exited = id; } });
  try {
    assert.equal(runner.exeFor('telegram'), process.execPath);
    assert.equal(runner.isRunning('a'), false);
    const { spawned } = runner.start('a', 'telegram');
    assert.equal(spawned, true);
    assert.equal(runner.isRunning('a'), true);
    assert.throws(() => runner.start('b', 'whatsapp'));
    for (let i = 0; i < 100 && runner.isRunning('a'); i += 1) await new Promise((r) => setTimeout(r, 50));
    assert.equal(runner.isRunning('a'), false);
    assert.equal(exited, 'a');
  } finally {
    if (prev === undefined) delete process.env.RUANGIN_NATIVE_EXE;
    else process.env.RUANGIN_NATIVE_EXE = prev;
  }
});

test('install memakai rilis terbaru dari getJson dan fallbackUrl bila unduhan utama gagal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-fallback-'));
  const runner = createRunner({ nativeRoot: root });
  const tried = [];
  const target = await runner.install('telegram', {
    getJson: async () => ({
      tag_name: 'v7.8.0',
      assets: [{
        name: 'td-portable-win-x64-7.8.0.zip',
        browser_download_url: 'https://github.com/telegramdesktop/tdesktop/releases/download/v7.8.0/td-portable-win-x64-7.8.0.zip'
      }]
    }),
    download: async (url, dest) => {
      tried.push(url);
      if (tried.length === 1) throw new Error('HTTP 404');
      fs.writeFileSync(dest, 'zip-fallback');
    },
    extract: async (_zip, dir) => {
      const sub = path.join(dir, 'Telegram');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, 'Telegram.exe'), 'tg-fb');
      return true;
    }
  });
  assert.equal(target, path.join(root, 'telegram', 'Telegram', 'Telegram.exe'));
  assert.equal(tried[0], 'https://github.com/telegramdesktop/tdesktop/releases/download/v7.8.0/td-portable-win-x64-7.8.0.zip');
  assert.equal(tried[1], 'https://telegram.org/dl/desktop/win64_portable');
  fs.rmSync(root, { recursive: true, force: true });
});

test('start membuat folder data workdir sebelum menjalankan aplikasi native', async () => {
  const prev = process.env.RUANGIN_NATIVE_EXE;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-workdir-'));
  process.env.RUANGIN_NATIVE_EXE = process.execPath;
  const runner = createRunner({ nativeRoot: root });
  try {
    runner.start('tg', 'telegram');
    assert.equal(fs.existsSync(path.join(root, 'telegram', 'data')), true);
    assert.equal(runner.workDirFor('telegram'), path.join(root, 'telegram', 'data'));
    for (let i = 0; i < 100 && runner.isRunning('tg'); i += 1) await new Promise((r) => setTimeout(r, 50));
  } finally {
    if (prev === undefined) delete process.env.RUANGIN_NATIVE_EXE;
    else process.env.RUANGIN_NATIVE_EXE = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
