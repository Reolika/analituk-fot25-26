-- Синхронизация матчей с Championat средствами самой базы.
-- pg_net скачивает страницы, PL/pgSQL их разбирает, pg_cron запускает по расписанию.
-- Edge-функция и API-Football для этого не нужны.
--
-- Схема в две фазы (важно): pg_net отправляет запрос только после коммита,
-- поэтому нельзя скачать и разобрать страницу в одной транзакции.
--   1) championat_fetch_*  — ставит запросы в очередь (sync_queue) и коммитит;
--   2) championat_process_queue — читает готовые ответы из net._http_response и пишет в fixtures.
--
-- Выполнить в SQL Editor после schema.sql и schema_championat.sql.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Очередь запросов к источнику
create table if not exists public.sync_queue (
  id bigserial primary key,
  request_id bigint,
  mode text not null,
  league text,
  url text not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  status int,
  error text
);

alter table public.sync_queue enable row level security;
alter table public.sync_queue add column if not exists team text;
grant all on public.sync_queue to service_role;
grant usage, select on sequence public.sync_queue_id_seq to service_role;

-- Очередь разбирается по необработанным строкам: частичный индекс дешевле полного.
create index if not exists sync_queue_unprocessed_idx
  on public.sync_queue (id) where processed_at is null;

-- 1. Постановка запроса в очередь
create or replace function public.championat_enqueue(p_mode text, p_league text, p_url text, p_team text default null)
returns bigint
language plpgsql
security definer
set search_path = public, net
as $fn$
declare
  v_request bigint;
  v_row bigint;
begin
  v_request := net.http_get(url := p_url, timeout_milliseconds := 30000);
  insert into public.sync_queue (request_id, mode, league, url, team)
  values (v_request, p_mode, p_league, p_url, p_team)
  returning id into v_row;
  return v_row;
end $fn$;

create or replace function public.championat_fetch_live()
returns bigint
language sql
security definer
set search_path = public
as $fn$
  select public.championat_enqueue('live', null, 'https://www.championat.com/embeds/live/football');
$fn$;

create or replace function public.championat_fetch_full()
returns int
language plpgsql
security definer
set search_path = public
as $fn$
begin
  perform public.championat_enqueue('calendar', 'rpl', 'https://www.championat.com/football/_russiapl/tournament/7096/calendar/');
  perform public.championat_enqueue('calendar', 'fnl', 'https://www.championat.com/football/_russia1d/tournament/7122/calendar/');
  return 2;
end $fn$;

-- 2. Календарь сезона: одна страница содержит все матчи лиги
create or replace function public.championat_parse_calendar(p_html text, p_league text, p_season int)
returns int
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_chunks text[];
  v_chunk text;
  v_m text[];
  v_home text;
  v_away text;
  v_ext text;
  v_tour int;
  v_date text;
  v_time text;
  v_score text;
  v_gh int;
  v_ga int;
  v_played boolean;
  v_count int := 0;
begin
  if p_html is null or length(p_html) = 0 then
    return 0;
  end if;

  v_chunks := regexp_split_to_array(p_html, 'stat-results__row');

  for i in 2..coalesce(array_length(v_chunks, 1), 1) loop
    v_chunk := split_part(v_chunks[i], '</tr>', 1);

    v_m := regexp_match(v_chunk, 'data-team="(\d+)/(\d+)"');
    if v_m is null then
      continue;
    end if;

    select a.team_name into v_home from public.team_aliases a
     where a.provider = 'championat' and a.provider_team_id = v_m[1]::bigint;
    select a.team_name into v_away from public.team_aliases a
     where a.provider = 'championat' and a.provider_team_id = v_m[2]::bigint;
    if v_home is null or v_away is null then
      continue;
    end if;

    v_ext := (regexp_match(v_chunk, '/match/(\d+)/'))[1];
    v_m := regexp_match(v_chunk, 'stat-results__date-time[^>]*>\s*(\d{2}\.\d{2}\.\d{4})\s*&nbsp;\s*(\d{2}:\d{2})');
    if v_ext is null or v_m is null then
      continue;
    end if;

    v_date := v_m[1];
    v_time := v_m[2];
    v_tour := (regexp_match(v_chunk, 'data-tour="(\d+)"'))[1]::int;
    v_played := v_chunk ~ 'data-played="1"';
    v_gh := null;
    v_ga := null;

    if v_played then
      v_score := (regexp_match(v_chunk, 'stat-results__count-main">([^<]*)<'))[1];
      v_m := regexp_match(coalesce(v_score, ''), '(\d+)\s*:\s*(\d+)');
      if v_m is not null then
        v_gh := v_m[1]::int;
        v_ga := v_m[2]::int;
      end if;
    end if;

    insert into public.fixtures as f
      (provider, external_id, league_code, season, round, kickoff_at, status, minute, home, away, gh, ga, updated_at)
    values
      ('championat', v_ext, p_league, p_season, v_tour,
       (to_timestamp(v_date || ' ' || v_time, 'DD.MM.YYYY HH24:MI')::timestamp at time zone 'Europe/Moscow'),
       case when v_played then 'finished' else 'scheduled' end,
       null, v_home, v_away, v_gh, v_ga, now())
    on conflict (provider, external_id) do update
      set league_code = excluded.league_code,
          season = excluded.season,
          round = excluded.round,
          kickoff_at = excluded.kickoff_at,
          status = excluded.status,
          home = excluded.home,
          away = excluded.away,
          gh = excluded.gh,
          ga = excluded.ga,
          updated_at = now();

    v_count := v_count + 1;
  end loop;

  return v_count;
