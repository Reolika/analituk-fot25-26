// Пересборка заявок: дубли (игрок в двух клубах) разрешаются по матчам игрока.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const HERE = dirname(fileURLToPath(import.meta.url));

const U = 'https://aehvmcpszveuathludyl.supabase.co/rest/v1/';
const K = 'sb_publishable_S80yFrrAjgZeql8VxgTWMg_GLTCBNoD';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const DATA = join(HERE, 'squads-championat.json');

const squads = JSON.parse(readFileSync(DATA, 'utf8'));
const CH = { // наше имя -> как клуб подписан на Championat
  'Акрон': 'Акрон', 'Ахмат': 'Ахмат', 'Балтика': 'Балтика', 'Динамо Махачкала': 'Динамо Мх',
  'Динамо': 'Динамо М', 'Зенит': 'Зенит', 'Краснодар': 'Краснодар', 'Крылья Советов': 'Крылья Советов',
  'Локомотив': 'Локомотив М', 'Оренбург': 'Оренбург', 'Родина': 'Родина', 'Ростов': 'Ростов',
  'Рубин': 'Рубин', 'Спартак': 'Спартак М', 'Факел': 'Факел', 'ЦСКА': 'ЦСКА',
  'Арсенал Тула': 'Арсенал Т', 'Спартак Кострома': 'Спартак Кс', 'Торпедо': 'Торпедо М',
  'Шинник': 'Шинник', 'КАМАЗ': 'КАМАЗ', 'СКА-Хабаровск': 'СКА-Хабаровск', 'Текстильщик': 'Текстильщик',
  'Урал': 'Урал', 'Енисей': 'Енисей', 'Волга Ульяновск': 'Волга Ул', 'Челябинск': 'Челябинск',
  'Сочи': 'Сочи', 'Ротор': 'Ротор', 'Уфа': 'Уфа', 'Нефтехимик': 'Нефтехимик',
  'Нижний Новгород': 'Нижний Новгород', 'Велес': 'Велес', 'Ленинградец': 'Ленинградец'
};

const PATRONYMIC = /(вич|вна|чна)$/i;
function shortName(full) {
  const t = String(full).replace(/\s+/g, ' ').trim().split(' ');
  const rest = t.filter((x, i) => !(i < t.length - 1 && PATRONYMIC.test(x)));
  const l = rest.length ? rest : t;
  return l.length >= 3 ? l.slice(-2).join(' ') : l[l.length - 1];
}
const isoDate = (d) => d ? d.split('.').reverse().join('-') : null;

// индексация по игроку
const byId = new Map();
for (const club of squads) {
  for (const p of club.players) {
    if (!p.id) continue;
    if (!byId.has(p.id)) byId.set(p.id, { player: p, teams: new Set(), league: club.league });
    byId.get(p.id).teams.add(club.team);
  }
}

const html = async (u) => {
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9' } });
  return r.ok ? r.text() : '';
};

async function inferClub(id, teams) {
  const pages = [];
  pages.push(await html(`https://www.championat.com/football/_russiapl/tournament/7096/players/${id}/`));
  pages.push(await html(`https://www.championat.com/football/_russia1d/tournament/7122/players/${id}/`));
  const text = pages.join(' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
  let best = null, bestScore = 0;
  for (const t of teams) {
    const name = CH[t];
    if (!name) continue;
    const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    const score = (text.match(re) || []).length;
    if (score > bestScore) { bestScore = score; best = t; }
  }
  return { club: best, score: bestScore };
}

const final = [];
let resolved = 0;
for (const [id, info] of byId) {
  let team = [...info.teams][0];
  if (info.teams.size > 1) {
    const r = await inferClub(id, info.teams);
    if (r.club) { team = r.club; resolved++; }
    console.log(`дубль ${id} ${info.player.name}: ${[...info.teams].join(' / ')} -> ${team} (совпадений ${r.score})`);
  }
  final.push({
    team,
    name: info.player.name,
    short_name: shortName(info.player.name),
    pos: info.player.pos,
    num: info.player.num,
    born: isoDate(info.player.born),
    source_id: id
  });
}

const uniq = new Map();
for (const r of final) uniq.set(r.team + '|' + r.name, r);
const rows = [...uniq.values()];
console.log(`итого ${final.length}, уникальных ${rows.length}, дублей разрешено ${resolved}`);

const res = await fetch(U + 'rpc/replace_players', {
  method: 'POST',
  headers: { apikey: K, Authorization: 'Bearer ' + K, 'Content-Type': 'application/json' },
  body: JSON.stringify({ p: rows })
});
const resText = await res.text();
console.log('запись:', res.status, resText.slice(0, 120));
if(!res.ok){
  console.error('RPC replace_players завершилась ошибкой — заявки не обновлены.');
  process.exit(1);
}
