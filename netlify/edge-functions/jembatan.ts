import { huluUntuk } from '../../lib/rute.ts';

/**
 * Jembatan VibeCode: satu-satunya pihak yang memegang kunci API.
 *
 * MENGAPA ADA. Kunci yang ditanam ke dalam installer bisa diekstrak siapa pun
 * yang memasang aplikasi — `app.asar` adalah arsip biasa, dan satu `grep` cukup.
 * Tidak ada penyamaran yang bertahan terhadap itu, karena kunci harus utuh saat
 * dipakai. Satu-satunya jalan keluar adalah kunci tidak pernah sampai ke mesin
 * pengguna sama sekali.
 *
 * Yang dikirim aplikasi sebagai gantinya adalah ID token Firebase miliknya
 * sendiri: kredensial berumur satu jam, terikat satu akun, dan tidak bernilai
 * apa pun di luar jembatan ini.
 *
 * ANGGARAN CPU. Netlify Edge Function dibatasi 50 ms CPU per permintaan, tetapi
 * waktu MENUNGGU hulu tidak dihitung. Karena itu berkas ini tidak pernah
 * menyentuh isi aliran jawaban: badan respons diteruskan sebagai `hulu.body`
 * apa adanya. Mem-parse tiap potongan SSE untuk menghitung token akan memakan
 * puluhan milidetik pada jawaban panjang dan membunuh permintaan di tengah —
 * gejalanya jawaban yang terputus separuh kalimat, dan hanya pada jawaban
 * panjang, sehingga terasa acak.
 */

// ---------------------------------------------------------------------------
// Konfigurasi
// ---------------------------------------------------------------------------

const URL_OPENROUTER = 'https://openrouter.ai/api/v1';

/**
 * Gerbang Token Plan Alibaba.
 *
 * BUKAN `dashscope-intl.aliyuncs.com`. Keduanya hidup, keduanya menerima path
 * yang sama, dan yang salah menjawab 401 `invalid_api_key` — kegagalan yang
 * membaca seperti kunci rusak padahal hostnya yang keliru. Nilai ini harus
 * SAMA PERSIS dengan `URL_DASHSCOPE` di client.ts.
 */
const URL_ALIBABA = 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1';

/** Jatah permintaan per akun per hari. */
const KUOTA_BAWAAN = 300;

const JWK_FIREBASE =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

function env(nama: string): string {
  // @ts-expect-error — `Netlify` global hanya ada saat dijalankan Netlify.
  return (globalThis.Netlify?.env?.get(nama) ?? '') as string;
}

// ---------------------------------------------------------------------------
// Verifikasi ID token Firebase
// ---------------------------------------------------------------------------

interface KunciJwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg: string;
}

let temboloKunci: { kunci: Map<string, CryptoKey>; kedaluwarsa: number } | null = null;

/**
 * Kunci publik Google, ditembolok sampai `max-age` yang ia sebutkan sendiri.
 *
 * Tanpa tembolok setiap permintaan menambah satu round-trip ke Google sebelum
 * menyentuh hulu — dan Google merotasi kunci ini hanya beberapa kali sehari,
 * jadi mengambilnya berulang kali murni pemborosan.
 */
async function kunciFirebase(): Promise<Map<string, CryptoKey>> {
  const sekarang = Date.now();
  if (temboloKunci !== null && temboloKunci.kedaluwarsa > sekarang) return temboloKunci.kunci;

  const r = await fetch(JWK_FIREBASE);
  if (!r.ok) throw new Error(`JWKS Google menjawab ${r.status}`);

  const cc = r.headers.get('cache-control') ?? '';
  const m = /max-age=(\d+)/.exec(cc);
  const umurMs = m ? Number(m[1]) * 1000 : 3600_000;

  const body = (await r.json()) as { keys?: KunciJwk[] };
  const kunci = new Map<string, CryptoKey>();
  for (const j of body.keys ?? []) {
    if (j.kty !== 'RSA' || j.alg !== 'RS256') continue;
    kunci.set(
      j.kid,
      await crypto.subtle.importKey(
        'jwk',
        { kty: j.kty, n: j.n, e: j.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      ),
    );
  }

  temboloKunci = { kunci, kedaluwarsa: sekarang + umurMs };
  return kunci;
}

function dariBase64Url(s: string): Uint8Array {
  const p = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const biner = atob(p);
  const out = new Uint8Array(biner.length);
  for (let i = 0; i < biner.length; i += 1) out[i] = biner.charCodeAt(i);
  return out;
}

function bacaJson(bagian: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(dariBase64Url(bagian))) as Record<string, unknown>;
}

