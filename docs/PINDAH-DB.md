# Guna pangkalan data Aiven dengan Render

Aplikasi berjalan di Render percuma dan hanya aktif apabila link dibuka. Rekod disimpan di Aiven percuma, kerana pangkalan data percuma Render tamat selepas 30 hari. Kad kredit tidak diperlukan untuk kedua-duanya.

> **Perubahan skema v2:** buat sandaran dan jalankan migrasi skema yang telah disemak secara berasingan sebelum memulakan aplikasi. `db:push` tidak lagi dijalankan secara automatik semasa startup. Perubahan v2 bersifat tambahan; lihat `docs/V2-UPGRADE.md`.

## Langkah

1. Di [Render](https://dashboard.render.com), buka servis web, kemudian **Environment**.
2. Tekan **Add Environment Variable**. Nama: `APP_DATABASE_URL`. Nilai: **Service URI** dari Aiven, tampal seperti asal.
3. Simpan dengan pilihan yang turut membuat deploy, dan tunggu **Live**.
4. Buka halaman **System**. Bahagian server mesti menyebut database **Aiven**.

`DATABASE_URL` tidak perlu diubah. Ia diisi oleh Render sendiri dan boleh kembali kepada nilai lama, jadi aplikasi mendahulukan `APP_DATABASE_URL`. Aplikasi juga menukar `sslmode` untuk Aiven secara automatik. Sambungan tetap disulitkan, tetapi sijil pelayan tidak disahkan.

**Undur:** padam `APP_DATABASE_URL` dan simpan.

## Apa yang berlaku apabila link dibuka

1. Jika pelayan sedang tidur, Render memaparkan halaman menunggu selama kira-kira satu minit.
2. Aplikasi terus scan. Keputusan lama disembunyikan sehingga scan siap.
3. Isyarat yang masih terbuka disemak semula menggunakan candle yang terlepas, supaya SL dan TP yang tersentuh semasa tidur tetap direkod.

Pelayan tidur 15 minit selepas halaman terakhir ditutup. **Setup yang muncul semasa tidur tidak dirakam, dan Telegram tidak menghantar apa-apa.** Tab yang dibiarkan terbuka di latar belakang mengekalkan pelayan hidup. Jangan pasang pemantau luar.

## Had Aiven

1 GB storan dan 20 sambungan. Aiven boleh mematikan servis percuma yang lama tidak digunakan, selepas memberi notis melalui e-mel. Hidupkan semula di konsol Aiven; ia boleh dihidupkan pada bila-bila masa.
