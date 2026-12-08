# Supabase Urbann Attier

Folder ini berisi migrasi Supabase untuk website Urbann Attier. Project yang saat ini dipakai website bernama `urbann attier store`. Jalankan hanya migrasi yang belum diterapkan pada project tersebut; jangan menjalankan migrasi awal berulang kali.

> **Status terbaru:** checkout website memakai DOKU Checkout; backend diarahkan ke Sandbox sampai akun DOKU Production siap. Fungsi Midtrans di bawah adalah integrasi lama yang dipertahankan untuk kompatibilitas data/migrasi, bukan jalur checkout aktif. Lihat [`PLAN-SUPABASE-PAYMENT.md`](../PLAN-SUPABASE-PAYMENT.md) untuk status rilis. Jangan menerima pembayaran sungguhan sebelum kredensial dan notifikasi DOKU Production dikonfigurasi dan diuji.

## Membuat database

1. Buka project Supabase `urbann attier store` dan **SQL Editor**.
2. Migrasi `202611040001_urbann_attier_initial_schema.sql` hanya untuk project baru yang belum memiliki tabel Urbann Attier. Jangan jalankan ulang pada database yang sudah berisi tabel atau produk.
3. Untuk project yang sedang dipakai, jalankan hanya migrasi yang belum diterapkan. Migrasi checkout dasar dan pembayaran lama tetap menjadi dasar kompatibilitas. Untuk jalur DOKU aktif, terapkan migrasi `202612030001_doku_checkout_payments.sql` setelah migrasi stok, pesanan, akun, diskon, dan affiliate yang menjadi dependensinya. Langkah ini dilakukan setelah migrasi prasyarat di bawah selesai. Jangan jalankan migrasi awal berulang kali.
4. Checkout aktif memakai DOKU Checkout. Fungsi `create-doku-payment` memeriksa ulang harga, stok, dan tarif pengiriman di server; `doku-notification` memverifikasi tanda tangan notifikasi sebelum memperbarui pembayaran dan stok; `get-doku-payment-status` mengembalikan status untuk token checkout. Notifikasi gagal (`FAILED`) diabaikan agar pelanggan dapat memilih metode lain pada halaman Checkout DOKU.
   Untuk pembayaran sukses yang notifikasinya tiba setelah pesanan kedaluwarsa, tinjau lalu jalankan migrasi `202612060001_doku_late_payment_reconciliation.sql` secara manual setelah migrasi DOKU dasar. Migrasi ini memakai stok yang masih tersedia untuk membuka kembali pesanan sebagai lunas; jika stok tidak mencukupi, pesanan tetap dibatalkan dengan status **Refund perlu ditangani** dan terkunci dari pemrosesan/pengiriman. Perubahan ini belum diterapkan ke Supabase.
