-- Переход на источник Championat (вместо API-Football).
-- Выполнить в SQL Editor один раз, после schema.sql.
--
-- Что делает:
--   1) переписывает привязку команд на ID Championat;
--   2) чистит фикстуры старого провайдера;
--   3) делает 'championat' провайдером по умолчанию.
-- Таблицу matches не трогает: результаты, уже собранные раньше, остаются.

-- 1. Старые привязки API-Football больше не нужны
delete from public.team_aliases where provider = 'api-football';

-- 2. 34 клуба: alias — как клуб подписан на Championat, team_name — как у нас
insert into public.team_aliases (alias, team_name, provider, provider_team_id) values
  ('Акрон',           'Акрон',              'championat', 279726),
  ('Ахмат',           'Ахмат',              'championat', 279728),
  ('Балтика',         'Балтика',            'championat', 279730),
  ('Динамо Мх',       'Динамо Махачкала',   'championat', 279732),
  ('Динамо М',        'Динамо',             'championat', 279734),
  ('Зенит',           'Зенит',              'championat', 279736),
  ('Краснодар',       'Краснодар',          'championat', 279738),
  ('Крылья Советов',  'Крылья Советов',     'championat', 279740),
  ('Локомотив М',     'Локомотив',          'championat', 279742),
  ('Оренбург',        'Оренбург',           'championat', 279744),
  ('Родина',          'Родина',             'championat', 279746),
  ('Ростов',          'Ростов',             'championat', 279748),
  ('Рубин',           'Рубин',              'championat', 279750),
  ('Спартак М',       'Спартак',            'championat', 279752),
  ('Факел',           'Факел',              'championat', 279754),
  ('ЦСКА',            'ЦСКА',               'championat', 279756),
  ('Арсенал Т',       'Арсенал Тула',       'championat', 280386),
  ('Спартак Кс',      'Спартак Кострома',   'championat', 280388),
  ('Торпедо М',       'Торпедо',            'championat', 280390),
  ('Шинник',          'Шинник',             'championat', 280392),
  ('КАМАЗ',           'КАМАЗ',              'championat', 280394),
  ('СКА-Хабаровск',   'СКА-Хабаровск',      'championat', 280396),
  ('Текстильщик',     'Текстильщик',        'championat', 280398),
  ('Урал',            'Урал',               'championat', 280400),
  ('Енисей',          'Енисей',             'championat', 280402),
  ('Волга Ул',        'Волга Ульяновск',    'championat', 280404),
  ('Челябинск',       'Челябинск',          'championat', 280406),
  ('Сочи',            'Сочи',               'championat', 280408),
  ('Ротор',           'Ротор',              'championat', 280410),
  ('Уфа',             'Уфа',                'championat', 280412),
  ('Нефтехимик',      'Нефтехимик',         'championat', 280414),
  ('Нижний Новгород', 'Нижний Новгород',    'championat', 280416),
  ('Велес',           'Велес',              'championat', 280418),
  ('Ленинградец',     'Ленинградец',        'championat', 280420)
on conflict (alias) do update
  set team_name = excluded.team_name,
      provider = excluded.provider,
      provider_team_id = excluded.provider_team_id;

-- мог остаться дубль по (provider, provider_team_id), если alias менялся
delete from public.team_aliases a
  using public.team_aliases b
 where a.ctid < b.ctid
   and a.provider = b.provider
   and a.provider_team_id = b.provider_team_id;

-- 3. Фикстуры старого провайдера несовместимы: их ID матчей другие
delete from public.fixtures where provider <> 'championat';

alter table public.fixtures alter column provider set default 'championat';
alter table public.team_aliases alter column provider set default 'championat';

-- 4. Проверка
select 'team_aliases' as table_name, provider, count(*) from public.team_aliases group by provider
union all
select 'fixtures', provider, count(*) from public.fixtures group by provider;
