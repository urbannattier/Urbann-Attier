-- Recreate a member profile only when that member starts a real checkout.
-- This supports existing auth accounts after a pre-launch profile cleanup.
-- Marketing consent stays false by default and is not inferred from checkout.
begin;

create or replace function public.prepare_doku_order(
  p_checkout_token uuid,
  p_customer jsonb,
  p_items jsonb,
  p_shipping jsonb,
  p_customer_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, private, pg_temp
as $$
declare
  v_result jsonb;
  v_order public.orders%rowtype;
  v_payment public.payments%rowtype;
  v_stock_item record;
begin
  if p_customer_id is not null then
    insert into public.customer_profiles (user_id, full_name, phone)
    select
      u.id,
      left(btrim(coalesce(p_customer->>'name', u.raw_user_meta_data->>'full_name', '')), 160),
      left(btrim(coalesce(p_customer->>'phone', u.raw_user_meta_data->>'phone', '')), 32)
    from auth.users as u
    where u.id = p_customer_id
    on conflict (user_id) do nothing;
  end if;

  perform set_config('app.affiliate_attribution_token', coalesce(p_customer->>'affiliate_attribution_token', ''), true);
  v_result := public.create_whatsapp_order_with_shipping(p_checkout_token, p_customer, p_items, p_shipping, p_customer_id);

  select * into v_order from public.orders where checkout_token = p_checkout_token for update;
  if not found or v_order.status = 'cancelled' then
    raise exception 'Pesanan ini sudah dibatalkan. Muat ulang checkout untuk membuat pesanan baru.';
  end if;
  if v_order.shipping_fee is null or v_order.total_amount is null then
    raise exception 'Tarif pengiriman atau total pesanan belum tersedia.';
  end if;

  if v_order.stock_reserved_at is null and v_order.stock_deducted_at is null and v_order.payment_status <> 'paid' then
    for v_stock_item in
      select variant_id, size_id, sum(quantity)::integer as quantity
      from public.order_items where order_id = v_order.id
      group by variant_id, size_id order by variant_id, size_id
    loop
      update public.inventory
      set stock_quantity = stock_quantity + v_stock_item.quantity,
          reserved_quantity = reserved_quantity + v_stock_item.quantity,
          updated_at = now()
      where variant_id = v_stock_item.variant_id and size_id = v_stock_item.size_id;
      if not found then raise exception 'Stok pesanan tidak dapat dicadangkan. Muat ulang checkout.'; end if;
    end loop;
    update public.orders set stock_reserved_at = now() where id = v_order.id;
  end if;

  update public.orders
  set payment_method = 'doku_checkout',
      status = case when status in ('needs_confirmation', 'awaiting_payment') then 'awaiting_payment' else status end,
      payment_status = case when payment_status in ('unpaid', 'waiting_confirmation') then 'waiting_confirmation' else payment_status end,
      shipping_status = 'ready_to_ship',
      updated_at = now()
  where id = v_order.id;
  select * into v_order from public.orders where id = v_order.id;

  select * into v_payment from public.payments where order_id = v_order.id and provider = 'doku' for update;
  if not found then
    insert into public.payments (order_id, provider, status, amount)
    values (v_order.id, 'doku', 'pending', v_order.total_amount)
    returning * into v_payment;
  elsif v_payment.amount <> v_order.total_amount then
    raise exception 'Nilai pembayaran pesanan berubah. Buat checkout baru.';
  end if;

  return v_result || jsonb_build_object(
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'amount', v_order.total_amount,
    'payment_id', v_payment.id,
    'payment_reference', v_payment.payment_reference,
    'payment_status', v_payment.status,
    'customer_id', v_order.customer_id,
    'discount_base_amount', v_order.discount_base_amount,
    'discount_amount', v_order.discount_amount,
    'discount_percent', v_order.discount_percent,
    'discount_order_number', v_order.discount_order_number,
    'discount_tokens_remaining', v_order.discount_tokens_remaining
  );
end;
$$;

revoke all on function public.prepare_doku_order(uuid, jsonb, jsonb, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.prepare_doku_order(uuid, jsonb, jsonb, jsonb, uuid) to service_role;

commit;
