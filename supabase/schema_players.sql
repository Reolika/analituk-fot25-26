-- Заявки клубов в базе: таблица игроков, разбор страницы состава,
-- постановка 34 клубов в очередь и расписание обновления.
-- Выполнить в SQL Editor после schema_championat_sync.sql.

-- 1. Игроки
create table if not exists public.players (
  id bigserial primary key,
  team text not null,
  season int not null default 2026,
  name text not null,
  short_name text not null,
  pos text not null,
  num int,
  born date,
  height int,
  weight int,
  country text,
  updated_at timestamptz not null default now(),
  unique (team, season, name)
);

create index if not exists players_team_idx on public.players (team, pos, num);

alter table public.players enable row level security;
drop policy if exists "players_read_all" on public.players;
create policy "players_read_all" on public.players for select using (true);
grant select on public.players to anon, authenticated;
grant all on public.players to service_role;
grant usage, select on sequence public.players_id_seq to service_role;

-- 2. Очередь должна знать, к какому клубу относится ответ
alter table public.sync_queue add column if not exists team text;

-- 3. Разбор страницы заявки
create or replace function public.championat_parse_players(p_html text, p_team text)
returns int
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_started timestamptz := now();
  v_chunks text[];
  v_chunk text;
  v_pos_raw text;
  v_pos text;
  v_name text;
  v_short text;
  v_num int;
  v_born date;
  v_height int;
  v_weight int;
  v_country text;
  v_count int := 0;
begin
  if p_html is null or length(p_html) = 0 or p_team is null then
    return 0;
  end if;

  v_chunks := regexp_split_to_array(p_html, 'data-amplua="');

  for i in 2..coalesce(array_length(v_chunks, 1), 1) loop
    v_chunk := split_part(v_chunks[i], '</tr>', 1);
    v_pos_raw := lower(split_part(v_chunk, '"', 1));

    v_name := (regexp_match(v_chunk, 'table-item__name">([^<]+)<'))[1];
    if v_name is null then
      continue;
    end if;
    v_name := btrim(regexp_replace(v_name, '\s+', ' ', 'g'));

    v_pos := case v_pos_raw
      when 'вратарь' then 'Вр'
      when 'защитник' then 'Защ'
      when 'полузащитник' then 'ПЗ'
      when 'нападающий' then 'Нап'
      else 'ПЗ'
    end;

    v_num := nullif((regexp_match(v_chunk, 'data-label="Номер">\s*(\d+)'))[1], '')::int;
    v_born := to_date((regexp_match(v_chunk, 'data-label="ДР">\s*(\d{2}\.\d{2}\.\d{4})'))[1], 'DD.MM.YYYY');
    v_height := nullif((regexp_match(v_chunk, 'data-label="Рост">\s*(\d+)'))[1], '')::int;
    v_weight := nullif((regexp_match(v_chunk, 'data-label="Вес">\s*(\d+)'))[1], '')::int;
    v_country := (regexp_match(v_chunk, 'data-country="([^"]+)"'))[1];

    -- короткая форма для строки состава: без отчества, максимум два слова
    v_short := regexp_replace(v_name, '\s+[А-ЯЁ][а-яё]+(вич|вна|чна)\b', '', 'g');
    v_short := coalesce((regexp_match(v_short, '(\S+\s+\S+)$'))[1], v_short);

    insert into public.players as p
      (team, season, name, short_name, pos, num, born, height, weight, country, updated_at)
    values
      (p_team, 2026, v_name, v_short, v_pos, v_num, v_born, v_height, v_weight, v_country, now())
    on conflict (team, season, name) do update
      set short_name = excluded.short_name,
          pos = excluded.pos,
          num = excluded.num,
          born = excluded.born,
          height = excluded.height,
          weight = excluded.weight,
          country = excluded.country,
          updated_at = now();

    v_count := v_count + 1;
  end loop;

  -- Игроки, ушедшие из клуба, из заявки исчезают. Но если распознано слишком мало
  -- строк (сменилась вёрстка источника), заявку не трогаем: иначе один битый ответ
  -- стирает весь состав.
  if v_count >= 5 then
    delete from public.players
     where team = p_team
       and season = 2026
       and updated_at < v_started;
  end if;

  return v_count;
end $fn$;

-- 4. Постановка всех 34 клубов в очередь
create or replace function public.championat_fetch_squads()
returns int
language plpgsql
security definer
set search_path = public, net
as $fn$
declare
  t record;
  v_id bigint;
  v_count int := 0;
begin
  for t in
    select a.team_name, a.provider_team_id
      from public.team_aliases a
     where a.provider = 'championat'
       and a.provider_team_id is not null
     order by a.provider_team_id
  loop
    v_id := public.championat_enqueue(
      'players',
      case when t.provider_team_id < 280000 then 'rpl' else 'fnl' end,
      format(
        'https://www.championat.com/football/_%s/tournament/%s/teams/%s/players/',
        case when t.provider_team_id < 280000 then 'russiapl' else 'russia1d' end,
        case when t.provider_team_id < 280000 then 7096 else 7122 end,
        t.provider_team_id
      ),
      t.team_name
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end $fn$;

revoke all on function public.championat_parse_players(text, text) from public, anon, authenticated;
revoke all on function public.championat_fetch_squads() from public, anon, authenticated;

-- 5. Расписание: снимаем прошлое задание заявок и ставим ежедневное
do $do$
declare
  job record;
begin
  for job in select jobid from cron.job where jobname = 'sync-championat-squads' loop
    perform cron.unschedule(job.jobid);
  end loop;
exception when others then null;
end $do$;

select cron.schedule('sync-championat-squads', '40 6 * * *', $cron$ select public.championat_fetch_squads(); $cron$);

select count(*) as players, count(distinct team) as teams from public.players;

-- Логотипы клубов
alter table public.team_aliases add column if not exists logo_url text;

-- Чистка дублей: игрок остаётся в клубе, где у него есть номер.
-- Колонки source_id в таблице нет, поэтому группируем по имени и сезону.
create or replace function public.championat_dedupe_players() returns int
language plpgsql security definer set search_path = public as $fn$
declare v_count int;
begin
  with ranked as (
    select id, row_number() over (
             partition by lower(name), season
             order by (num is not null) desc, updated_at desc, team
           ) rn
      from public.players
  )
  delete from public.players p
   using ranked r
   where p.id = r.id and r.rn > 1;
  get diagnostics v_count = row_count;
  return v_count;
end $fn$;

revoke all on function public.championat_dedupe_players() from public, anon, authenticated;

