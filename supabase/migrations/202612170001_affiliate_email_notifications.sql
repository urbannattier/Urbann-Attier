-- Catat email transaksional affiliate agar pengiriman tidak berulang.
create table if not exists public.affiliate_email_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null check (event_type in ('application_received', 'approved', 'rejected')),
  status text not null check (status in ('sending', 'sent', 'failed')),
  provider_id text,
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint affiliate_email_notifications_once unique (user_id, event_type)
);

alter table public.affiliate_email_notifications enable row level security;
revoke all on public.affiliate_email_notifications from public, anon, authenticated;
grant select, insert, update on public.affiliate_email_notifications to service_role;