end $fn$;

-- 3. Live-лента: только сегодняшние матчи, зато со статусом и минутой
create or replace function public.championat_parse_live(p_json jsonb)
returns int
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_group jsonb;
  v_match jsonb;
  v_tid int;
  v_league text;
  v_home text;
  v_away text;
  v_season int := 2026;
  v_label text;
  v_name text;
  v_status text;
  v_minute int;
  v_result text;
  v_m text[];
  v_gh int;
  v_ga int;
  v_kick timestamptz;
  v_count int := 0;
begin
  if p_json is null then
    return 0;
  end if;

  for v_group in
    select value from jsonb_each(coalesce(p_json -> 'live_table' -> 'football:football' -> 'match_data', '{}'::jsonb))
  loop
    v_tid := coalesce((v_group ->> 'id')::int, 0);
    if v_tid = 7096 then
      v_league := 'rpl';
    elsif v_tid = 7122 then
      v_league := 'fnl';
    else
      continue;
    end if;

    for v_match in select value from jsonb_array_elements(coalesce(v_group -> 'm_data', '[]'::jsonb)) loop
      select a.team_name into v_home from public.team_aliases a
       where a.provider = 'championat'
         and lower(a.alias) = lower(v_match -> 'teams' -> 0 ->> 'name');
      select a.team_name into v_away from public.team_aliases a
       where a.provider = 'championat'
         and lower(a.alias) = lower(v_match -> 'teams' -> 1 ->> 'name');
      if v_home is null or v_away is null then
        continue;
      end if;

      v_label := lower(coalesce(v_match -> 'status' ->> 'label', ''));
      v_name := coalesce(v_match -> 'status' ->> 'name', '');
      v_status := case
        when v_label = 'fin' then 'finished'
        when v_label in ('1t', '2t', 'ht', 'live', 'pen') then 'live'
        when v_label in ('pst', 'post') then 'postponed'
        when v_label in ('canc', 'canceled', 'cancelled') then 'cancelled'
        else 'scheduled'
      end;

      v_minute := null;
      if v_status = 'live' then
        v_m := regexp_match(v_name, '(\d+)');
        if v_m is not null then
          v_minute := v_m[1]::int;
        end if;
      end if;

      v_gh := null;
      v_ga := null;
      if v_status in ('finished', 'live') then
        v_result := coalesce(v_match ->> 'result', '');
        v_m := regexp_match(v_result, '(\d+)\s*:\s*(\d+)');
        if v_m is not null then
          v_gh := v_m[1]::int;
          v_ga := v_m[2]::int;
        end if;
      end if;

      v_kick := to_timestamp(coalesce((v_match ->> 'pub_date')::bigint, 0));

      insert into public.fixtures as f
        (provider, external_id, league_code, season, kickoff_at, status, minute, home, away, gh, ga, updated_at)
      values
        ('championat', v_match ->> 'id', v_league, v_season, v_kick, v_status, v_minute, v_home, v_away, v_gh, v_ga, now())
      on conflict (provider, external_id) do update
        set league_code = excluded.league_code,
            kickoff_at = coalesce(excluded.kickoff_at, f.kickoff_at),
            status = excluded.status,
            minute = excluded.minute,
            gh = coalesce(excluded.gh, f.gh),
            ga = coalesce(excluded.ga, f.ga),
            updated_at = now();

      v_count := v_count + 1;
    end loop;
  end loop;

  return v_count;
end $fn$;

-- 4. Финальные счёта уходят в общую таблицу матчей (её читает сайт)
create or replace function public.championat_push_finished()
returns int
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_count int;
begin
  with src as (
    select distinct on (home, away, round) home, away, round, gh, ga
      from public.fixtures
     where provider = 'championat'
       and status = 'finished'
       and round is not null
       and gh is not null
       and ga is not null
     order by home, away, round, updated_at desc nulls last
  ), upserted as (
    insert into public.matches (home, away, round, gh, ga)
    select home, away, round, gh, ga from src
    on conflict (home, away, round) do update
      set gh = excluded.gh, ga = excluded.ga
    returning 1
  )
  select count(*) into v_count from upserted;
  return coalesce(v_count, 0);
