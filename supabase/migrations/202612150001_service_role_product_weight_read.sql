-- Allow the payment Edge Function to validate product weights server-side.
-- Keep access limited to the two columns it reads; do not grant product data
-- access to anon or authenticated beyond the existing storefront permissions.
begin;

grant select (id, shipping_weight_grams)
  on table public.products
  to service_role;

commit;
