# Ruangin [Reg] (Aplikasi: Ruangin)

Dua aplikasi pesan resmi dalam satu jendela ringan: **WhatsApp Web** dan **Telegram Web** yang sama-sama berjalan langsung di dalam mesin Ruangin dan dioptimasi kecepatannya.

- **WhatsApp Web dengan fitur penuh** (status, panggilan, stiker, komunitas, saluran, multi-perangkat) yang dioptimasi kecepatannya: pemblokiran telemetri non-esensial, preconnect server WhatsApp, pemangkasan CSS berat, GPU opsional, serta pembersihan memori otomatis.
- **Telegram Web (Web K resmi) dengan fitur penuh** yang berjalan langsung di dalam panel Ruangin tanpa aplikasi terpisah, memakai optimasi preconnect, pemangkasan CSS blur berat, lazy-start, serta hibernasi dan pembersihan RAM otomatis.

> Unduhan dan pembaruan otomatis untuk **Ruangin [Reg]** (`Ruangin-Setup-<versi>.exe`) dan **Ruangin [Lite]** (`ruangin-lite-v<versi>-...`) diterbitkan bersama di repo rilis publik [`hermadha/ruangin-releases`](https://github.com/hermadha/ruangin-releases/releases/latest), sementara repo kode sumber tetap privat. Keduanya dapat dipasang berdampingan di Windows tanpa saling mengganggu.

## Fitur

- **WhatsApp Web & Telegram Web (mode cepat & hemat RAM):** Blokir pelacak/crash-log non-esensial, preconnect ke `web.whatsapp.com` / `static.whatsapp.net` / `mmg.whatsapp.net` / `pps.whatsapp.net` dan `web.telegram.org`, kode cache V8, batas disk cache 100 MB, serta pembatasan proses latar Chromium (`--optimize-for-size --max-old-space-size=384`, GPU mati secara bawaan).
- **Tidur hemat RAM & pembersihan otomatis:** Aplikasi yang tidak dipakai bisa ditidurkan (proses Chromium ditutup, sesi login tetap aman di disk), ditambah pembersihan memori berkala (`Memory.simulatePressureNotification` + GC) dan pemangkasan working set saat berpindah tab atau masuk tray.
- **Tray, Jangan Ganggu, mode fokus 25 menit, kunci PIN** (`scrypt`), riwayat pemakaian lokal, dan palet perintah (`Ctrl+K`).
- **Dua bahasa:** Bahasa Indonesia dan English, mengikuti bahasa Windows saat instalasi baru.

## Menjalankan dari kode sumber (Windows)

Butuh Node.js 20 atau lebih baru.

```sh
npm install
npm start
```

Menjalankan tes unit:

```sh
npm test
```

Membuat installer Windows (hasil di folder `dist`):

```sh
npm run dist
```

## Struktur

```
src/main.js          proses utama: jendela, WebContentsView, siklus hidup native, IPC, tray, hibernasi
src/speed.js         optimasi kecepatan & RAM (switch Chromium, filter telemetri, CSS ringan, preconnect)
src/preload.js       jembatan aman ke UI (daftar putih saluran IPC)
src/native-apps.js   pengelola sidecar Telegram Desktop resmi
src/native-update.js pembaruan otomatis sidecar di latar belakang (.staging)
src/win-embed.js     penempelan jendela native (SetParent) & pemangkasan working set RAM via koffi
src/catalog.js       aplikasi bawaan (WhatsApp Web + Telegram Web)
src/icons.js         pengambil & perapi logo aplikasi
src/updater.js       pembaruan otomatis Ruangin (electron-updater)
src/ui/              antarmuka (HTML, CSS, JS tanpa framework)
build/               ikon dan hook penanaman ikon .exe
test/                tes unit (npm test) dan uji asap (node test/smoke.js)
```

## Berkas aplikasi

- Data pengguna & konfigurasi: `%APPDATA%/Ruangin/`
- Unduhan & data Telegram portable: `%APPDATA%/Ruangin/native/telegram/` (data akun di `data/`)
- Untuk pemakaian offline: letakkan salinan portable Telegram di `vendor/telegram/Telegram/` (kode sumber), atau `resources/native/telegram/` pada build terpaket.

## Lisensi

MIT. Telegram Desktop (GPLv3 dengan pengecualian) diunduh dari rilis resminya dan bukan bagian dari repositori ini.
