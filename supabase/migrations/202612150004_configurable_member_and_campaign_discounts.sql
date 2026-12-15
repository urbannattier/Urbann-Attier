-- Configurable member benefit and stackable storefront campaign discount.
-- Campaign discount is applied first; the member benefit is then calculated
-- on the remaining product subtotal. Shipping and packaging are not discounted.
begin;

alter table public.store_public_settings
  add column if not exists member_benefit_active boolean not null default true,
  add column if not exists member_benefit_discount_percent smallint not null default 5,
  add column if not exists member_benefit_duration_days integer not null default 7,
  add column if not exists campaign_promo_active boolean not null default false,
  add column if not exists campaign_promo_discount_percent smallint not null default 0,
  add column if not exists campaign_promo_starts_at timestamptz,
  add column if not exists campaign_promo_ends_at timestamptz;

alter table public.customer_profiles
  add column if not exists member_benefit_started_at timestamptz;

update public.customer_profiles as cp
set member_benefit_started_at = coalesce(u.created_at, cp.created_at)
from auth.users as u
where u.id = cp.user_id
  and cp.member_benefit_started_at is null;

alter table public.orders
  add column if not exists campaign_discount_amount bigint not null default 0,
  add column if not exists campaign_discount_percent smallint not null default 0;

alter table public.orders drop constraint if exists orders_discount_percent_check;
alter table public.orders
  add constraint orders_discount_percent_check check (discount_percent between 0 and 100);

alter table public.orders drop constraint if exists orders_campaign_discount_amount_check;
alter table public.orders
  add constraint orders_campaign_discount_amount_check
    check (campaign_discount_amount >= 0 and campaign_discount_amount <= subtotal_amount);

alter table public.orders drop constraint if exists orders_campaign_discount_percent_check;
alter table public.orders
  add constraint orders_campaign_discount_percent_check
    check (campaign_discount_percent between 0 and 100);

alter table public.store_public_settings drop constraint if exists store_public_settings_member_benefit_percent_check;
alter table public.store_public_settings
  add constraint store_public_settings_member_benefit_percent_check
    check (member_benefit_discount_percent between 0 and 100);

alter table public.store_public_settings drop constraint if exists store_public_settings_member_benefit_duration_check;
alter table public.store_public_settings
  add constraint store_public_settings_member_benefit_duration_check
    check (member_benefit_duration_days between 1 and 3650);

alter table public.store_public_settings drop constraint if exists store_public_settings_campaign_promo_discount_percent_check;
alter table public.store_public_settings
  add constraint store_public_settings_campaign_promo_discount_percent_check
    check (campaign_promo_discount_percent between 0 and 100);

alter table public.store_public_settings drop constraint if exists store_public_settings_campaign_promo_period_check;
alter table public.store_public_settings
  add constraint store_public_settings_campaign_promo_period_check
    check (
      not campaign_promo_active
      or campaign_promo_discount_percent = 0
      or (campaign_promo_starts_at is not null and campaign_promo_ends_at is not null
        and campaign_promo_ends_at > campaign_promo_starts_at)
    );

create or replace function private.set_member_benefit_start_from_auth()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, auth, public
as $$
declare
  v_registered_at timestamptz;
begin
  select u.created_at into v_registered_at
  from auth.users as u
  where u.id = new.user_id;

  new.member_benefit_started_at := coalesce(v_registered_at, new.member_benefit_started_at, now());
  return new;
end;
$$;

drop trigger if exists customer_profiles_set_member_benefit_start on public.customer_profiles;
create trigger customer_profiles_set_member_benefit_start
before insert on public.customer_profiles
for each row execute function private.set_member_benefit_start_from_auth();

create or replace function private.apply_configurable_checkout_discounts()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private, auth
as $$
declare
  v_settings public.store_public_settings%rowtype;
  v_member_started_at timestamptz;
  v_campaign_percent smallint := 0;
  v_member_percent smallint := 0;
  v_campaign_amount bigint := 0;
  v_member_amount bigint := 0;
  v_active_tokens integer := 0;
  v_available_slot smallint;
