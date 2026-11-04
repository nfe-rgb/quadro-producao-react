begin;

create table if not exists public.machine_tv_notices (
  id uuid primary key default gen_random_uuid(),
  machine_id text not null check (machine_id in ('P1', 'P2', 'P3', 'P4', 'I1', 'I2', 'I3', 'I4', 'I5', 'I7')),
  scope text not null check (scope in ('transition', 'machine')),
  current_order_identity text,
  current_op_code text,
  next_order_identity text,
  next_op_code text,
  type text not null check (type in (
    'Troca de Cor',
    'Troca de Molde',
    'Parar Máquina',
    'Aguardando Insumos',
    'Sem programação',
    'Teste de Molde',
    'Aguardando PCP',
    'Outro'
  )),
  message text,
  timing text not null check (timing in ('now', 'after_current', 'before_next')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint machine_tv_notices_scope_context check (
    (scope = 'machine'
      and current_order_identity is null
      and next_order_identity is null)
    or
    (scope = 'transition'
      and nullif(current_order_identity, '') is not null
      and nullif(next_order_identity, '') is not null)
  )
);

create unique index if not exists machine_tv_notices_scope_context_key
  on public.machine_tv_notices (
    machine_id,
    scope,
    coalesce(current_order_identity, ''),
    coalesce(next_order_identity, '')
  );

do $$
begin
  if exists (
    select 1
    from pg_publication
    where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'machine_tv_notices'
  ) then
    execute 'alter publication supabase_realtime add table public.machine_tv_notices';
  end if;
end
$$;

alter table public.machine_tv_notices enable row level security;

grant select on public.machine_tv_notices to anon, authenticated;
grant insert, update, delete on public.machine_tv_notices to authenticated;

drop policy if exists machine_tv_notices_read on public.machine_tv_notices;
create policy machine_tv_notices_read
  on public.machine_tv_notices
  for select
  to anon, authenticated
  using (true);

drop policy if exists machine_tv_notices_admin_insert on public.machine_tv_notices;
create policy machine_tv_notices_admin_insert
  on public.machine_tv_notices
  for insert
  to authenticated
  with check (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
  );

drop policy if exists machine_tv_notices_admin_update on public.machine_tv_notices;
create policy machine_tv_notices_admin_update
  on public.machine_tv_notices
  for update
  to authenticated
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
  );

drop policy if exists machine_tv_notices_admin_delete on public.machine_tv_notices;
create policy machine_tv_notices_admin_delete
  on public.machine_tv_notices
  for delete
  to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email', '')) in (
      'nfe@savantiplasticos.com.br',
      'savanti@savantiplasticos.com.br',
      'suporte@savantiplasticos.com.br',
      'adm@savantiplasticos.com.br',
      'comercial@savantiplasticos.com.br'
    )
  );

commit;
