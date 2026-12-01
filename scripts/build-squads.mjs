// Сборка squads.js из squads-championat.json.
// Формирует строку заявки в формате сайта: "Вр: Иванов, Петров\nЗащ: ...".
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(HERE, 'squads-championat.json'), 'utf8'));

const VERSION = '2026-12-01.2';
const ORDER = ['Вр', 'Защ', 'ПЗ', 'Нап'];
const TITLES = { 'Вр': 'Вр', 'Защ': 'Защ', 'ПЗ': 'ПЗ', 'Нап': 'Нап' };

const PATRONYMIC = /(вич|вна|чна|ична|кызы|улы|оглы|кызи)$/i;

function shortName(full) {
  const tokens = String(full).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  // отчество стоит в середине; фамилия на -ич (Бистрович) должна остаться
  const rest = tokens.filter((t, i) => !(i < tokens.length - 1 && PATRONYMIC.test(t)));
  const last = rest.length ? rest : tokens;
  if (last.length >= 3) return last.slice(-2).join(' ');
  return last[last.length - 1];
}

function quote(s) {
  return `'${String(s)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, '\\n')}'`;
}

const lines = [];
lines.push('/* Составы клубов: заявки сезона 2026/27 с Championat.');
lines.push('   Файл сгенерирован scripts/build-squads.mjs — правки вручную затрутся при следующей сборке. */');
lines.push(`const SQUADS_VERSION = '${VERSION}';`);
lines.push('const TEAM_LINEUPS = {');

let total = 0;
for (const club of data) {
  const groups = new Map(ORDER.map(p => [p, []]));
  for (const p of club.players) {
    if (!groups.has(p.pos)) groups.set(p.pos, []);
    groups.get(p.pos).push(shortName(p.name));
  }
  const parts = [];
  for (const pos of ORDER) {
    const names = groups.get(pos) || [];
    if (!names.length) continue;
    total += names.length;
    parts.push(`${TITLES[pos]}: ${names.join(', ')}`);
  }
  lines.push(`  ${quote(club.team)}: ${quote(parts.join('\n'))},`);
}
lines.push('};');

writeFileSync(join(HERE, '..', 'squads.js'), lines.join('\n') + '\n', 'utf8');
console.log(`squads.js: ${data.length} клубов, ${total} игроков`);
