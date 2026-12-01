// Загрузка заявок 34 клубов с Championat.
// Страница /players/ отдаёт таблицу: номер, имя, амплуа, дата рождения, рост, вес.
// Результат — squads-championat.json рядом со скриптом.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TEAMS, TOURNAMENTS } from '../supabase/functions/sync-matches/championat.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

const RPL = TOURNAMENTS.find(t => t.code === 'rpl');
const FNL = TOURNAMENTS.find(t => t.code === 'fnl');

const POS = {
  'вратарь': 'Вр',
  'защитник': 'Защ',
  'полузащитник': 'ПЗ',
  'нападающий': 'Нап'
};

function sectionOf(id) {
  return id < 280000 ? RPL : FNL;
}

function squadUrl(tournament, teamId) {
  return `https://www.championat.com/football/_${tournament.section}/tournament/${tournament.id}/teams/${teamId}/players/`;
}

function parseSquad(html) {
  const players = [];
  const chunks = String(html || '').split('data-amplua="');
  for (let i = 1; i < chunks.length; i++) {
    let chunk = chunks[i];
    const end = chunk.indexOf('</tr>');
    if (end > 0) chunk = chunk.slice(0, end);

    const pos = chunk.slice(0, chunk.indexOf('"')).trim().toLowerCase();
    const name = (chunk.match(/table-item__name">([^<]+)</) || [])[1];
    if (!name) continue;

    const pid = (chunk.match(/\/players\/(\d+)\//) || [])[1];

    const num = (chunk.match(/data-label="Номер">\s*(\d+)/) || [])[1];
    const born = (chunk.match(/data-label="ДР">\s*(\d{2}\.\d{2}\.\d{4})/) || [])[1];
    const height = (chunk.match(/data-label="Рост">\s*(\d+)/) || [])[1];
    const weight = (chunk.match(/data-label="Вес">\s*(\d+)/) || [])[1];
    const country = (chunk.match(/data-country="([^"]+)"/) || [])[1];

    players.push({
      id: pid ? Number(pid) : null,
      num: num ? Number(num) : null,
      name: name.trim().replace(/\s+/g, ' '),
      pos: POS[pos] || 'ПЗ',
      posRaw: pos,
      born: born || null,
      height: height ? Number(height) : null,
      weight: weight ? Number(weight) : null,
      country: country || null
    });
  }
  return players;
}

const out = [];
for (const team of TEAMS) {
  const tournament = sectionOf(team.id);
  const url = squadUrl(tournament, team.id);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9' } });
    const html = await res.text();
    const players = parseSquad(html);
    out.push({
      team: team.name,
      championat: team.championat,
      id: team.id,
      league: tournament.code,
      url,
      status: res.status,
      players
    });
    console.log(`${team.name}: HTTP ${res.status}, игроков ${players.length}`);
  } catch (e) {
    out.push({ team: team.name, championat: team.championat, id: team.id, league: tournament.code, url, error: String(e), players: [] });
    console.log(`${team.name}: ошибка ${e}`);
  }
  await new Promise(r => setTimeout(r, 300));
}

writeFileSync(join(HERE, 'squads-championat.json'), JSON.stringify(out, null, 2), 'utf8');
const total = out.reduce((s, t) => s + t.players.length, 0);
console.log(`итого: ${out.length} клубов, ${total} игроков`);
