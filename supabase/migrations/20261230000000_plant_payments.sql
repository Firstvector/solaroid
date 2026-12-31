-- Confirmed amounts due. A replacement act never changes them.
create table public.plant_month_dues (
  plant_id text not null references public.plants(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  amount_kop bigint not null check (amount_kop > 0),
  updated_at timestamptz not null default now(),
  primary key (plant_id, month)
);

create table public.plant_month_payments (
  plant_id text not null,
  -- Created by the client, so retrying a save cannot add a second payment.
  id uuid not null,
  month date not null,
  sender text not null check (btrim(sender) <> ''),
  credited_at timestamptz not null,
  amount_kop bigint not null check (amount_kop > 0),
  description text not null check (btrim(description) <> ''),
  uetr uuid not null,
  updated_at timestamptz not null default now(),
  primary key (plant_id, id),
  constraint plant_month_payments_uetr_unique unique (plant_id, uetr),
  foreign key (plant_id, month) references public.plant_month_dues(plant_id, month) on delete cascade
);

create index plant_month_payments_month on public.plant_month_payments (plant_id, month);

-- Official inputs for the fines. The fines themselves are calculated on request and never stored.
create table public.nbu_key_rates (
  date date primary key,
  rate numeric(6, 3) not null check (rate > 0)
);

create table public.consumer_price_changes (
  month date primary key check (extract(day from month) = 1),
  -- Percent change from the previous month. Negative values are deflation.
  change numeric(6, 2) not null check (change > -100)
);

do $$
declare
  name text;
begin
  foreach name in array array[
    'plant_month_dues', 'plant_month_payments', 'nbu_key_rates', 'consumer_price_changes'
  ]
  loop
    execute format('alter table public.%I enable row level security', name);
    execute format('revoke all on public.%I from public, anon, authenticated', name);
    execute format('grant select, insert, update, delete on public.%I to service_role', name);
  end loop;
end;
$$;
