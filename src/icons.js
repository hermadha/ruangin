'use strict';
// Logo aplikasi: ambil ikon asli dari situsnya sendiri, lalu rapikan supaya semua tampil seragam.
//  - normalizeBitmap: fungsi murni atas piksel BGRA (bisa diuji tanpa Electron).
//  - createIconService: mengunduh kandidat ikon, memilih yang resolusinya terbaik, menyimpan cache.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const OUT = 128; // ukuran akhir (px), ditampilkan lebih kecil di UI supaya tajam
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const BUNDLED_DIR = path.join(__dirname, 'assets', 'logos');
const bundledCache = new Map();
const bundledUrlCache = new Map();

/** Ambil logo bawaan (format PNG dalam base64 data URL) untuk tipe aplikasi yang dikenal, atau null. */
function bundledIcon(type) {
  const key = String(type || '').trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(key)) return null;
  if (bundledCache.has(key)) return bundledCache.get(key);
  let out = null;
  try {
    const file = path.join(BUNDLED_DIR, `${key}.png`);
    if (fs.statSync(file).isFile()) {
      out = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
    }
  } catch {
    out = null;
  }
  bundledCache.set(key, out);
  return out;
}

/** Kembalikan path relatif aset logo bawaan untuk UI renderer tanpa mengkloning base64 lewat IPC. */
function bundledIconUrl(type) {
  const key = String(type || '').trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(key)) return null;
  if (bundledUrlCache.has(key)) return bundledUrlCache.get(key);
  let out = null;
  try {
    const file = path.join(BUNDLED_DIR, `${key}.png`);
    if (fs.statSync(file).isFile()) out = `../assets/logos/${key}.png`;
  } catch {
    out = null;
  }
  bundledUrlCache.set(key, out);
  return out;
}

// ---------- Piksel ----------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Hapus latar putih yang tersambung ke tepi gambar (isi banjir). Mengubah `buf` di tempat. */
function floodWhite(buf, w, h) {
  const seen = new Uint8Array(w * h);
  const stack = [];
  const isWhite = (p) => buf[p * 4 + 3] >= 200 && 765 - (buf[p * 4] + buf[p * 4 + 1] + buf[p * 4 + 2]) <= 60;
  const push = (x, y) => {
    const p = y * w + x;
    if (!seen[p] && isWhite(p)) { seen[p] = 1; stack.push(p); }
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const p = stack.pop();
    const x = p % w, y = (p - x) / w;
    buf[p * 4] = buf[p * 4 + 1] = buf[p * 4 + 2] = buf[p * 4 + 3] = 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  // Pudarkan sisa tepi putih (anti-alias) di dekat area yang dihapus agar tidak ada halo terang.
  for (let pass = 0; pass < 2; pass++) {
    const fade = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (buf[p * 4 + 3] === 0) continue;
        const near = (x > 0 && buf[(p - 1) * 4 + 3] === 0) || (x < w - 1 && buf[(p + 1) * 4 + 3] === 0) ||
          (y > 0 && buf[(p - w) * 4 + 3] === 0) || (y < h - 1 && buf[(p + w) * 4 + 3] === 0);
        if (!near) continue;
        const light = 765 - (buf[p * 4] + buf[p * 4 + 1] + buf[p * 4 + 2]);
        if (light < 330) fade.push([p, clamp01(light / 330)]);
      }
    }
    for (const [p, k] of fade) for (let c = 0; c < 4; c++) buf[p * 4 + c] = Math.round(buf[p * 4 + c] * k);
  }
}

function roundMask(buf, w, h, radiusFrac) {
  const r = Math.min(w, h) * radiusFrac;
  const cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const qx = Math.abs(x + 0.5 - cx) - (cx - r);
      const qy = Math.abs(y + 0.5 - cy) - (cy - r);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      const k = clamp01(0.5 - d);
      if (k < 1) {
        const p = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) buf[p + c] = Math.round(buf[p + c] * k);
      }
    }
  }
}

