-- Execute no SQL Editor do Supabase para habilitar revisões semanais e set-ups no PCP.
begin;

create table if not exists public.production_schedule_revisions (
  id uuid primary key default gen_random_uuid(),
  week_start_date date not null,
  revision integer not null check (revision > 0),
  plan_json jsonb not null,
  calendar_json jsonb not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz not null default now(),
  unique (week_start_date, revision)
);

create index if not exists production_schedule_revisions_week_idx
  on public.production_schedule_revisions (week_start_date, revision desc);

create table if not exists public.production_transition_setups (
  id uuid primary key default gen_random_uuid(),
  machine_id text not null check (machine_id in ('P1', 'P2', 'P3', 'P4', 'I1', 'I2', 'I3', 'I4', 'I5', 'I7')),
  from_order_id text not null,
  to_order_id text not null,
  duration_minutes numeric not null check (duration_minutes >= 0),
  type text not null check (type in ('Troca de cor', 'Troca de molde', 'Ajuste', 'Outro')),
  notes text,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  unique (machine_id, from_order_id, to_order_id),
  check (from_order_id <> to_order_id)
);

create table if not exists public.production_schedule_actual_setups (
  id uuid primary key default gen_random_uuid(),
  machine_id text not null check (machine_id in ('P1', 'P2', 'P3', 'P4', 'I1', 'I2', 'I3', 'I4', 'I5', 'I7')),
  from_order_id text not null,
  to_order_id text not null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  notes text,
  created_by text not null,
  created_at timestamptz not null default now(),
  check (from_order_id <> to_order_id),
  check (ended_at > started_at)
);

create index if not exists production_schedule_actual_setups_period_idx
  on public.production_schedule_actual_setups (started_at, ended_at);

alter table public.production_schedule_revisions enable row level security;
alter table public.production_transition_setups enable row level security;
alter table public.production_schedule_actual_setups enable row level security;

grant select on public.production_schedule_revisions to authenticated;
grant insert on public.production_schedule_revisions to authenticated;
grant select, insert, update on public.production_transition_setups to authenticated;
grant select, insert on public.production_schedule_actual_setups to authenticated;

drop policy if exists production_schedule_revisions_read on public.production_schedule_revisions;
create policy production_schedule_revisions_read
  on public.production_schedule_revisions
  for select to authenticated
  using (true);

drop policy if exists production_schedule_revisions_admin_insert on public.production_schedule_revisions;
create policy production_schedule_revisions_admin_insert
  on public.production_schedule_revisions
  for insert to authenticated
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
    and created_by = auth.jwt() ->> 'email'
  );

drop policy if exists production_transition_setups_read on public.production_transition_setups;
create policy production_transition_setups_read
  on public.production_transition_setups
  for select to authenticated
  using (true);

drop policy if exists production_transition_setups_admin_insert on public.production_transition_setups;
create policy production_transition_setups_admin_insert
  on public.production_transition_setups
  for insert to authenticated
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
    and updated_by = auth.jwt() ->> 'email'
  );

drop policy if exists production_transition_setups_admin_update on public.production_transition_setups;
create policy production_transition_setups_admin_update
  on public.production_transition_setups
  for update to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
  )
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
    and updated_by = auth.jwt() ->> 'email'
  );

drop policy if exists production_schedule_actual_setups_read on public.production_schedule_actual_setups;
create policy production_schedule_actual_setups_read
  on public.production_schedule_actual_setups
  for select to authenticated
  using (true);

drop policy if exists production_schedule_actual_setups_admin_insert on public.production_schedule_actual_setups;
create policy production_schedule_actual_setups_admin_insert
  on public.production_schedule_actual_setups
  for insert to authenticated
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
    and created_by = auth.jwt() ->> 'email'
  );

create or replace function public.prevent_production_schedule_revision_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Revisões confirmadas do cronograma são imutáveis';
end;
$$;

drop trigger if exists production_schedule_revisions_immutable on public.production_schedule_revisions;
create trigger production_schedule_revisions_immutable
  before update or delete on public.production_schedule_revisions
  for each row execute function public.prevent_production_schedule_revision_mutation();

commit;
