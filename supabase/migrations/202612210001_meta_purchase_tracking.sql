begin;
create table if not exists public.meta_purchase_outbox (
 id uuid primary key default gen_random_uuid(),
 order_id uuid not null unique references public.orders(id) on delete restrict,
 status text not null default 'pending' check (status in ('pending','processing','sent','failed')),
 attempt_count integer not null default 0 check (attempt_count >= 0),
 last_error text, created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(), sent_at timestamptz
);
create index if not exists meta_purchase_outbox_retry_idx on public.meta_purchase_outbox(status,updated_at) where status in ('pending','failed','processing');
alter table public.meta_purchase_outbox enable row level security;
revoke all on public.meta_purchase_outbox from public,anon,authenticated;
grant all on public.meta_purchase_outbox to service_role;
create or replace function private.enqueue_meta_purchase_event() returns trigger language plpgsql security definer set search_path = '' as $$
begin
 if new.payment_status='paid' and new.status='paid' and new.stock_deducted_at is not null
 and (tg_op='INSERT' or old.payment_status is distinct from 'paid') then
  insert into public.meta_purchase_outbox(order_id) values(new.id) on conflict(order_id) do nothing;
 end if;
 return new;
end; $$;
revoke all on function private.enqueue_meta_purchase_event() from public,anon,authenticated;
drop trigger if exists orders_enqueue_meta_purchase_event on public.orders;
create trigger orders_enqueue_meta_purchase_event after insert or update of payment_status on public.orders for each row execute function private.enqueue_meta_purchase_event();
create or replace function public.claim_meta_purchase_event(p_event_id uuid) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_claimed uuid;
begin
 update public.meta_purchase_outbox set status='processing',attempt_count=attempt_count+1,last_error=null,updated_at=now()
 where id=p_event_id and (status in ('pending','failed') or (status='processing' and updated_at<now()-interval '15 minutes')) returning id into v_claimed;
 return v_claimed is not null;
end; $$;
create or replace function public.finish_meta_purchase_event(p_event_id uuid,p_success boolean,p_error text default null) returns void language plpgsql security definer set search_path = '' as $$
begin
 update public.meta_purchase_outbox set status=case when p_success then 'sent' else 'failed' end,
 sent_at=case when p_success then now() else sent_at end,
 last_error=case when p_success then null else left(coalesce(p_error,'Meta Purchase failed'),500) end,updated_at=now()
 where id=p_event_id and status='processing';
end; $$;
revoke all on function public.claim_meta_purchase_event(uuid) from public,anon,authenticated;
revoke all on function public.finish_meta_purchase_event(uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.claim_meta_purchase_event(uuid) to service_role;
grant execute on function public.finish_meta_purchase_event(uuid,boolean,text) to service_role;
commit;