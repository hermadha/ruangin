'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { NATIVE_APPS, cmpVersion, latestFromApi, releaseFor, installedVersion, createRunner } = require('../src/native-apps');
const { createNativeUpdater, stagedUpdate } = require('../src/native-update');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-nupd-'));
const def = NATIVE_APPS.zapfast;

/** JSON `/releases/latest` tiruan dengan satu aset Windows. */
const apiJson = (version) => ({
  tag_name: `v${version}`,
  assets: [
    { name: `zapfast-v${version}-x86_64-pc-windows-msvc.msi` },
    { name: `zapfast-v${version}-x86_64-pc-windows-msvc.zip` },
    { name: `zapfast-v${version}-x86_64.AppImage` }
  ]
});

/** Alat unduh tiruan: tulis "zip" dan ekstrak menjadi exe sungguhan di folder tujuan. */
function fakeTools(version) {
  const zip = `zip-${version}`;
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  return {
    download: async (_url, dest) => { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, zip); },
    getText: async () => `${sha}  zapfast-v${version}-x86_64-pc-windows-msvc.zip\n`,
    extract: async (_zip, dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'zapfast.exe'), `exe-${version}`); return true; },
    getJson: async () => apiJson(version)
  };
}

test('cmpVersion membandingkan versi rilis', () => {
  assert.equal(cmpVersion('0.21.3', '0.21.3'), 0);
  assert.equal(cmpVersion('v0.21.3', '0.21.3'), 0);
  assert.equal(cmpVersion('0.21.2', '0.21.3'), -1);
  assert.equal(cmpVersion('0.21.10', '0.21.9'), 1);
  assert.equal(cmpVersion('0.22.0', '0.21.99'), 1);
  assert.equal(cmpVersion('1.0', '1.0.0'), 0);
});

test('latestFromApi memilih aset Windows dan menyusun alamat rilis', () => {
  const r = latestFromApi(apiJson('0.21.4'), def);
  assert.equal(r.version, '0.21.4');
  assert.equal(r.zip, 'zapfast-v0.21.4-x86_64-pc-windows-msvc.zip');
  assert.equal(r.base, 'https://github.com/crmne/zapfast/releases/download/v0.21.4');
  assert.equal(latestFromApi({ tag_name: 'bukan-versi' }, def), null);
  assert.equal(latestFromApi({ tag_name: 'v1.0.0', assets: [{ name: 'x.tar.gz' }] }, def), null);
});

test('releaseFor memakai katalog untuk versi yang dipatok', () => {
  assert.equal(releaseFor(def, '0.21.3'), def.release);
  const r = releaseFor(def, '0.21.4');
  assert.equal(r.zip, 'zapfast-v0.21.4-x86_64-pc-windows-msvc.zip');
  assert.equal(releaseFor(def, 'v0.21.4').base, 'https://github.com/crmne/zapfast/releases/download/v0.21.4');
  assert.equal(releaseFor({}, '1.0.0'), null);
});

test('installedVersion hanya percaya penanda versi', () => {
  const root = tmp();
  const dir = path.join(root, 'zapfast');
  assert.equal(installedVersion(def, dir), null);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'zapfast.exe'), 'x');
  assert.equal(installedVersion(def, dir), null, 'exe lama tanpa penanda belum diketahui versinya');
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ version: '0.21.4' }));
  assert.equal(installedVersion(def, dir), '0.21.4');
  fs.rmSync(root, { recursive: true, force: true });
});

