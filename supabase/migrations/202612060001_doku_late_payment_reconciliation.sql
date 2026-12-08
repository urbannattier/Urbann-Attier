-- Reconcile successful DOKU notifications that arrive after an order expired.
-- Apply this migration manually in Supabase after reviewing it; this file is
-- intentionally not executed by the repository workflow.
begin;

alter table public.orders drop constraint if exists orders_payment_status_check;
alter table public.orders
  add constraint orders_payment_status_check
  check (payment_status in ('unpaid', 'waiting_confirmation', 'paid', 'rejected', 'refunded', 'refund_required'));
alter table public.orders
  add constraint orders_refund_required_is_cancelled_check
  check (payment_status <> 'refund_required' or (status = 'cancelled' and shipping_status not in ('shipped', 'delivered')));

create or replace function private.prevent_reopening_cancelled_order()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if old.status = 'cancelled' and new.status <> 'cancelled'
     and not (
       new.status = 'paid'
       and new.payment_status = 'paid'
       and new.stock_deducted_at is not null
     ) then
    raise exception 'Pesanan yang sudah dibatalkan hanya dapat dibuka kembali setelah pembayaran DOKU berhasil dan stok berhasil diamankan.';
  end if;
  return new;
end;
$$;

create or replace function private.prevent_processing_refund_required_order()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if old.payment_status = 'refund_required' then
    if new.status <> 'cancelled' or new.shipping_status in ('shipped', 'delivered') then
      raise exception 'Pesanan dengan refund yang perlu ditangani harus tetap dibatalkan dan tidak dapat dikirim.';
    end if;
    if new.payment_status not in ('refund_required', 'refunded') then
      raise exception 'Status pembayaran pesanan ini hanya dapat tetap menunggu refund atau ditandai sudah dikembalikan.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_prevent_processing_refund_required on public.orders;
create trigger orders_prevent_processing_refund_required
before update on public.orders
for each row execute function private.prevent_processing_refund_required_order();

revoke all on function private.prevent_reopening_cancelled_order() from public, anon, authenticated;
revoke all on function private.prevent_processing_refund_required_order() from public, anon, authenticated;

