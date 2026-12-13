create table public.plant_grid_history (
  plant_id text not null references public.plants(id) on delete cascade,
  date date not null,
  spans jsonb not null check (jsonb_typeof(spans) = 'array'),
  observed_until timestamptz not null,
  recorded_at timestamptz not null,
  primary key (plant_id, date)
);

alter table public.plant_grid_history enable row level security;
revoke all on public.plant_grid_history from public, anon, authenticated;
grant select, insert, update on public.plant_grid_history to service_role;

create function public.upsert_grid_history(p_plant_id text, p_recorded_at timestamptz, p_days jsonb)
returns void
language plpgsql
set search_path = ''
set timezone = 'UTC'
as $$
declare
  sample record;
begin
  for sample in
    select * from jsonb_to_recordset(p_days) as d(
      date date, "from" timestamptz, until timestamptz, spans jsonb, "missingPredecessor" boolean
    )
    order by date
  loop
    insert into public.plant_grid_history as saved (plant_id, date, spans, observed_until, recorded_at)
    values (p_plant_id, sample.date, sample.spans, sample.until, p_recorded_at)
    on conflict (plant_id, date) do update set
      observed_until = greatest(saved.observed_until, excluded.observed_until),
      recorded_at = excluded.recorded_at,
      -- Preserve anything outside the reread window, including clipped ends of old spans.
      spans = (
        select jsonb_agg(span order by (span->>'from')::timestamptz)
        from (
          -- Recorder may have purged the predecessor of this exact off transition.
          select case when sample."missingPredecessor"
            and (span->>'from')::timestamptz = sample."from"
            and span->>'state' = 'off'
            and exists (
              select 1 from jsonb_array_elements(saved.spans) as prior
              where (prior->>'from')::timestamptz = sample."from"
                and prior @> '{"state":"off","confirmedStart":true}'::jsonb
            ) then span || '{"confirmedStart":true}'::jsonb else span end
          from jsonb_array_elements(excluded.spans) as span
          union all
          select span || jsonb_build_object('until', least((span->>'until')::timestamptz, sample."from"))
          from jsonb_array_elements(saved.spans) as span
          where (span->>'from')::timestamptz < sample."from"
          union all
          select case when (span->>'from')::timestamptz < sample.until
            then (span - 'confirmedStart') || jsonb_build_object('from', sample.until)
            else span end
          from jsonb_array_elements(saved.spans) as span
          where (span->>'until')::timestamptz > sample.until
        ) as combined
      )
    where saved.recorded_at < excluded.recorded_at;
  end loop;
end;
$$;

-- One JSON result avoids the Data API row limit on multi-year histories.
create function public.get_grid_history(p_plant_id text)
returns jsonb
language sql stable
set search_path = ''
set timezone = 'UTC'
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'date', date, 'spans', spans, 'observedUntil', observed_until
  ) order by date), '[]'::jsonb)
  from public.plant_grid_history
  where plant_id = p_plant_id;
$$;

revoke all on function public.upsert_grid_history(text, timestamptz, jsonb) from public, anon, authenticated;
revoke all on function public.get_grid_history(text) from public, anon, authenticated;
grant execute on function public.upsert_grid_history(text, timestamptz, jsonb) to service_role;
grant execute on function public.get_grid_history(text) to service_role;
