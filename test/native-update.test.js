'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NATIVE_APPS, cmpVersion, latestFromApi, releaseFor, installedVersion, createRunner } = require('../src/native-apps');
const { createNativeUpdater, stagedUpdate } = require('../src/native-update');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ruangin-nupd-'));
const def = NATIVE_APPS.telegram;

/** JSON `/releases/latest` tiruan untuk Telegram Desktop portable Windows. */
const apiJson = (version, assetName = `tportable-x64.${version}.zip`) => ({
  tag_name: `v${version}`,
  assets: [
    { name: `tsetup-x64.${version}.exe`, browser_download_url: `https://github.com/telegramdesktop/tdesktop/releases/download/v${version}/tsetup-x64.${version}.exe` },
    { name: assetName, browser_download_url: `https://github.com/telegramdesktop/tdesktop/releases/download/v${version}/${assetName}` },
    { name: `tsetup.${version}.tar.xz` }
  ]
});

/** Alat unduh tiruan: tulis zip tiruan dan ekstrak struktur folder Telegram/ lengkap. */
function fakeTools(version, assetName) {
  const zip = `zip-${version}`;
  return {
    download: async (_url, dest) => { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, zip); },
    getText: async () => '',
    extract: async (_zip, dir) => {
      const sub = path.join(dir, 'Telegram', 'modules');
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), `tg-${version}`);
      fs.writeFileSync(path.join(sub, 'test.dll'), `dll-${version}`);
      return true;
    },
    getJson: async () => apiJson(version, assetName)
  };
}

test('cmpVersion membandingkan versi rilis', () => {
  assert.equal(cmpVersion('7.5.0', '7.5.0'), 0);
  assert.equal(cmpVersion('v7.5.0', '7.5.0'), 0);
  assert.equal(cmpVersion('7.4.9', '7.5.0'), -1);
  assert.equal(cmpVersion('7.5.10', '7.5.9'), 1);
  assert.equal(cmpVersion('8.0.0', '7.99.99'), 1);
  assert.equal(cmpVersion('7.5', '7.5.0'), 0);
});

test('latestFromApi memilih aset portable Windows Telegram dan menyusun alamat rilis', () => {
  const r1 = latestFromApi(apiJson('7.6.0'), def);
  assert.equal(r1.version, '7.6.0');
  assert.equal(r1.zip, 'tportable-x64.7.6.0.zip');
  assert.equal(r1.base, 'https://github.com/telegramdesktop/tdesktop/releases/download/v7.6.0');

  const r2 = latestFromApi(apiJson('7.6.1', 'td-portable-win-x64-7.6.1.zip'), def);
  assert.equal(r2.zip, 'td-portable-win-x64-7.6.1.zip');
  assert.equal(latestFromApi({ tag_name: 'bukan-versi' }, def), null);
  assert.equal(latestFromApi({ tag_name: 'v7.6.0', assets: [{ name: 'x.tar.xz' }] }, def), null);
});

test('releaseFor memakai katalog untuk versi yang dipatok', () => {
  assert.equal(releaseFor(def, '7.5.0'), def.release);
  const r = releaseFor(def, '7.6.0');
  assert.equal(r.zip, 'tportable-x64.7.6.0.zip');
  assert.equal(releaseFor(def, 'v7.6.0').base, 'https://github.com/telegramdesktop/tdesktop/releases/download/v7.6.0');
  assert.equal(releaseFor({}, '1.0.0'), null);
});

test('installedVersion hanya percaya penanda versi', () => {
  const root = tmp();
  const dir = path.join(root, 'telegram');
  assert.equal(installedVersion(def, dir), null);
  fs.mkdirSync(path.join(dir, 'Telegram'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'x');
  assert.equal(installedVersion(def, dir), null, 'exe lama tanpa penanda belum diketahui versinya');
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ version: '7.6.0' }));
  assert.equal(installedVersion(def, dir), '7.6.0');
  fs.rmSync(root, { recursive: true, force: true });
});

