# Ruangin

Dua aplikasi pesan dalam satu jendela: **WhatsApp** lewat [ZapFast](https://github.com/crmne/zapfast)
dan **Telegram Desktop**. Keduanya program desktop native yang jendelanya ditempelkan ke dalam
jendela Ruangin — bukan tab browser, tanpa Chromium untuk isi chat.

Ruangin hanya cangkang: mengurus siklus hidup kedua aplikasi, unduhan, sesi, dan pintasan.
WhatsApp dan Telegram bukan milik atau afiliasi Ruangin; semua merek milik pemiliknya.

## Fitur

- **WhatsApp native (ZapFast).** Klien WhatsApp berbasis Rust/egui, tanpa mesin browser. Jendelanya ditempel ke area konten Ruangin (Win32 `SetParent`), jadi terasa satu aplikasi.
- **Telegram native (Telegram Desktop).** Rilis portable resmi Telegram, dijalankan dengan `-workdir` di folder aplikasi supaya datanya mandiri.
- **Dua-duanya jalan otomatis** saat Ruangin dibuka, jadi notifikasi WhatsApp dan Telegram sama-sama masuk; bisa dimatikan per aplikasi lewat dialog Performa.
- **Unduh otomatis sekali.** Saat aplikasi pertama kali dibuka, Ruangin mengunduh ZapFast (±32 MB) dan Telegram (±87 MB) dari rilis resmi masing-masing, memeriksa SHA-256 ZapFast terhadap `checksums.txt` rilisnya, lalu menjalankannya. Progres tampil di panel aplikasi.
- **ZapFast diperbarui sendiri.** 30 detik setelah Ruangin dibuka, lalu tiap 6 jam, rilis terbaru ZapFast
  diperiksa di GitHub. Versi baru diunduh di latar belakang, diperiksa SHA-256-nya, dan dipasang saat
  aplikasi itu tidak sedang berjalan — jadi pembaruan WhatsApp datang tanpa memasang ulang Ruangin, dan
  sesi/login tidak tersentuh.
- **Dua aplikasi, satu rail.** Klik ikon untuk berpindah; aplikasi yang tidak dipakai disembunyikan, bukan ditutup. Ikon yang sama memunculkan jendela yang sudah berjalan (single instance bawaan masing-masing aplikasi).
- **Tidur hemat RAM.** Menidurkan aplikasi menutup prosesnya; login tetap tersimpan di disk dan aplikasi menyambung lagi saat dibuka.
- **Tray, Jangan Ganggu, mode fokus, kunci PIN** (hash scrypt), dan palet perintah (Ctrl+K).
- **Dua bahasa**: Bahasa Indonesia dan English, mengikuti bahasa Windows saat instalasi baru.
- **Pintasan tetap jalan saat chat fokus.** Selama fokus ada di jendela WhatsApp/Telegram, pintasan Ruangin disewa sementara sebagai global shortcut lalu dilepas saat fokus pindah.

## Memasang

Jalankan `Ruangin-Setup-<versi>.exe`. Installer belum ditandatangani, jadi Windows SmartScreen
mungkin menampilkan peringatan: klik **More info** lalu **Run anyway**.

## Menjalankan dari kode sumber (Windows)

Butuh Node.js 20 atau lebih baru.

```
npm install
npm start
```

Membuat installer sendiri (hasil di folder `dist`): `npm run dist`.

## Pembaruan otomatis

Aplikasi terpasang memeriksa pembaruan 20 detik setelah dibuka, lalu tiap 4 jam. Versi baru
diunduh di latar belakang; setelah siap muncul notifikasi, ikon unduh di bilah kiri, dan tombol
**Mulai ulang dan pasang**.

Aplikasi native ikut diperbarui dengan cara yang sama, tanpa menunggu pembaruan Ruangin:

- ZapFast (WhatsApp) diperiksa ke `api.github.com/repos/crmne/zapfast/releases/latest` 30 detik
  setelah Ruangin dibuka, lalu tiap 6 jam (`src/native-update.js`).
- Versi baru diunduh ke `<data pengguna>/native/.staging/`, diperiksa SHA-256 terhadap
  `checksums.txt` rilisnya, lalu exe-nya ditukar saat aplikasi itu tidak berjalan (saat Ruangin
  dibuka berikutnya, atau saat aplikasi ditidurkan). Windows mengunci exe yang sedang berjalan,
  jadi pertukaran tidak pernah dilakukan saat chat sedang terbuka.
- Versi yang terpasang dicatat di `<data pengguna>/native/<aplikasi>/installed.json`, sehingga exe
  yang sudah mutakhir tidak diunduh ulang.

Sumber pembaruan: rilis GitHub di [hermadha/ruangin](https://github.com/hermadha/ruangin/releases)
(diatur di `src/update-config.json` dan `build.publish` di `package.json`).

Cara merilis versi baru:

1. Naikkan `version` di `package.json`.
2. Jalankan `npm run dist`.
3. Buat rilis GitHub dan unggah `dist/Ruangin-Setup-<versi>.exe` serta `dist/latest.yml`
   (mis. `gh release create v0.3.5 dist/Ruangin-Setup-0.3.5.exe dist/latest.yml`).

## Pintasan

| Pintasan | Fungsi |
|---|---|
| Ctrl+K | Palet perintah |
| Ctrl+1 … 2 | Pindah ke aplikasi ke-N |
| Ctrl+Tab / Ctrl+Shift+Tab | Aplikasi berikutnya / sebelumnya |
| Ctrl+Shift+D | Jangan Ganggu |
| Ctrl+L | Kunci |
| Ctrl+R, F5 | Muat ulang (aplikasi web) |

## Struktur

```
src/main.js         proses utama: jendela, siklus hidup aplikasi native, IPC, tray, kunci, riwayat
src/preload.js      jembatan aman ke UI (daftar putih saluran IPC)
src/native-apps.js  aplikasi native: cari/unduh rilis, jalankan, hentikan
src/native-update.js pembaruan aplikasi native (ZapFast) tanpa memasang ulang Ruangin
src/win-embed.js    penempelan jendela native ke jendela Ruangin (Win32 lewat koffi)
src/catalog.js      dua aplikasi bawaan
src/icons.js        ikon aplikasi
src/updater.js      pembaruan otomatis (electron-updater)
src/ui/             antarmuka (HTML, CSS, JS tanpa framework)
build/              ikon dan hook penanaman ikon .exe
test/               tes unit (npm test) dan uji asap (node test/smoke.js)
```

## Berkas aplikasi

- Unduhan: `%APPDATA%/Ruangin/native/zapfast/` dan `%APPDATA%/Ruangin/native/telegram/`.
- Data Telegram: `%APPDATA%/Ruangin/native/telegram/data`.
- Untuk pemakaian offline: letakkan `zapfast.exe` di `vendor/zapfast/` dan/atau salinan portable
  Telegram di `vendor/telegram/Telegram/` (kode sumber), atau
  `resources/native/<aplikasi>/` pada build terpaket.

## Lisensi

MIT. ZapFast (MIT) dan Telegram Desktop (GPLv3 dengan pengecualian) adalah proyek pihak lain
yang diunduh dari rilis resminya, bukan bagian dari repositori ini.
