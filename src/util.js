'use strict';
const crypto = require('crypto');

/**
 * Membaca jumlah notifikasi belum dibaca dari judul halaman.
 * "(3) WhatsApp" -> 3, "Inbox [12] - Gmail" -> 12, "* Slack" -> -1 (titik tanpa angka), lainnya -> 0.
 */
function parseBadge(title) {
  if (typeof title !== 'string') return 0;
  const m = title.match(/[(\[]\s*(\d{1,4})\s*\+?\s*[)\]]/);
  if (m) return parseInt(m[1], 10);
  if (/^\s*[*•●]/.test(title)) return -1;
  return 0;
}

/** Merapikan alamat yang diketik pengguna. Hanya http/https yang diterima. */
function normalizeUrl(input) {
  let s = String(input == null ? '' : input).trim();
  if (!s) return null;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(s)) s = 'http://' + s;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pin), salt, 32).toString('hex') };
}

function verifyPin(pin, record) {
  if (!record) return true;
  const got = crypto.scryptSync(String(pin), record.salt, 32);
  const want = Buffer.from(record.hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Warna stabil dari sebuah nama, untuk avatar situs kustom. */
function colorFromName(name) {
  let n = 0;
  for (const ch of String(name)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return `hsl(${n % 360} 55% 42%)`;
}

/** Ringkas durasi: 5400000 -> "1j 30m", 90000 -> "1m 30d", 400 -> "<1d". */
function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 1) return '<1d';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h}j ${m}m`;
  if (m) return `${m}m ${s % 60}d`;
  return `${s}d`;
}

module.exports = { parseBadge, normalizeUrl, hashPin, verifyPin, colorFromName, formatDuration };
