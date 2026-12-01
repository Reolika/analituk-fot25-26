-- Игровая статистика сезона: голы, передачи, матчи, минуты.
-- Заполняется скриптом scripts/fetch-player-stats.mjs + scripts/load-player-stats.mjs.
-- Выполнить в SQL Editor после schema_players.sql.

create table if not exists public.player_stats (
  player_id bigint not null,
  season int not null default 2026,
  team text not null,
  name text not null,
  pos text,
  apps int not null default 0,
  minutes int not null default 0,
  goals int not null default 0,
  assists int not null default 0,
  yellow int not null default 0,
  red int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (player_id, season)
);

alter table public.player_stats enable row level security;
drop policy if exists "player_stats_read_all" on public.player_stats;
create policy "player_stats_read_all" on public.player_stats for select using (true);
grant select on public.player_stats to anon, authenticated;
grant all on public.player_stats to service_role;

-- Загрузка пачкой из JSON (используется временно, затем удаляется):
-- create function public.load_player_stats(p jsonb) ... см. историю SQL Editor.

select count(*) as rows, count(distinct team) as teams, sum(goals) as goals
  from public.player_stats;
