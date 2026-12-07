# Миграция — реальные xG со Sports.ru в Supabase

Проект: aehvmcpszveuathludyl «RusFootballprojekt» (Reolika's Project)

## Что сделано (2026-12-07)

Добавлены колонки в `public.matches`:
- `xgf  double precision`  — xG команды (хозяева)
- `xga  double precision`  — xG соперника (гости)
- `league text`            — лига ('rpl' / 'fnl')
- `match_date date`        — дата матча

Создан индекс `matches_league_idx on public.matches (league)`.

Записаны реальные xG со Sports.ru для **120 матчей РПЛ (туры 1-15)**:
`update public.matches set xgf=…, xga=…, league='rpl', match_date='…' where id=…;`

Контроль после записи (туры 1–15):
```
league |  n  | has_xg | avg_xgf | avg_xga
--------+-----+--------+---------+--------
 rpl    | 120 |   120  |   1.34  |  1.12
```

Позднее добавлен тур 17 (8 матчей, даты 2026-12-04..06, xG собраны со страниц
матчей по slug из календаря). Итог в базе: 128 РПЛ-матчей с xG (туры 1–15 и 17).
Тур 16 (8 матчей) отложен — календарь Sports.ru его не отдаёт ссылками/id.

## ФНЛ (2026-12-07)
Загружен файл `fnl-2026-27-xg.json` (189 матчей, туры 1–21). Сопоставлено с базой
по match_id (153) или паре команд+тур+счёт (36, у них не было id в файле).
Нюансы: «СКА Хабаровск» в файле = «СКА-Хабаровск» в базе; 4 матча изначально не
находились из-за проблем с кодировкой кириллицы в Node (исправлено setEncoding('utf8')).
Итог в базе: 189 ФНЛ-матчей с xG, по 9 в каждом туре 1–21.
Командные xgf/xga ФНЛ пересчитаны из матчевых xG и записаны в data.js (18 команд).
Всего в базе: 128 РПЛ + 189 ФНЛ = 317 матчей с лигой и xG; 8 без лиги (тур 16 РПЛ, отложен).

Контроль после записи ФНЛ:
```
 league | total | has_xg | avg_xgf | avg_xga
--------+-------+--------+---------+--------
 rpl    |  128  |  128   |  1.352  |  1.144
 fnl    |  189  |  189   |  1.639  |  1.216
```
Файлы в проекте: `scripts/xg-fnl-updates-2026.json` (189 строк с id, xgf, xga, date),
`scripts/xg-team-aggregates-fnl.json` (командные агрегаты 18 команд).

## Как выполнено
- Скрипт-сборщик: `C:\Users\Admin\AppData\Local\Temp\gigatool\collect_rpl_xg.js`
- Сырые собранные данные: `C:\Users\Admin\Desktop\сайты прототипы\scripts\xg-rpl-2026.json` (120 записей)
- UPDATE-набор: `C:\Users\Admin\Desktop\сайты прототипы\scripts\xg-rpl-updates-2026.json` (db_id, xgf, xga, league, date)
- Этот SQL применялся через Supabase Management API (POST /v1/projects/aehvmcpszveuathludyl/database/query) от сессии пользователя.

## Источник
Страницы матчей на Sports.ru — JSON-блок `xG:{homeText, awayText}` (микроразметка в SSR HTML).
Сопоставление sports_id ↔ id базы: по (home, away) + счёт (gh, ga) из `C:\Users\Admin\AppData\Local\Temp\rpl_matched.json`.

## Осталось
- РПЛ тур 16 (8 матчей) — отложен (Спортс не отдаёт ссылками), и ФНЛ (189 матчей).
- Обновить `db-remote.js` / `app.js` / `model.js`, чтобы сайт читал xgf/xga/league/match_date из базы и пересчитать бэктест.

## Командные агрегаты в data.js
Командные xgf/xga в `data.js` пересчитаны из реальных матчевых xG (средний xG за матч).
Актуально для 16 команд РПЛ (туры 1–15 + 17, по 16 матчей) и 18 команд ФНЛ (21 тур).
Свежие агрегаты: `scripts/xg-team-aggregates.json` (РПЛ), `scripts/xg-team-aggregates-fnl.json` (ФНЛ).