test('aplikasi yang belum terpasang tidak diunduh di latar belakang', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const updater = createNativeUpdater({ runner, nativeRoot: root, tools: fakeTools('0.21.4'), isRunning: () => false });
  assert.equal((await updater.check('zapfast')).status, 'absent');
  assert.equal(fs.existsSync(path.join(root, 'zapfast')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('check mengunduh versi baru lalu memasangnya saat aplikasi tidak berjalan', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  // Exe versi lama tanpa penanda: sekali dipastikan ke versi terbaru, lalu dicatat.
  const dir = path.join(root, 'zapfast');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'zapfast.exe'), 'exe-lama');
  const applied = [];
  const updater = createNativeUpdater({
    runner,
    nativeRoot: root,
    tools: fakeTools('0.21.4'),
    isRunning: () => false,
    notify: (type, version) => applied.push([type, version])
  });

  const state = await updater.check('zapfast');
  assert.equal(state.status, 'applied');
  assert.deepEqual(applied, [['zapfast', '0.21.4']]);
  assert.equal(fs.readFileSync(path.join(root, 'zapfast', 'zapfast.exe'), 'utf8'), 'exe-0.21.4');
  assert.equal(installedVersion(def, path.join(root, 'zapfast')), '0.21.4');
  // Folder sementara dibersihkan setelah exe ditukar.
  assert.equal(stagedUpdate(root, def), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('versi yang sudah terpasang tidak diunduh ulang', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'zapfast');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'zapfast.exe'), 'exe-0.21.3');
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ version: '0.21.3' }));
  let downloads = 0;
  const tools = fakeTools('0.21.4');
  tools.download = async (url, dest) => { downloads += 1; return fakeTools('0.21.4').download(url, dest); };
  const updater = createNativeUpdater({ runner, nativeRoot: root, tools, isRunning: () => false });

  assert.equal((await updater.check('zapfast')).status, 'applied');
  assert.equal(downloads, 1);
  assert.equal((await updater.check('zapfast')).status, 'current');
  assert.equal(downloads, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('pembaruan ditunda selama aplikasi berjalan, dipasang saat idle', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'zapfast');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'zapfast.exe'), 'exe-0.21.3');
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ version: '0.21.3' }));

  let running = true;
  const updater = createNativeUpdater({
    runner, nativeRoot: root, tools: fakeTools('0.21.4'),
    isRunning: () => running
  });

  assert.equal((await updater.check('zapfast')).status, 'ready');
  assert.equal(fs.readFileSync(path.join(dir, 'zapfast.exe'), 'utf8'), 'exe-0.21.3');
  assert.ok(stagedUpdate(root, def), 'unduhan tersimpan di .staging');

  // Masih berjalan: belum ditukar.
  assert.equal(updater.applyIfIdle('zapfast'), false);
  assert.equal(fs.readFileSync(path.join(dir, 'zapfast.exe'), 'utf8'), 'exe-0.21.3');

  running = false;
  assert.equal(updater.applyIfIdle('zapfast'), true);
  assert.equal(fs.readFileSync(path.join(dir, 'zapfast.exe'), 'utf8'), 'exe-0.21.4');
  assert.equal(installedVersion(def, dir), '0.21.4');
  fs.rmSync(root, { recursive: true, force: true });
});

test('unduhan rusak tidak meninggalkan exe pengganti', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'zapfast');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'zapfast.exe'), 'exe-lama');
  const tools = fakeTools('0.21.4');
  tools.getText = async () => 'b'.repeat(64) + '  zapfast-v0.21.4-x86_64-pc-windows-msvc.zip\n';

  const updater = createNativeUpdater({ runner, nativeRoot: root, tools, isRunning: () => false });
  const state = await updater.check('zapfast');
  assert.equal(state.status, 'error');
  assert.equal(state.error, 'checksum');
  assert.equal(fs.readFileSync(path.join(dir, 'zapfast.exe'), 'utf8'), 'exe-lama');
  fs.rmSync(root, { recursive: true, force: true });
});

test('aplikasi tanpa sumber rilis dilewati', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const updater = createNativeUpdater({ runner, nativeRoot: root, tools: fakeTools('1.0.0') });
  assert.deepEqual(updater.types, ['zapfast']);
  assert.equal((await updater.check('telegram')).status, 'disabled');
  fs.rmSync(root, { recursive: true, force: true });
});

test('exe bawaan installer: versi sama tidak diunduh ulang, versi baru tetap diperbarui', async () => {
  const root = tmp();
  const resources = tmp();
  const bundled = path.join(resources, 'native', 'zapfast');
  fs.mkdirSync(bundled, { recursive: true });
  fs.writeFileSync(path.join(bundled, 'zapfast.exe'), `exe-${def.release.version}`);
  const runner = createRunner({ nativeRoot: root, resourcesPath: resources });

  // Rilis terbaru sama dengan versi bawaan: tidak ada unduhan sama sekali.
  let downloads = 0;
  const same = fakeTools(def.release.version);
  same.download = async (url, dest) => { downloads += 1; return fakeTools(def.release.version).download(url, dest); };
  const u1 = createNativeUpdater({ runner, nativeRoot: root, tools: same, isRunning: () => false });
  const s1 = await u1.check('zapfast');
  assert.equal(s1.status, 'current');
  assert.equal(s1.current, def.release.version);
  assert.equal(downloads, 0);

  // Rilis lebih baru: diunduh ke folder data, lalu exe itu yang dipakai.
  const u2 = createNativeUpdater({ runner, nativeRoot: root, tools: fakeTools('0.99.0'), isRunning: () => false });
  assert.equal((await u2.check('zapfast')).status, 'applied');
  assert.equal(installedVersion(def, path.join(root, 'zapfast')), '0.99.0');
  assert.equal(runner.exeFor('zapfast'), path.join(root, 'zapfast', 'zapfast.exe'));
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(resources, { recursive: true, force: true });
});
