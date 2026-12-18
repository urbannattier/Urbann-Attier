# Setup email notifikasi admin

Database dan halaman dashboard menggunakan migrasi `202612170004_admin_dashboard_notifications.sql`. Email offline memerlukan Edge Function `admin-notifications-email` dan pemanggilan terjadwal tiap menit.

## Secrets Edge Function

Di **Supabase → Edge Functions → Secrets**, pastikan tersedia:

- `RESEND_API_KEY` dan `PROMO_FROM_EMAIL` (dipakai ulang dari pengiriman email yang sudah ada).
- `ADMIN_NOTIFICATION_DISPATCH_SECRET`, yaitu nilai acak panjang yang sama dengan secret dispatcher di Vault.

Jangan menaruh secret ini di Git, file konfigurasi situs, atau chat.

Deploy fungsi dari folder proyek setelah secret tersedia:

```powershell
npx supabase functions deploy admin-notifications-email --project-ref gezqgavjxonrpovcbdhe
```

## Pemanggilan terjadwal

Aktifkan ekstensi `pg_cron`, `pg_net`, dan Vault di **Database → Extensions** jika belum aktif. Simpan project URL serta secret dispatcher di Vault, lalu buat job berikut di SQL Editor. Ganti nilai URL, secret, dan publishable key dengan milik project Anda. Publishable key boleh dibaca dari `supabase-config.js`; jangan gunakan service-role key sebagai API key.

```sql
select vault.create_secret('https://gezqgavjxonrpovcbdhe.supabase.co', 'project_url');
select vault.create_secret('GANTI_DENGAN_SECRET_DISPATCHER_YANG_SAMA_DENGAN_EDGE_SECRET', 'admin_notification_dispatch_secret');

select cron.schedule(
  'admin-notification-email-dispatch',
  '* * * * *',
  $$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/admin-notifications-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', 'GANTI_DENGAN_PUBLISHABLE_KEY_DARI_supabase-config.js',
        'x-admin-notification-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'admin_notification_dispatch_secret')
      ),
      body := '{}'::jsonb
    ) as request_id;
  $$
);
```

Jika job pernah dibuat, hapus job lama sebelum menjadwalkan ulang:

```sql
select cron.unschedule(jobid)
from cron.job
where jobname = 'admin-notification-email-dispatch';
```

Job mengirim notifikasi offline yang sudah masuk antrean, dengan maksimal tiga percobaan. Notifikasi yang dibuat saat admin online tidak masuk antrean email; notifikasi stok selalu ditandai dashboard saja.

Jangan simpan query SQL yang berisi nilai secret dispatcher. Setelah job dibuat, hapus nilai secret dari editor. Jika secret dispatcher pernah terlihat di tempat yang tidak semestinya, ganti nilainya di Edge Function Secrets dan Vault.
