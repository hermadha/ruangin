'use strict';
/**
 * Rilis versi baru: membangun installer lalu mengunggahnya ke sumber pembaruan di src/update-config.json.
 *   GitHub  : cukup `npm run release`. Token diambil dari GH_TOKEN bila ada; jika tidak, dari login GitHub
 *             milik Git (Git Credential Manager). Pertama kali akan muncul jendela "Sign in with your browser",
 *             setelah itu login tersimpan di Windows Credential Manager. Token tidak pernah dicetak ke layar.
 *             Repo yang masih kosong diisi README.md lebih dulu, karena GitHub tidak bisa membuat rilis di repo kosong.
 *   generic : installer dan latest.yml dibangun di dist/, unggah keduanya ke folder URL tersebut.
 * Naikkan "version" di package.json sebelum merilis; aplikasi yang terpasang hanya memperbarui ke versi lebih tinggi.
 * Jembatan 0.4.0 terbit sebagai draf: rilis Ruangin native (release.yml di main) membawa latest.yml yang
 * menunjuk ke sini; setelah itu draf diterbitkan tanpa menjadi rilis terbaru (gh release edit --draft=false --latest=false).
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'update-config.json'), 'utf8'));
const args = [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'nsis', '--x64'];
const pre = process.platform === 'linux' ? ['-r', path.join(__dirname, 'no-wine.js')] : [];
const env = { ...process.env };

const fail = (msg) => { console.error(msg); process.exit(1); };

// Kredensial github.com lewat Git Credential Manager (membuka login browser bila belum pernah).
function credential(cmd, input) {
  return spawnSync('git', ['credential', cmd], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
}

async function gh(method, url, body) {
  const res = await fetch('https://api.github.com' + url, {
    method,
    headers: { authorization: 'token ' + env.GH_TOKEN, accept: 'application/vnd.github+json', 'user-agent': 'ruangin-release' },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function prepareGithub() {
  if (!cfg.owner || !cfg.repo) fail('Isi "owner" dan "repo" di src/update-config.json lebih dulu.');
  let gitCred = null;
  if (!env.GH_TOKEN) {
    console.log('Mengambil login GitHub dari Git... (jika muncul jendela, pilih "Sign in with your browser")');
    const r = credential('fill', 'protocol=https\nhost=github.com\n\n');
    const pass = r.status === 0 && /^password=(.+)$/m.exec(r.stdout || '');
    if (!pass) fail('Login GitHub tidak didapat. Coba lagi, atau set GH_TOKEN secara manual.');
    gitCred = r.stdout.trim() + '\n\n';
    env.GH_TOKEN = pass[1].trim();
  }

  // Periksa token sebelum membangun: login yang ditolak dibuang, yang sah disimpan untuk rilis berikutnya.
  const me = await gh('GET', '/user');
  if (me.status === 401) {
    if (gitCred) credential('reject', gitCred);
    fail('Login GitHub ditolak (401). Jalankan lagi untuk login ulang.');
  }
  if (gitCred) credential('approve', gitCred);

  const repoUrl = `/repos/${cfg.owner}/${cfg.repo}`;
  const repo = await gh('GET', repoUrl);
  if (repo.status === 404) fail(`Repo ${cfg.owner}/${cfg.repo} tidak ditemukan atau tidak bisa diakses akun ${me.data.login}.`);
  if (repo.data.private) fail(`Repo ${cfg.owner}/${cfg.repo} privat. Jadikan publik agar aplikasi bisa mengunduh pembaruan.`);

  // GitHub tidak bisa membuat rilis di repo tanpa commit: isi README.md sebagai commit pertama.
  const commits = await gh('GET', repoUrl + '/commits?per_page=1');
  if (commits.status === 409) {
    console.log('Repo masih kosong, membuat README.md sebagai commit pertama...');
    const readme = [
      '# Ruangin', '',
      'WhatsApp (ZapFast) dan Telegram dalam satu jendela native.', '',
      `Unduh installer terbaru di halaman [Releases](https://github.com/${cfg.owner}/${cfg.repo}/releases/latest).`,
      'Aplikasi yang sudah terpasang memperbarui dirinya sendiri dari sini.', '',
    ].join('\n');
    const put = await gh('PUT', repoUrl + '/contents/README.md', {
      message: 'Tambah README', content: Buffer.from(readme).toString('base64'),
    });
    if (put.status >= 300) fail(`Gagal membuat README.md (${put.status}): ${put.data.message || ''}`);
  }
  args.push('--publish', 'always', '-c.publish.provider=github', `-c.publish.owner=${cfg.owner}`, `-c.publish.repo=${cfg.repo}`, '-c.publish.releaseType=draft');
}

(async () => {
  if (cfg.provider === 'github') await prepareGithub();
  else if (cfg.provider === 'generic') {
    if (!cfg.url) fail('Isi "url" di src/update-config.json lebih dulu.');
    args.push('--publish', 'never', '-c.publish.provider=generic', `-c.publish.url=${cfg.url}`);
  } else fail('provider harus "github" atau "generic".');

  const r = spawnSync(process.execPath, [...pre, ...args], { stdio: 'inherit', cwd: ROOT, env });
  if (r.status === 0 && cfg.provider === 'generic') console.log('\nUnggah dist/latest.yml dan dist/Ruangin-Setup-<versi>.exe ke ' + cfg.url);
  if (r.status === 0 && cfg.provider === 'github') console.log(`\nRilis v${require('../package.json').version} terbit: https://github.com/${cfg.owner}/${cfg.repo}/releases`);
  process.exit(r.status ?? 1);
})().catch((e) => fail(e.stack || String(e)));
