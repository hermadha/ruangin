'use strict';
/**
 * Rilis versi baru Ruangin [Reg]: membangun installer lalu mengunggahnya ke repo rilis
 * publik di src/update-config.json (hermadha/ruangin-releases), sehingga repo sumber utama
 * tetap privat.
 *
 * Aset Ruangin [Reg] (`Ruangin-Setup-<versi>.exe` dan `latest.yml`) ditempelkan ke rilis
 * `Latest` yang sudah ada agar `Ruangin [Lite]` (`checksums.txt`, `checksums.txt.sig`,
 * dan berkas `ruangin-lite-*`) tetap utuh dan kedua auto-updater tetap berjalan.
 *
 * Token diambil dari GH_TOKEN bila ada; jika tidak, dari Git Credential Manager.
 * Naikkan "version" di package.json sebelum merilis.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'update-config.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const args = [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'nsis', '--x64', '--publish', 'never'];
const pre = process.platform === 'linux' ? ['-r', path.join(__dirname, 'no-wine.js')] : [];
const env = { ...process.env };

const fail = (msg) => { console.error(msg); process.exit(1); };

function credential(cmd, input) {
  return spawnSync('git', ['credential', cmd], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
}

async function gh(method, url, body) {
  const res = await fetch('https://api.github.com' + url, {
    method,
    headers: {
      authorization: 'token ' + env.GH_TOKEN,
      accept: 'application/vnd.github+json',
      'user-agent': 'ruangin-reg-release'
    },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

async function uploadAsset(uploadUrl, filePath, name, contentType) {
  const target = uploadUrl.replace(/\{.*$/, '') + '?name=' + encodeURIComponent(name);
  const buf = fs.readFileSync(filePath);
  const res = await fetch(target, {
    method: 'POST',
    headers: {
      authorization: 'token ' + env.GH_TOKEN,
      accept: 'application/vnd.github+json',
      'content-type': contentType,
      'content-length': String(buf.length),
      'user-agent': 'ruangin-reg-release'
    },
    body: buf
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`Gagal mengunggah ${name} (${res.status}): ${data.message || ''}`);
  return data;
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

  const me = await gh('GET', '/user');
  if (me.status === 401) {
    if (gitCred) credential('reject', gitCred);
    fail('Login GitHub ditolak (401). Jalankan lagi untuk login ulang.');
  }
  if (gitCred) credential('approve', gitCred);

  const repoUrl = `/repos/${cfg.owner}/${cfg.repo}`;
  const repo = await gh('GET', repoUrl);
  if (repo.status === 404) fail(`Repo ${cfg.owner}/${cfg.repo} tidak ditemukan atau tidak bisa diakses akun ${me.data.login}.`);
  if (repo.data.private) {
    fail(`Repo ${cfg.owner}/${cfg.repo} privat. Jadikan repo rilis publik (repo sumber hermadha/ruangin tetap privat).`);
  }

  const commits = await gh('GET', repoUrl + '/commits?per_page=1');
  if (commits.status === 409) {
    console.log('Repo rilis masih kosong, membuat README.md sebagai commit pertama...');
    const readme = [
      '# Ruangin Releases', '',
      'Rilis resmi untuk **Ruangin [Reg]** (aplikasi: *Ruangin*) dan **Ruangin [Lite]** (aplikasi: *Ruangin Lite*).', '',
      `Unduh installer terbaru di halaman [Releases](https://github.com/${cfg.owner}/${cfg.repo}/releases/latest).`, ''
    ].join('\n');
    const put = await gh('PUT', repoUrl + '/contents/README.md', {
      message: 'Tambah README',
      content: Buffer.from(readme).toString('base64')
    });
    if (put.status >= 300) fail(`Gagal membuat README.md (${put.status}): ${put.data.message || ''}`);
  }
}

async function publishUnifiedRelease() {
  const ver = pkg.version;
  const setupName = `Ruangin-Setup-${ver}.exe`;
  const setupPath = path.join(ROOT, 'dist', setupName);
  const ymlPath = path.join(ROOT, 'dist', 'latest.yml');
  if (!fs.existsSync(setupPath) || !fs.existsSync(ymlPath)) {
    fail(`Berkas build tidak ditemukan di dist/ (${setupName} & latest.yml).`);
  }

  const repoUrl = `/repos/${cfg.owner}/${cfg.repo}`;
  const latest = await gh('GET', `${repoUrl}/releases/latest`);
  let release;
  if (latest.status === 200) {
    release = latest.data;
    for (const asset of release.assets || []) {
      if (asset.name === 'latest.yml' || /^Ruangin-Setup-.*\.exe$/i.test(asset.name)) {
        const del = await gh('DELETE', `${repoUrl}/releases/assets/${asset.id}`);
        if (del.status >= 300) fail(`Gagal menghapus aset lama ${asset.name} (${del.status})`);
      }
    }
  } else if (latest.status === 404) {
    const created = await gh('POST', `${repoUrl}/releases`, {
      tag_name: `reg-v${ver}`,
      name: `Ruangin [Reg] v${ver}`,
      body: `Rilis Ruangin [Reg] v${ver} (aplikasi: Ruangin).`,
      draft: false,
      prerelease: false
    });
    if (created.status >= 300) fail(`Gagal membuat rilis (${created.status}): ${created.data.message || ''}`);
    release = created.data;
  } else {
    fail(`Gagal membaca rilis latest (${latest.status}): ${latest.data.message || ''}`);
  }

  await uploadAsset(release.upload_url, setupPath, setupName, 'application/vnd.microsoft.portable-executable');
  await uploadAsset(release.upload_url, ymlPath, 'latest.yml', 'text/yaml');

  const hasLite = (release.assets || []).some((a) => /^ruangin-lite-/i.test(a.name)) || /^v\d/.test(release.tag_name || '');
  const title = hasLite
    ? `Ruangin [Lite] ${release.tag_name} & Ruangin [Reg] v${ver}`
    : `Ruangin [Reg] v${ver}`;
  const patch = await gh('PATCH', `${repoUrl}/releases/${release.id}`, { name: title });
  if (patch.status >= 300) fail(`Gagal memperbarui judul rilis (${patch.status}): ${patch.data.message || ''}`);
  console.log(`\nRilis Ruangin [Reg] v${ver} terbit di ${release.html_url}`);
}

(async () => {
  if (cfg.provider === 'github') await prepareGithub();
  else if (cfg.provider === 'generic') {
    if (!cfg.url) fail('Isi "url" di src/update-config.json lebih dulu.');
    args.push(`-c.publish.provider=generic`, `-c.publish.url=${cfg.url}`);
  } else fail('provider harus "github" atau "generic".');

  const r = spawnSync(process.execPath, [...pre, ...args], { stdio: 'inherit', cwd: ROOT, env });
  if (r.status !== 0) process.exit(r.status ?? 1);

  if (cfg.provider === 'github') await publishUnifiedRelease();
  else console.log('\nUnggah dist/latest.yml dan dist/Ruangin-Setup-<versi>.exe ke ' + cfg.url);
})().catch((e) => fail(e.stack || String(e)));
