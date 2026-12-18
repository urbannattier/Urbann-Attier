-- Inbox notifikasi admin, status online, dan antrean email offline.
begin;

create table if not exists public.admin_notification_preferences (
  user_id uuid primary key references public.admin_users (user_id) on delete cascade,
  email_when_offline boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_presence (
  user_id uuid not null references public.admin_users (user_id) on delete cascade,
  session_id uuid not null,
  last_seen_at timestamptz not null default now(),
  primary key (user_id, session_id)
);

create table if not exists public.admin_notifications (
  id bigint generated always as identity primary key,
  recipient_id uuid not null references public.admin_users (user_id) on delete cascade,
  kind text not null check (kind in ('order_new', 'payment_paid', 'affiliate_pending', 'review_pending', 'stock_low')),
  event_key text not null,
  title text not null,
  message text not null,
  href text not null default '#notifications' check (href in ('#orders', '#affiliates', '#reviews', '#products', '#notifications')),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  email_status text not null default 'not_needed' check (email_status in ('not_needed', 'pending', 'sending', 'sent', 'failed')),
  email_attempts smallint not null default 0 check (email_attempts between 0 and 5),
  email_error text,
  email_updated_at timestamptz,
  email_sent_at timestamptz,
  constraint admin_notifications_recipient_event_unique unique (recipient_id, event_key)
);

create index if not exists admin_notifications_recipient_created_idx
  on public.admin_notifications (recipient_id, created_at desc);
create index if not exists admin_notifications_unread_idx
  on public.admin_notifications (recipient_id, created_at desc) where read_at is null;
create index if not exists admin_notifications_email_queue_idx
  on public.admin_notifications (created_at) where email_status in ('pending', 'failed', 'sending');

alter table public.admin_notification_preferences enable row level security;
alter table public.admin_presence enable row level security;
alter table public.admin_notifications enable row level security;

revoke all on public.admin_notification_preferences, public.admin_presence, public.admin_notifications from public, anon, authenticated;
grant select, insert on public.admin_notification_preferences to authenticated;
grant update (email_when_offline, updated_at) on public.admin_notification_preferences to authenticated;
grant select, insert on public.admin_presence to authenticated;
grant update (last_seen_at) on public.admin_presence to authenticated;
grant select on public.admin_notifications to authenticated;
grant update (read_at) on public.admin_notifications to authenticated;

drop policy if exists admin_notification_preferences_select_self on public.admin_notification_preferences;
create policy admin_notification_preferences_select_self on public.admin_notification_preferences
for select to authenticated using (user_id = (select auth.uid()) and (select private.is_admin()));
drop policy if exists admin_notification_preferences_insert_self on public.admin_notification_preferences;
create policy admin_notification_preferences_insert_self on public.admin_notification_preferences
for insert to authenticated with check (user_id = (select auth.uid()) and (select private.is_admin()));
drop policy if exists admin_notification_preferences_update_self on public.admin_notification_preferences;
create policy admin_notification_preferences_update_self on public.admin_notification_preferences
for update to authenticated using (user_id = (select auth.uid()) and (select private.is_admin()))
with check (user_id = (select auth.uid()) and (select private.is_admin()));

drop policy if exists admin_presence_select_self on public.admin_presence;
create policy admin_presence_select_self on public.admin_presence
for select to authenticated using (user_id = (select auth.uid()) and (select private.is_admin()));
drop policy if exists admin_presence_insert_self on public.admin_presence;
create policy admin_presence_insert_self on public.admin_presence
for insert to authenticated with check (user_id = (select auth.uid()) and (select private.is_admin()));
drop policy if exists admin_presence_update_self on public.admin_presence;
create policy admin_presence_update_self on public.admin_presence
for update to authenticated using (user_id = (select auth.uid()) and (select private.is_admin()))
with check (user_id = (select auth.uid()) and (select private.is_admin()));

drop policy if exists admin_notifications_select_recipient on public.admin_notifications;
create policy admin_notifications_select_recipient on public.admin_notifications
for select to authenticated using (recipient_id = (select auth.uid()) and (select private.is_admin()));
drop policy if exists admin_notifications_mark_read on public.admin_notifications;
create policy admin_notifications_mark_read on public.admin_notifications
for update to authenticated using (recipient_id = (select auth.uid()) and (select private.is_admin()))
with check (recipient_id = (select auth.uid()) and (select private.is_admin()));

create or replace function private.enqueue_admin_notification(
  p_kind text,
  p_event_key text,
  p_title text,
  p_message text,
  p_href text,
  p_dashboard_only boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin record;
  v_online boolean;
  v_email_enabled boolean;
begin
  for v_admin in
    select admins.user_id
    from public.admin_users as admins
    where admins.is_active = true
  loop
    select exists (
      select 1 from public.admin_presence as presence
      where presence.user_id = v_admin.user_id
        and presence.last_seen_at > now() - interval '2 minutes'
    ) into v_online;

    select coalesce(preferences.email_when_offline, true)
    into v_email_enabled
    from public.admin_notification_preferences as preferences
    where preferences.user_id = v_admin.user_id;
    v_email_enabled := coalesce(v_email_enabled, true);

    insert into public.admin_notifications (
      recipient_id, kind, event_key, title, message, href, email_status
    ) values (
      v_admin.user_id,
      p_kind,
      p_event_key,
      p_title,
      p_message,
      p_href,
      case when p_dashboard_only or v_online or not v_email_enabled then 'not_needed' else 'pending' end
    )
    on conflict (recipient_id, event_key) do nothing;
  end loop;
end;
$$;

revoke all on function private.enqueue_admin_notification(text, text, text, text, text, boolean) from public, anon, authenticated;

create or replace function public.admin_set_notification_email_enabled(p_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or not private.is_admin() then
    raise exception 'Akses admin aktif diperlukan.' using errcode = '42501';
  end if;
  insert into public.admin_notification_preferences (user_id, email_when_offline, updated_at)
  values (v_user_id, coalesce(p_enabled, true), now())
  on conflict (user_id) do update
    set email_when_offline = excluded.email_when_offline, updated_at = now();
  if not coalesce(p_enabled, true) then
    update public.admin_notifications
    set email_status = 'not_needed', email_error = null, email_updated_at = now()
    where recipient_id = v_user_id and email_status in ('pending', 'failed');
  end if;
end;
$$;
revoke all on function public.admin_set_notification_email_enabled(boolean) from public, anon;
grant execute on function public.admin_set_notification_email_enabled(boolean) to authenticated;

create or replace function private.notify_new_admin_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.enqueue_admin_notification(
    'order_new', 'order:new:' || new.id::text, 'Pesanan baru diterima',
    'Pesanan ' || new.order_number || ' masuk dengan total Rp ' || to_char(coalesce(new.total_amount, 0), 'FM999G999G999G999'),
    '#orders', false
  );
  return new;
end;
$$;
drop trigger if exists orders_notify_admin_new on public.orders;
create trigger orders_notify_admin_new after insert on public.orders
for each row execute function private.notify_new_admin_order();

create or replace function private.notify_admin_order_paid()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_changed_to_paid boolean := false;
begin
  if tg_op = 'INSERT' then
    v_changed_to_paid := new.payment_status = 'paid';
  else
    v_changed_to_paid := new.payment_status = 'paid' and old.payment_status is distinct from 'paid';
  end if;
  if v_changed_to_paid then
    perform private.enqueue_admin_notification(
      'payment_paid', 'order:paid:' || new.id::text, 'Pembayaran pesanan berhasil',
      'Pembayaran untuk pesanan ' || new.order_number || ' telah dikonfirmasi.', '#orders', false
    );
  end if;
  return new;
end;
$$;
drop trigger if exists orders_notify_admin_paid on public.orders;
create trigger orders_notify_admin_paid after insert or update of payment_status on public.orders
for each row execute function private.notify_admin_order_paid();

create or replace function private.notify_admin_affiliate_pending()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_became_pending boolean := false;
begin
  if tg_op = 'INSERT' then
    v_became_pending := new.status = 'pending';
  else
    v_became_pending := new.status = 'pending' and old.status is distinct from 'pending';
  end if;
  if v_became_pending then
    perform private.enqueue_admin_notification(
      'affiliate_pending', 'affiliate:pending:' || new.user_id::text, 'Pengajuan affiliate baru',
      'Pengajuan affiliate ' || new.full_name || ' menunggu persetujuan.', '#affiliates', false
    );
  end if;
  return new;
end;
$$;
drop trigger if exists affiliate_profiles_notify_admin_pending on public.affiliate_profiles;
create trigger affiliate_profiles_notify_admin_pending after insert or update of status on public.affiliate_profiles
for each row execute function private.notify_admin_affiliate_pending();

create or replace function private.notify_admin_product_review_pending()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_product_name text;
begin
  if new.status = 'pending' then
    select products.name into v_product_name from public.products as products where products.id = new.product_id;
    perform private.enqueue_admin_notification(
      'review_pending', 'review:pending:' || new.id::text, 'Ulasan produk menunggu persetujuan',
      'Ada ulasan baru untuk ' || coalesce(v_product_name, 'produk') || ' yang perlu ditinjau.', '#reviews', false
    );
  end if;
  return new;
end;
$$;
drop trigger if exists product_reviews_notify_admin_pending on public.product_reviews;
create trigger product_reviews_notify_admin_pending after insert on public.product_reviews
for each row execute function private.notify_admin_product_review_pending();

create or replace function private.notify_admin_low_stock()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_available integer;
  v_previous_available integer;
  v_product_name text;
  v_color_name text;
  v_size_name text;
begin
  if new.stock_quantity is null then return new; end if;
  v_available := greatest(new.stock_quantity - new.reserved_quantity, 0);
  if tg_op = 'UPDATE' then
    if old.stock_quantity is not null then
      v_previous_available := greatest(old.stock_quantity - old.reserved_quantity, 0);
    end if;
  else
    v_previous_available := null;
  end if;

  if v_available <= 5 and (v_previous_available is null or v_previous_available > 5) then
    select products.name, variants.color_name, sizes.size_name
      into v_product_name, v_color_name, v_size_name
    from public.products as products
    join public.product_variants as variants on variants.product_id = products.id
    join public.product_sizes as sizes on sizes.product_id = products.id
    where products.id = new.product_id and variants.id = new.variant_id and sizes.id = new.size_id
      and products.is_active = true;
    if v_product_name is not null then
      perform private.enqueue_admin_notification(
        'stock_low', 'stock:low:' || new.variant_id::text || ':' || new.size_id::text || ':' || pg_catalog.gen_random_uuid()::text,
        'Stok produk menipis',
        coalesce(v_product_name, 'Produk') || ' · ' || coalesce(v_color_name, 'Warna') || ' · ukuran ' || coalesce(v_size_name, '—') || ': tersisa ' || v_available || ' pcs.',
        '#products', true
      );
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists inventory_notify_admin_low_stock on public.inventory;
create trigger inventory_notify_admin_low_stock after insert or update of stock_quantity, reserved_quantity on public.inventory
for each row execute function private.notify_admin_low_stock();

do $$
declare
  v_stock record;
begin
  for v_stock in
    select products.id as product_id, products.name as product_name,
      variants.id as variant_id, variants.color_name,
      sizes.id as size_id, sizes.size_name,
      greatest(inventory.stock_quantity - inventory.reserved_quantity, 0) as available
    from public.inventory as inventory
    join public.products as products on products.id = inventory.product_id and products.is_active = true
    join public.product_variants as variants on variants.id = inventory.variant_id
    join public.product_sizes as sizes on sizes.id = inventory.size_id
    where inventory.stock_quantity is not null
      and greatest(inventory.stock_quantity - inventory.reserved_quantity, 0) <= 5
  loop
    perform private.enqueue_admin_notification(
      'stock_low', 'stock:low:initial:' || v_stock.variant_id::text || ':' || v_stock.size_id::text,
      'Stok produk menipis',
      v_stock.product_name || ' · ' || v_stock.color_name || ' · ukuran ' || v_stock.size_name || ': tersisa ' || v_stock.available || ' pcs.',
      '#products', true
    );
  end loop;
end;
$$;

create or replace function public.service_claim_admin_notification_emails(p_limit integer default 25)
returns table (
  notification_id bigint,
  recipient_id uuid,
  recipient_email text,
  recipient_name text,
  kind text,
  title text,
  message text,
  href text,
  created_at timestamptz,
  email_attempts smallint
)
language sql
security definer
set search_path = pg_catalog, public, auth
as $$
  with candidates as materialized (
    select notifications.id
    from public.admin_notifications as notifications
    left join public.admin_notification_preferences as preferences on preferences.user_id = notifications.recipient_id
    join auth.users as recipients on recipients.id = notifications.recipient_id and recipients.email is not null
    where coalesce(preferences.email_when_offline, true) = true
      and notifications.kind <> 'stock_low'
      and notifications.email_attempts < 3
      and (
        notifications.email_status in ('pending', 'failed')
        or (notifications.email_status = 'sending' and notifications.email_updated_at < now() - interval '10 minutes')
      )
    order by notifications.created_at asc
    limit greatest(1, least(coalesce(p_limit, 25), 100))
    for update of notifications skip locked
  ), claimed as (
    update public.admin_notifications as notifications
    set email_status = 'sending', email_attempts = notifications.email_attempts + 1,
        email_error = null, email_updated_at = now()
    from candidates
    where notifications.id = candidates.id
    returning notifications.*
  )
  select claimed.id, claimed.recipient_id, users.email,
    coalesce(users.raw_user_meta_data ->> 'full_name', users.raw_user_meta_data ->> 'name', 'Admin'),
    claimed.kind, claimed.title, claimed.message, claimed.href, claimed.created_at, claimed.email_attempts
  from claimed
  join auth.users as users on users.id = claimed.recipient_id
  where users.email is not null;
$$;
revoke all on function public.service_claim_admin_notification_emails(integer) from public, anon, authenticated;
grant execute on function public.service_claim_admin_notification_emails(integer) to service_role;

create or replace function public.service_finish_admin_notification_email(
  p_notification_id bigint,
  p_sent boolean,
  p_error text default null
)
returns void language sql security definer set search_path = pg_catalog, public as $$
  update public.admin_notifications
  set email_status = case when p_sent then 'sent' else 'failed' end,
      email_error = case when p_sent then null else left(coalesce(p_error, 'Pengiriman email gagal.'), 500) end,
      email_sent_at = case when p_sent then now() else email_sent_at end,
      email_updated_at = now()
  where id = p_notification_id and email_status = 'sending';
$$;
revoke all on function public.service_finish_admin_notification_email(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.service_finish_admin_notification_email(bigint, boolean, text) to service_role;

do $$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime')
    and not exists (select 1 from pg_catalog.pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'admin_notifications') then
    execute 'alter publication supabase_realtime add table public.admin_notifications';
  end if;
end;
$$;

commit;
