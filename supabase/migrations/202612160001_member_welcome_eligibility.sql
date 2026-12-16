-- Menentukan apakah panel sambutan pendaftaran perlu ditampilkan.
-- Member terdaftar dan affiliate yang telah disetujui tidak melihat panel ini.
create or replace function public.should_show_member_welcome()
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_is_member boolean := false;
  v_is_approved_affiliate boolean := false;
begin
  if v_user_id is null then
    return false;
  end if;

  select exists (
    select 1
    from public.customer_profiles cp
    where cp.user_id = v_user_id
  ) into v_is_member;

  select exists (
    select 1
    from public.affiliate_profiles ap
    where ap.user_id = v_user_id
      and ap.status = 'approved'
  ) into v_is_approved_affiliate;

  return not (v_is_member or v_is_approved_affiliate);
end;
$$;

revoke all on function public.should_show_member_welcome() from public, anon;
grant execute on function public.should_show_member_welcome() to authenticated;
