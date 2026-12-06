'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { pickRelease, parseChecksums, verifySignature, trustedHash, PUBLIC_KEY_HEX } = require('../src/bridge-core');

const SETUP = 'ruangin-v1.0.0-x86_64-pc-windows-msvc-setup.exe';
const asset = (name) => ({ name, browser_download_url: `https://example.test/${name}`, size: 10 });
const full = (tag, extra = {}) => ({
  tag_name: tag, draft: false, prerelease: false,
  assets: [asset(SETUP.replace('1.0.0', tag.slice(1))), asset('checksums.txt'), asset('checksums.txt.sig')], ...extra,
});

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { hex: raw.toString('hex'), privateKey };
}

test('memilih rilis stabil terbaru yang membawa installer bertanda tangan', () => {
  const r = pickRelease([
    full('v1.1.0', { draft: true }),
    full('v1.0.1-rc.1', { prerelease: true }),
    { tag_name: 'v0.4.0', draft: false, prerelease: false, assets: [asset('Ruangin-Setup-0.4.0.exe'), asset('latest.yml')] },
    full('v1.0.0'),
  ]);
  assert.strictEqual(r.tag, 'v1.0.0');
  assert.strictEqual(r.version, '1.0.0');
  assert.strictEqual(r.setup.name, SETUP);
  assert.strictEqual(r.signature, 'https://example.test/checksums.txt.sig');
});

test('tanpa installer bertanda tangan, tidak ada rilis yang dipilih', () => {
  assert.strictEqual(pickRelease([]), null);
  assert.strictEqual(pickRelease({ message: 'rate limited' }), null);
  const noSig = full('v1.0.0');
  noSig.assets = noSig.assets.filter((a) => a.name !== 'checksums.txt.sig');
  assert.strictEqual(pickRelease([noSig]), null);
});

test('checksums.txt dibaca dalam format sha256sum', () => {
  const h = 'A'.repeat(64);
  const m = parseChecksums(`${h}  ${SETUP}\r\n${'b'.repeat(64)} *ruangin.zip\nbukan baris\n`);
  assert.strictEqual(m.get(SETUP), 'a'.repeat(64));
  assert.strictEqual(m.get('ruangin.zip'), 'b'.repeat(64));
  assert.strictEqual(m.size, 2);
});

test('hanya tanda tangan sah dari kunci yang dipercaya yang diterima', () => {
  const { hex, privateKey } = keypair();
  const sums = Buffer.from(`${'c'.repeat(64)}  ${SETUP}\n`);
  const sig = crypto.sign(null, sums, privateKey);
  assert.strictEqual(verifySignature(sums, sig, hex), true);
  assert.strictEqual(trustedHash(sums, sig, SETUP, hex), 'c'.repeat(64));

  const tampered = Buffer.from(`${'d'.repeat(64)}  ${SETUP}\n`);
  assert.strictEqual(verifySignature(tampered, sig, hex), false);
  assert.throws(() => trustedHash(tampered, sig, SETUP, hex), /Tanda tangan/);
  assert.strictEqual(verifySignature(sums, sig.subarray(0, 63), hex), false);
  // Kunci Ruangin yang ditanam bukan kunci uji ini.
  assert.strictEqual(verifySignature(sums, sig, PUBLIC_KEY_HEX), false);
  assert.throws(() => trustedHash(sums, sig, 'lain.exe', hex), /tidak ada di checksums/);
});
