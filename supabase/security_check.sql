-- Проверка защиты Supabase: RLS, владение личными данными и запись в matches.
-- Выполнять в SQL Editor владельцем проекта. Блоки 1–5 только читают каталог.
-- Готовые исправления лежат ниже закомментированными: включать по одному.

-- 1. Таблицы public без включённого RLS. В норме результат пустой:
--    каждая таблица, к которой обращается браузер, обязана иметь RLS.
select c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and n.nspname = 'public' and not c.relrowsecurity
order by c.relname;

-- 2. Все политики: что разрешено и каким ролям.
select tablename, policyname, cmd, roles::text, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- 3. Личные таблицы: политика должна проверять владельца через auth.uid().
--    Пустой результат — хорошо; строки означают, что политика не привязана к user_id.
select tablename, policyname, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('user_history', 'user_predictions')
  and coalesce(qual, '') || coalesce(with_check, '') not like '%auth.uid()%';

-- 4. matches: политики записи. Разрешена только админская ветка через public.admins;
--    политика на INSERT/UPDATE/DELETE без проверки auth.uid() — дыра.
select policyname, cmd, roles::text, qual, with_check
from pg_policies
where schemaname = 'public' and tablename = 'matches' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');

-- 5. Кто числится администратором (сверьте список вручную) и заполнен ли uid.
--    Строки с uid = null после миграции не дают доступа: выполните блок 5.5.
select uid, email from public.admins order by email;

-- 6. RPC замены личных данных должны быть доступны только authenticated.
select p.proname, p.prosecdef as security_definer, p.proacl
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('replace_my_history', 'replace_my_predictions');

-- ============================ ИСПРАВЛЕНИЯ ============================

-- 5.1. Включить RLS на всех таблицах public, где его нет.
-- do $$
-- declare r record;
-- begin
--   for r in
--     select c.relname
--     from pg_class c
--     join pg_namespace n on n.oid = c.relnamespace
--     where c.relkind = 'r' and n.nspname = 'public' and not c.relrowsecurity
--   loop
--     execute format('alter table public.%I enable row level security', r.relname);
--     raise notice 'RLS включён: %', r.relname;
--   end loop;
-- end $$;

-- 5.2. Личные таблицы: доступ только владельцу строки.
-- alter table public.user_history enable row level security;
-- create policy user_history_own on public.user_history
--   for all
--   using (user_id = auth.uid())
--   with check (user_id = auth.uid());

-- alter table public.user_predictions enable row level security;
-- create policy user_predictions_own on public.user_predictions
--   for all
--   using (user_id = auth.uid())
--   with check (user_id = auth.uid());

-- 5.3. matches: чтение всем, запись только админам по uid из public.admins.
-- alter table public.matches enable row level security;
-- create policy matches_read_all on public.matches
--   for select using (true);
-- create policy matches_write_admin on public.matches
--   for all
--   using (exists (select 1 from public.admins a where a.uid = auth.uid()))
--   with check (exists (select 1 from public.admins a where a.uid = auth.uid()));

-- 5.4. Публичные справочники: чтение всем, запись — только service_role
--      (он обходит RLS), поэтому политик на INSERT/UPDATE/DELETE быть не должно.
-- alter table public.fixtures enable row level security;
-- create policy fixtures_read_all on public.fixtures for select using (true);
-- alter table public.players enable row level security;
-- create policy players_read_all on public.players for select using (true);
-- alter table public.player_stats enable row level security;
-- create policy player_stats_read_all on public.player_stats for select using (true);
-- alter table public.team_aliases enable row level security;
-- create policy team_aliases_read_all on public.team_aliases for select using (true);

-- 5.5. Заполнить uid у администраторов, добавленных по email до миграции.
--      Админ должен быть зарегистрирован в auth.users.
-- update public.admins a
--    set uid = u.id
--   from auth.users u
--  where a.uid is null and a.email is not null and lower(u.email) = lower(a.email);

-- ============================ ПОСЛЕ ИСПРАВЛЕНИЙ ============================
-- Повторите запросы 1–6. Ожидаемо:
--   1) пусто; 2) у каждой таблицы есть read-политика и админская запись там, где нужно;
--   3) пусто; 4) единственная политика записи в matches проверяет auth.uid();
--   5) у всех админов заполнен uid; 6) RPC видны, но anon их не вызывает.
--
-- Напоминание: ключ service_role обходит RLS. Он используется только планировщиком
-- Supabase (pg_net/pg_cron) и никогда не попадает в браузер или в config.js.