function darkShare(buf) {
  let dark = 0, total = 0;
  for (let p = 0; p < buf.length; p += 4) {
    if (buf[p + 3] < 200) continue;
    total++;
    if (0.114 * buf[p] + 0.587 * buf[p + 1] + 0.299 * buf[p + 2] < 80) dark++;
  }
  return total ? dark / total : 0;
}

/**
 * Rapikan ikon BGRA:
 *  - ikon penuh-kotak (sudut buram) diberi sudut membulat seragam;
 *  - latar putih polos dibuang agar logo "melayang", kecuali logonya gelap (tetap di kotak putih);
 *  - ikon berlatar transparan dipotong rapat lalu dipusatkan dalam kanvas persegi.
 * Mengembalikan { data, width, height } atau null bila ikon kosong.
 */
function normalizeBitmap(src, w, h) {
  if (!w || !h || src.length < w * h * 4) return null;
  let buf = Buffer.from(src.subarray(0, w * h * 4));
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4];
  const opaqueCorners = corners.every((i) => buf[i + 3] >= 245);

  if (opaqueCorners) {
    const whiteCorners = corners.every((i) => 765 - (buf[i] + buf[i + 1] + buf[i + 2]) <= 45);
    let keepTile = true;
    if (whiteCorners) {
      const trial = Buffer.from(buf);
      floodWhite(trial, w, h);
      if (darkShare(trial) < 0.3) { buf = trial; keepTile = false; }
    }
    if (keepTile) {
      roundMask(buf, w, h, 0.22);
      return { data: buf, width: w, height: h };
    }
  }

  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (buf[(y * w + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const side = Math.max(bw, bh);
  const pad = Math.round(side * 0.04);
  const S = side + pad * 2;
  const out = Buffer.alloc(S * S * 4);
  const ox = pad + Math.floor((side - bw) / 2), oy = pad + Math.floor((side - bh) / 2);
  for (let y = 0; y < bh; y++) {
    buf.copy(out, ((oy + y) * S + ox) * 4, ((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + bw) * 4);
  }
  return { data: out, width: S, height: S };
}

// ---------- Mencari kandidat ikon ----------
/** Ambil alamat <link rel="...icon..."> dari HTML. Hasil sudah absolut. */
function extractIconLinks(html, base) {
  const out = [];
  for (const m of String(html).matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["'][^"']*icon/i.test(tag)) continue;
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!href) continue;
    try { out.push(new URL(href[1].replace(/&amp;/g, '&'), base).toString()); } catch { /* abaikan */ }
  }
  return out;
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return null; }
}
function parentHost(host) {
  const parts = host.split('.');
  return parts.length > 2 ? parts.slice(1).join('.') : null;
}

function createIconService({ net, nativeImage, cacheDir }) {
  const inflight = new Map();
  fs.mkdirSync(cacheDir, { recursive: true });

  async function fetchBuf(url, ms = 9000) {
    try {
      const res = await net.fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'user-agent': UA, accept: '*/*' } });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length && buf.length <= 3_000_000 ? buf : null;
    } catch {
      return null;
    }
  }

  /** Ambil HTML halaman. Dikosongkan bila dialihkan ke host lain (mis. halaman login), karena ikonnya bukan milik situs ini. */
  async function fetchText(url) {
    try {
      const res = await net.fetch(url, { signal: AbortSignal.timeout(9000), headers: { 'user-agent': UA, accept: 'text/html,*/*' } });
      if (!res.ok) return '';
      const want = new URL(url).hostname;
      const got = new URL(res.url || url).hostname;
      if (got !== want) return '';
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.subarray(0, 600_000).toString('utf8');
    } catch {
      return '';
    }
  }

  function decode(buf) {
    try {
      const img = nativeImage.createFromBuffer(buf);
      const { width, height } = img.getSize();
      return width && height ? { img, width, height } : null;
    } catch {
      return null;
    }
  }

  /** Unduh semua kandidat, pilih resolusi terbesar (bukan ikon globe bawaan Google), rapikan jadi data URL. */
  async function pickBest(urls) {
    const uniq = [...new Set(urls)].slice(0, 16);
    const got = await Promise.all(uniq.map(async (url) => {
      if (url.startsWith('data:image/')) {
        const m = url.match(/^data:image\/[\w.+-]+;base64,(.+)$/);
        const d = m && decode(Buffer.from(m[1], 'base64'));
        return d && { url, ...d };
      }
      if (!/^https?:\/\//i.test(url)) return null;
      const buf = await fetchBuf(url);
      const d = buf && decode(buf);
      return d && { url, ...d };
    }));
    const usable = got.filter((g) => {
      if (!g) return false;
      const rank = Math.min(g.width, g.height);
      return rank >= (g.url.includes('gstatic.com/faviconV2') ? 32 : 16);
    });
    usable.sort((a, b) => Math.min(b.width, b.height) - Math.min(a.width, a.height));
    for (const c of usable) {
      const n = normalizeBitmap(c.img.toBitmap(), c.width, c.height);
      if (!n) continue;
      const out = nativeImage.createFromBitmap(n.data, { width: n.width, height: n.height })
        .resize({ width: OUT, height: OUT, quality: 'best' });
      return { dataUrl: out.toDataURL(), rank: Math.min(c.width, c.height) };
    }
    return null;
  }

  const cacheFile = (url) => {
    let host = 'x';
    try { host = new URL(url).hostname; } catch { /* tetap */ }
    return path.join(cacheDir, crypto.createHash('sha1').update('v2|' + host).digest('hex').slice(0, 16) + '.txt');
  };
  function cached(url) {
    try { return fs.readFileSync(cacheFile(url), 'utf8') || null; } catch { return null; }
  }

  /** Ikon terbaik untuk sebuah situs (dengan cache di disk). `extra` = alamat ikon yang sudah diketahui. */
  function forUrl(url, extra = [], pinned = []) {
    const hit = extra.length ? null : cached(url);
    if (hit) return Promise.resolve(hit);
    const key = url + '|' + extra.join('|') + '|' + pinned.join('|');
    if (inflight.has(key)) return inflight.get(key);
    const job = (async () => {
      const origin = originOf(url);
      if (!origin) return null;
      // Ikon resmi yang sudah diketahui (mis. Gmail, yang halamannya hanya menyajikan logo Google generik).
      if (pinned.length) {
        const pin = await pickBest(pinned);
        if (pin) {
          try { fs.writeFileSync(cacheFile(url), pin.dataUrl); } catch { /* cache opsional */ }
          return pin.dataUrl;
        }
      }
      const host = new URL(url).hostname;
      const parent = parentHost(host);
      const gstatic = (d) => `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=http://${d}&size=256`;
      // Tahap 1: ikon milik host itu sendiri (mis. mail.google.com -> ikon Gmail, bukan logo Google).
      const own = [...extra];
      const html = await fetchText(origin + '/');
      own.push(...extractIconLinks(html, origin + '/'));
      own.push(origin + '/apple-touch-icon.png', origin + '/apple-touch-icon-precomposed.png', origin + '/favicon.ico', gstatic(host));
      let best = await pickBest(own);
      // Tahap 2: hanya bila ikon sendiri tidak ada atau terlalu kecil (< 64 px), coba domain induknya.
      if (parent && (!best || best.rank < 64)) {
        const po = origin.replace(host, parent);
        const phtml = await fetchText(po + '/');
        const more = await pickBest([...own, ...extractIconLinks(phtml, po + '/'),
          po + '/apple-touch-icon.png', po + '/favicon.ico', gstatic(parent)]);
        if (more && (!best || more.rank > best.rank)) best = more;
      }
      if (best) {
        try { fs.writeFileSync(cacheFile(url), best.dataUrl); } catch { /* cache opsional */ }
      }
      return best ? best.dataUrl : null;
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  return { forUrl, cached };
}

module.exports = { normalizeBitmap, extractIconLinks, createIconService, bundledIcon, bundledIconUrl, OUT };
