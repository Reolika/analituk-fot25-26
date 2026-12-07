// Сбор сезонной статистики игроков со страниц Championat.
// На странице игрока таблица матчей: Тур, Дата, Матч, Счет, Гол, Пас, Сейвы, ПГ, ЖК, 2ЖК, КК, АГ, Мин, Оц.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const HERE = dirname(fileURLToPath(import.meta.url));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const DATA = HERE;
const squads = JSON.parse(readFileSync(join(DATA, 'squads-championat.json'), 'utf8'));

const tasks = [];
for (const club of squads) {
  for (const p of club.players) {
    if (!p.id) continue;
    tasks.push({ id: p.id, team: club.team, name: p.name, pos: p.pos, league: club.league });
  }
}

function parseMinutes(raw) {
  const s = String(raw || '').trim();
  if (!s || /запас|б\/о/i.test(s)) return 0;
  const nums = s.match(/\d+/g);
  if (!nums) return 0;
  if (nums.length >= 2) return Math.max(0, Number(nums[1]) - Number(nums[0]) + 1);
  return Number(nums[0]) || 0;
}

function parseMatches(html) {
  const rows = [];
  for (const tr of html.split('<tr').slice(1)) {
    if (!/table-responsive__row/.test(tr.slice(0, 400))) continue;
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m =>
      m[1].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
    );
    if (tds.length < 14) continue;
    rows.push({
      goals: Number(tds[5]) || 0,
      assists: Number(tds[6]) || 0,
      conceded: Number(tds[8]) || 0,
      yellow: Number(tds[9]) || 0,
      red: Number(tds[11]) || 0,
      minutes: parseMinutes(tds[13])
    });
  }
  return rows;
}

async function fetchOne(t) {
  const section = t.league === 'rpl' ? 'russiapl' : 'russia1d';
  const tid = t.league === 'rpl' ? 7096 : 7122;
  const url = `https://www.championat.com/football/_${section}/tournament/${tid}/players/${t.id}/`;
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9' } });
  if (!res.ok) return { ...t, error: 'http ' + res.status, apps: 0, minutes: 0, goals: 0, assists: 0 };
  const rows = parseMatches(await res.text());
  const played = rows.filter(r => r.minutes > 0);
  return {
    ...t,
    apps: played.length,
    minutes: rows.reduce((s, r) => s + r.minutes, 0),
    goals: rows.reduce((s, r) => s + r.goals, 0),
    assists: rows.reduce((s, r) => s + r.assists, 0),
    yellow: rows.reduce((s, r) => s + r.yellow, 0),
    red: rows.reduce((s, r) => s + r.red, 0)
  };
}

const out = [];
const CONCURRENCY = 6;
let idx = 0;
let done = 0;

async function worker() {
  while (idx < tasks.length) {
    const t = tasks[idx++];
    try {
      out.push(await fetchOne(t));
    } catch (e) {
      out.push({ ...t, error: String(e), apps: 0, minutes: 0, goals: 0, assists: 0 });
    }
    done++;
    if (done % 100 === 0) console.log(`собрано ${done} из ${tasks.length}`);
    await new Promise(r => setTimeout(r, 120));
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));

out.sort((a, b) => b.goals - a.goals || b.assists - a.assists);
writeFileSync(DATA + '/player-stats.json', JSON.stringify(out, null, 2), 'utf8');
const withStats = out.filter(p => p.apps > 0);
console.log(`итого ${out.length}, с матчами ${withStats.length}, голов всего ${out.reduce((s, p) => s + p.goals, 0)}`);
console.log('лидеры:', out.slice(0, 5).map(p => `${p.name} ${p.goals}`).join(', '));
