begin;

create table if not exists public.product_favorites (
  user_id uuid not null references auth.users (id) on delete cascade,
  product_id bigint not null references public.products (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create index if not exists product_favorites_product_idx
  on public.product_favorites (product_id, created_at desc);

alter table public.product_favorites enable row level security;
revoke all on public.product_favorites from public, anon, authenticated;
grant select, insert, update, delete on public.product_favorites to authenticated;

drop policy if exists product_favorites_select_own on public.product_favorites;
create policy product_favorites_select_own on public.product_favorites
for select to authenticated
using (user_id = (select auth.uid()));

drop policy if exists product_favorites_insert_own on public.product_favorites;
create policy product_favorites_insert_own on public.product_favorites
for insert to authenticated
with check (user_id = (select auth.uid()));

drop policy if exists product_favorites_update_own on public.product_favorites;
create policy product_favorites_update_own on public.product_favorites
for update to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

drop policy if exists product_favorites_delete_own on public.product_favorites;
create policy product_favorites_delete_own on public.product_favorites
for delete to authenticated
using (user_id = (select auth.uid()));

create or replace function public.storefront_favorite_product_ids(p_limit integer default 3)
returns table (product_id bigint, favorite_count bigint)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select favorites.product_id, count(*)::bigint as favorite_count
  from public.product_favorites as favorites
  join public.products as products on products.id = favorites.product_id
  where products.is_active = true
  group by favorites.product_id, products.sort_order, products.name
  order by count(*) desc, products.sort_order asc, products.name asc
  limit greatest(1, least(coalesce(p_limit, 3), 12));
$$;

revoke all on function public.storefront_favorite_product_ids(integer) from public;
grant execute on function public.storefront_favorite_product_ids(integer) to anon, authenticated;

commit;
