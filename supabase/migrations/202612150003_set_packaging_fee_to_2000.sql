-- Set the packaging fee for new orders to Rp2,000.
-- Existing orders keep their stored packaging_fee and total_amount.
begin;

alter table public.store_public_settings
  alter column packaging_fee set default 2000;

update public.store_public_settings
set packaging_fee = 2000
where id = 1;

commit;
