'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { STR, LANGS, make } = require('../src/ui/i18n');

test('kedua bahasa punya kunci yang sama', () => {
  assert.deepEqual(LANGS, ['id', 'en']);
  const id = Object.keys(STR.id).sort();
  const en = Object.keys(STR.en).sort();
  assert.deepEqual(en.filter((k) => !STR.id[k]), [], 'kunci hanya ada di English');
  assert.deepEqual(id.filter((k) => !STR.en[k]), [], 'kunci hanya ada di Indonesia');
});

test('penanda {x} sama di kedua bahasa', () => {
  const marks = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const k of Object.keys(STR.id)) assert.equal(marks(STR.en[k]), marks(STR.id[k]), k);
});

test('setiap kunci yang dipakai di kode ada di kamus', () => {
  const src = ['src/ui/app.js', 'src/main.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  const used = new Set([...src.matchAll(/\bt\('([\w.]+)'\s*[,)]/g)].map((m) => m[1]));
  assert.ok(used.size > 50, 'kunci terdeteksi');
  assert.deepEqual([...used].filter((k) => !(k in STR.id)), []);
});

test('kategori katalog punya terjemahan', () => {
  const { CATALOG } = require('../src/catalog');
  for (const c of CATALOG) assert.ok(('cat.' + c.cat) in STR.en, c.cat);
});

test('make: mengganti penanda dan jatuh ke Indonesia/kunci', () => {
  const t = make('en');
  assert.equal(t('perf.slept', { n: 3 }), '3 apps put to sleep.');
  assert.equal(make('id')('perf.slept', { n: 3 }), '3 aplikasi ditidurkan.');
  assert.equal(make('xx')('common.save'), 'Simpan');
  assert.equal(t('tidak.ada'), 'tidak.ada');
});
