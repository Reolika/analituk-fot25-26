// Загрузка player-stats.json в таблицу player_stats через временную RPC-функцию.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const HERE = dirname(fileURLToPath(import.meta.url));

const URL_BASE = 'https://aehvmcpszveuathludyl.supabase.co';
const KEY = 'sb_publishable_S80yFrrAjgZeql8VxgTWMg_GLTCBNoD';
const rows = JSON.parse(readFileSync(join(HERE, 'player-stats.json'), 'utf8'))
  .filter(p => p && p.id)
  .map(p => ({
    player_id: p.id,
    team: p.team,
    name: p.name,
    pos: p.pos || null,
    apps: p.apps || 0,
    minutes: p.minutes || 0,
    goals: p.goals || 0,
    assists: p.assists || 0,
    yellow: p.yellow || 0,
    red: p.red || 0
  }));

const seen = new Map(); for (const r of rows) { const prev = seen.get(r.player_id); if (!prev || (r.apps || 0) > (prev.apps || 0)) seen.set(r.player_id, r); } const unique = [...seen.values()]; console.log('строк к отправке:', unique.length);

const res = await fetch(URL_BASE + '/rest/v1/rpc/load_player_stats', {
  method: 'POST',
  headers: {
    apikey: KEY,
    Authorization: 'Bearer ' + KEY,
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ p: rows.length === unique.length ? rows : unique })
});

const text = await res.text();
console.log('HTTP', res.status, text.slice(0, 200));
if(!res.ok){
  console.error('RPC load_player_stats завершилась ошибкой — данные не загружены.');
  process.exit(1);
}
