/* ================== УДАЛЁННАЯ БАЗА (Supabase) ==================
   Чтение общих матчей — всем посетителям; добавление и удаление — только
   администратору, чей email внесён в public.admins (проверяется RLS).
   Без настроек в config.js работает локальный режим. */

const REMOTE = {
  url: (typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL ? SUPABASE_URL : '').replace(/\/+$/, ''),
  key: (typeof SUPABASE_ANON_KEY !== 'undefined' ? SUPABASE_ANON_KEY : ''),
  session: null
};
const REMOTE_SESSION_KEY = 'rpl2627_supabase_session';
const REMOTE_TIMEOUT_MS = 12000;
// fetch с таймаутом: зависший запрос не должен держать интерфейс в ожидании.
function remoteFetch(url, init){
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REMOTE_TIMEOUT_MS);
  return fetch(url, Object.assign({}, init, { signal: ctrl.signal })).finally(() => clearTimeout(timer));
}

function remoteConfigured(){ return !!(REMOTE.url && REMOTE.key); }

function remoteRestoreSession(){
  try{
    const s = JSON.parse(localStorage.getItem(REMOTE_SESSION_KEY) || 'null');
    if(s && s.access_token) REMOTE.session = s;
  }catch(e){ /* игнорируем битую сессию */ }
}
function remoteSaveSession(s){
  REMOTE.session = s || null;
  if(s) localStorage.setItem(REMOTE_SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(REMOTE_SESSION_KEY);
}
function remoteUserEmail(){
  return (REMOTE.session && REMOTE.session.user && REMOTE.session.user.email) || null;
}

// exp из JWT — на случай, если сервер не прислал expires_at
function remoteTokenExp(token){
  try{
    const p = JSON.parse(atob(String(token || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return Number.isFinite(+p.exp) ? +p.exp : 0;
  }catch(e){ return 0; }
}
// токен пора обновлять (запас 30 секунд, чтобы не ловить 401 на границе)
function remoteAccessExpired(){
  const s = REMOTE.session;
  if(!s || !s.access_token) return true;
  const exp = Number.isFinite(+s.expires_at) && +s.expires_at ? +s.expires_at : remoteTokenExp(s.access_token);
  return !exp || (Date.now() / 1000) > exp - 30;
}
// access_token живёт час; без обновления по refresh_token все запросы получают 401.
// Обновление single-flight: параллельные запросы ждут один и тот же запрос,
// иначе второй вызов уходит со уже ротированным refresh_token и падает.
let __refreshPromise = null;
async function remoteRefreshSession(){
  if(__refreshPromise) return __refreshPromise;
  const s = REMOTE.session;
  if(!remoteConfigured() || !s || !s.refresh_token) return false;
  __refreshPromise = (async () => {
    try{
      const res = await remoteFetch(REMOTE.url + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { 'apikey': REMOTE.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refresh_token })
      });
      const data = await res.json().catch(() => ({}));
      if(!res.ok || !data.access_token) return false;
      const next = Object.assign({}, s, data);
      if(!next.user && s.user) next.user = s.user;
      remoteSaveSession(next);
      return true;
    }catch(e){
      return false;
    }
  })().finally(() => { __refreshPromise = null; });
  return __refreshPromise;
}
// сессия больше не годится: чистим её и возвращаем интерфейс в гостевой режим.
// keepData — для истёкшего refresh_token: локальные данные остаются у пользователя
// и не уезжают в чужой аккаунт при следующем входе.
function remoteDropSession(opts){
  const keepData = !!(opts && opts.keepData);
  remoteSaveSession(null);
  if(keepData){
    if(typeof LINKED_TO_ACCOUNT !== 'undefined') LINKED_TO_ACCOUNT = false;
    if(typeof setLinkedOwner === 'function') setLinkedOwner('');
  } else if(typeof unlinkAccount === 'function'){
    unlinkAccount();
  }
  if(typeof refreshAdminRole === 'function'){ try{ refreshAdminRole(); }catch(e){} }
  else if(typeof renderAccount === 'function'){ try{ renderAccount(); }catch(e){} }
}
// Авторизованный запрос: обновляет истёкший токен и один раз повторяет запрос при 401.
// build() возвращает параметры fetch, поэтому заголовки собираются заново — уже с новым токеном.
async function remoteAuthFetch(url, build){
  if(!REMOTE.session) return remoteFetch(url, build());
  if(remoteAccessExpired()) await remoteRefreshSession();
  let res = await remoteFetch(url, build());
  if(res.status === 401 && REMOTE.session && REMOTE.session.refresh_token){
    if(await remoteRefreshSession()) res = await remoteFetch(url, build());
  }
  // 401 после попытки обновить токен: сессия истекла. Данные не стираем —
  // иначе сетевой сбой или протухший refresh_token уничтожили бы локальную работу.
  if(res.status === 401) remoteDropSession({ keepData: true });
  return res;
}

function remoteHeaders(withAuth){
  const h = { 'apikey': REMOTE.key, 'Content-Type': 'application/json' };
  if(withAuth && REMOTE.session && REMOTE.session.access_token){
    h['Authorization'] = 'Bearer ' + REMOTE.session.access_token;
  }
  return h;
}

async function remoteSignIn(email, password){
  if(!remoteConfigured()) throw new Error('Бэкенд не настроен');
  const res = await remoteFetch(REMOTE.url + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'apikey': REMOTE.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json().catch(() => ({}));
  if(!res.ok) throw new Error(data.error_description || data.msg || ('Не удалось войти (' + res.status + ')'));
  remoteSaveSession(data);
  return remoteUserEmail();
}

async function remoteSignUp(email, password){
  if(!remoteConfigured()) throw new Error('Бэкенд не настроен');
  const res = await remoteFetch(REMOTE.url + '/auth/v1/signup', {
    method: 'POST',
    headers: { 'apikey': REMOTE.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json().catch(() => ({}));
  if(!res.ok){
    const msg = data.msg || data.error_description || data.message || data.error || ('Регистрация не удалась (' + res.status + ')');
    throw new Error(msg);
  }
  if(data && data.access_token){
    remoteSaveSession(data);
    return { signedIn: true, email: remoteUserEmail() };
  }
  return { signedIn: false, email: email };
}

async function remoteSignOut(){
  const s = REMOTE.session;
  if(s && s.access_token && remoteConfigured()){
    try{
      // Отзываем refresh_token на сервере: локальная очистка не делает токен недействительным.
      await remoteFetch(REMOTE.url + '/auth/v1/logout', {
        method: 'POST',
        headers: { 'apikey': REMOTE.key, 'Authorization': 'Bearer ' + s.access_token }
      });
    }catch(e){ /* офлайн — всё равно выходим локально */ }
  }
  remoteSaveSession(null);
}

async function remoteIsAdmin(){
  if(!remoteConfigured() || !REMOTE.session) return false;
  // RLS отдаёт вошедшему только его строку в admins (по uid или email в старой схеме),
  // поэтому достаточно проверить, что строка вообще есть.
  const res = await remoteAuthFetch(
    REMOTE.url + '/rest/v1/admins?select=email&limit=1',
    () => ({ headers: remoteHeaders(true) })
  );
  if(!res.ok) return false;
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) && rows.length > 0;
}

async function remoteLoadMatches(){
  if(!remoteConfigured()) throw new Error('Бэкенд не настроен');
  const res = await remoteFetch(
    REMOTE.url + '/rest/v1/matches?select=id,home,away,gh,ga,round,xgf,xga,league,match_date&order=created_at.asc',
    { headers: remoteHeaders(false) }
  );
  if(!res.ok) throw new Error('Чтение не удалось: ' + res.status);
  return res.json();
}

// Онлайн-матчи (таблица fixtures). Если её ещё нет — тихо возвращаем пусто,
// чтобы сайт продолжал работать на данных matches.
async function remoteLoadFixtures(){
  if(!remoteConfigured()) return [];
  const res = await remoteFetch(
    REMOTE.url + '/rest/v1/fixtures?select=external_id,league_code,season,round,kickoff_at,status,minute,home,away,gh,ga,updated_at' +
      '&order=kickoff_at.asc&limit=2000',
    { headers: remoteHeaders(false) }
  );
  // null — только когда таблицы нет или запрос неверен; прочие ошибки пробрасываем,
  // чтобы временный сбой сервера не отключал фикстуры до перезагрузки страницы.
  if(res.status === 404 || res.status === 400) return null;
  if(!res.ok) throw new Error('fixtures: HTTP ' + res.status);
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

  // Заявки клубов из таблицы players: имя, позиция, номер.
  // Supabase отдаёт не больше 1000 строк за запрос, поэтому читаем страницами.
  async function remoteLoadPlayers(){
    if(!remoteConfigured()) return [];
    const page = 500;
    const all = [];
    for(let offset = 0; offset < 4000; offset += page){
      const res = await remoteFetch(
        REMOTE.url + '/rest/v1/players?select=team,short_name,name,pos,num,born,updated_at' +
          '&order=team,num&limit=' + page + '&offset=' + offset,
        { headers: remoteHeaders(false), cache: 'no-store' }
      );
      if(!res.ok) return all.length ? all : null;
      const rows = await res.json().catch(() => []);
      if(!Array.isArray(rows) || !rows.length) break;
      all.push(...rows);
      if(rows.length < page) break;
    }
    return all;
  }

  // Логотипы клубов: справочник team_aliases.
  async function remoteLoadLogos(){
    if(!remoteConfigured()) return [];
    const res = await remoteFetch(
      REMOTE.url + '/rest/v1/team_aliases?select=team_name,logo_url&provider=eq.championat&logo_url=not.is.null',
      { headers: remoteHeaders(false), cache: 'no-store' }
    );
    if(!res.ok) return null;
    const rows = await res.json().catch(() => []);
    return Array.isArray(rows) ? rows : [];
  }

  // Бомбардиры сезона: голы, передачи, матчи из таблицы player_stats.
  async function remoteLoadScorers(){
    if(!remoteConfigured()) return [];
    const res = await remoteFetch(
      REMOTE.url + '/rest/v1/player_stats?select=name,team,goals,assists,apps,minutes' +
        '&order=goals.desc,assists.desc&limit=400',
      { headers: remoteHeaders(false), cache: 'no-store' }
    );
    if(!res.ok) return null;
    const rows = await res.json().catch(() => []);
    return Array.isArray(rows) ? rows : [];
  }

  // Статус онлайн-синхронизации для админки: журнал, квота, состояние матчей.
async function remoteLoadSyncInfo(){
  if(!remoteConfigured()) return null;
  const get = async (path) => {
    try{
      const res = await remoteAuthFetch(REMOTE.url + '/rest/v1/' + path, () => ({
        headers: remoteHeaders(true)
      }));
      if(!res.ok) return null;
      return await res.json().catch(() => null);
    }catch(e){
      return null;
    }
  };
  const [log, state, fixtures] = await Promise.all([
    get('sync_log?select=started_at,finished_at,source,ok,requests_used,fixtures_seen,finished_added,unmatched,message&order=started_at.desc&limit=5'),
    get('sync_state?select=day,requests_used,quota_limit,last_run,last_error&id=eq.1'),
    get('fixtures?select=league_code,status,round,kickoff_at')
  ]);
  return { log, state, fixtures };
}

async function remoteAddMatch(m){
  if(!remoteConfigured()) throw new Error('Бэкенд не настроен');
  if(!REMOTE.session) throw new Error('Требуется вход администратора');
  const res = await remoteAuthFetch(REMOTE.url + '/rest/v1/matches', () => ({
    method: 'POST',
    headers: Object.assign(remoteHeaders(true), { 'Prefer': 'return=representation' }),
    body: JSON.stringify({ home: m.home, away: m.away, gh: m.gh, ga: m.ga, round: m.round })
  }));
  const data = await res.json().catch(() => ({}));
  if(!res.ok) throw new Error((data.message || data.hint || 'Запись не удалась') + ' (' + res.status + ')');
  return Array.isArray(data) ? data[0] : data;
}

async function remoteAddMatches(list){
  if(!remoteConfigured()) throw new Error('Бэкенд не настроен');
  if(!REMOTE.session) throw new Error('Требуется вход администратора');
  if(!Array.isArray(list) || !list.length) return true;
  const res = await remoteAuthFetch(REMOTE.url + '/rest/v1/matches', () => ({
    method: 'POST',
    headers: Object.assign(remoteHeaders(true), { 'Prefer': 'return=minimal' }),
    body: JSON.stringify(list)
  }));
  if(!res.ok){
    const data = await res.json().catch(() => ({}));
    throw new Error((data.message || data.hint || 'Пакетная запись не удалась') + ' (' + res.status + ')');
  }
  return true;
}

async function remoteDeleteMatch(id){
  if(!remoteConfigured()) throw new Error('Бэкенд не настроен');
  if(!REMOTE.session) throw new Error('Требуется вход администратора');
  const res = await remoteAuthFetch(REMOTE.url + '/rest/v1/matches?id=eq.' + encodeURIComponent(id), () => ({
    method: 'DELETE',
    headers: remoteHeaders(true)
  }));
  if(!res.ok){
    let text = '';
    try{ text = await res.text(); }catch(e){}
    throw new Error('Удаление не удалось (' + res.status + ') ' + text);
  }
  return true;
}

async function remoteMergeMatches(){
  if(!remoteConfigured()) return { ok:false, reason:'not-configured' };
  try{
    const rows = await remoteLoadMatches();
    let added = 0, updated = 0;
    rows.forEach(r => {
      if(!r || !r.home || !r.away) return;
      const xgf = Number.isFinite(+r.xgf) ? +r.xgf : null;
      const xga = Number.isFinite(+r.xga) ? +r.xga : null;
      const league = r.league || null;
      const match_date = r.match_date || null;
      // существующий матч — обновляем только аналитические поля, не трогая ручной ввод
      const k = matchKey(r.home, r.away, r.round);
      const ex = HISTORY.find(m => matchKey(m.home, m.away, m.round) === k);
      if(ex){
        const hadXg = Number.isFinite(+ex.xgf) && Number.isFinite(+ex.xga);
        const hasXg = xgf !== null && xga !== null;
        let ch = false;
        // обновляем xG: если у матча появились реальные значения на сервере
        if(hasXg && (!hadXg || +ex.xgf !== xgf || +ex.xga !== xga)){
          ex.xgf = xgf; ex.xga = xga; ch = true;
        }
        if(ex.league !== league){ ex.league = league; ch = true; }
        if(ex.match_date !== match_date){ ex.match_date = match_date; ch = true; }
        if(ex.remoteId !== r.id){ ex.remoteId = r.id; }
        if(!ex.shared){ ex.shared = true; ch = true; }
        if(ch) updated++;
        return;
      }
      HISTORY.push({
        home: r.home, away: r.away,
        gh: +r.gh, ga: +r.ga, round: +r.round,
        xgf, xga, league, match_date,
        shared: true, remoteId: r.id
      });
      added++;
    });
    if(added || updated) saveHistory();
    if(typeof markHistorySync === 'function') markHistorySync();
    return { ok:true, added, updated, total: rows.length };
  }catch(e){
    console.warn('Supabase: не удалось загрузить общие матчи.', e);
    return { ok:false, reason:'error', error:String(e) };
  }
}

/* ================== ЛИЧНЫЕ ДАННЫЕ (история и прогнозы по аккаунту) ==================
   Таблицы: public.user_history (личные матчи) и public.user_predictions (прогнозы).
   Каждая строка привязана к auth.uid() вошедшего пользователя; запись возможна только
   под авторизованной сессией (RLS это гарантирует). Имена команд храним как текст,
   как и в общей базе. */

function remoteSignedIn(){
  return remoteConfigured() && !!(REMOTE.session && REMOTE.session.access_token);
}

// уникальный ключ прогноза: пара команд
function remotePredKey(home, away){
  return String(home||'').trim().toLowerCase() + '|' + String(away||'').trim().toLowerCase();
}

async function remoteLoadMyHistory(){
  if(!remoteSignedIn()) throw new Error('Требуется вход в аккаунт');
  const res = await remoteAuthFetch(
    REMOTE.url + '/rest/v1/user_history?select=id,home,away,gh,ga,round&order=ts.asc,id.asc',
    () => ({ headers: remoteHeaders(true) })
  );
  if(!res.ok) throw new Error('Не удалось загрузить историю аккаунта: ' + res.status);
  return res.json();
}

// Заменяет личную историю пользователя в облаке списком (перезапись всех строк пользователя).
// Основной путь — атомарная RPC replace_my_history (удаление и вставка в одной транзакции).
// Если SQL-миграция ещё не применена и RPC отвечает 404, откатываемся на прежние
// DELETE + INSERT, чтобы сайт продолжал работать.
async function remoteReplaceMyHistory(items){
  if(!remoteSignedIn()) throw new Error('Требуется вход в аккаунт');
  const withUser = (Array.isArray(items) ? items : []).map(m => ({
    home: m.home, away: m.away, gh: +m.gh, ga: +m.ga,
    round: Number.isFinite(+m.round) && +m.round >= 1 ? Math.round(+m.round) : 1
  }));
  const rpc = await remoteAuthFetch(REMOTE.url + '/rest/v1/rpc/replace_my_history', () => ({
    method: 'POST',
    headers: remoteHeaders(true),
    body: JSON.stringify({ items: withUser })
  }));
  if(rpc.ok) return true;
  if(rpc.status !== 404){
    const data = await rpc.json().catch(() => ({}));
    throw new Error((data.message || data.hint || 'Не удалось сохранить историю') + ' (' + rpc.status + ')');
  }
  // 1) удалить текущие строки пользователя (RLS оставляет видимыми только его строки).
  //    Supabase требует WHERE-условие для DELETE; id=gte.0 покрывает все строки.
  const del = await remoteAuthFetch(
    REMOTE.url + '/rest/v1/user_history?id=gte.0',
    () => ({ method: 'DELETE', headers: remoteHeaders(true) })
  );
  if(!del.ok && del.status !== 204){
    const data = await del.json().catch(() => ({}));
    throw new Error((data.message || data.hint || 'Не удалось очистить историю') + ' (' + del.status + ')');
  }
  // 2) вставить новые (если есть) — только после успешной очистки, чтобы не плодить дубли
  if(withUser.length){
    const ins = await remoteAuthFetch(REMOTE.url + '/rest/v1/user_history', () => ({
      method: 'POST',
      headers: Object.assign(remoteHeaders(true), { 'Prefer': 'return=minimal' }),
      body: JSON.stringify(withUser)
    }));
    if(!ins.ok){
      const data = await ins.json().catch(() => ({}));
      throw new Error((data.message || data.hint || 'Не удалось сохранить историю') + ' (' + ins.status + ')');
    }
  }
  return true;
}

async function remoteLoadMyPredictions(){
  if(!remoteSignedIn()) throw new Error('Требуется вход в аккаунт');
  const res = await remoteAuthFetch(
    REMOTE.url + '/rest/v1/user_predictions?select=id,home,away,probs,lh,la&order=ts.asc,id.asc',
    () => ({ headers: remoteHeaders(true) })
  );
  if(!res.ok) throw new Error('Не удалось загрузить прогнозы аккаунта: ' + res.status);
  return res.json();
}

// Заменяет прогнозы пользователя в облаке списком (перезапись всех прогнозов пользователя).
// Основной путь — атомарная RPC replace_my_predictions с откатом на DELETE + INSERT
// для проектов, где миграция ещё не применена.
async function remoteReplaceMyPredictions(items){
  if(!remoteSignedIn()) throw new Error('Требуется вход в аккаунт');
  const withUser = (Array.isArray(items) ? items : []).map(p => ({
    home: p.home, away: p.away,
    probs: [+p.probs[0], +p.probs[1], +p.probs[2]],
    lh: (p.lh == null ? null : (Number.isFinite(+p.lh) ? +p.lh : null)),
    la: (p.la == null ? null : (Number.isFinite(+p.la) ? +p.la : null))
  }));
  const rpc = await remoteAuthFetch(REMOTE.url + '/rest/v1/rpc/replace_my_predictions', () => ({
    method: 'POST',
    headers: remoteHeaders(true),
    body: JSON.stringify({ items: withUser })
  }));
  if(rpc.ok) return true;
  if(rpc.status !== 404){
    const data = await rpc.json().catch(() => ({}));
    throw new Error((data.message || data.hint || 'Не удалось сохранить прогнозы') + ' (' + rpc.status + ')');
  }
  const legacy = withUser.map(p => Object.assign({}, p, { probs: JSON.stringify(p.probs) }));
  const del = await remoteAuthFetch(
    REMOTE.url + '/rest/v1/user_predictions?id=gte.0',
    () => ({ method: 'DELETE', headers: remoteHeaders(true) })
  );
  if(!del.ok && del.status !== 204){
    const data = await del.json().catch(() => ({}));
    throw new Error((data.message || data.hint || 'Не удалось очистить прогнозы') + ' (' + del.status + ')');
  }
  if(legacy.length){
    const ins = await remoteAuthFetch(REMOTE.url + '/rest/v1/user_predictions', () => ({
      method: 'POST',
      headers: Object.assign(remoteHeaders(true), { 'Prefer': 'return=minimal' }),
      body: JSON.stringify(legacy)
    }));
    if(!ins.ok){
      const data = await ins.json().catch(() => ({}));
      throw new Error((data.message || data.hint || 'Не удалось сохранить прогнозы') + ' (' + ins.status + ')');
    }
  }
  return true;
}

remoteRestoreSession();
