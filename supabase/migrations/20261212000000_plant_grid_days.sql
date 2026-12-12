create table public.plant_grid_days (
  plant_id text not null references public.plants(id) on delete cascade,
  date date not null,
  outage_seconds integer not null,
  observed_seconds integer not null,
  primary key (plant_id, date),
  constraint plant_grid_days_observed_check check (observed_seconds between 1 and 93600),
  constraint plant_grid_days_outage_check check (outage_seconds between 0 and observed_seconds)
);

alter table public.plant_grid_days enable row level security;
