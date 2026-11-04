-- Execute no SQL Editor do Supabase para habilitar o cronograma e seu historico.
begin;

create table if not exists public.production_schedule_plans (
  order_id text primary key,
  original_machine_id text,
  original_position integer,
  original_start_at timestamptz,
  original_end_at timestamptz,
  updated_machine_id text,
  updated_position integer,
  updated_start_at timestamptz,
  updated_end_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.production_schedule_history (
  id bigint generated always as identity primary key,
  order_id text not null,
  previous_machine_id text,
  previous_position integer,
  previous_start_at timestamptz,
  previous_end_at timestamptz,
  new_machine_id text,
  new_position integer,
  new_start_at timestamptz,
  new_end_at timestamptz,
  changed_at timestamptz not null default now(),
  changed_by text not null default 'SISTEMA',
  reason text,
  new_plan_synced boolean not null default true
);

alter table public.production_schedule_history
  add column if not exists new_plan_synced boolean not null default true;

create index if not exists production_schedule_history_order_changed_idx
  on public.production_schedule_history (order_id, changed_at desc);

create or replace function public.sync_production_schedule(
  p_plans jsonb,
  p_actor text default null,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan record;
  v_existing public.production_schedule_plans%rowtype;
  v_record_history boolean;
  v_pending_history_id bigint;
begin
  if jsonb_typeof(p_plans) <> 'array' then
    raise exception 'p_plans deve ser um array JSON';
  end if;

  for v_plan in
    select *
    from jsonb_to_recordset(p_plans) as item(
      order_id text,
      machine_id text,
      queue_position integer,
      original_start_at timestamptz,
      original_end_at timestamptz,
      updated_start_at timestamptz,
      updated_end_at timestamptz
    )
  loop
    if nullif(trim(v_plan.order_id), '') is null then
      raise exception 'Toda previsao precisa de order_id';
    end if;

    perform pg_advisory_xact_lock(hashtextextended(v_plan.order_id, 0));
    select id
      into v_pending_history_id
      from public.production_schedule_history
     where order_id = v_plan.order_id
       and not new_plan_synced
     order by changed_at desc
     limit 1
     for update;
    select *
      into v_existing
      from public.production_schedule_plans
     where order_id = v_plan.order_id
     for update;

    if not found then
      insert into public.production_schedule_plans (
        order_id,
        original_machine_id,
        original_position,
        original_start_at,
        original_end_at,
        updated_machine_id,
        updated_position,
        updated_start_at,
        updated_end_at
      )
      values (
        v_plan.order_id,
        v_plan.machine_id,
        v_plan.queue_position,
        v_plan.original_start_at,
        v_plan.original_end_at,
        v_plan.machine_id,
        v_plan.queue_position,
        v_plan.updated_start_at,
        v_plan.updated_end_at
      );
      if v_pending_history_id is not null then
        update public.production_schedule_history
           set new_start_at = v_plan.updated_start_at,
               new_end_at = v_plan.updated_end_at,
               new_machine_id = v_plan.machine_id,
               new_position = v_plan.queue_position,
               new_plan_synced = true
         where id = v_pending_history_id;
      end if;
    else
      if (v_existing.original_start_at is null or v_existing.original_end_at is null)
         and v_plan.original_start_at is not null
         and v_plan.original_end_at is not null then
        update public.production_schedule_plans
           set original_machine_id = coalesce(original_machine_id, v_plan.machine_id),
               original_position = coalesce(original_position, v_plan.queue_position),
               original_start_at = coalesce(original_start_at, v_plan.original_start_at),
               original_end_at = coalesce(original_end_at, v_plan.original_end_at)
         where order_id = v_plan.order_id;
      end if;

      v_record_history :=
        v_existing.updated_machine_id is distinct from v_plan.machine_id
        or v_existing.updated_position is distinct from v_plan.queue_position
        or (v_existing.updated_start_at is distinct from v_plan.updated_start_at
          and (v_existing.updated_start_at is null or v_plan.updated_start_at is null
            or abs(extract(epoch from (v_existing.updated_start_at - v_plan.updated_start_at))) >= 300))
        or (v_existing.updated_end_at is distinct from v_plan.updated_end_at
          and (v_existing.updated_end_at is null or v_plan.updated_end_at is null
            or abs(extract(epoch from (v_existing.updated_end_at - v_plan.updated_end_at))) >= 300));

      if v_record_history and v_pending_history_id is null then
        insert into public.production_schedule_history (
          order_id,
          previous_machine_id,
          previous_position,
          previous_start_at,
          previous_end_at,
          new_machine_id,
          new_position,
          new_start_at,
          new_end_at,
          changed_by,
          reason,
          new_plan_synced
        )
        values (
          v_plan.order_id,
          v_existing.updated_machine_id,
          v_existing.updated_position,
          v_existing.updated_start_at,
          v_existing.updated_end_at,
          v_plan.machine_id,
          v_plan.queue_position,
          v_plan.updated_start_at,
          v_plan.updated_end_at,
          coalesce(nullif(trim(p_actor), ''), 'SISTEMA'),
          nullif(trim(p_reason), ''),
          true
        );
      end if;

      update public.production_schedule_plans
         set updated_machine_id = v_plan.machine_id,
             updated_position = v_plan.queue_position,
             updated_start_at = v_plan.updated_start_at,
             updated_end_at = v_plan.updated_end_at,
             updated_at = now()
       where order_id = v_plan.order_id;
      if v_pending_history_id is not null then
        update public.production_schedule_history
           set new_start_at = v_plan.updated_start_at,
               new_end_at = v_plan.updated_end_at,
               new_machine_id = v_plan.machine_id,
               new_position = v_plan.queue_position,
               new_plan_synced = true
         where id = v_pending_history_id;
      end if;
    end if;
  end loop;
end;
$$;

create or replace function public.record_production_schedule_reorder(
  p_machine text,
  p_previous_order_ids jsonb,
  p_new_order_ids jsonb,
  p_actor text default null,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_change record;
begin
  if jsonb_typeof(p_previous_order_ids) <> 'array'
     or jsonb_typeof(p_new_order_ids) <> 'array' then
    raise exception 'As filas anterior e nova devem ser arrays JSON';
  end if;

  for v_change in
    select old_queue.order_id,
           old_queue.ordinal::integer - 1 as previous_position,
           new_queue.ordinal::integer - 1 as new_position,
           plan.updated_start_at as previous_start_at,
           plan.updated_end_at as previous_end_at
      from jsonb_array_elements_text(p_previous_order_ids)
        with ordinality as old_queue(order_id, ordinal)
      join jsonb_array_elements_text(p_new_order_ids)
        with ordinality as new_queue(order_id, ordinal)
        on new_queue.order_id = old_queue.order_id
      left join public.production_schedule_plans plan
        on plan.order_id = old_queue.order_id
     where old_queue.ordinal is distinct from new_queue.ordinal
  loop
    insert into public.production_schedule_history (
      order_id,
      previous_machine_id,
      previous_position,
      previous_start_at,
      previous_end_at,
      new_machine_id,
      new_position,
      changed_by,
      reason,
      new_plan_synced
    )
    values (
      v_change.order_id,
      p_machine,
      v_change.previous_position,
      v_change.previous_start_at,
      v_change.previous_end_at,
      p_machine,
      v_change.new_position,
      coalesce(nullif(trim(p_actor), ''), 'SISTEMA'),
      coalesce(nullif(trim(p_reason), ''), 'Reordenação manual da fila'),
      false
    );
  end loop;
end;
$$;

grant usage on schema public to anon, authenticated;
grant select on public.production_schedule_plans, public.production_schedule_history to anon, authenticated;
grant execute on function public.sync_production_schedule(jsonb, text, text) to anon, authenticated;
grant execute on function public.record_production_schedule_reorder(text, jsonb, jsonb, text, text) to anon, authenticated;
alter table public.production_schedule_plans disable row level security;
alter table public.production_schedule_history disable row level security;

-- Alinha o fechamento operacional de fim de semana a domingo às 23:00.
create or replace function public.sync_scheduled_machine_stops(p_now timestamptz default timezone('utc', now()))
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := coalesce(p_now, timezone('utc', now()));
  v_now_br timestamp := timezone('America/Sao_Paulo', v_now);
  v_today_br date := v_now_br::date;
  v_candidate_date date;
  v_window_start timestamptz;
  v_window_end timestamptz;
  v_weekday integer;
  v_saturday date;
begin
  perform public.close_due_scheduled_machine_stops(v_now);

  for v_candidate_date in
    select generate_series(v_today_br - 1, v_today_br, interval '1 day')::date
  loop
    v_weekday := extract(isodow from v_candidate_date);

    if v_weekday between 1 and 5 then
      v_window_start := (v_candidate_date + time '22:00') at time zone 'America/Sao_Paulo';
      v_window_end := ((v_candidate_date + 1) + time '05:00') at time zone 'America/Sao_Paulo';

      if v_now >= v_window_start and v_now < v_window_end then
        perform public.open_scheduled_machine_stops_snapshot(
          v_window_start,
          v_window_end,
          'Parada programada automática via pg_cron - noturna'
        );
      end if;
    end if;
  end loop;

  v_weekday := extract(isodow from v_today_br);
  v_saturday := case
    when v_weekday = 6 then v_today_br
    when v_weekday = 7 then v_today_br - 1
    when v_weekday = 1 then v_today_br - 2
    else null
  end;

  if v_saturday is not null then
    v_window_start := (v_saturday + time '13:00') at time zone 'America/Sao_Paulo';
    v_window_end := ((v_saturday + 1) + time '23:00') at time zone 'America/Sao_Paulo';

    if v_now >= v_window_start and v_now < v_window_end then
      perform public.open_scheduled_machine_stops_snapshot(
        v_window_start,
        v_window_end,
        'Parada programada automática via pg_cron - fim de semana'
      );
    end if;
  end if;

  perform public.close_due_scheduled_machine_stops(v_now);
end;
$$;

-- Corrige apenas paradas ainda abertas; registros historicos encerrados ficam intactos.
update public.scheduled_machine_stops
   set expected_end_at = (
     ((timezone('America/Sao_Paulo', started_at)::date + 1) + time '23:00')
     at time zone 'America/Sao_Paulo'
   )
 where ended_at is null
   and reason = 'PARADA PROGRAMADA'
   and extract(isodow from timezone('America/Sao_Paulo', started_at)) = 6
   and timezone('America/Sao_Paulo', started_at)::time = time '13:00';

do $$
begin
  if to_regclass('cron.job') is not null then
    execute 'select cron.unschedule(jobid) from cron.job where jobname in ('
      || quote_literal('scheduled_machine_stops_open_saturday') || ', '
      || quote_literal('scheduled_machine_stops_close_monday') || ')';
    execute $schedule$
      select cron.schedule(
        'scheduled_machine_stops_open_saturday',
        '0 16 * * 6',
        $command$
          select public.open_scheduled_machine_stops_snapshot(
            timezone('America/Sao_Paulo', timezone('utc', now()))::date + time '13:00' at time zone 'America/Sao_Paulo',
            (timezone('America/Sao_Paulo', timezone('utc', now()))::date + 1 + time '23:00') at time zone 'America/Sao_Paulo',
            'Parada programada automática via pg_cron - fim de semana'
          );
        $command$
      )
    $schedule$;
  end if;
exception
  when undefined_table then
    raise notice 'pg_cron não está instalado; aplique a regra de parada no arquivo scheduled_machine_stops_pg_cron.sql.';
end;
$$;

commit;
