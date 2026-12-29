# Pindahkan pangkalan data tanpa terminal

Panduan ini menggantikan langkah 2 dan 3 dalam bahagian Q `docs/FASA-13.md`. Ia menggunakan butang backup dalam aplikasi, jadi `pg_dump` tidak diperlukan. DB lama tidak disentuh, jadi anda boleh berundur.

**Dipindahkan:** isyarat, bacaan indikator setiap isyarat, akaun latihan, rekod panel agen, versi strategi dan tetapan.
**Tidak dipindahkan:** candle (dimuat turun semula daripada exchange), log scan, sejarah status, sejarah amaran, keputusan backtest lama dan perbualan AI.

## Sebelum mula

1. Buat backup sekarang: Settings, Backup, **Download backup**. Simpan fail itu.
2. Buka `confluence-db` di Render dan catat tarikh tamatnya.
3. Deploy versi yang mengandungi panduan ini. Versi lama tidak menyimpan bacaan indikator dalam backup, dan boleh memilih versi strategi yang salah selepas pemulihan.

## DB baharu di Aiven (pilihan yang dipakai)

1. Daftar di <https://aiven.io/free-postgresql-database>. Kad tidak diperlukan; jangan tambah kad.
2. Cipta servis **PostgreSQL** dengan pelan **Free**. Jika wilayah boleh dipilih, pilih yang paling dekat dengan Singapura, tempat pelayan Render.
3. Tunggu status **Running**, kemudian salin **Service URI**. Jangan hantar dalam chat.
4. Dalam alamat itu, tukar `?sslmode=require` kepada `?sslmode=no-verify`.

Cipta servis ini hanya apabila anda bersedia membuat pertukaran: Aiven boleh mematikan servis percuma yang tidak digunakan dalam beberapa jam pertama. Ia boleh dihidupkan semula. Had percuma: 1 GB storan dan 20 sambungan. Aplikasi menggunakan paling banyak 5 sambungan bagi setiap salinan.

## Pertukaran

1. Di Render, buka servis web, kemudian **Environment**. Salin nilai `DATABASE_URL` lama ke tempat selamat. Jangan hantar dalam chat.
2. Tambah `DISABLE_SCHEDULER` dengan nilai `1`, simpan dan tunggu Live. Scan berhenti, jadi tiada rekod baharu tertinggal.
3. Muat turun backup **sekali lagi**. Ini salinan muktamad.
4. Tukar `DATABASE_URL` kepada alamat DB baharu, dengan `?sslmode=no-verify` di hujungnya. Simpan dan tunggu Live. Jadual dicipta sendiri semasa mula.
5. Settings, Backup, **Restore from file**. Pilih fail dari langkah 3. Mesej mesti menyebut bilangan isyarat **dan** "panel, paper and learning records".
6. Bandingkan bilangan isyarat, akaun latihan dan versi strategi dengan yang lama.
7. Buang `DISABLE_SCHEDULER`, simpan dan tunggu Live. Scan bermula semula.

`DISABLE_SCHEDULER` penting: jika scan sempat menyimpan satu calon isyarat dahulu, rekod panel tidak akan dipulihkan.

`sslmode=no-verify` menyulitkan sambungan tetapi tidak mengesahkan sijil pelayan. `sslmode=require` gagal dengan pustaka `pg` semasa jika sijil DB ditandatangani sendiri.

**Undur:** kembalikan `DATABASE_URL` lama dan buang `DISABLE_SCHEDULER`. Rekod selepas pertukaran hanya ada dalam DB baharu.

**Blueprint Render:** `render.yaml` masih menunjuk kepada `confluence-db`. Jika servis dicipta melalui Blueprint, matikan Auto Sync sebelum langkah 4, kerana sync boleh mengembalikan alamat lama.

**Jika DB baharu ialah Supabase:** guna alamat *session pooler* (port 5432). Kemudian tutup akses API awam kepada jadual, kerana aplikasi tidak menggunakannya:

```sql
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
```

## Pemantau luar

Arahkan pemantau ke `https://<alamat-anda>/api/health?scan=1` setiap 10 minit. Alamat ini tidak memerlukan kata laluan dan membalas 503 apabila scan berhenti. Kesan sampingannya, pelayan percuma tidak tidur. Risiko dasar Render diterangkan dalam bahagian N `docs/FASA-13.md`.

## Selesai apabila

Selepas 24 jam, halaman System menunjukkan liputan scan sekurang-kurangnya 95% dan tiada isyarat lapuk ditunjukkan sebagai semasa.
