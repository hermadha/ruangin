'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeBitmap, extractIconLinks, bundledIcon, bundledIconUrl } = require('../src/icons');

// bitmap BGRA sederhana
function make(w, h, fn) {
  const b = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, bl, a] = fn(x, y);
    const i = (y * w + x) * 4;
    b[i] = bl; b[i + 1] = g; b[i + 2] = r; b[i + 3] = a;
  }
  return b;
}
const px = (n, x, y) => { const i = (y * n.width + x) * 4; return [n.data[i + 2], n.data[i + 1], n.data[i], n.data[i + 3]]; };

test('latar putih dibuang, logo berwarna dipotong rapat dan jadi persegi', () => {
  const w = 100, h = 100;
  const src = make(w, h, (x, y) => (Math.hypot(x - 50, y - 50) < 30 ? [0, 136, 204, 255] : [255, 255, 255, 255]));
  const n = normalizeBitmap(src, w, h);
  assert.ok(n && n.width === n.height, 'persegi');
  assert.ok(n.width >= 60 && n.width <= 70, 'dipotong ke lingkaran, bukan 100: ' + n.width);
  assert.equal(px(n, 0, 0)[3], 0, 'sudut transparan');
  assert.equal(px(n, n.width >> 1, n.height >> 1)[3], 255, 'tengah buram');
});

test('ikon penuh-kotak diberi sudut membulat, ukuran tetap', () => {
  const src = make(64, 64, () => [20, 100, 255, 255]);
  const n = normalizeBitmap(src, 64, 64);
  assert.equal(n.width, 64);
  assert.equal(px(n, 0, 0)[3], 0, 'sudut terpotong');
  assert.equal(px(n, 32, 32)[3], 255);
  assert.equal(px(n, 32, 0)[3], 255, 'tepi tengah tetap penuh');
});

test('logo gelap di latar putih tetap di kotak putih (tidak hilang di tema gelap)', () => {
  const src = make(80, 80, (x, y) => (x > 20 && x < 60 && y > 20 && y < 60 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const n = normalizeBitmap(src, 80, 80);
  assert.equal(n.width, 80);
  assert.deepEqual(px(n, 40, 2).slice(0, 3), [255, 255, 255], 'latar putih dipertahankan');
  assert.equal(px(n, 0, 0)[3], 0, 'sudut membulat');
});

test('latar transparan: dipotong rapat dan dipusatkan', () => {
  const src = make(120, 90, (x, y) => (x >= 10 && x < 50 && y >= 30 && y < 50 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
  const n = normalizeBitmap(src, 120, 90);
  assert.equal(n.width, n.height);
  assert.ok(n.width >= 40 && n.width <= 46);
  assert.equal(px(n, n.width >> 1, n.height >> 1)[3], 255);
});

test('gambar kosong menghasilkan null', () => {
  assert.equal(normalizeBitmap(make(10, 10, () => [0, 0, 0, 0]), 10, 10), null);
});

test('extractIconLinks membaca rel icon dan menjadikannya absolut', () => {
  const html = `<link rel="stylesheet" href="/a.css"><link rel="icon" href="/f.png"><link href='img/t.png' rel='apple-touch-icon' sizes="180x180"><link rel="shortcut icon" href="https://cdn.x/y.ico?a=1&amp;b=2">`;
  assert.deepEqual(extractIconLinks(html, 'https://situs.id/app/'), [
    'https://situs.id/f.png', 'https://situs.id/app/img/t.png', 'https://cdn.x/y.ico?a=1&b=2'
  ]);
});

test('bundledIcon memuat logo bawaan WhatsApp dan Telegram sebagai data URL PNG', () => {
  const wa = bundledIcon('whatsapp');
  const tg = bundledIcon('telegram');
  assert.ok(wa && wa.startsWith('data:image/png;base64,'));
  assert.ok(tg && tg.startsWith('data:image/png;base64,'));
  assert.equal(bundledIcon('nonexistent'), null);
  assert.equal(bundledIcon('../evil'), null);
});

test('bundledIconUrl mengembalikan path aset relatif untuk logo bawaan', () => {
  assert.equal(bundledIconUrl('whatsapp'), '../assets/logos/whatsapp.png');
  assert.equal(bundledIconUrl('telegram'), '../assets/logos/telegram.png');
  assert.equal(bundledIconUrl('nonexistent'), null);
  assert.equal(bundledIconUrl('../evil'), null);
});
