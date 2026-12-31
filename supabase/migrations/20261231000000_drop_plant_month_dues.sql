-- The amount due now comes from the month's green-tariff act, so it is no longer stored.
alter table public.plant_month_payments
  drop constraint plant_month_payments_plant_id_month_fkey,
  add constraint plant_month_payments_plant_id_fkey
    foreign key (plant_id) references public.plants(id) on delete cascade,
  add constraint plant_month_payments_month_check check (extract(day from month) = 1);

drop table public.plant_month_dues;