5. Dashboard admin menyediakan daftar pesanan, perubahan ongkir/resi, dan tahap pemrosesan. Status pembayaran DOKU diperbarui otomatis setelah notifikasi valid diterima. Untuk transfer manual, admin harus memeriksa bukti sebelum mengubah status menjadi lunas.
6. Untuk akun pelanggan dan diskon, jalankan `202611140001_customer_accounts.sql` lalu `202611140002_member_discount.sql` setelah migrasi checkout dasar. Terapkan migrasi pembayaran DOKU setelah migrasi akun, diskon, dan affiliate selesai. Diskon 5% berlaku pada bagian harga ecer untuk maksimal lima pesanan yang berhasil dibayar. Pesanan menunggu pembayaran memegang kuota sementara; pembatalan, penolakan, atau refund melepaskannya. Nilai potongan dihitung ulang di server dan disimpan bersama sisa kuota pada data pesanan agar dapat dicetak di invoice.
7. Jalankan `202611140003_admin_order_realtime.sql` agar perubahan status pesanan masuk ke dashboard admin secara langsung. Dashboard menampilkan pemberitahuan untuk pesanan baru dan perubahan status pembayaran/tahap pesanan selama admin sedang membuka dashboard.
8. Jalankan `202611150001_admin_member_directory.sql` untuk mengaktifkan halaman **Data member** pada dashboard. Fungsi database membatasi daftar ini hanya untuk admin aktif dan mengambil email akun tanpa membuka tabel `auth.users` ke frontend publik.
9. Jalankan `202611150002_storefront_bestsellers.sql` untuk bagian **Terlaris** di halaman utama. Fungsi publik hanya mengembalikan ID produk aktif yang peringkatnya dihitung dari jumlah barang pada pesanan dengan pembayaran lunas; data pelanggan dan rincian pesanan tidak dibuka.
10. Jalankan `202611150003_homepage_spotlight_content.sql` untuk mengaktifkan pengaturan teaser **Coming Soon** dan kampanye promo di dashboard admin. Admin dapat mengatur teks, gambar, tautan, serta jadwal tampil/sembunyi. Konten promo hanya materi informasi dan tidak mengubah perhitungan diskon transaksi.
11. Jalankan `202611150004_promo_email_campaigns.sql` untuk membuat catatan kampanye email, token berhenti berlangganan, dan daftar penerima yang hanya dapat dibaca Edge Function. Pelanggan yang belum menyetujui, belum memverifikasi email, atau sudah berhenti berlangganan tidak akan dimasukkan.
12. Jalankan `202611160001_customer_account_dashboard.sql` setelah migrasi-migrasi di atas untuk menampilkan status/verifikasi member, email, profil, alamat utama, serta token diskon pada halaman akun. Migrasi ini mengisi alamat dari pesanan terbaru yang tertaut ke akun jika tersedia. Fungsi database hanya mengembalikan ringkasan milik akun yang sedang masuk dan hanya mengizinkan pemiliknya memperbarui profil.
13. Jika penyimpanan konten **Sorotan & promo** menampilkan `permission denied for table store_public_settings`, jalankan `202611160002_store_public_settings_admin_write.sql`. Migrasi ini memulihkan izin baca publik dan izin update untuk pengguna terautentikasi; kebijakan RLS tetap membatasi update hanya untuk admin aktif.
14. Jalankan `202611250001_product_categories.sql` untuk menyiapkan kategori bertingkat **Gamis → Gamis Anak/Gamis Dewasa** dan **One Set → One Set Anak**. Migrasi ini menautkan produk lama berlabel `Gamis` ke kategori induk Gamis, mempertahankan label lama, menyiapkan hak baca publik dan pengelolaan khusus admin, serta menambahkan tabel kategori ke Realtime jika publication tersedia. Setelah migrasi sukses, deploy file website terbaru agar filter kategori storefront dan pengelola kategori dashboard aktif. Produk baru wajib diberi kategori dari dashboard.
15. Untuk program affiliate, jalankan `202611250002_affiliate_program.sql` setelah migrasi kategori dan akun pelanggan. Migrasi ini menambah aplikasi affiliate, atribusi referral 30 hari, komisi 8% (dapat diubah admin), masa tunggu 3 hari setelah pesanan diterima, bonus 500 pcs per bulan, saldo minimum Rp100.000, dan antrean pencairan BCA. Checkout DOKU meneruskan atribusi affiliate untuk dihitung di server. Pencairan tetap dilakukan manual oleh admin setiap Jumat setelah pukul 15.00 WIB. Pelanggan mengajukan retur dan mengirim video unboxing melalui WhatsApp; admin meninjau buktinya lalu mencatat retur dari dashboard.
16. Jalankan `202611260001_admin_limit_two.sql` untuk membatasi akses dashboard menjadi maksimal dua admin aktif. Buat akun kedua melalui **Authentication → Users**, lalu masukkan `User UID`-nya ke `public.admin_users` sesuai petunjuk di bawah.
17. Jalankan `202611260002_affiliate_terms_version.sql` untuk mencatat persetujuan baru sebagai versi `2026-11-v2` saat calon affiliate mengirim pengajuan. Tampilkan benefit dan syarat lengkap sebelum pembuatan akun, lalu deploy file website affiliate terbaru.
18. Jalankan `202611260003_affiliate_closure_minimum.sql` agar penutupan akun tidak membuat saldo di bawah minimum otomatis dicairkan. Saldo tersebut tetap tercatat dan dapat dilihat sebagai ringkasan read-only setelah akun ditutup.

## Menyiapkan login pelanggan

1. Pastikan **Authentication → Providers → Email** aktif. Untuk penggunaan nyata, aktifkan verifikasi email dan siapkan layanan email SMTP Supabase agar email verifikasi dan pemulihan dapat terkirim dengan baik.
2. Buka **Authentication → URL Configuration**. Site URL lokal boleh berupa `http://127.0.0.1:5502`, tetapi tambahkan URL callback akun ke daftar **Redirect URLs**, termasuk `http://127.0.0.1:5502/akun.html?mode=new-password` dan `http://127.0.0.1:5502/affiliate.html`. Setelah situs dipublikasikan, tambahkan juga URL akun dan affiliate produksi. Template **Reset Password** harus menggunakan tautan `{{ .ConfirmationURL }}` agar `redirectTo` dari halaman akun dipakai.
3. Buka `akun.html` melalui Live Server untuk membuat akun, masuk, mengirim tautan lupa kata sandi, atau mengubah persetujuan email promosi. Biarkan Live Server berjalan saat tautan pemulihan dibuka. Jika Supabase mengarahkan token pemulihan ke halaman utama, `main.js` meneruskannya ke formulir kata sandi baru di `akun.html`. Akun pelanggan tidak mendapat akses admin; jangan menambahkan pelanggan ke tabel `admin_users`.
4. Tanpa persetujuan email promosi, pelanggan tetap dapat mendaftar dan masuk, tetapi tidak dimasukkan ke daftar penerima pengumuman promosi. Persetujuan dapat diubah dari halaman akun.