/**
 * Kembalikan `uid` bila token sah, atau `null`.
 *
 * TANDA TANGANNYA DIPERIKSA, bukan hanya di-decode. Men-decode saja berarti
 * siapa pun bisa mengarang `{"sub":"siapa-saja"}`, mengirimnya tanpa tanda
 * tangan yang sah, dan memakai kuota orang lain — atau membuat akun tak
 * terbatas tanpa pernah mendaftar.
 */
async function uidDariToken(token: string, projectId: string): Promise<string | null> {
  const bagian = token.split('.');
  if (bagian.length !== 3) return null;

  let header: Record<string, unknown>;
  let isi: Record<string, unknown>;
  try {
    header = bacaJson(bagian[0]);
    isi = bacaJson(bagian[1]);
  } catch {
    return null;
  }

  if (header['alg'] !== 'RS256') return null;
  const kid = String(header['kid'] ?? '');
  const kunci = (await kunciFirebase()).get(kid);
  if (!kunci) return null;

  const sah = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    kunci,
    dariBase64Url(bagian[2]),
    new TextEncoder().encode(`${bagian[0]}.${bagian[1]}`),
  );
  if (!sah) return null;

  // Klaim diperiksa SESUDAH tanda tangan: memeriksanya lebih dulu berarti
  // mempercayai isi yang belum terbukti berasal dari Google.
  const detik = Math.floor(Date.now() / 1000);
  if (typeof isi['exp'] !== 'number' || isi['exp'] <= detik) return null;
  if (typeof isi['iat'] === 'number' && isi['iat'] > detik + 300) return null;
  if (isi['aud'] !== projectId) return null;
  if (isi['iss'] !== `https://securetoken.google.com/${projectId}`) return null;

  const uid = String(isi['sub'] ?? '');
  return uid.length > 0 ? uid : null;
}

// ---------------------------------------------------------------------------
// Kuota
// ---------------------------------------------------------------------------

function hariIni(): string {
  return new Date().toISOString().slice(0, 10);
}

interface Kuota {
  terpakai: number;
  batas: number;
}

/**
 * Toko kuota, diimpor SECARA DINAMIS.
 *
 * Impor statis yang gagal diselesaikan menggagalkan SELURUH edge function saat
 * deploy — bukan hanya kuotanya. Akibatnya `/v1/*` menjawab 404 dan aplikasi
 * tampak seolah jembatannya tidak pernah terbit, padahal yang bermasalah satu
 * modul yang bahkan tidak wajib. Dengan impor dinamis di dalam `try`, hilangnya
 * modul ini menurunkan kuota menjadi tidak-menegakkan, dan jalur utamanya tetap
 * hidup.
 */
async function toko(): Promise<{
  get: (k: string) => Promise<string | null>;
  set: (k: string, v: string) => Promise<void>;
}> {
  const { getStore } = (await import('@netlify/blobs')) as {
    getStore: (o: { name: string; consistency: string }) => never;
  };
  return getStore({ name: 'kuota', consistency: 'strong' });
}

async function bacaKuota(uid: string): Promise<Kuota> {
  const batas = Number(env('KUOTA_HARIAN')) || KUOTA_BAWAAN;
  try {
    const store = await toko();
    const nilai = await store.get(`${uid}/${hariIni()}`);
    return { terpakai: Number(nilai) || 0, batas };
  } catch {
    // Toko tidak tersedia BUKAN alasan menolak melayani; ia alasan untuk tidak
    // mengklaim tahu. Batas keras di dasbor penyedia tetap menjadi jaring
    // terakhir, dan itu satu-satunya yang benar-benar membatasi kerugian.
    return { terpakai: 0, batas };
  }
}

async function catatPemakaian(uid: string, terpakai: number): Promise<void> {
  try {
    const store = await toko();
    await store.set(`${uid}/${hariIni()}`, String(terpakai + 1));
  } catch {
    // sengaja diam — lihat alasan di `bacaKuota`
  }
}

// ---------------------------------------------------------------------------
// Penangan
// ---------------------------------------------------------------------------

