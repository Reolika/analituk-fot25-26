-- Миграция: реальные xG со Sports.ru для анализа прогноза.
-- Добавляет в matches колонки для xG, лиги и даты матча.
-- Выполнить в SQL Editor проекта Supabase один раз.

alter table public.matches
  add column if not exists xgf double precision,          -- ожидаемые голы хозяев (реальные, Sports.ru)
  add column if not exists xga double precision,          -- ожидаемые голы гостей
  add column if not exists league text,                   -- 'rpl' | 'fnl'
  add column if not exists match_date date;               -- дата матча (из Sports.ru)

-- индекс для быстрой выборки по лиге
create index if not exists matches_league_idx on public.matches (league);

-- Обновление xG/лиги/даты выполняется администратором через админ-сессию
-- отдельными UPDATE по id матчей (см. scripts/apply-xg.sql).