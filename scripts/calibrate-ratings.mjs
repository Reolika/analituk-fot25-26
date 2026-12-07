import { readFileSync, writeFileSync } from 'node:fs';
const vm = await import('node:vm');

const statsRaw = JSON.parse(readFileSync('scripts/player-stats.json','utf8'));

const POS_BASE = { 'Вр': 79, 'Защ': 77, 'ПЗ': 76, 'Нап': 81, 'Атака': 80 };
const POS_BASE_FNL = { 'Вр': 70, 'Защ': 67, 'ПЗ': 66, 'Нап': 71 };
const norm = s => String(s||'').toLowerCase().replace(/[-\s]/g,'').replace(/ё/g,'е');
const surname = full => { const p=String(full||'').trim().split(' '); return norm(p[p.length-1]); };

// загружаем data.js + model.js через vm, получаем DEFAULT_TEAMS и parseLineup
const sb = { console:{log:()=>{}}, Math, JSON, __T:{} };
const code = readFileSync('data.js','utf8') + '\n' + readFileSync('model.js','utf8') +
  '\n;globalThis.__T.teams=DEFAULT_TEAMS; globalThis.__T.parse=parseLineup;';
vm.createContext(sb); vm.runInContext(code, sb, {filename:'all'});
const teams = sb.__T.teams;
const parseLineup = sb.__T.parse;

const byTeam = {};
statsRaw.forEach(p=>{ if(!byTeam[p.team]) byTeam[p.team]=[]; byTeam[p.team].push(p); });
function leagueOf(team){ const t=statsRaw.find(p=>p.team===team); return t&&t.league==='fnl'?'fnl':'rpl'; }
function baseRating(team,pos){
  const isFnl=leagueOf(team)==='fnl'; const map=isFnl?POS_BASE_FNL:POS_BASE;
  const key={'Вр':'Вр','Защ':'Защ','ПЗ':'ПЗ','ОП':'ПЗ','АП':'ПЗ','ДП':'ПЗ','Нап':'Нап','Атака':'Нап'}[pos]||'ПЗ';
  return map[key]!==undefined?map[key]:(isFnl?66:76);
}
function eff(p){ return (p&&p.minutes>0)?(p.goals+p.assists)*90/p.minutes:0; }
function ratedBySurname(team){
  const res={};
  const tokens = {}; // токен полного имени (норм) -> кандидат
  (byTeam[team]||[]).forEach(p=>{
    const fullNorm = norm(p.name);
    const e=eff(p), playedW=Math.min(1,(p.minutes||0)/(20*90));
    const r=Math.max(55,Math.min(90,Math.round(baseRating(team,p.pos)+Math.round(e*4.5*playedW)+(e===0?-2:0))));
    const cand={rating:r,pos:p.pos,minutes:p.minutes||0,fullNorm};
    // по фамилии
    const sn=surname(p.name);
    if(!res[sn]||r>res[sn].rating) res[sn]=cand;
    // по каждому слову полного имени (чтобы «Нино» нашлось в «Нино Марсилио...»)
    String(p.name).split(' ').forEach(w=>{
      const t=norm(w);
      if(t.length>=3 && (!tokens[t]||r>tokens[t].rating)){ tokens[t]=cand; }
    });
  });
  return { res, tokens };
}

const out={};
function posKey(pos){ return {'Вр':'Вр','Защ':'Защ','ПЗ':'ПЗ','ОП':'ПЗ','АП':'ПЗ','ДП':'ПЗ','Нап':'Нап','Атака':'Нап'}[pos]||'ПЗ'; }
function baseOfTeam(team,pos){ const isFnl=leagueOf(team)==='fnl'; const map=isFnl?POS_BASE_FNL:POS_BASE; return map[posKey(pos)]!==undefined?map[posKey(pos)]:(isFnl?66:76); }

teams.forEach(t=>{
  const {res, tokens}=ratedBySurname(t.name);
  const teamRatings={};
  // собираем кандидатов по каждому игроку состава
  const assigned = []; // {short, base}
  parseLineup(t.lineup).forEach(row=>{
    row.names.forEach(short=>{
      const sn=norm(short), last=surname(short);
      const hit=res[sn]||res[last]||tokens[sn]||tokens[last];
      const base = baseOfTeam(t.name, row.label);
      if(hit){ teamRatings[short]=hit.rating; assigned.push({short, base, rating:hit.rating}); }
    });
  });
  // нормализация: чтобы средний (rating/base) по покрытым игрокам = 1
  if(assigned.length){
    let sumRat=0, sumBase=0;
    assigned.forEach(a=>{ sumRat+=a.rating; sumBase+=a.base; });
    const k = sumBase/sumRat; // масштаб: приведёт к среднему = base
    assigned.forEach(a=>{ teamRatings[a.short] = Math.max(55, Math.min(92, Math.round(a.rating*k))); });
  }
  out[t.name]=teamRatings;
});
writeFileSync('scripts/calibrated-ratings.json', JSON.stringify(out,null,1));
const parseCount = teams.reduce((s,t)=>s+parseLineup(t.lineup).reduce((a,r)=>a+r.names.length,0),0);
const total=Object.values(out).reduce((s,t)=>s+Object.keys(t).length,0);
console.log('Команд:',Object.keys(out).length,'Игроков охвачено:',total,'из',parseCount, '=', (100*total/parseCount).toFixed(0)+'%');
console.log('Зенит:',JSON.stringify(out['Зенит']));
console.log('Краснодар:',JSON.stringify(out['Краснодар']));
console.log('Ленинградец:',JSON.stringify(out['Ленинградец']));