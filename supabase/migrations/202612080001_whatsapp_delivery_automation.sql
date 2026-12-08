-- Automated transactional WhatsApp notifications and carrier delivery tracking.
begin;

alter table public.orders
  add column if not exists whatsapp_notifications_opt_in boolean not null default false,
  add column if not exists whatsapp_consent_at timestamptz,
  add column if not exists whatsapp_unsubscribed_at timestamptz,
  add column if not exists customer_invoice_token uuid not null default gen_random_uuid(),
  add column if not exists tracking_last_status text,
  add column if not exists tracking_last_event text,
  add column if not exists tracking_checked_at timestamptz,
  add column if not exists tracking_error text,
  add column if not exists tracking_delivered_at timestamptz,
  add column if not exists tracking_pod_receiver text,
  add column if not exists tracking_pod_at timestamptz,
  add column if not exists customer_received_at timestamptz;

create unique index if not exists orders_customer_invoice_token_uidx
  on public.orders (customer_invoice_token);
create index if not exists orders_tracking_due_idx
  on public.orders (tracking_checked_at)
  where status = 'shipped' and shipping_status = 'shipped' and tracking_number is not null;

create table if not exists public.whatsapp_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  event_key text not null unique,
  event_type text not null check (event_type in (
    'payment_paid', 'payment_pending', 'payment_failed', 'payment_rejected',
    'payment_refunded', 'payment_refund_required', 'order_needs_confirmation', 'order_awaiting_payment', 'order_processing',
    'order_shipped', 'order_cancelled', 'delivery_reported', 'order_completed'
  )),
  event_data jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'skipped')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists whatsapp_notification_outbox_due_idx
  on public.whatsapp_notification_outbox (next_attempt_at, created_at)
  where status in ('pending', 'processing');
create index if not exists whatsapp_notification_outbox_order_idx
  on public.whatsapp_notification_outbox (order_id, created_at desc);

alter table public.whatsapp_notification_outbox enable row level security;
revoke all on public.whatsapp_notification_outbox from public, anon;
grant select on public.whatsapp_notification_outbox to authenticated;
grant all on public.whatsapp_notification_outbox to service_role;
drop policy if exists whatsapp_outbox_admin_read on public.whatsapp_notification_outbox;
create policy whatsapp_outbox_admin_read on public.whatsapp_notification_outbox
  for select to authenticated using ((select private.is_admin()));