## Menyiapkan akun admin (maksimal dua admin aktif)

1. Di project Supabase yang sama, buka **Authentication → Users** dan buat pengguna dengan email yang akan dipakai untuk login dashboard.
2. Salin `User UID` pengguna tersebut.
3. Di **SQL Editor**, jalankan perintah berikut setelah mengganti UUID contoh dengan `User UID` pengguna:

```sql
insert into public.admin_users (user_id)
values ('GANTI-DENGAN-USER-UID');
```

Migrasi `202611260001_admin_limit_two.sql` membatasi jumlah admin aktif menjadi maksimal dua akun. Untuk admin kedua, ulangi langkah yang sama dengan akun dan `User UID` miliknya. Jangan menonaktifkan admin lama sebelum admin kedua berhasil masuk dan dikonfirmasi. Jangan menambahkan akun pengunjung ke tabel `admin_users`. Project URL dan anon/publishable key boleh digunakan oleh frontend setelah dashboard disiapkan; `service_role` key dan password database harus tetap rahasia.

## Isi database saat ini

Migrasi ini menyiapkan skema dan satu baris pengaturan toko. Data katalog dan stok belum dimasukkan, karena harga, ukuran, foto, dan stok final perlu mengikuti data produk yang sudah Anda siapkan. Nilai stok `NULL` berarti jumlah stok belum ditentukan.

Pesanan dan pembayaran hanya bisa dibaca atau diubah admin melalui kebijakan database. Checkout DOKU mencadangkan stok saat pesanan disiapkan. Stok fisik baru dikurangi setelah notifikasi pembayaran sukses yang valid diterima. Jika pembayaran kedaluwarsa atau pesanan dibatalkan, reservasi dilepas. Jangan menjalankan ulang migrasi awal pada database yang sudah berisi katalog atau pesanan.

## Cek ongkir RajaOngkir

1. Di Supabase project yang dipakai website, buka **Edge Functions → Secrets** dan simpan API key dengan nama `RAJAONGKIR_API_KEY`. Jangan menaruh key di file website atau mengirimkannya lewat chat.
2. Deploy fungsi `shipping-rates`, `create-doku-payment`, `doku-notification`, dan `get-doku-payment-status` dari folder `supabase/functions`. Pastikan **Verify JWT** dimatikan untuk fungsi-fungsi ini; endpoint pembayaran dan status tetap memvalidasi token checkout, sesi member, tanda tangan DOKU, serta hak akses di kode server. Fungsi notifikasi menerima autentikasi melalui tanda tangan DOKU.
3. Simpan `RAJAONGKIR_API_KEY`, `DOKU_CLIENT_ID`, `DOKU_SECRET_KEY`, `DOKU_ENVIRONMENT`, dan `DOKU_CALLBACK_URL` sebagai Supabase Edge Function Secrets. Gunakan `sandbox` untuk Sandbox dan `production` hanya setelah kredensial DOKU Production siap. Biarkan `DOKU_CALLBACK_URL` menunjuk ke halaman checkout HTTPS situs yang sedang dipakai. Saat `DOKU_ENVIRONMENT=sandbox`, fungsi `create-doku-payment` mengalihkan callback hanya untuk origin Live Server yang diizinkan (`http://127.0.0.1:5502` atau `http://localhost:5502`); jangan mengganti secret bersama menjadi URL localhost karena project Supabase ini juga dipakai situs live. Untuk Production, callback harus HTTPS; URL default adalah `https://urbannattier.com/checkout.html?payment_return=doku`. `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` disediakan di lingkungan Edge Functions Supabase; jangan memasukkan secret atau service role key ke frontend atau GitHub.
4. Atur Payment Notification URL ke `https://<project-ref>.supabase.co/functions/v1/doku-notification` untuk setiap kanal DOKU yang aktif. Pengujian lokal tetap memerlukan endpoint notifikasi yang dapat diakses dari internet; DOKU tidak dapat mengirim notifikasi ke localhost.
5. Checkout menghitung berat 500 gram per potong dan memverifikasi ulang layanan serta tarif RajaOngkir di server. Sebelum pembayaran Production dibuka, uji status berhasil, menunggu, dan gagal/kedaluwarsa, serta pastikan status pesanan dan reservasi stok sesuai.

