# Urbann Attier — panduan gaya visual

Status: **gaya acuan disetujui** untuk pekerjaan desain berikutnya. Gunakan dokumen ini sebagai titik awal saat menyegarkan tampilan halaman lain; jangan mengubah seluruh situs sekaligus tanpa membahas ruang lingkupnya.

## Identitas visual

- Kesan: butik modest fashion yang hangat, rapi, tenang, dan premium.
- Latar utama: ivory lembut `#f8f5f1`; permukaan kartu `#fffdfa` atau putih.
- Teks utama: charcoal `#302b2c`; teks pendukung `#70686a`.
- Aksen utama dan tombol penting: burgundy `#870b2d` (teks putih).
- Aksen sekunder: gold `#b79a68`; garis/border hangat `#e8ddd0`.
- Status memakai warna yang mudah dikenali: hijau untuk selesai/berhasil, emas untuk menunggu, biru kehijauan untuk pengiriman, dan burgundy lembut untuk pembatalan/perhatian.

## Tipografi dan komponen

- Judul dan nama bagian memakai serif klasik seperti Georgia; isi, label, dan tombol memakai sans-serif yang mudah dibaca.
- Gunakan ruang kosong yang cukup, garis tipis berwarna hangat, radius kartu sekitar 10–20 px, dan bayangan sangat lembut bila membantu pemisahan.
- Tombol utama berbentuk jelas dengan latar burgundy. Aksi sekunder memakai latar ivory/putih dan border hangat. Semua kontrol harus punya keadaan fokus yang terlihat.
- Badge status berbentuk pil dengan warna latar lembut dan teks kontras. Jangan mengandalkan warna saja untuk menyampaikan status; sertakan label.
- Hindari animasi dekoratif yang tidak diperlukan. Jika ada transisi, buat singkat dan hormati `prefers-reduced-motion`.

## Tata letak responsif dan aksesibilitas

- Mulai dari layar ponsel: satu kolom, tombol mudah disentuh, teks tidak terpotong, dan kontrol kategori dapat digeser mendatar bila ruang sempit.
- Di layar lebar, gunakan ruang tambahan untuk hierarki dan pemisahan bagian, bukan untuk memperlebar paragraf tanpa batas.
- Pertahankan kontras teks yang nyaman, label formulir yang jelas, urutan heading yang benar, fokus keyboard, dan status dinamis yang diumumkan melalui `aria-live`.
- Pertahankan bahasa antarmuka Indonesia yang ringkas dan konsisten.

## Referensi implementasi saat ini

- Token dasar berada di `akun.css`; halaman akun dan riwayat pesanan menjadi contoh penerapan pertama. Terapkan palet dan aturan komponen ini secara konsisten saat halaman lain dikerjakan.
