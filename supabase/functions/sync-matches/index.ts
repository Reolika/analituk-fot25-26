// Supabase Edge Function: sync-matches
// Источник — Championat (без ключей и лимитов).
//
// Режимы:
//   ?mode=full — календарь сезона обеих лиг (2 HTML-запроса), раз в сутки
//   ?mode=live — live-лента на сегодня (1 JSON-запрос), каждые 5 минут
//
// Пишет в public.fixtures (provider='championat'), финальные счёта — в public.matches.

import { TOURNAMENTS, SEASON, calendarUrl, liveUrl, parseCalendar, parseLive } from './championat.mjs';

type Mode = 'full' | 'live';

function supabaseEnv() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('Нет SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  return { url: url.replace(/\/+$/, ''), key };
}

async function rest(path: string, init: RequestInit = {}) {
  const { url, key } = supabaseEnv();
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...(init.headers || {})
  };
  const res = await fetch(url + '/rest/v1/' + path, { ...init, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase ${res.status}: ${text.slice(0, 300)}`);
  }
  return res;
}

async function getHtml(url: string) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      'Accept-Language': 'ru-RU,ru;q=0.9',
      'Accept': 'text/html,application/xhtml+xml'
    }
  });
  if (!res.ok) throw new Error(`Championat ${res.status}: ${url}`);
  return res.text();
}

async function getJson(url: string) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
      'Accept': 'application/json'
    }
  });
  if (!res.ok) throw new Error(`Championat ${res.status}: ${url}`);
  return res.json();
}

async function collect(mode: Mode) {
  const rows: any[] = [];
  const unmatched: string[] = [];
  let requests = 0;

  if (mode === 'live') {
    const data = await getJson(liveUrl());
    requests += 1;
    const parsed = parseLive(data);
    rows.push(...parsed.rows);
    unmatched.push(...parsed.unmatched);
  } else {
    for (const tournament of TOURNAMENTS) {
      const html = await getHtml(calendarUrl(tournament));
      requests += 1;
      const parsed = parseCalendar(html, tournament, { season: SEASON });
      rows.push(...parsed.rows);
      unmatched.push(...parsed.unmatched);
    }
  }

  const seen = new Map<string, any>();
  for (const row of rows) {
    if (!row.home || !row.away || !row.external_id) {
      unmatched.push(row.external_id || 'no-id');
      continue;
    }
    seen.set(row.external_id, row);
  }

  return { rows: [...seen.values()], requests, unmatched: unmatched.length };
}

// upsert фикстур: в режиме live поля лиги/тура не затираем
async function upsertFixtures(rows: any[], mode: Mode) {
  if (!rows.length) return;
  const payload = mode === 'live'
    ? rows.map(r => ({
        provider: r.provider,
        external_id: r.external_id,
        league_code: r.league_code,
        season: r.season ?? SEASON,
        kickoff_at: r.kickoff_at,
        status: r.status,
        home: r.home,
        away: r.away,
        gh: r.gh,
        ga: r.ga,
        updated_at: r.updated_at
      }))
    : rows;

  await rest('fixtures?on_conflict=provider,external_id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(payload)
  });
}

async function upsertFinished(rows: any[]) {
  const finished = rows.filter(r => r.status === 'finished' &&
    Number.isInteger(r.gh) && Number.isInteger(r.ga));
  // live-лента не знает тура: добираем одним запросом на все матчи, а не N+1.
  const needRound = finished.filter(r => !Number.isInteger(r.round) && r.external_id);
  const roundMap = await roundsByFixtures(needRound);
  const withRound = new Map<string, any>();
  for (const r of finished) {
    const round = Number.isInteger(r.round) ? r.round : roundMap.get(String(r.external_id));
    if (!round) continue;
    withRound.set(`${r.home}|${r.away}|${round}`, {
      home: r.home, away: r.away, round, gh: r.gh, ga: r.ga
    });
  }
  const payload = [...withRound.values()];
  if (!payload.length) return 0;
  await rest('matches?on_conflict=home,away,round', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(payload)
  });
  return payload.length;
}

// туры для фикстур без round — одним запросом
async function roundsByFixtures(rows: any[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = [...new Set(rows.map(r => String(r.external_id)))];
  if (!ids.length) return out;
  const list = ids.map(id => `"${id.replace(/"/g, '\\"')}"`).join(',');
  try {
    const res = await rest(`fixtures?select=external_id,round&external_id=in.(${list})`);
    const data = await res.json();
    if (Array.isArray(data)) {
      for (const row of data) {
        if (Number.isInteger(row.round)) out.set(String(row.external_id), row.round);
      }
    }
  } catch (_) {
    // без тура матч просто не попадёт в matches — данные фикстуры сохранятся
  }
  return out;
}

async function touchState(fields: Record<string, unknown>) {
  await rest('sync_state?id=eq.1', {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(fields)
  });
}

Deno.serve(async (req) => {
  // Функция работает под service_role и пишет в общие таблицы, поэтому
  // вызывать её может только планировщик с секретом. Задайте SYNC_SECRET
  // в Supabase → Edge Functions → Secrets и передавайте его в заголовке.
  const syncSecret = Deno.env.get('SYNC_SECRET');
  if (!syncSecret) {
    return Response.json({ ok: false, error: 'SYNC_SECRET is not configured' }, { status: 500 });
  }
  if (req.headers.get('x-sync-secret') !== syncSecret) {
    return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });
  }
  const url = new URL(req.url);
  const mode: Mode = url.searchParams.get('mode') === 'live' ? 'live' : 'full';
  const started = new Date().toISOString();

  try {
    const { rows, requests, unmatched } = await collect(mode);

    await upsertFixtures(rows, mode);
    const finishedAdded = await upsertFinished(rows);
    await touchState({ last_run: new Date().toISOString(), last_error: null });

    await rest('sync_log', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        started_at: started,
        finished_at: new Date().toISOString(),
        source: mode,
        ok: true,
        requests_used: requests,
        fixtures_seen: rows.length,
        fixtures_updated: rows.length,
        finished_added: finishedAdded,
        unmatched,
        message: null
      })
    });

    return Response.json({
      ok: true, mode, source: 'championat',
      fixtures: rows.length,
      finishedAdded,
      unmatched,
      requests
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    try {
      await touchState({ last_error: message });
      await rest('sync_log', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          started_at: started,
          finished_at: new Date().toISOString(),
          source: mode, ok: false, message
        })
      });
    } catch (_) {
      // журнал недоступен — ошибку всё равно возвращаем
    }
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
});
