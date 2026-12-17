'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createUpdater, loadFeed } = require('../src/updater');

function fake() {
  const e = new EventEmitter();
  e.calls = [];
  e.setFeedURL = (f) => { e.feed = f; };
  e.checkForUpdates = async () => { e.calls.push('check'); e.emit('checking-for-update'); };
  e.quitAndInstall = (...a) => { e.calls.push(['install', ...a]); };
  return e;
}
const feed = { provider: 'github', owner: 'a', repo: 'b' };

test('loadFeed: github, generic, kosong, rusak', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const w = (o) => { const f = path.join(d, 'c.json'); fs.writeFileSync(f, typeof o === 'string' ? o : JSON.stringify(o)); return f; };
  assert.deepEqual(loadFeed(w({ provider: 'github', owner: 'abc', repo: 'ruangin' })), { provider: 'github', owner: 'abc', repo: 'ruangin' });
  assert.deepEqual(loadFeed(w({ provider: 'generic', url: 'https://x.id/up' })), { provider: 'generic', url: 'https://x.id/up/' });
  assert.equal(loadFeed(w({ provider: 'github', owner: '', repo: '' })), null);
  assert.equal(loadFeed(w({ provider: 'generic', url: 'http://x.id' })), null);
  assert.equal(loadFeed(w('{rusak')), null);
  assert.equal(loadFeed(path.join(d, 'tidak-ada.json')), null);
  const bundled = loadFeed(path.join(__dirname, '..', 'src', 'update-config.json'));
  assert.deepEqual(bundled, { provider: 'github', owner: 'hermadha', repo: 'ruangin-releases' });
});

test('nonaktif saat mode pengembangan atau tanpa sumber', async () => {
  const a = fake();
  const u1 = createUpdater({ autoUpdater: a, feed, enabled: false, currentVersion: '1.0.0' });
  assert.deepEqual([u1.state.status, u1.state.reason], ['disabled', 'dev']);
  await u1.check(); assert.equal(a.calls.length, 0);
  const u2 = createUpdater({ autoUpdater: fake(), feed: null, enabled: true, currentVersion: '1.0.0' });
  assert.deepEqual([u2.state.status, u2.state.reason], ['disabled', 'nofeed']);
  assert.equal(u2.install(), false);
});

test('alur: cek, unduh, siap, pasang', async () => {
  const a = fake(); const seen = []; let notified = null;
  const u = createUpdater({ autoUpdater: a, feed, enabled: true, currentVersion: '1.0.0', onState: (s) => seen.push(s.status), notifyReady: (v) => { notified = v; } });
  assert.deepEqual(a.feed, feed);
  assert.equal(a.autoDownload, true);
  assert.equal(a.autoInstallOnAppQuit, true);
  await u.check();
  a.emit('update-available', { version: '1.1.0' });
  a.emit('download-progress', { percent: 41.6 });
  assert.equal(u.state.percent, 42);
  assert.equal(u.install(), false, 'belum siap');
  a.emit('update-downloaded', { version: '1.1.0' });
  assert.equal(notified, '1.1.0');
  assert.equal(u.state.status, 'ready');
  await u.check(); assert.equal(a.calls.filter((c) => c === 'check').length, 1, 'tidak cek ulang saat sudah siap');
  assert.equal(u.install(), true);
  assert.deepEqual(a.calls.at(-1), ['install', false, true]);
  assert.deepEqual(seen.slice(0, 4), ['checking', 'downloading', 'downloading', 'ready']);
});

test('tidak ada pembaruan dan galat tercatat', async () => {
  const a = fake();
  const u = createUpdater({ autoUpdater: a, feed, enabled: true, currentVersion: '1.0.0' });
  await u.check(); a.emit('update-not-available', {});
  assert.equal(u.state.status, 'current');
  a.emit('error', new Error('net::ERR_FAILED\nstack...'));
  assert.equal(u.state.status, 'error');
  assert.equal(u.state.error, 'net::ERR_FAILED');
  a.checkForUpdates = async () => { throw new Error('putus'); };
  await u.check(); assert.equal(u.state.error, 'putus');
});

test('start menjadwalkan pengecekan pertama', async () => {
  const a = fake();
  const u = createUpdater({ autoUpdater: a, feed, enabled: true, currentVersion: '1.0.0', firstCheckMs: 10, everyMs: 1e9 });
  u.start(); u.start();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(a.calls.filter((c) => c === 'check').length, 1);
  u.stop();
});
