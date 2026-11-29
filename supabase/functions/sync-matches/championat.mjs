// Разбор данных Championat: календарь сезона (HTML) и live-лента (JSON).
// Чистые функции без Deno API — модуль используется и в Edge-функции, и в локальных проверках.

export const SITE = 'https://www.championat.com';
export const PROVIDER = 'championat';
export const SEASON = 2026;

export const TOURNAMENTS = [
  { id: 7096, code: 'rpl', section: 'russiapl' },
  { id: 7122, code: 'fnl', section: 'russia1d' }
];

// ID команд Championat → название в нашей базе.
// championat — как клуб подписан на сайте-источнике, name — как у нас.
export const TEAMS = [
  { id: 279726, championat: 'Акрон', name: 'Акрон' },
  { id: 279728, championat: 'Ахмат', name: 'Ахмат' },
  { id: 279730, championat: 'Балтика', name: 'Балтика' },
  { id: 279732, championat: 'Динамо Мх', name: 'Динамо Махачкала' },
  { id: 279734, championat: 'Динамо М', name: 'Динамо' },
  { id: 279736, championat: 'Зенит', name: 'Зенит' },
  { id: 279738, championat: 'Краснодар', name: 'Краснодар' },
  { id: 279740, championat: 'Крылья Советов', name: 'Крылья Советов' },
  { id: 279742, championat: 'Локомотив М', name: 'Локомотив' },
  { id: 279744, championat: 'Оренбург', name: 'Оренбург' },
  { id: 279746, championat: 'Родина', name: 'Родина' },
  { id: 279748, championat: 'Ростов', name: 'Ростов' },
  { id: 279750, championat: 'Рубин', name: 'Рубин' },
  { id: 279752, championat: 'Спартак М', name: 'Спартак' },
  { id: 279754, championat: 'Факел', name: 'Факел' },
  { id: 279756, championat: 'ЦСКА', name: 'ЦСКА' },
  { id: 280386, championat: 'Арсенал Т', name: 'Арсенал Тула' },
  { id: 280388, championat: 'Спартак Кс', name: 'Спартак Кострома' },
  { id: 280390, championat: 'Торпедо М', name: 'Торпедо' },
  { id: 280392, championat: 'Шинник', name: 'Шинник' },
  { id: 280394, championat: 'КАМАЗ', name: 'КАМАЗ' },
  { id: 280396, championat: 'СКА-Хабаровск', name: 'СКА-Хабаровск' },
  { id: 280398, championat: 'Текстильщик', name: 'Текстильщик' },
  { id: 280400, championat: 'Урал', name: 'Урал' },
  { id: 280402, championat: 'Енисей', name: 'Енисей' },
  { id: 280404, championat: 'Волга Ул', name: 'Волга Ульяновск' },
  { id: 280406, championat: 'Челябинск', name: 'Челябинск' },
  { id: 280408, championat: 'Сочи', name: 'Сочи' },
  { id: 280410, championat: 'Ротор', name: 'Ротор' },
  { id: 280412, championat: 'Уфа', name: 'Уфа' },
  { id: 280414, championat: 'Нефтехимик', name: 'Нефтехимик' },
  { id: 280416, championat: 'Нижний Новгород', name: 'Нижний Новгород' },
  { id: 280418, championat: 'Велес', name: 'Велес' },
  { id: 280420, championat: 'Ленинградец', name: 'Ленинградец' }
];

const BY_ID = new Map(TEAMS.map(t => [t.id, t.name]));
const BY_NAME = new Map(TEAMS.map(t => [t.championat.toLowerCase(), t.name]));

export function teamById(id) {
  return BY_ID.get(Number(id)) || null;
}

export function teamByName(name) {
  return BY_NAME.get(String(name || '').trim().toLowerCase()) || null;
}

export function calendarUrl(tournament) {
  return `${SITE}/football/_${tournament.section}/tournament/${tournament.id}/calendar/`;
}

export function liveUrl() {
  return `${SITE}/embeds/live/football`;
}

// «11.07.2026 15:00» (московское время) → ISO со смещением +03:00
function kickoffIso(date, time) {
  const d = String(date || '').match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!d) return null;
  const t = String(time || '').match(/^(\d{2}):(\d{2})$/);
  const clock = t ? `${t[1]}:${t[2]}` : '00:00';
  return `${d[3]}-${d[2]}-${d[1]}T${clock}:00+03:00`;
}

