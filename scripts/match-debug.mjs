import { readFileSync } from 'node:fs';
const vm = await import('node:vm');
const statsRaw = JSON.parse(readFileSync('scripts/player-stats.json','utf8'));
const norm = s => String(s||'').toLowerCase().replace(/[-\s]/g,'').replace(/ё/g,'е');
const surname = full => { const p=String(full||'').trim().split(' '); return norm(p[p.length-1]); };
const sb={console:{log:()=>{}},Math,JSON,__T:{}};
const code=readFileSync('data.js','utf8')+'\n'+readFileSync('model.js','utf8')+'\n;globalThis.__T.teams=DEFAULT_TEAMS;globalThis.__T.parse=parseLineup;';
vm.createContext(sb);vm.runInContext(code,sb);
const teams=sb.__T.teams; const parse=sb.__T.parse;
const byTeam={}; statsRaw.forEach(p=>{ if(!byTeam[p.team]) byTeam[p.team]=[]; byTeam[p.team].push(p); });
const surnTeam={}; Object.entries(byTeam).forEach(([t,pl])=>surnTeam[t]=new Set(pl.map(p=>surname(p.name))));
let missing=[];
teams.forEach(t=>{
  const surn=surnTeam[t.name]||new Set();
  parse(t.lineup).forEach(r=>r.names.forEach(nm=>{
    const last=surname(nm), sn=norm(nm);
    if(!surn.has(last)&&!surn.has(sn)) missing.push(t.name+' / '+nm+' / фамилия "'+last+'" / норм "'+sn+'"');
  }));
});
console.log('Не охвачено:',missing.length);
console.log(missing.join('\n'));