end $fn$;

-- 5. Разбор готовых ответов из очереди
create or replace function public.championat_process_queue()
returns jsonb
language plpgsql
security definer
set search_path = public, net
as $fn$
declare
  q record;
  r record;
  v_rows int;
  v_fixtures int := 0;
  v_scored int := 0;
  v_parsed int := 0;
begin
  for q in select * from public.sync_queue
            where processed_at is null
            order by id
            limit 20
            for update skip locked
  loop
    select x.status_code, x.content, x.error_msg into r
      from net._http_response x
     where x.id = q.request_id;

    if r.status_code is null and r.error_msg is null then
      if q.created_at < now() - interval '3 minutes' then
        update public.sync_queue set processed_at = now(), error = 'timeout' where id = q.id;
      end if;
      continue;
    end if;

    begin
      if coalesce(r.status_code, 0) <> 200 then
        update public.sync_queue
           set processed_at = now(),
               status = r.status_code,
               error = coalesce(r.error_msg, 'http ' || coalesce(r.status_code, 0)::text)
         where id = q.id;
        continue;
      end if;

      if q.mode = 'live' then
        v_rows := public.championat_parse_live(r.content::jsonb);
      elsif q.mode = 'players' then
        v_rows := public.championat_parse_players(r.content, coalesce(q.team, ''));
      else
        v_rows := public.championat_parse_calendar(r.content, q.league, 2026);
      end if;

      v_fixtures := v_fixtures + coalesce(v_rows, 0);
      v_parsed := v_parsed + 1;
      update public.sync_queue set processed_at = now(), status = r.status_code where id = q.id;
    exception when others then
      update public.sync_queue
         set processed_at = now(), status = r.status_code, error = sqlerrm
       where id = q.id;
    end;
  end loop;

  if v_parsed > 0 then
    v_scored := public.championat_push_finished();
    update public.sync_state set last_run = now(), last_error = null where id = 1;
    insert into public.sync_log
      (started_at, finished_at, source, ok, requests_used, fixtures_seen, fixtures_updated, finished_added, unmatched)
    values
      (now(), now(), 'championat', true, v_parsed, v_fixtures, v_fixtures, v_scored, 0);
  end if;

  -- старые обработанные записи очереди не нужны; необработанные не трогаем
  delete from public.sync_queue
   where created_at < now() - interval '2 days'
     and processed_at is not null;

  return jsonb_build_object('parsed', v_parsed, 'fixtures', v_fixtures, 'scored', v_scored);
end $fn$;

-- Лишние функции прошлого подхода
drop function if exists public.championat_fetch(text);
drop function if exists public.championat_sync_full();
drop function if exists public.championat_sync_live();

revoke all on function public.championat_enqueue(text, text, text) from public, anon, authenticated;
revoke all on function public.championat_fetch_live() from public, anon, authenticated;
revoke all on function public.championat_fetch_full() from public, anon, authenticated;
revoke all on function public.championat_parse_calendar(text, text, int) from public, anon, authenticated;
revoke all on function public.championat_parse_live(jsonb) from public, anon, authenticated;
revoke all on function public.championat_push_finished() from public, anon, authenticated;
revoke all on function public.championat_process_queue() from public, anon, authenticated;

-- 6. Расписание
do $do$
declare
  job record;
begin
  for job in select jobid from cron.job where jobname like 'sync-matches-%' or jobname like 'sync-championat-%' loop
    perform cron.unschedule(job.jobid);
  end loop;
exception when others then null;
end $do$;

-- Ставим запросы
select cron.schedule('sync-championat-fetch-live', '*/5 7-20 * * *', $cron$ select public.championat_fetch_live(); $cron$);
select cron.schedule('sync-championat-fetch-full', '15 4,19 * * *', $cron$ select public.championat_fetch_full(); $cron$);

-- Разбираем готовые ответы
select cron.schedule('sync-championat-process', '*/2 * * * *', $cron$ select public.championat_process_queue(); $cron$);

select jobname, schedule, active from cron.job order by jobname;

-- Индексы под фактические запросы админки и планировщика.
do $$ begin
  if to_regclass('public.fixtures') is not null then
    execute 'create index if not exists fixtures_finished_idx on public.fixtures (provider, status) where status = ''finished''';
  end if;
  if to_regclass('public.sync_log') is not null then
    execute 'create index if not exists sync_log_started_idx on public.sync_log (started_at desc)';
  end if;
end $$;