test('aplikasi yang belum terpasang tidak diunduh di latar belakang', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const updater = createNativeUpdater({ runner, nativeRoot: root, tools: fakeTools('7.6.0'), isRunning: () => false });
  assert.equal((await updater.check('telegram')).status, 'absent');
  assert.equal(fs.existsSync(path.join(root, 'telegram')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('check mengunduh versi baru Telegram dan menukar folder Telegram/ tanpa menyentuh data/', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'telegram');
  fs.mkdirSync(path.join(dir, 'Telegram'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'tg-lama');
  fs.writeFileSync(path.join(dir, 'data', 'session.dat'), 'akun-aman');

  const applied = [];
  const updater = createNativeUpdater({
    runner,
    nativeRoot: root,
    tools: fakeTools('7.6.0'),
    isRunning: () => false,
    notify: (type, version) => applied.push([type, version])
  });

  const state = await updater.check('telegram');
  assert.equal(state.status, 'applied');
  assert.deepEqual(applied, [['telegram', '7.6.0']]);
  assert.equal(fs.readFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'utf8'), 'tg-7.6.0');
  assert.equal(fs.readFileSync(path.join(dir, 'Telegram', 'modules', 'test.dll'), 'utf8'), 'dll-7.6.0');
  assert.equal(fs.readFileSync(path.join(dir, 'data', 'session.dat'), 'utf8'), 'akun-aman');
  assert.equal(installedVersion(def, dir), '7.6.0');
  assert.equal(stagedUpdate(root, def), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('versi yang sudah terpasang tidak diunduh ulang', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'telegram');
  fs.mkdirSync(path.join(dir, 'Telegram'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'tg-7.5.0');
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ version: '7.5.0' }));
  let downloads = 0;
  const tools = fakeTools('7.6.0');
  tools.download = async (url, dest) => { downloads += 1; return fakeTools('7.6.0').download(url, dest); };
  const updater = createNativeUpdater({ runner, nativeRoot: root, tools, isRunning: () => false });

  assert.equal((await updater.check('telegram')).status, 'applied');
  assert.equal(downloads, 1);
  assert.equal((await updater.check('telegram')).status, 'current');
  assert.equal(downloads, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('pembaruan ditunda selama Telegram berjalan, dipasang saat idle', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'telegram');
  fs.mkdirSync(path.join(dir, 'Telegram'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'tg-7.5.0');
  fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({ version: '7.5.0' }));

  let running = true;
  const updater = createNativeUpdater({
    runner, nativeRoot: root, tools: fakeTools('7.6.0'),
    isRunning: () => running
  });

  assert.equal((await updater.check('telegram')).status, 'ready');
  assert.equal(fs.readFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'utf8'), 'tg-7.5.0');
  assert.ok(stagedUpdate(root, def), 'unduhan tersimpan di .staging');

  assert.equal(updater.applyIfIdle('telegram'), false);
  assert.equal(fs.readFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'utf8'), 'tg-7.5.0');

  running = false;
  assert.equal(updater.applyIfIdle('telegram'), true);
  assert.equal(fs.readFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'utf8'), 'tg-7.6.0');
  assert.equal(installedVersion(def, dir), '7.6.0');
  fs.rmSync(root, { recursive: true, force: true });
});

test('unduhan gagal membersihkan staging dan tidak merusak instalasi lama', async () => {
  const root = tmp();
  const runner = createRunner({ nativeRoot: root });
  const dir = path.join(root, 'telegram');
  fs.mkdirSync(path.join(dir, 'Telegram'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'tg-lama');
  const tools = fakeTools('7.6.0');
  tools.extract = async () => false;

  const updater = createNativeUpdater({ runner, nativeRoot: root, tools, isRunning: () => false });
  const state = await updater.check('telegram');
  assert.equal(state.status, 'error');
  assert.equal(state.error, 'extract');
  assert.equal(fs.readFileSync(path.join(dir, 'Telegram', 'Telegram.exe'), 'utf8'), 'tg-lama');
  fs.rmSync(root, { recursive: true, force: true });
});

test('exe bawaan installer: versi sama tidak diunduh ulang, versi baru tetap diperbarui', async () => {
  const root = tmp();
  const resources = tmp();
  const bundled = path.join(resources, 'native', 'telegram', 'Telegram');
  fs.mkdirSync(bundled, { recursive: true });
  fs.writeFileSync(path.join(bundled, 'Telegram.exe'), `tg-${def.release.version}`);
  const runner = createRunner({ nativeRoot: root, resourcesPath: resources });

  let downloads = 0;
  const same = fakeTools(def.release.version);
  same.download = async (url, dest) => { downloads += 1; return fakeTools(def.release.version).download(url, dest); };
  const u1 = createNativeUpdater({ runner, nativeRoot: root, tools: same, isRunning: () => false });
  const s1 = await u1.check('telegram');
  assert.equal(s1.status, 'current');
  assert.equal(s1.current, def.release.version);
  assert.equal(downloads, 0);

  const u2 = createNativeUpdater({ runner, nativeRoot: root, tools: fakeTools('9.9.0'), isRunning: () => false });
  assert.equal((await u2.check('telegram')).status, 'applied');
  assert.equal(installedVersion(def, path.join(root, 'telegram')), '9.9.0');
  assert.equal(runner.exeFor('telegram'), path.join(root, 'telegram', 'Telegram', 'Telegram.exe'));
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(resources, { recursive: true, force: true });
});
