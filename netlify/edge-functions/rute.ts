/**
 * Keputusan hulu: model mana dilayani penyedia mana.
 *
 * BERKAS TERPISAH DAN TANPA IMPOR, supaya bisa diuji sungguhan. `jembatan.ts`
 * mengimpor `@netlify/blobs` yang hanya ada saat dijalankan Netlify, jadi apa
 * pun yang tinggal di sana hanya bisa "diuji" dengan membaca teksnya — dan
 * pembacaan teks tidak menangkap `?? 'openrouter'` yang disisipkan seseorang di
 * kemudian hari. Justru itu mutasi yang paling berbahaya di seluruh proxy ini.
 */

export type Hulu = 'openrouter' | 'alibaba';

/**
 * Peta model → hulu, dan ini PENJAGA KEAMANANNYA.
 *
 * Hulu tidak pernah diambil dari apa pun yang dikirim klien. Kalau aplikasi
 * boleh menyebut URL atau nama penyedia dan jembatan menurutinya, yang dibangun
 * bukan proxy melainkan open relay: siapa pun yang punya satu akun bisa
 * meneruskan permintaan ke mana saja dengan kunci Anda.
 *
 * Harus sinkron dengan `MODEL_TERDAFTAR` di packages/protocol/src/katalog-model.ts;
 * `jembatan.test.ts` menolak bila keduanya menyimpang.
 */
export const RUTE: Readonly<Record<string, Hulu>> = {
  'nvidia/nemotron-3-ultra-550b-a55b:free': 'openrouter',
  'minimax/minimax-m3:free': 'openrouter',
  'deepseek-v4-flash-0731': 'alibaba',
  'deepseek-v4-pro-0813': 'alibaba',
};

/**
 * Hulu untuk sebuah model, atau `null` bila tidak dilayani.
 *
 * `null` — TIDAK PERNAH sebuah nilai bawaan. Model yang tidak dikenal harus
 * ditolak, karena "tidak dikenal" berarti kita tidak tahu siapa yang seharusnya
 * membayarnya.
 */
export function huluUntuk(model: string): Hulu | null {
  return Object.prototype.hasOwnProperty.call(RUTE, model) ? RUTE[model] : null;
}
