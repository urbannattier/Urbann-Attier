-- Informasi berat dan dimensi paket berlaku untuk satu produk, bukan per varian.
-- Kolom nullable menjaga kompatibilitas produk lama; checkout memakai fallback 500 gram/pcs.
begin;

alter table public.products
  add column if not exists shipping_weight_grams integer,
  add column if not exists package_length_cm numeric(8, 2),
  add column if not exists package_width_cm numeric(8, 2),
  add column if not exists package_height_cm numeric(8, 2);

alter table public.products
  drop constraint if exists products_shipping_weight_grams_positive,
  drop constraint if exists products_package_length_cm_positive,
  drop constraint if exists products_package_width_cm_positive,
  drop constraint if exists products_package_height_cm_positive;

alter table public.products
  add constraint products_shipping_weight_grams_positive
    check (shipping_weight_grams is null or shipping_weight_grams > 0),
  add constraint products_package_length_cm_positive
    check (package_length_cm is null or package_length_cm > 0),
  add constraint products_package_width_cm_positive
    check (package_width_cm is null or package_width_cm > 0),
  add constraint products_package_height_cm_positive
    check (package_height_cm is null or package_height_cm > 0);

commit;