API key RajaOngkir hanya disimpan sebagai secret server. Jangan menyalinnya ke `supabase-config.js`, JavaScript halaman, atau GitHub. API Shipping Cost RajaOngkir menghitung tarif live; respons dan ketersediaan layanan dapat berbeda sesuai rute dan kurir.

## WhatsApp manual dan pelacakan penerimaan

1. Jalankan migrasi `202612080001_whatsapp_delivery_automation.sql`, lalu `202612080002_manual_whatsapp_notifications.sql` pada project `urbann attier store`. Migrasi pertama menambahkan persetujuan WhatsApp, token invoice pelanggan, dan data pelacakan kurir. Migrasi kedua mematikan antrean kirim otomatis; jadwal tetap dipakai untuk memeriksa resi.
2. Deploy Edge Functions `doku-notification`, `customer-order-invoice`, dan `process-order-automations`. Untuk `customer-order-invoice` dan `process-order-automations`, matikan **Verify JWT**. Fungsi pelacakan tetap memeriksa secret `ORDER_AUTOMATION_SECRET`; halaman invoice menggunakan token acak per pesanan.
3. Tidak perlu menyiapkan WhatsApp Cloud API, template, atau token Meta. Pelanggan dapat memberi persetujuan opsional di checkout. Pada detail pesanan, admin yang sudah mendapat persetujuan dapat memeriksa pesan yang disiapkan, menambahkan alasan bila pembayaran gagal/tertunda, membuka WhatsApp Business, lalu menekan **Kirim** sendiri. Pesan berisi status dan tautan invoice.
4. Untuk tracking, Edge Function memakai `RAJAONGKIR_API_KEY` di server dan endpoint Tracking AWB `track/waybill`. Saat mengirim pesanan, admin harus mengisi kurir yang didukung (`J&T`, `JNE`, `SiCepat`, `SPX`, atau `Lion`) dan resi. Dashboard membedakan status kurir **terkirim** dari status **dikonfirmasi pelanggan**. Pelanggan mengonfirmasi penerimaan melalui tautan invoice.
5. Jika jadwal pelacakan sudah diaktifkan sebelumnya, biarkan `supabase/scheduled/order-automation.sql` tetap berjalan. Fungsi `process-order-automations` versi baru hanya memeriksa resi; tidak mengirim pesan WhatsApp.

## Kampanye email promo

1. Buat akun Resend, verifikasi domain pengirim, lalu siapkan API key untuk pengiriman. Pengiriman produksi memerlukan alamat `from` dari domain yang sudah diverifikasi.
2. Di **Supabase → Edge Functions → Secrets**, simpan `RESEND_API_KEY` dan `PROMO_FROM_EMAIL` (contoh format nilai: `Urbann Attier <promo@domain-anda>`). Jangan simpan API key di kode atau GitHub.
3. Terapkan migrasi `202611170001_promo_email_media.sql` untuk menyimpan gambar dan tautan tombol pada riwayat kampanye.
4. Deploy Edge Function dengan nama persis `promo-email` dari folder `supabase/functions/promo-email`. Pastikan **Verify JWT** dimatikan untuk fungsi ini; kode fungsi tetap memeriksa sesi dan hak admin sendiri, sementara pemeriksaan gateway perlu dilewati agar permintaan preflight `OPTIONS` dari browser diterima. Konfigurasi ini juga tercatat di `supabase/config.toml` (`verify_jwt = false`). Fungsi mengirim per penerima melalui batch berukuran maksimal 100 email per permintaan provider, mencatat ringkasan hasil, dan menyediakan tautan serta header one-click berhenti berlangganan.
5. Pada dashboard, buka **Email promo**, periksa jumlah penerima, isi subjek/pesan, dan bila perlu masukkan URL gambar publik serta teks dan alamat tombol. Tautan web yang ditulis di isi pesan otomatis dapat diklik. Daftar penerima dihitung ulang di server saat pengiriman; setiap email dikirim hanya kepada alamat yang terverifikasi dan masih menyetujui promosi.
6. Email kampanye memakai kuota pengiriman transactional API Resend. Uji pertama kali dengan jumlah kecil dan alamat milik sendiri sebelum mengirim kampanye lebih luas.

Bagian sorotan halaman utama menampilkan tiga produk terbaru berdasarkan waktu produk ditambahkan dan tiga produk terlaris berdasarkan jumlah item dari pesanan lunas. Setelah migrasi `202611150003_homepage_spotlight_content.sql` dijalankan, admin dapat mengatur teaser Coming Soon dan kampanye promo beserta jadwalnya dari tab **Sorotan & promo**. Jika tidak ada promo yang aktif, halaman menampilkan ajakan untuk bergabung sebagai member. Teks promo tidak mengubah harga atau diskon checkout.
