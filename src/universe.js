// Pionex tidak menandakan saham, ETF dan komoditi bertoken dalam API, jadi pengelasan dibuat di sini.
// Disemak terhadap senarai PERP Pionex pada 2026-12-28.

/** Saham dan ETF bertoken berakhir dengan "X". Hanya kripto berikut yang turut berakhir dengan "X". */
const CRYPTO_ENDING_X = new Set([
  'ARX', 'AVAX', 'BEAMX', 'CFX', 'CVX', 'GMX', 'IMX', 'INX', 'MYX', 'POLYX', 'SLX', 'SNX', 'SPX', 'STX', 'TRX', 'ZRX',
]);

const NON_CRYPTO = new Set([
  'BRENTOIL', 'COPPER', 'NATGAS', 'WTI', 'XAG', 'XAU', 'XPD', 'XPT', // komoditi
  'PAXG', 'XAUT', // token bersandar emas
  'CBRS', 'CF', 'HYUNDAI', 'SKHY', 'SMSN', // saham
  'ANT', 'ANTHROPIC', 'MOONSHOT', 'OPENAI', // pra-IPO; ANT didagang jauh daripada harga token Aragon
]);

/** `base`: aset asas, cth. 'BTC'. Simbol baharu berakhir "X" dikecualikan sehingga disenaraikan di atas. */
export const isCrypto = (base) => !NON_CRYPTO.has(base) && (!base.endsWith('X') || CRYPTO_ENDING_X.has(base));