create or replace function public.apply_doku_notification(
  p_order_number text,
  p_transaction_id text,
  p_transaction_status text,
  p_amount numeric,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_payment public.payments%rowtype;
  v_status text := upper(coalesce(p_transaction_status, ''));
  v_next_payment text;
  v_is_paid boolean;
  v_is_expired boolean;
  v_has_stock boolean := true;
  v_stock_item record;
  v_inventory public.inventory%rowtype;
begin
  if coalesce(p_order_number, '') = '' or coalesce(p_transaction_id, '') = ''
     or p_amount is null or p_amount < 0 then
    raise exception 'Notifikasi pembayaran tidak lengkap.';
  end if;

  select * into v_order from public.orders
  where order_number = p_order_number and payment_method = 'doku_checkout'
  for update;
  if not found then raise exception 'Pesanan DOKU tidak ditemukan.'; end if;
  if p_amount <> v_order.total_amount then raise exception 'Nominal notifikasi berbeda dari total pesanan.'; end if;

  select * into v_payment from public.payments
  where order_id = v_order.id and provider = 'doku'
  for update;
  if not found then raise exception 'Catatan pembayaran DOKU tidak ditemukan.'; end if;

  -- DOKU Checkout supports retrying with another method; FAILED must not
  -- cancel the order or release its reserved stock.
  if v_status = 'FAILED' then
    return jsonb_build_object('order_number', v_order.order_number, 'payment_status', v_order.payment_status, 'ignored', true);
  end if;
  if v_status not in ('SUCCESS', 'PENDING', 'EXPIRED', 'TIMEOUT') then
    return jsonb_build_object('order_number', v_order.order_number, 'payment_status', v_order.payment_status, 'ignored', true);
  end if;

  v_is_paid := v_status = 'SUCCESS';
  v_is_expired := v_status in ('EXPIRED', 'TIMEOUT');
  v_next_payment := case when v_is_paid then 'paid' when v_is_expired then 'expired' else 'pending' end;

  -- A paid payment record is final. In particular, repeated SUCCESS callbacks
  -- must not turn a refund-required order back into a shippable order.
  if v_payment.status = 'paid' then
    return jsonb_build_object('order_number', v_order.order_number, 'payment_status', v_order.payment_status, 'order_status', v_order.status);
  end if;
  if v_payment.status = 'expired' and v_status = 'PENDING' then
    return jsonb_build_object('order_number', v_order.order_number, 'payment_status', v_order.payment_status, 'order_status', v_order.status);
  end if;

  if v_is_paid and v_order.status <> 'cancelled' and v_order.stock_deducted_at is null then
    if v_order.stock_reserved_at is null then raise exception 'Reservasi stok pesanan tidak ditemukan.'; end if;
    for v_stock_item in
      select variant_id, size_id, sum(quantity)::integer as quantity
      from public.order_items where order_id = v_order.id
      group by variant_id, size_id order by variant_id, size_id
    loop
      update public.inventory
      set stock_quantity = stock_quantity - v_stock_item.quantity,
          reserved_quantity = reserved_quantity - v_stock_item.quantity,
          updated_at = now()
      where variant_id = v_stock_item.variant_id and size_id = v_stock_item.size_id
        and stock_quantity >= v_stock_item.quantity and reserved_quantity >= v_stock_item.quantity;
      if not found then raise exception 'Stok yang dicadangkan tidak cocok. Periksa inventaris sebelum memproses pesanan.'; end if;
    end loop;
  elsif v_is_paid and v_order.status = 'cancelled' and v_order.stock_deducted_at is null then
    -- Expiration already released the reservation. Lock every inventory row
    -- and check available (on-hand minus still-reserved) stock before changing
    -- any quantity, so competing checkouts cannot oversell this late payment.
    for v_stock_item in
      select variant_id, size_id, sum(quantity)::integer as quantity
      from public.order_items where order_id = v_order.id
      group by variant_id, size_id order by variant_id, size_id
    loop
      select * into v_inventory from public.inventory
      where variant_id = v_stock_item.variant_id and size_id = v_stock_item.size_id
      for update;
      if not found or v_inventory.stock_quantity is null
         or v_inventory.stock_quantity - v_inventory.reserved_quantity < v_stock_item.quantity then
        v_has_stock := false;
        exit;
      end if;
    end loop;

    if v_has_stock then
      for v_stock_item in
        select variant_id, size_id, sum(quantity)::integer as quantity
        from public.order_items where order_id = v_order.id
        group by variant_id, size_id order by variant_id, size_id
      loop
        update public.inventory
        set stock_quantity = stock_quantity - v_stock_item.quantity, updated_at = now()
        where variant_id = v_stock_item.variant_id and size_id = v_stock_item.size_id;
      end loop;
    end if;
  end if;

  update public.payments
  set status = v_next_payment,
      provider_transaction_id = p_transaction_id,
      payment_method = nullif(p_payment_method, ''),
      paid_at = case when v_is_paid then coalesce(paid_at, now()) else paid_at end,
      updated_at = now()
  where id = v_payment.id;

  if v_is_paid then
    if v_order.status = 'cancelled' and v_order.stock_deducted_at is null and not v_has_stock then
      update public.orders
      set payment_status = 'refund_required',
          paid_at = coalesce(paid_at, now()),
          updated_at = now()
      where id = v_order.id;
    else
      update public.orders
      set status = 'paid',
          payment_status = 'paid',
          paid_at = coalesce(paid_at, now()),
          confirmed_at = coalesce(confirmed_at, now()),
          stock_reserved_at = null,
          stock_deducted_at = coalesce(stock_deducted_at, now()),
          updated_at = now()
      where id = v_order.id;
    end if;
  elsif v_is_expired and v_order.status <> 'cancelled' then
    update public.orders set status = 'cancelled', payment_status = 'rejected', updated_at = now()
    where id = v_order.id;
  elsif v_status = 'PENDING' and v_order.status <> 'cancelled' then
    update public.orders set status = 'awaiting_payment', payment_status = 'waiting_confirmation', updated_at = now()
    where id = v_order.id;
  end if;

  return jsonb_build_object(
    'order_number', v_order.order_number,
    'payment_status', case when v_is_paid and not v_has_stock then 'refund_required' else v_next_payment end,
    'order_status', case when v_is_paid and v_order.status = 'cancelled' and not v_has_stock then 'cancelled'
      when v_is_paid then 'paid' when v_is_expired then 'cancelled' else 'awaiting_payment' end
  );
end;
$$;

revoke all on function public.apply_doku_notification(text, text, text, numeric, text) from public, anon, authenticated;
grant execute on function public.apply_doku_notification(text, text, text, numeric, text) to service_role;

commit;
