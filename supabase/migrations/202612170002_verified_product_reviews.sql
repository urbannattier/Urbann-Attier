begin;

create table if not exists public.product_reviews (
  id uuid primary key default gen_random_uuid(),
  reviewer_id uuid not null references auth.users (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  order_item_id uuid not null references public.order_items (id) on delete cascade,
  product_id bigint not null references public.products (id) on delete cascade,
  reviewer_display_name text not null,
  rating smallint not null check (rating between 1 and 5),
  review_text text not null check (char_length(btrim(review_text)) between 10 and 2000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  constraint product_reviews_one_per_customer_product unique (reviewer_id, product_id)
);

create index if not exists product_reviews_product_status_created_idx
  on public.product_reviews (product_id, status, created_at desc);
create index if not exists product_reviews_pending_created_idx
  on public.product_reviews (created_at)
  where status = 'pending';

alter table public.product_reviews enable row level security;
revoke all on public.product_reviews from public, anon, authenticated;
grant select on public.product_reviews to anon, authenticated;
grant update (status, reviewed_at, reviewed_by) on public.product_reviews to authenticated;

drop policy if exists product_reviews_read_public_or_owner on public.product_reviews;
create policy product_reviews_read_public_or_owner on public.product_reviews
for select to anon, authenticated
using (status = 'approved' or reviewer_id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists product_reviews_admin_update on public.product_reviews;
create policy product_reviews_admin_update on public.product_reviews
for update to authenticated
using ((select private.is_admin()))
with check ((select private.is_admin()));

create or replace function public.get_product_review_summary(p_product_id bigint)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select jsonb_build_object(
    'average_rating', coalesce((select round(avg(rating)::numeric, 1) from public.product_reviews where product_id = p_product_id and status = 'approved'), 0),
    'review_count', (select count(*) from public.product_reviews where product_id = p_product_id and status = 'approved'),
    'rating_breakdown', coalesce((
      select jsonb_object_agg(stars::text, total)
      from (
        select buckets.stars, count(reviews.id) as total
        from generate_series(1, 5) as buckets(stars)
        left join public.product_reviews as reviews
          on reviews.product_id = p_product_id
          and reviews.status = 'approved'
          and reviews.rating = buckets.stars
        group by buckets.stars
      ) as distribution
    ), '{}'::jsonb),
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', recent.id,
        'rating', recent.rating,
        'review_text', recent.review_text,
        'reviewer_display_name', recent.reviewer_display_name,
        'color_name', recent.color_name,
        'size_name', recent.size_name,
        'created_at', recent.created_at
      ) order by recent.created_at desc)
      from (
        select reviews.id, reviews.rating, reviews.review_text,
          reviews.reviewer_display_name, reviews.created_at,
          items.color_name, items.size_name
        from public.product_reviews as reviews
        join public.order_items as items on items.id = reviews.order_item_id
        where reviews.product_id = p_product_id and reviews.status = 'approved'
        order by reviews.created_at desc
        limit 50
      ) as recent
    ), '[]'::jsonb),
    'can_review', case when auth.uid() is null then false else exists (
      select 1
      from public.order_items as items
      join public.orders as orders on orders.id = items.order_id
      where items.product_id = p_product_id
        and orders.customer_id = auth.uid()
        and orders.payment_status = 'paid'
        and orders.status = 'completed'
        and orders.customer_received_at is not null
    ) end,
    'is_authenticated', auth.uid() is not null,
    'user_review', case when auth.uid() is null then null else (
      select jsonb_build_object('status', reviews.status, 'rating', reviews.rating, 'review_text', reviews.review_text)
      from public.product_reviews as reviews
      where reviews.product_id = p_product_id and reviews.reviewer_id = auth.uid()
      limit 1
    ) end
  );
$$;

create or replace function public.submit_verified_product_review(
  p_product_id bigint,
  p_rating integer,
  p_review_text text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_order_id uuid;
  v_order_item_id uuid;
  v_customer_name text;
  v_first_name text;
  v_last_name text;
  v_display_name text;
  v_review_id uuid;
begin
  if v_user_id is null then raise exception 'Masuk ke akun pelanggan untuk mengirim ulasan.'; end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then raise exception 'Pilih rating dari 1 sampai 5 bintang.'; end if;
  if p_review_text is null or char_length(btrim(p_review_text)) < 10 or char_length(btrim(p_review_text)) > 2000 then
    raise exception 'Ulasan harus berisi 10 sampai 2.000 karakter.';
  end if;

  select items.order_id, items.id into v_order_id, v_order_item_id
  from public.order_items as items
  join public.orders as orders on orders.id = items.order_id
  where items.product_id = p_product_id
    and orders.customer_id = v_user_id
    and orders.payment_status = 'paid'
    and orders.status = 'completed'
    and orders.customer_received_at is not null
  order by orders.customer_received_at desc
  limit 1;
  if v_order_item_id is null then
    raise exception 'Ulasan hanya dapat dikirim untuk produk dari pesanan lunas yang sudah diterima.';
  end if;

  select profiles.full_name into v_customer_name
  from public.customer_profiles as profiles
  where profiles.user_id = v_user_id;
  v_first_name := nullif(split_part(btrim(coalesce(v_customer_name, '')), ' ', 1), '');
  v_last_name := nullif(split_part(btrim(coalesce(v_customer_name, '')), ' ', 2), '');
  v_display_name := coalesce(v_first_name, 'Pelanggan')
    || case when v_last_name is not null then ' ' || upper(left(v_last_name, 1)) || '.' else '' end;

  insert into public.product_reviews (
    reviewer_id, order_id, order_item_id, product_id, reviewer_display_name,
    rating, review_text, status, created_at, reviewed_at, reviewed_by
  ) values (
    v_user_id, v_order_id, v_order_item_id, p_product_id, v_display_name,
    p_rating, btrim(p_review_text), 'pending', now(), null, null
  )
  on conflict (reviewer_id, product_id) do update
    set order_id = excluded.order_id,
        order_item_id = excluded.order_item_id,
        reviewer_display_name = excluded.reviewer_display_name,
        rating = excluded.rating,
        review_text = excluded.review_text,
        status = 'pending',
        created_at = now(),
        reviewed_at = null,
        reviewed_by = null
  returning id into v_review_id;

  return jsonb_build_object('submitted', true, 'review_id', v_review_id, 'status', 'pending');
end;
$$;

revoke all on function public.get_product_review_summary(bigint) from public;
grant execute on function public.get_product_review_summary(bigint) to anon, authenticated;
revoke all on function public.submit_verified_product_review(bigint, integer, text) from public, anon;
grant execute on function public.submit_verified_product_review(bigint, integer, text) to authenticated;

commit;