create or replace function private.queue_order_whatsapp_event(
  p_order_id uuid,
  p_event_type text,
  p_event_suffix text,
  p_event_data jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
begin
  if not exists (
    select 1 from public.orders
    where id = p_order_id and whatsapp_notifications_opt_in
      and coalesce(customer_phone, '') <> ''
  ) then
    return;
  end if;

  insert into public.whatsapp_notification_outbox (order_id, event_key, event_type, event_data)
  values (
    p_order_id,
    'order:' || p_order_id::text || ':' || p_event_suffix,
    p_event_type,
    coalesce(p_event_data, '{}'::jsonb)
  )
  on conflict (event_key) do nothing;
end;
$$;

create or replace function private.queue_order_whatsapp_changes()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
begin
  if not new.whatsapp_notifications_opt_in then return new; end if;

  if old.payment_status is distinct from new.payment_status then
    case new.payment_status
      when 'paid' then perform private.queue_order_whatsapp_event(new.id, 'payment_paid', 'payment-paid', jsonb_build_object('payment_status', new.payment_status, 'order_status', new.status));
      when 'waiting_confirmation' then perform private.queue_order_whatsapp_event(new.id, 'payment_pending', 'payment-pending', jsonb_build_object('payment_status', new.payment_status, 'order_status', new.status));
      when 'rejected' then perform private.queue_order_whatsapp_event(new.id, 'payment_rejected', 'payment-rejected', jsonb_build_object('payment_status', new.payment_status, 'order_status', new.status));
      when 'refunded' then perform private.queue_order_whatsapp_event(new.id, 'payment_refunded', 'payment-refunded', jsonb_build_object('payment_status', new.payment_status, 'order_status', new.status));
      when 'refund_required' then perform private.queue_order_whatsapp_event(new.id, 'payment_refund_required', 'payment-refund-required', jsonb_build_object('payment_status', new.payment_status, 'order_status', new.status));
      else null;
    end case;
  end if;

  if old.status is distinct from new.status then
    case new.status
      when 'needs_confirmation' then perform private.queue_order_whatsapp_event(new.id, 'order_needs_confirmation', 'status-needs-confirmation-' || extract(epoch from clock_timestamp())::text, jsonb_build_object('order_status', new.status));
      when 'awaiting_payment' then perform private.queue_order_whatsapp_event(new.id, 'order_awaiting_payment', 'status-awaiting-payment-' || extract(epoch from clock_timestamp())::text, jsonb_build_object('order_status', new.status));
      when 'processing' then
        if old.payment_status is distinct from new.payment_status or old.status is distinct from new.status then
          if old.payment_status is distinct from new.payment_status and new.payment_status = 'paid' then
            null;
          else
            perform private.queue_order_whatsapp_event(new.id, 'order_processing', 'status-processing-' || extract(epoch from clock_timestamp())::text, jsonb_build_object('order_status', new.status));
          end if;
        end if;
      when 'shipped' then perform private.queue_order_whatsapp_event(new.id, 'order_shipped', 'status-shipped-' || extract(epoch from clock_timestamp())::text, jsonb_build_object('order_status', new.status, 'provider', new.shipping_provider, 'service', new.shipping_service, 'tracking_number', new.tracking_number));
      when 'cancelled' then
        if not (old.payment_status is distinct from new.payment_status and new.payment_status in ('rejected', 'refunded', 'refund_required')) then
          perform private.queue_order_whatsapp_event(new.id, 'order_cancelled', 'status-cancelled-' || extract(epoch from clock_timestamp())::text, jsonb_build_object('order_status', new.status));
        end if;
      when 'completed' then perform private.queue_order_whatsapp_event(new.id, 'order_completed', 'status-completed-' || extract(epoch from clock_timestamp())::text, jsonb_build_object('order_status', new.status));
      else null;
    end case;
  elsif new.status = 'shipped'
     and (old.shipping_provider is distinct from new.shipping_provider
       or old.shipping_service is distinct from new.shipping_service
       or old.tracking_number is distinct from new.tracking_number) then
    perform private.queue_order_whatsapp_event(new.id, 'order_shipped', 'shipping-details-' || extract(epoch from clock_timestamp())::text, jsonb_build_object(
      'order_status', new.status,
      'provider', new.shipping_provider,
      'service', new.shipping_service,
      'tracking_number', new.tracking_number
    ));
  end if;

  if old.shipping_status is distinct from new.shipping_status and new.shipping_status = 'delivered' then
    perform private.queue_order_whatsapp_event(new.id, 'delivery_reported', 'carrier-delivered', jsonb_build_object(
      'tracking_status', new.tracking_last_status,
      'pod_receiver', new.tracking_pod_receiver,
      'pod_at', new.tracking_pod_at,
      'tracking_number', new.tracking_number,
      'provider', new.shipping_provider
    ));
  end if;
  return new;
end;
$$;

drop trigger if exists orders_queue_whatsapp_changes on public.orders;
create trigger orders_queue_whatsapp_changes
after update of status, payment_status, shipping_status, shipping_provider, shipping_service, tracking_number on public.orders
for each row execute function private.queue_order_whatsapp_changes();

create or replace function public.enqueue_doku_attempt_notification(
  p_order_number text,
  p_transaction_id text,
  p_transaction_status text,
  p_payment_method text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
declare
  v_order public.orders%rowtype;
  v_event_type text;
  v_status text := upper(btrim(coalesce(p_transaction_status, '')));
begin
  if v_status not in ('PENDING', 'FAILED') then
    return jsonb_build_object('queued', false, 'reason', 'status_not_notifiable');
  end if;
  select * into v_order from public.orders
  where order_number = p_order_number and payment_method = 'doku_checkout';
  if not found then raise exception 'Pesanan DOKU tidak ditemukan.'; end if;
  if not v_order.whatsapp_notifications_opt_in then
    return jsonb_build_object('queued', false, 'reason', 'customer_not_opted_in');
  end if;
  if coalesce(p_transaction_id, '') = '' then raise exception 'ID percobaan pembayaran tidak tersedia.'; end if;

  v_event_type := case when v_status = 'PENDING' then 'payment_pending' else 'payment_failed' end;
  insert into public.whatsapp_notification_outbox (order_id, event_key, event_type, event_data)
  values (
    v_order.id,
    'doku-attempt:' || p_transaction_id || ':' || v_status,
    v_event_type,
    jsonb_build_object(
      'payment_status', v_status,
      'payment_method', nullif(btrim(coalesce(p_payment_method, '')), ''),
      'reason', left(nullif(btrim(coalesce(p_reason, '')), ''), 500),
      'transaction_id', p_transaction_id
    )
  )
  on conflict (event_key) do nothing;
  return jsonb_build_object('queued', found, 'event_type', v_event_type);
end;
$$;

create or replace function public.confirm_customer_delivery(p_invoice_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders
  where customer_invoice_token = p_invoice_token
  for update;
  if not found then raise exception 'Tautan invoice tidak valid atau sudah tidak tersedia.'; end if;
  if v_order.shipping_status <> 'delivered' or v_order.tracking_delivered_at is null then
    raise exception 'Kurir belum melaporkan pesanan ini terkirim.';
  end if;
  if v_order.status = 'cancelled' or v_order.shipping_status = 'returned' then
    raise exception 'Pesanan ini tidak dapat dikonfirmasi sebagai diterima.';
  end if;

  update public.orders
  set status = 'completed', customer_received_at = coalesce(customer_received_at, now()), updated_at = now()
  where id = v_order.id;
  return jsonb_build_object('confirmed', true, 'order_number', v_order.order_number, 'received_at', coalesce(v_order.customer_received_at, now()));
end;
$$;

create or replace function public.unsubscribe_order_whatsapp(p_invoice_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_order public.orders%rowtype;
begin
  update public.orders
  set whatsapp_notifications_opt_in = false,
      whatsapp_unsubscribed_at = now(),
      updated_at = now()
  where customer_invoice_token = p_invoice_token
  returning * into v_order;
  if not found then raise exception 'Tautan invoice tidak valid atau sudah tidak tersedia.'; end if;
  return jsonb_build_object('unsubscribed', true, 'order_number', v_order.order_number);
end;
$$;

revoke all on function private.queue_order_whatsapp_event(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function private.queue_order_whatsapp_changes() from public, anon, authenticated;
revoke all on function public.enqueue_doku_attempt_notification(text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.confirm_customer_delivery(uuid) from public, authenticated;
revoke all on function public.unsubscribe_order_whatsapp(uuid) from public, authenticated;
grant execute on function public.enqueue_doku_attempt_notification(text, text, text, text, text) to service_role;
grant execute on function public.confirm_customer_delivery(uuid) to anon, authenticated, service_role;
grant execute on function public.unsubscribe_order_whatsapp(uuid) to anon, authenticated, service_role;

commit;
