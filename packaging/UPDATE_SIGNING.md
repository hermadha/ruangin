# Tanda tangan pembaruan

Ruangin memeriksa `checksums.txt.sig`, tanda tangan Ed25519 mentah 64 byte atas
byte persis `checksums.txt`, sebelum membaca checksum atau mengunduh paket.
Kunci publik 32 byte yang dipercaya ditanam dari `assets/update-public-key.hex`
sebagai `publisher_key` konfigurasi Ruangin untuk
[fastframe-update](https://github.com/crmne/fastframe/tree/main/crates/fastframe-update)
(`src/updates.rs`). Tanda tangan yang hilang, terpotong, atau salah ditolak.
Tidak ada jalan tanpa tanda tangan, dan Ruangin tidak pernah memercayai kunci
ZapFast.

Lingkungan GitHub `release-signing` menyimpan secret
`RUANGIN_UPDATE_SIGNING_KEY` (kunci privat Ed25519 PKCS#8 PEM). Hanya job
`publish` di `.github/workflows/release.yml`, yang berjalan untuk tag `v*`,
memakainya. Aksi `sign-release` dari crmne/native-packages (dipin ke satu
commit) membuat manifest, memeriksa bahwa secret cocok dengan kunci publik
yang ditanam, menandatangani, lalu memverifikasi hasilnya, tanpa menulis
kunci ke berkas.

## Menyimpan dan mengganti kunci

Simpan cadangan kunci privat di luar repositori (pengelola kata sandi atau
penyimpanan terenkripsi). GitHub tidak bisa mengembalikan secret yang sudah
diunggah. Jangan pernah meng-commit kunci privat.

Klien yang terpasang hanya memercayai kunci di dalam binernya. Untuk mengganti
kunci, terbitkan dulu versi yang ditandatangani kunci lama dan memercayai kunci
baru (`additional_publisher_keys`), baru kemudian beralih.

Bila kunci hilang atau bocor: hentikan rilis otomatis, cabut secret, periksa
build yang terdampak, dan terbitkan installer manual dengan kunci baru.
