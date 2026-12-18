'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { childStyle, childExStyle } = require('../src/win-embed');

// Gaya jendela Windows: uji bagian murni yang tidak butuh API sistem.
const WS_CHILD = 0x40000000;
const WS_POPUP = 0x80000000;
const WS_CAPTION = 0x00c00000;
const WS_THICKFRAME = 0x00040000;
const WS_VISIBLE = 0x10000000;

test('childStyle menjadikan jendela anak tanpa bingkai', () => {
  const borderless = childStyle(WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_VISIBLE);
  assert.equal(borderless & WS_CHILD, WS_CHILD);
  assert.equal(borderless & WS_POPUP, 0);
  assert.equal(borderless & WS_CAPTION, 0);
  assert.equal(borderless & WS_THICKFRAME, 0);
  // Sifat lain (mis. WS_VISIBLE) dipertahankan supaya jendela tetap tampil.
  assert.equal(borderless & WS_VISIBLE, WS_VISIBLE);
});

test('childStyle idempoten', () => {
  const once = childStyle(WS_POPUP | WS_CAPTION);
  assert.equal(childStyle(once), once);
});

test('childExStyle menghapus WS_EX_APPWINDOW dan menjaga flag lain', () => {
  const WS_EX_APPWINDOW = 0x00040000;
  const WS_EX_WINDOWEDGE = 0x00000100;
  const next = childExStyle(WS_EX_APPWINDOW | WS_EX_WINDOWEDGE);
  assert.equal(next & WS_EX_APPWINDOW, 0);
  assert.equal(next & WS_EX_WINDOWEDGE, WS_EX_WINDOWEDGE);
});
