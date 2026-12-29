# Jalankan di Oracle Cloud Always Free

Satu pelayan kecil yang tidak tidur menjalankan aplikasi, dan Caddy memberinya alamat HTTPS. Data disimpan di Aiven, jadi pelayan boleh dibina semula tanpa kehilangan rekod. Render kekal hidup sehingga pelayan ini terbukti berfungsi.

## 1. Cipta pelayan

Dalam konsol Oracle: menu, **Compute**, **Instances**, **Create instance**.

| Tetapan | Pilihan |
|---|---|
| Image | **Ubuntu 24.04** (Change image) |
| Shape | Ampere, **VM.Standard.A1.Flex**, **1 OCPU, 2 GB** |
| Networking | VCN baharu, subnet awam, **Assign a public IPv4 address: Yes** |
| SSH keys | **Generate a key pair for me**, kemudian **Save private key** |

Kunci itu hanya boleh dimuat turun sekali. Jangan kongsi atau hantar dalam chat.

- **Kenapa 2 GB, bukan 12 GB:** Oracle boleh menarik balik pelayan percuma yang terbiar. Pada A1, CPU, rangkaian **dan** memori mesti semuanya di bawah 20% selama 7 hari. Pada 2 GB, penggunaan memori aplikasi dan sistem dijangka melebihi 20%. Semak graf memori selepas sehari.
- **"Out of host capacity":** slot percuma penuh. Cuba availability domain lain, atau cuba semula kemudian. Jangan naik taraf ke Pay As You Go untuk mengelaknya.

## 2. Buka port web

Pada halaman pelayan, buka subnet, kemudian security list, dan pilih **Add Ingress Rules**. Tambah dua peraturan: Source CIDR `0.0.0.0/0`, protokol TCP, Destination Port `80`, dan sekali lagi untuk `443`.

## 3. Pasang

Salin **Public IP address** pelayan. Di Terminal (Mac) atau PowerShell (Windows):

```bash
ssh -i LOKASI-FAIL-KUNCI ubuntu@ALAMAT-IP
```

Kemudian, dalam pelayan:

```bash
git clone https://github.com/mimosacademy-ai/csip-screener && sudo bash csip-screener/deploy/server/setup.sh
```

Tampal alamat Aiven apabila diminta. Alamat itu tidak dipaparkan, dan `sslmode` dibetulkan secara automatik. Pemasangan mengambil beberapa minit dan berakhir dengan alamat laman. Lihat kata laluan dan token MCP dengan:

```bash
sudo cat csip-screener/deploy/server/.env
```

## 4. Tukar penyambung MCP

Tukar alamat penyambung kepada `https://ALAMAT-LAMAN/api/mcp` dengan token yang baharu.

## 5. Sahkan, kemudian tutup Render

Selepas 24 jam, halaman System mesti menunjukkan liputan scan sekurang-kurangnya 95%. Barulah hentikan servis di Render. Kedua-dua pelayan boleh berjalan serentak kerana masing-masing menggunakan pangkalan data sendiri. **Jangan tetapkan alamat Aiven di Render**, kerana hanya satu pelayan patut scan pada satu pangkalan data.

## Kemas kini

```bash
cd ~/csip-screener && git pull && sudo bash deploy/server/setup.sh
```

## Jika ada masalah

- Log: `cd ~/csip-screener/deploy/server && sudo docker compose logs --tail 50 app`
- Laman tidak dibuka tetapi log aplikasi baik: semak langkah 2, kemudian `sudo docker compose logs caddy`.
- Tukar alamat pangkalan data: padam `.env` dalam `deploy/server`, kemudian jalankan `setup.sh` semula. Kata laluan dan token akan bertukar juga.
