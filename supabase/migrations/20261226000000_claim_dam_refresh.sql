-- One shared market. The claim must outlive the RPC transaction while ingest calls /dam.
create table public.dam_refresh (
  singleton boolean primary key default true check (singleton),
  claimed_at timestamptz not null default '-infinity',
  checked_at timestamptz not null default '-infinity'
);

insert into public.dam_refresh default values;

alter table public.dam_refresh enable row level security;
revoke all on public.dam_refresh from public, anon, authenticated;
grant select, update on public.dam_refresh to service_role;

create function public.claim_dam_refresh(p_today date)
returns table (claimed_at timestamptz, dates date[])
language sql
set search_path = ''
as $$
  -- Each dam_prices row already requires 24 non-null hourly values.
  with missing as (
    select array_agg(delivery.day order by delivery.day) as dates
    from (values (p_today), (p_today + 1)) as delivery(day)
    where not exists (select 1 from public.dam_prices p where p.date = delivery.day)
  )
  update public.dam_refresh as state
  set claimed_at = now()
  from missing
  where missing.dates is not null
    and state.claimed_at <= now() - interval '5 minutes'
    and state.checked_at <= now() - interval '50 minutes'
  returning state.claimed_at, missing.dates;
$$;

revoke all on function public.claim_dam_refresh(date) from public, anon, authenticated;
grant execute on function public.claim_dam_refresh(date) to service_role;