begin
  -- A paid order is an immutable financial record.
  if new.payment_status in ('paid', 'refunded') or new.status = 'cancelled' then
    return new;
  end if;

  select * into v_settings
  from public.store_public_settings
  where id = 1;

  if new.subtotal_amount is null or new.subtotal_amount < 0 then
    return new;
  end if;

  if coalesce(v_settings.campaign_promo_active, false)
    and coalesce(v_settings.campaign_promo_discount_percent, 0) > 0
    and v_settings.campaign_promo_starts_at <= now()
    and v_settings.campaign_promo_ends_at > now() then
    v_campaign_percent := v_settings.campaign_promo_discount_percent;
    v_campaign_amount := round(new.subtotal_amount::numeric * v_campaign_percent / 100)::bigint;
  end if;

  if new.customer_id is not null then
    select count(distinct o.discount_order_number)::integer into v_active_tokens
    from public.orders as o
    where o.customer_id = new.customer_id
      and o.id <> new.id
      and o.discount_order_number between 1 and 5
      and o.discount_amount > 0
      and (
        o.payment_status = 'paid'
        or (o.status <> 'cancelled' and o.payment_status in ('unpaid', 'waiting_confirmation'))
      );
  end if;

  if new.customer_id is not null
    and coalesce(v_settings.member_benefit_active, false)
    and coalesce(v_settings.member_benefit_discount_percent, 0) > 0 then
    select cp.member_benefit_started_at into v_member_started_at
    from public.customer_profiles as cp
    where cp.user_id = new.customer_id
    for update;

    if v_member_started_at is not null
      and v_member_started_at + make_interval(days => coalesce(v_settings.member_benefit_duration_days, 7)) > now() then
      if v_active_tokens < 5 then
        select slot_number::smallint into v_available_slot
        from pg_catalog.generate_series(1, 5) as slot_number
        where not exists (
          select 1 from public.orders as o
          where o.customer_id = new.customer_id
            and o.id <> new.id
            and o.discount_order_number = slot_number
            and o.discount_amount > 0
            and (
              o.payment_status = 'paid'
              or (o.status <> 'cancelled' and o.payment_status in ('unpaid', 'waiting_confirmation'))
            )
        )
        order by slot_number
        limit 1;

        if v_available_slot is not null then
          v_member_percent := v_settings.member_benefit_discount_percent;
          v_member_amount := round(
            greatest(new.subtotal_amount - v_campaign_amount, 0)::numeric * v_member_percent / 100
          )::bigint;
        end if;
      end if;
    end if;
  end if;

  new.campaign_discount_amount := v_campaign_amount;
  new.campaign_discount_percent := case when v_campaign_amount > 0 then v_campaign_percent else 0 end;
  new.discount_base_amount := greatest(new.subtotal_amount - v_campaign_amount, 0);
  new.discount_amount := v_member_amount;
  new.discount_percent := case when v_member_amount > 0 then v_member_percent else 0 end;
  new.discount_order_number := case when v_member_amount > 0 then v_available_slot else null end;

  if new.customer_id is not null then
    new.discount_tokens_remaining := greatest(5 - v_active_tokens - case when v_member_amount > 0 then 1 else 0 end, 0);
  else
    new.discount_tokens_remaining := null;
  end if;

  new.total_amount := new.subtotal_amount - v_campaign_amount - v_member_amount
    + coalesce(new.packaging_fee, 0) + coalesce(new.shipping_fee, 0);
  return new;
end;
$$;

drop trigger if exists orders_apply_configurable_checkout_discounts on public.orders;
create trigger orders_apply_configurable_checkout_discounts
before insert or update of customer_id, subtotal_amount, discount_base_amount,
  discount_amount, discount_percent, discount_order_number, discount_tokens_remaining,
  campaign_discount_amount, campaign_discount_percent
