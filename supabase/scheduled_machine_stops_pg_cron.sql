-- Desativa as paradas programadas automáticas e libera as que ainda estiverem abertas.
-- Execute no SQL Editor do Supabase. O histórico permanece na tabela.

begin;

do $$
begin
  if to_regclass('cron.job') is not null then
    execute
      'select cron.unschedule(jobid) from cron.job where jobname like $1'
      using 'scheduled_machine_stops_%';
  end if;

  if to_regclass('public.scheduled_machine_stops') is not null then
    execute $statement$
      update public.scheduled_machine_stops
         set ended_at = greatest(now(), started_at),
             ended_by = coalesce(ended_by, 'SISTEMA')
       where ended_at is null
    $statement$;
  end if;
end;
$$;

commit;
