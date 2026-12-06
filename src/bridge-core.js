'use strict';
/**
 * Inti jembatan Ruangin 0.4: memilih rilis Ruangin native terbaru, lalu memeriksa
 * tanda tangan checksums.txt dan SHA-256 installer-nya. Tanpa Electron, supaya bisa diuji.
 *
 * Tanda tangan memakai kunci yang sama dengan updater Ruangin native
 * (assets/update-public-key.hex di main): Ed25519 mentah 64 byte atas byte persis
 * checksums.txt. Installer yang tidak lolos tidak pernah dijalankan.
 */
const crypto = require('crypto');

const REPO = 'hermadha/ruangin';
const PUBLIC_KEY_HEX = '8467172e9870dea0d82ed3e50c8a961c81212cc89c671a72c3c9b4dba9f1e627';
const SETUP = /^ruangin-v(\d+\.\d+\.\d+)-x86_64-pc-windows-msvc-setup\.exe$/;
// Awalan DER SubjectPublicKeyInfo untuk kunci Ed25519 32 byte.
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Rilis stabil terbaru yang membawa installer Windows, checksums.txt dan tanda tangannya.
 * `releases` adalah jawaban GET /repos/<repo>/releases (terbaru lebih dulu).
 */
function pickRelease(releases) {
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || r.draft || r.prerelease) continue;
    const assets = Array.isArray(r.assets) ? r.assets : [];
    const setup = assets.find((a) => SETUP.test(a.name || ''));
    const sums = assets.find((a) => a.name === 'checksums.txt');
    const sig = assets.find((a) => a.name === 'checksums.txt.sig');
    if (!setup || !sums || !sig) continue;
    return {
      tag: r.tag_name,
      version: SETUP.exec(setup.name)[1],
      setup: { name: setup.name, url: setup.browser_download_url, size: setup.size || 0 },
      checksums: sums.browser_download_url,
      signature: sig.browser_download_url,
    };
  }
  return null;
}

/** Isi checksums.txt ("<sha256>  <nama>", boleh "*<nama>") menjadi peta nama ke hash. */
function parseChecksums(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m) map.set(m[2], m[1].toLowerCase());
  }
  return map;
}

/** Benar bila `sig` (64 byte) adalah tanda tangan Ed25519 sah atas `data` untuk kunci hex. */
function verifySignature(data, sig, keyHex = PUBLIC_KEY_HEX) {
  if (!Buffer.isBuffer(sig) || sig.length !== 64) return false;
  const raw = Buffer.from(keyHex, 'hex');
  if (raw.length !== 32) return false;
  const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' });
  try { return crypto.verify(null, data, key, sig); } catch { return false; }
}

/**
 * Hash SHA-256 yang dijanjikan checksums.txt untuk installer, setelah tanda tangannya
 * diperiksa. Melempar galat bila tanda tangan salah atau installer tidak tercantum.
 */
function trustedHash(checksumsBuf, sigBuf, setupName, keyHex = PUBLIC_KEY_HEX) {
  if (!verifySignature(checksumsBuf, sigBuf, keyHex)) throw new Error('Tanda tangan checksums.txt tidak sah.');
  const hash = parseChecksums(checksumsBuf.toString('utf8')).get(setupName);
  if (!hash) throw new Error(`${setupName} tidak ada di checksums.txt.`);
  return hash;
}

module.exports = { REPO, PUBLIC_KEY_HEX, SETUP, pickRelease, parseChecksums, verifySignature, trustedHash };
