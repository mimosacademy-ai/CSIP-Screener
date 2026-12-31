# Had yang diketahui

## Dagangan

- **Tiada strategi terbukti untung selepas kos.** Lihat [KAJIAN-STRATEGI.md](../KAJIAN-STRATEGI.md). Sistem yang berfungsi tidak bermakna signal yang untung.
- Rekod live bermula 26 Disember 2026. Ia terlalu pendek, dan signal rugi tamat lebih awal daripada signal untung.
- Funding dalam kajian ialah anggaran. Tiada buku order dalam data sejarah.
- Julat purata menganggap setiap signal bebas. Coin bergerak bersama, jadi julat sebenar lebih lebar.

## Operasi

- Pelayan Render percuma tidur selepas 15 minit tanpa pelawat. Tugas ejen berhenti ketika itu, dan hanya tempoh terbaharu dibuat selepas ia bangun. Signal yang terlepas ditulis lewat dan ditanda lewat.
- Binance menyekat IP pelayan sehingga 31 Disember 2026, 13:06 UTC. Sistem menggunakan Bybit dan merekod sumbernya. Had ini tidak dipintas.
- Satu tugas pada satu masa. Tugas yang melepasi empat minit dianggap gagal dan dicuba semula.
- GitHub mematikan jadual selepas 60 hari tanpa aktiviti dalam repositori.

## Belum disahkan

- Tugas ejen dalam production. Ia hanya berjalan selepas PR digabungkan. Setakat ini ia disahkan pada pelayan tempatan dengan data pasaran sebenar daripada OKX.
- Kerja `trial` di GitHub Actions. Ia dijalankan secara tempatan atas arkib yang sama.
- Panel dengan Claude. Tiada API key, jadi hanya peraturan tetap diuji.
- Dua pelayan yang mengambil tugas serentak pada masa sebenar. Ia diuji sebagai urutan, bukan beban serentak.
