# Jembatan VibeCode

Proxy yang memegang kunci API, supaya aplikasi tidak perlu membawanya.

Tanpa ini, kunci ikut terkemas ke dalam installer dan bisa diekstrak siapa pun
yang memasangnya — `app.asar` adalah arsip biasa. Dengan ini, yang ada di mesin
pengguna hanyalah ID token Firebase miliknya sendiri: berumur satu jam, terikat
satu akun, dan tidak bernilai apa pun di luar jembatan.

## Yang dilakukannya

1. Memverifikasi **tanda tangan** ID token Firebase (bukan sekadar men-decode)
2. Menegakkan kuota harian per akun
3. Memilih hulu dari **daftar model yang diizinkan**, bukan dari yang diminta klien
4. Meneruskan dengan kunci asli, lalu menyalurkan balik aliran jawabannya apa adanya

## Deploy

### 1. Buat situs Netlify

```bash
git clone https://github.com/fahrizaza/proxy.git
cd proxy
npm i -g netlify-cli
netlify login
netlify init          # pilih "Create & configure a new site"
```

Saat ditanya build command, kosongkan. Publish directory: `public`.

> Berkas di repo ini adalah salinan dari folder `proxy/` di repo utama VibeCode.
> Di sanalah pagar ujinya hidup — `jembatan.test.ts` menolak bila tabel rute di
> `rute.ts` menyimpang dari katalog model aplikasi. Ubah di repo utama lebih
> dulu, lalu salin ke sini.

### 2. Pasang rahasianya

Kunci hanya hidup di sini — **jangan pernah menaruhnya di berkas mana pun di repo**:

```bash
netlify env:set FIREBASE_PROJECT_ID "<project-id-firebase-anda>"
netlify env:set KUNCI_OPENROUTER    "sk-or-v1-..."
netlify env:set KUNCI_ALIBABA       "sk-sp-..."
```

Opsional:

```bash
netlify env:set KUOTA_HARIAN "300"     # jatah permintaan per akun per hari
netlify env:set URL_ATRIBUSI "https://github.com/fahrizaza/VibeCodeSC"
```

`FIREBASE_PROJECT_ID` harus **sama persis** dengan `VIBECODE_FIREBASE_PROJECT_ID`
di `.env` akar repo. Kalau berbeda, setiap token ditolak dengan `token_ditolak`
dan tidak ada petunjuk lain yang menyebut sebabnya.

### 3. Terbitkan

```bash
netlify deploy --prod
```

Catat alamatnya, mis. `https://vibecode-jembatan.netlify.app`.

### 4. Arahkan aplikasi ke sana

Di `.env` **akar repo** (bukan di folder ini):

```
VIBECODE_URL_JEMBATAN=https://vibecode-jembatan.netlify.app/v1
```

Akhiran `/v1` wajib — itu path yang dilayani Edge Function.

Lalu bangun ulang:

```bash
npm run build:modern
```

Sejak titik ini `VIBECODE_OPENROUTER_KEY` tidak lagi dipakai. Anda boleh
mengosongkannya.

## Memastikan ia benar-benar jalan

Token ditolak tanpa login — ini yang **harus** Anda lihat:

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  https://<situs-anda>.netlify.app/v1/key
# 401
```

Kalau menjawab 200, verifikasi tokennya tidak jalan dan jembatan Anda terbuka.

Di aplikasi: masuk dengan akun Firebase, lalu kirim satu prompt. Bila jawabannya
mengalir, seluruh jalur sudah lewat jembatan — aplikasi tidak punya kunci lain
untuk dipakai.

## Batas yang perlu Anda tahu

| | |
|---|---|
| CPU per permintaan | **50 ms** — waktu menunggu hulu tidak dihitung |
| Header harus terkirim dalam | 40 detik, sesudah itu boleh streaming tanpa batas |
| Invokasi Edge Function (gratis) | 1 juta/bulan |

Karena itu berkas ini **tidak pernah menyentuh isi aliran jawaban**. Mem-parse
tiap potongan SSE untuk menghitung token akan memakan puluhan milidetik pada
jawaban panjang dan membunuh permintaan di tengah — gejalanya jawaban terputus
separuh kalimat, hanya pada jawaban panjang, sehingga terasa acak.

## Kuota bukan pengganti batas keras

Kuota di sini menghitung **jumlah permintaan**, bukan rupiah. Satu permintaan
dengan konteks satu juta token jauh lebih mahal daripada seribu permintaan
pendek.

Batas kredit keras di dasbor OpenRouter dan Alibaba tetap wajib. Itu satu-satunya
lapisan yang benar-benar membatasi kerugian.
