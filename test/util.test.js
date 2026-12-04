'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBadge, normalizeUrl, hashPin, verifyPin, colorFromName } = require('../src/util');
const { CATALOG } = require('../src/catalog');
const { nativeForType } = require('../src/native-apps');

test('parseBadge membaca angka dari judul', () => {
  assert.equal(parseBadge('(3) WhatsApp'), 3);
  assert.equal(parseBadge('Inbox [12] - Gmail'), 12);
  assert.equal(parseBadge('(99+) Telegram'), 99);
  assert.equal(parseBadge('WhatsApp'), 0);
  assert.equal(parseBadge('* Slack | tim'), -1);
  assert.equal(parseBadge(undefined), 0);
});

test('normalizeUrl hanya menerima http/https', () => {
  assert.equal(normalizeUrl('contoh.com'), 'https://contoh.com/');
  assert.equal(normalizeUrl('  https://a.b/c  '), 'https://a.b/c');
  assert.equal(normalizeUrl('localhost:3000'), 'http://localhost:3000/');
  assert.equal(normalizeUrl('http://192.168.1.5:8080/x'), 'http://192.168.1.5:8080/x');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('file:///etc/passwd'), null);
  assert.equal(normalizeUrl(''), null);
  assert.equal(normalizeUrl(null), null);
});

test('PIN: hash dan verifikasi', () => {
  const rec = hashPin('123456');
  assert.notEqual(rec.hash, '123456');
  assert.equal(verifyPin('123456', rec), true);
  assert.equal(verifyPin('654321', rec), false);
  assert.equal(verifyPin('apa saja', null), true);
});

test('colorFromName stabil', () => {
  assert.equal(colorFromName('Toko'), colorFromName('Toko'));
  assert.match(colorFromName('Toko'), /^hsl\(\d+ 55% 42%\)$/);
});

test('katalog: alamat valid dan tipe unik', () => {
  const types = new Set();
  for (const c of CATALOG) {
    // Aplikasi native tidak punya alamat web; cukup pastikan tipenya ada di daftar native.
    if (c.native) assert.ok(nativeForType(c.native), 'native tidak dikenal: ' + c.native);
    else assert.ok(normalizeUrl(c.url), c.name);
    assert.ok(!types.has(c.type), 'duplikat ' + c.type);
    types.add(c.type);
  }
});

test('formatDuration meringkas durasi', () => {
  const { formatDuration } = require('../src/util');
  assert.equal(formatDuration(5400000), '1j 30m');
  assert.equal(formatDuration(90000), '1m 30d');
  assert.equal(formatDuration(200), '<1d');
});
