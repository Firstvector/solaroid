-- Isolated test database only. now() stays fixed throughout the transaction.
begin;
set local role service_role;
set local plpgsql.check_asserts = on;

do $$
declare
  today constant date := date '2099-12-31';
  missing date[];
begin
  update public.dam_refresh set claimed_at = '-infinity', checked_at = '-infinity';
  select dates into missing from public.claim_dam_refresh(today);
  assert missing is not distinct from array[today, today + 1], 'cold cache needs both dates';
  assert not exists (select from public.claim_dam_refresh(today)), 'second worker must skip';

  update public.dam_refresh set claimed_at = now() - interval '4 minutes 59 seconds';
  assert not exists (select from public.claim_dam_refresh(today)), 'claim still active';
  update public.dam_refresh set claimed_at = now() - interval '5 minutes';
  assert exists (select from public.claim_dam_refresh(today)), 'failed worker claim expired';

  update public.dam_refresh
  set claimed_at = now() - interval '49 minutes 59 seconds',
      checked_at = now() - interval '49 minutes 59 seconds';
  assert not exists (select from public.claim_dam_refresh(today)), 'publication cooldown still active';

  for offset_days in 0..1 loop
    insert into public.dam_prices (
      date, hour1, hour2, hour3, hour4, hour5, hour6, hour7, hour8,
      hour9, hour10, hour11, hour12, hour13, hour14, hour15, hour16,
      hour17, hour18, hour19, hour20, hour21, hour22, hour23, hour24
    ) values (
      today + offset_days, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0
    );

    update public.dam_refresh
    set claimed_at = now() - interval '50 minutes', checked_at = now() - interval '50 minutes';
    select dates into missing from public.claim_dam_refresh(today);
    if offset_days = 0 then
      assert missing is not distinct from array[today + 1], 'only next month needs fetching';
    else
      assert not found, 'both days cached; no claim even after cooldown';
    end if;
  end loop;
end;
$$;

rollback;
