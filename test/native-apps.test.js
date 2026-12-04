'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NATIVE_APPS, nativeForType, resolveExe, releaseUrl, parseChecksums, findFile, createRunner } = require('../src/native-apps');

test('nativeForType hanya mengenal aplikasi native terdaftar', () => {
  assert.equal(nativeForType('zapfast').exe, 'zapfast.exe');
  assert.equal(nativeForType('whatsapp'), null);
  assert.equal(nativeForType(undefined), null);
});

test('parseChecksums membaca baris sha256sum', () => {
  const txt = [
    '00c4b9665e45312829572993ea2dd01cfa698ae0489326a777975ece51c0c147  zapfast-v0.21.3-x86_64-pc-windows-msvc.zip',
    'ef058d12c5ef4f856facfcc0dca4bb7aabee69745c96670747031c508270c2f9  zapfast-v0.21.3-x86_64.flatpak',
    ''
  ].join('\n');
  assert.equal(parseChecksums(txt, 'zapfast-v0.21.3-x86_64-pc-windows-msvc.zip'),
    '00c4b9665e45312829572993ea2dd01cfa698ae0489326a777975ece51c0c147');
  assert.equal(parseChecksums(txt, 'tidak-ada.zip'), null);
  assert.equal(parseChecksums('', 'a.zip'), null);
});

test('releaseUrl menyusun alamat rilis', () => {
  assert.equal(releaseUrl(NATIVE_APPS.zapfast, 'checksums.txt'),
    'https://github.com/crmne/zapfast/releases/download/v0.21.3/checksums.txt');
  assert.equal(releaseUrl({}, 'x'), null);
});

test('findFile menemukan exe di dalam subfolder hasil ekstrak', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-find-'));
  const sub = path.join(dir, 'zapfast-v0.21.3');
  fs.mkdirSync(sub, { recursive: true });
  const exe = path.join(sub, 'ZapFast.EXE');
  fs.writeFileSync(exe, 'x');
  assert.equal(findFile(dir, 'zapfast.exe'), exe);
  assert.equal(findFile(dir, 'tidak-ada.exe'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('resolveExe mencari vendor/ dan resources/native', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-native-'));
  const dir = path.join(root, 'vendor', 'zapfast');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(resolveExe(NATIVE_APPS.zapfast, { rootDir: root }), null);
  const exe = path.join(dir, 'zapfast.exe');
  fs.writeFileSync(exe, 'x');
  assert.equal(resolveExe(NATIVE_APPS.zapfast, { rootDir: root }), exe);

  const res = path.join(root, 'resources');
  const packed = path.join(res, 'native', 'zapfast', 'zapfast.exe');
  fs.mkdirSync(path.dirname(packed), { recursive: true });
  fs.writeFileSync(packed, 'x');
  assert.equal(resolveExe(NATIVE_APPS.zapfast, { resourcesPath: res }), packed);

  // Unduhan di data pengguna didahulukan atas salinan bawaan.
  const nativeRoot = path.join(root, 'downloaded');
  const dl = path.join(nativeRoot, 'zapfast', 'zapfast.exe');
  fs.mkdirSync(path.dirname(dl), { recursive: true });
  fs.writeFileSync(dl, 'x');
  assert.equal(resolveExe(NATIVE_APPS.zapfast, { nativeRoot, resourcesPath: res }), dl);
  fs.rmSync(root, { recursive: true, force: true });
});

test('install menolak unduhan yang checksum-nya tidak cocok', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-install-'));
  const runner = createRunner({ nativeRoot: root });
  const download = async (_url, dest) => { fs.writeFileSync(dest, 'bukan zip asli'); };
  const getText = async () => 'a'.repeat(64) + '  ' + NATIVE_APPS.zapfast.release.zip + '\n';
  await assert.rejects(
    () => runner.install('zapfast', { download, getText }),
    /checksum/
  );
  // Berkas yang gagal diverifikasi tidak ditinggalkan.
  assert.equal(fs.existsSync(path.join(root, 'zapfast', NATIVE_APPS.zapfast.release.zip)), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('runner melacak proses yang dijalankan dan berhenti', async () => {
  const prev = process.env.RUANGIN_NATIVE_EXE;
  // Node tanpa argumen dipakai sebagai pengganti exe: langsung keluar setelah stdin tertutup.
  process.env.RUANGIN_NATIVE_EXE = process.execPath;
  let exited = null;
  const runner = createRunner({ rootDir: os.tmpdir(), onExit: (id) => { exited = id; } });
  try {
    assert.equal(runner.exeFor('zapfast'), process.execPath);
    assert.equal(runner.isRunning('a'), false);
    const { spawned } = runner.start('a', 'zapfast');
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
