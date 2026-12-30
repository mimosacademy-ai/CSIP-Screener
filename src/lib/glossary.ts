/** Words a new trader meets in this app, in plain Malay. Order is the order they are needed in. */
export type Term = { word: string; meaning: string };

export const GLOSSARY: Term[] = [
  { word: "Long", meaning: "Anda jangka harga naik. Untung jika naik, rugi jika turun." },
  { word: "Short", meaning: "Anda jangka harga turun. Untung jika turun, rugi jika naik." },
  { word: "Zon masuk", meaning: "Julat harga untuk masuk. Di luar julat ini, kiraan risiko tidak lagi tepat." },
  { word: "Stop loss (SL)", meaning: "Harga untuk keluar apabila jangkaan salah. Ia mengehadkan rugi." },
  { word: "Sasaran (TP)", meaning: "Harga untuk ambil untung. TP1 ialah sasaran pertama." },
  { word: "R", meaning: "Jumlah yang anda sanggup rugi dalam satu dagangan. Jika anda risikokan 5 USDT, +1R ialah untung 5 USDT dan -1R ialah rugi 5 USDT." },
  { word: "Kos", meaning: "Yuran exchange, beza harga semasa masuk dan keluar, dan funding. Kos ditolak walaupun anda untung." },
  { word: "Leverage", meaning: "Pinjaman untuk membuka posisi yang lebih besar. Untung dan rugi membesar bersama." },
  { word: "Funding", meaning: "Bayaran berkala antara pemegang long dan short dalam kontrak perpetual." },
  { word: "Likuidasi", meaning: "Bursa menutup posisi anda secara paksa kerana wang jaminan tidak lagi cukup. Leverage tinggi menjadikannya lebih dekat." },
  { word: "Spread", meaning: "Beza antara harga beli dan harga jual pada saat yang sama. Anda membayarnya setiap kali masuk dan keluar." },
  { word: "Timeframe", meaning: "Tempoh satu candle. Pada M15, setiap candle mewakili 15 minit." },
  { word: "Candle", meaning: "Satu batang pada carta. Ia menunjukkan harga buka, tutup, tertinggi dan terendah dalam satu tempoh." },
  { word: "EMA200", meaning: "Purata harga 200 candle. Harga di atasnya biasanya dibaca sebagai arah naik, di bawahnya arah turun." },
  { word: "ATR", meaning: "Purata jarak gerakan satu candle. Digunakan untuk menilai sama ada stop loss terlalu rapat." },
  { word: "Pasaran mendatar", meaning: "Harga naik turun dalam julat yang sama tanpa arah jelas." },
  { word: "Win rate", meaning: "Peratus dagangan yang menang. Win rate tinggi masih boleh rugi jika kekalahan lebih besar daripada kemenangan." },
  { word: "Skor dan gred", meaning: "Berapa banyak syarat strategi dipenuhi. Ini bukan peluang menang." },
];
