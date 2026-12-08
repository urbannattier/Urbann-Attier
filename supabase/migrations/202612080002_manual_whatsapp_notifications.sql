-- WhatsApp order updates are composed by an admin and sent manually.
-- Keep the scheduled Edge Function active for courier tracking only.

drop trigger if exists orders_queue_whatsapp_changes on public.orders;

-- Keep the RPC available for an already-deployed DOKU webhook during rollout,
-- but prevent it from queuing any automated customer messages.
create or replace function public.enqueue_doku_attempt_notification(
  p_order_number text,
  p_transaction_id text,
  p_transaction_status text,
  p_payment_method text,
  p_reason text default null
)
returns jsonb
language sql
security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
  select jsonb_build_object('queued', false, 'reason', 'manual_admin_notification');
$$;

update public.whatsapp_notification_outbox
set status = 'skipped',
    last_error = 'Notifikasi WhatsApp dialihkan ke pengiriman manual oleh admin.',
    updated_at = now()
where status in ('pending', 'processing');