on public.orders
for each row execute function private.apply_configurable_checkout_discounts();

create or replace function private.recalculate_checkout_order_total()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if new.payment_status not in ('paid', 'refunded') and new.status <> 'cancelled' then
    new.total_amount := greatest(new.subtotal_amount - new.discount_amount - new.campaign_discount_amount, 0)
      + coalesce(new.packaging_fee, 0) + coalesce(new.shipping_fee, 0);
  end if;
  return new;
end;
$$;

drop trigger if exists orders_recalculate_checkout_total on public.orders;
create trigger orders_recalculate_checkout_total
before update of total_amount, packaging_fee, shipping_fee on public.orders
for each row execute function private.recalculate_checkout_order_total();

create or replace function public.get_customer_account_summary()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_profile public.customer_profiles%rowtype;
  v_settings public.store_public_settings%rowtype;
  v_email_verified boolean := false;
  v_used integer := 0;
  v_reserved integer := 0;
  v_benefit_expires_at timestamptz;
begin
  if v_user_id is null then raise exception 'Masuk ke akun untuk melihat informasi member.'; end if;

  select * into v_profile
  from public.customer_profiles as cp
  where cp.user_id = v_user_id;
  if not found then raise exception 'Profil member belum tersedia untuk akun ini.'; end if;

  select * into v_settings from public.store_public_settings where id = 1;
  select (u.email_confirmed_at is not null) into v_email_verified
  from auth.users as u where u.id = v_user_id;

  select
    count(distinct o.discount_order_number) filter (
      where o.payment_status = 'paid' and o.discount_amount > 0
    )::integer,
    count(distinct o.discount_order_number) filter (
      where o.status <> 'cancelled'
        and o.payment_status in ('unpaid', 'waiting_confirmation')
        and o.discount_amount > 0
    )::integer
  into v_used, v_reserved
  from public.orders as o
  where o.customer_id = v_user_id
    and o.discount_order_number between 1 and 5;

  if v_profile.member_benefit_started_at is not null then
    v_benefit_expires_at := v_profile.member_benefit_started_at
      + make_interval(days => coalesce(v_settings.member_benefit_duration_days, 7));
  end if;

  return jsonb_build_object(
    'full_name', v_profile.full_name,
    'phone', v_profile.phone,
    'address_line', v_profile.address_line,
    'district', v_profile.district,
    'city', v_profile.city,
    'province', v_profile.province,
    'postal_code', v_profile.postal_code,
    'created_at', v_profile.member_benefit_started_at,
    'email_marketing_opt_in', v_profile.email_marketing_opt_in,
    'email_verified', coalesce(v_email_verified, false),
    'discount_tokens_used', coalesce(v_used, 0),
    'discount_tokens_reserved', coalesce(v_reserved, 0),
    'discount_tokens_remaining', greatest(5 - coalesce(v_used, 0) - coalesce(v_reserved, 0), 0),
    'member_benefit_enabled', coalesce(v_settings.member_benefit_active, false),
    'member_benefit_percent', coalesce(v_settings.member_benefit_discount_percent, 0),
    'member_benefit_duration_days', coalesce(v_settings.member_benefit_duration_days, 7),
    'member_benefit_started_at', v_profile.member_benefit_started_at,
    'member_benefit_expires_at', v_benefit_expires_at,
    'member_benefit_valid', coalesce(coalesce(v_settings.member_benefit_active, false)
      and coalesce(v_settings.member_benefit_discount_percent, 0) > 0
      and v_benefit_expires_at > now(), false)
  );
end;
$$;

revoke all on function private.set_member_benefit_start_from_auth() from public, anon, authenticated;
revoke all on function private.apply_configurable_checkout_discounts() from public, anon, authenticated;
revoke all on function private.recalculate_checkout_order_total() from public, anon, authenticated;

commit;