function galat(status: number, kode: string, pesan: string): Response {
  // Bentuknya meniru galat OpenRouter supaya klien yang sudah ada bisa
  // membacanya tanpa cabang khusus.
  return new Response(JSON.stringify({ error: { code: kode, message: pesan } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export default async function jembatan(request: Request): Promise<Response> {
  const projectId = env('FIREBASE_PROJECT_ID');
  if (projectId === '') return galat(500, 'salah_konfigurasi', 'FIREBASE_PROJECT_ID belum disetel.');

  const auth = request.headers.get('authorization') ?? '';
  if (!auth.startsWith('Bearer ')) {
    return galat(401, 'tanpa_token', 'Permintaan tanpa ID token Firebase.');
  }

  const uid = await uidDariToken(auth.slice(7).trim(), projectId).catch(() => null);
  if (uid === null) return galat(401, 'token_ditolak', 'ID token tidak sah atau kedaluwarsa.');

  const jalur = new URL(request.url).pathname.replace(/^\/v1/, '');
  const kuota = await bacaKuota(uid);

  /*
    `/key` menjawab dengan kuota PEMANGGIL, bukan saldo pemilik aplikasi.

    Menjawabkan saldo asli berarti setiap pengguna bisa melihat sisa uang Anda,
    dan angka itu juga tidak berarti apa-apa baginya. Bentuk responsnya tetap
    bentuk OpenRouter supaya `saldoKunci()` di klien tidak perlu diubah.
  */
  if (jalur === '/key') {
    return Response.json({
      data: {
        usage: kuota.terpakai,
        limit: kuota.batas,
        limit_remaining: Math.max(0, kuota.batas - kuota.terpakai),
        is_free_tier: false,
      },
    });
  }

  if (jalur !== '/chat/completions') {
    return galat(404, 'jalur_tak_dikenal', `Jembatan tidak melayani ${jalur}.`);
  }

  if (kuota.terpakai >= kuota.batas) {
    return galat(429, 'kuota_habis', `Jatah harian ${kuota.batas} permintaan sudah terpakai.`);
  }

  let badan: Record<string, unknown>;
  try {
    badan = (await request.json()) as Record<string, unknown>;
  } catch {
    return galat(400, 'badan_bukan_json', 'Badan permintaan bukan JSON yang sah.');
  }

  const model = String(badan['model'] ?? '');
  const rute = huluUntuk(model);
  if (rute === null) {
    return galat(400, 'model_tak_dikenal', `Model "${model}" tidak dilayani jembatan ini.`);
  }

  const kunci = rute === 'alibaba' ? env('KUNCI_ALIBABA') : env('KUNCI_OPENROUTER');
  if (kunci === '') {
    return galat(500, 'kunci_hilang', `Kunci untuk rute ${rute} belum disetel di Netlify.`);
  }

  const header: Record<string, string> = {
    Authorization: `Bearer ${kunci}`,
    'Content-Type': 'application/json',
  };
  // Atribusi hanya dikenal OpenRouter; gerbang Alibaba pernah menolak permintaan
  // karena header asing, dengan pesan yang tidak menyebut header sama sekali.
  if (rute === 'openrouter') {
    header['HTTP-Referer'] = env('URL_ATRIBUSI') || 'https://github.com/fahrizaza/VibeCodeSC';
    header['X-Title'] = 'VibeCode';
  }

  const hulu = await fetch(`${rute === 'alibaba' ? URL_ALIBABA : URL_OPENROUTER}/chat/completions`, {
    method: 'POST',
    headers: header,
    body: JSON.stringify(badan),
  });

  // Dicatat hanya bila hulu benar-benar menerima permintaannya. Menagih kuota
  // untuk 4xx/5xx berarti kegagalan di sisi kita menghabiskan jatah pengguna.
  if (hulu.ok) await catatPemakaian(uid, kuota.terpakai);

  /*
    Badan diteruskan APA ADANYA — inilah yang menjaga CPU mendekati nol.

    `hulu.body` adalah ReadableStream; mengembalikannya langsung membuat Netlify
    menyalurkan potongan SSE ke aplikasi tanpa kode ini pernah menyentuhnya.
  */
  return new Response(hulu.body, {
    status: hulu.status,
    headers: {
      'content-type': hulu.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}

export const config = { path: '/v1/*' };
