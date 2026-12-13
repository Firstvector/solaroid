create table public.plant_grid_intervals (
  plant_id text not null references public.plants(id) on delete cascade,
  started_at timestamptz not null,
  observed_until timestamptz not null check (observed_until > started_at),
  state text not null check (state in ('up', 'down')),
  starts_at_transition boolean not null,
  end_kind text not null check (end_kind in ('transition', 'gap', 'open')),
  time_zone text not null,
  primary key (plant_id, started_at)
);

create table public.plant_grid_sync (
  plant_id text primary key references public.plants(id) on delete cascade,
  revision bigint not null check (revision > 0)
);

alter table public.plant_grid_intervals enable row level security;
alter table public.plant_grid_sync enable row level security;

grant select, insert, update, delete on public.plant_grid_intervals to service_role;
grant select, insert, update on public.plant_grid_sync to service_role;

create function public.sync_plant_grid_history(
  p_plant_id text,
  p_revision bigint,
  p_removed_starts timestamptz[],
  p_intervals jsonb
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into public.plant_grid_sync (plant_id, revision)
  values (p_plant_id, p_revision)
  on conflict (plant_id) do update set revision = excluded.revision
  where public.plant_grid_sync.revision < excluded.revision;

  if not found then
    return;
  end if;

  if exists (
    select 1 from pg_catalog.jsonb_array_elements(p_intervals) as incoming(value)
    where not exists (
      select 1 from pg_catalog.pg_timezone_names
      where name = incoming.value ->> 'timeZone'
    )
  ) then
    raise exception 'Invalid grid history time zone';
  end if;

  delete from public.plant_grid_intervals
  where plant_id = p_plant_id and started_at = any (p_removed_starts);

  insert into public.plant_grid_intervals (
    plant_id, started_at, observed_until, state, starts_at_transition, end_kind, time_zone
  )
  select
    p_plant_id, incoming."startedAt", incoming."observedUntil", incoming.state,
    incoming."startsAtTransition", incoming."endKind", incoming."timeZone"
  from pg_catalog.jsonb_to_recordset(p_intervals) as incoming(
    "startedAt" timestamptz, "observedUntil" timestamptz, state text, "startsAtTransition" boolean,
    "endKind" text, "timeZone" text
  )
  on conflict (plant_id, started_at) do update
  set observed_until = excluded.observed_until,
    state = excluded.state,
    starts_at_transition = excluded.starts_at_transition,
    end_kind = excluded.end_kind,
    time_zone = excluded.time_zone;

  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(p_intervals) as incoming("startedAt" timestamptz, "observedUntil" timestamptz)
    join public.plant_grid_intervals as stored on stored.plant_id = p_plant_id
      and stored.started_at <> incoming."startedAt"
      and stored.started_at < incoming."observedUntil"
      and stored.observed_until > incoming."startedAt"
  ) then
    raise exception 'Overlapping grid history intervals';
  end if;
end;
$$;

create function public.get_plant_grid_history(p_plant_id text)
returns jsonb
language sql stable
set search_path = ''
as $$
  with intervals as (
    select * from public.plant_grid_intervals where plant_id = p_plant_id
  ),
  pieces as (
    select
      local_day::date as date,
      state,
      extract(epoch from (
        least(observed_until, (local_day + interval '1 day') at time zone time_zone)
          - greatest(started_at, local_day at time zone time_zone)
      )) as seconds
    from intervals
    cross join lateral pg_catalog.generate_series(
      (started_at at time zone time_zone)::date::timestamp,
      ((observed_until - interval '1 microsecond') at time zone time_zone)::date::timestamp,
      interval '1 day'
    ) as dates(local_day)
  ),
  days as (
    select date, floor(sum(seconds))::integer as observed_seconds,
      floor(coalesce(sum(seconds) filter (where state = 'down'), 0))::integer as outage_seconds
    from pieces
    where seconds > 0
    group by date
    having sum(seconds) >= 1
  )
  select jsonb_build_object(
    'gridDays', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', date, 'outageSeconds', outage_seconds, 'observedSeconds', observed_seconds
      ) order by date) from days
    ), '[]'::jsonb),
    'gridOutages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'startedAt', started_at,
        'observedUntil', observed_until,
        'startsAtTransition', starts_at_transition,
        'endKind', end_kind,
        'timeZone', time_zone,
        'firstDate', (started_at at time zone time_zone)::date,
        'lastDate', ((observed_until - interval '1 microsecond') at time zone time_zone)::date
      ) order by started_at) from intervals where state = 'down'
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.sync_plant_grid_history(text, bigint, timestamptz[], jsonb) from public, anon, authenticated;
revoke all on function public.get_plant_grid_history(text) from public, anon, authenticated;
grant execute on function public.sync_plant_grid_history(text, bigint, timestamptz[], jsonb) to service_role;
grant execute on function public.get_plant_grid_history(text) to service_role;

-- Daily totals cannot be converted into outage timestamps. Export them before applying if needed.
drop table public.plant_grid_days;