function scorePair(raw) {
  const m = String(raw || '').match(/(\d+)\s*:\s*(\d+)/);
  return m ? { gh: Number(m[1]), ga: Number(m[2]) } : { gh: null, ga: null };
}

// Календарь сезона: страница отдаёт все матчи сразу, без JS и без ключей.
export function parseCalendar(html, tournament, options = {}) {
  const season = Number(options.season) || SEASON;
  const rows = [];
  const unmatched = [];
  const chunks = String(html || '').split('stat-results__row');

  for (let i = 1; i < chunks.length; i++) {
    let chunk = chunks[i];
    const end = chunk.indexOf('</tr>');
    if (end > 0) chunk = chunk.slice(0, end);

    const teams = chunk.match(/data-team="(\d+)\/(\d+)"/);
    if (!teams) continue;

    const played = /data-played="1"/.test(chunk);
    const tour = chunk.match(/data-tour="(\d+)"/);
    const matchId = chunk.match(/\/match\/(\d+)\//);
    const date = chunk.match(/stat-results__date-time[^>]*>\s*(\d{2}\.\d{2}\.\d{4})\s*&nbsp;\s*(\d{2}:\d{2})/);
    const score = chunk.match(/stat-results__count-main">([\s\S]*?)</);

    const home = teamById(teams[1]);
    const away = teamById(teams[2]);
    if (!home || !away) {
      unmatched.push(`${teams[1]}/${teams[2]}`);
      continue;
    }
    if (!matchId || !date) continue;

    const goals = played && score ? scorePair(score[1]) : { gh: null, ga: null };

    rows.push({
      provider: PROVIDER,
      external_id: matchId[1],
      league_code: tournament.code,
      season,
      round: tour ? Number(tour[1]) : null,
      kickoff_at: kickoffIso(date[1], date[2]),
      status: played ? 'finished' : 'scheduled',
      minute: null,
      home,
      away,
      gh: goals.gh,
      ga: goals.ga,
      updated_at: new Date().toISOString()
    });
  }

  return { rows, unmatched };
}

function statusFromLabel(label, live) {
  const key = String(label || '').toLowerCase();
  if (key === 'fin' || key === 'finished') return 'finished';
  if (live === 1 || key === '1t' || key === '2t' || key === 'ht' || key === 'live' || key === 'pen') return 'live';
  if (key === 'pst' || key === 'post' || key === 'postponed') return 'postponed';
  if (key === 'canc' || key === 'canceled' || key === 'cancelled') return 'cancelled';
  return 'scheduled';
}

function isoFromEpoch(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

// Live-лента: только сегодняшние матчи, зато со статусом и минутой.
export function parseLive(json) {
  const rows = [];
  const unmatched = [];
  const table = json && json.live_table ? json.live_table['football:football'] : null;
  const groups = table && table.match_data ? table.match_data : null;
  if (!groups) return { rows, unmatched };

  for (const key of Object.keys(groups)) {
    const group = groups[key];
    const tournament = TOURNAMENTS.find(t => t.id === Number(group && group.id));
    if (!tournament) continue;

    const matches = Array.isArray(group.m_data) ? group.m_data : [];
    for (const item of matches) {
      const pair = Array.isArray(item && item.teams) ? item.teams : [];
      if (pair.length < 2) continue;

      const home = teamByName(pair[0] && pair[0].name);
      const away = teamByName(pair[1] && pair[1].name);
      if (!home || !away) {
        unmatched.push(`${pair[0] && pair[0].name}/${pair[1] && pair[1].name}`);
        continue;
      }

      const label = item.status && item.status.label;
      const status = statusFromLabel(label, Number(item.live));
      const goals = status === 'finished' ? scorePair(item.result) : { gh: null, ga: null };

      rows.push({
        provider: PROVIDER,
        external_id: String(item.id),
        league_code: tournament.code,
        season: SEASON,
        round: null,
        kickoff_at: isoFromEpoch(item.pub_date),
        status,
        minute: null,
        home,
        away,
        gh: goals.gh,
        ga: goals.ga,
        updated_at: new Date().toISOString()
      });
    }
  }

  return { rows, unmatched };
}
