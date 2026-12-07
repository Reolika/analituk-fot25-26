/* ================== МОДЕЛЬ ==================
   Чистые функции прогноза: не читают и не пишут DOM, работают с DB.
   Отдельный слой даёт возможность автотестировать модель без браузера. */
function lambdas(hi, ai, settings){
  const H = DB.teams[hi], A = DB.teams[ai];
  // параметры калибровки берём по дивизиону домашней команды (РПЛ/ФНЛ),
  // если явные настройки не переданы
  const div = divOf(H);
  const s = settings || (DB.league && DB.league[div]) || DB.settings;
  // у каждой лиги своя результативность: нормируем на среднюю атаку дивизиона соперника,
  // иначе матч РПЛ против ФНЛ получает смешанную (неправдоподобную) базу
  const avgAtk = d => {
    const pool = DB.teams.filter(t => divOf(t) === d);
    const sum = pool.reduce((acc, t) => acc + t.xgf, 0);
    return (pool.length && sum > 0) ? sum / pool.length : 1;
  };
  const LH = avgAtk(divOf(H));
  const LA = avgAtk(divOf(A));
   const fh = adaptFactor(H), fa = adaptFactor(A);

  // динамическая сила (Этап 3): если включена и есть матчи — подставляем атаку/оборону
  // с учётом дом/гость и класса соперника; иначе — статичные xG из базы
  let Hatk = H.xgf, Hdef = H.xga, Aatk = A.xgf, Adef = A.xga;
  if(typeof USE_DYNAMIC !== 'undefined' && USE_DYNAMIC){
    const dH = dynXg(hi, true), dA = dynXg(ai, false);
    if(dH){ Hatk = dH.atk; Hdef = dH.def; }
    if(dA){ Aatk = dA.atk; Adef = dA.def; }
  }

  const lh = Math.max(0.05, Hatk * fh.atk * Adef * fa.def / LA * s.homeBoost * H.mod);
  const la = Math.max(0.05, Aatk * fa.atk * Hdef * fh.def / LH * s.awayPenalty * A.mod);
  return {lh: applySquad(lh, hi), la: applySquad(la, ai)};
}

/* ================== СИЛА СОСТАВА (Этап 4) ==================
   Сравниваем фактический состав команды (из lineup) с «усреднённой» командой той же
   формы. Фактический = сумма рейтингов игроков (PLAYER_RATINGS или POS_BASE по позиции).
   Базовый = сумма POS_BASE по тем же позициям. Коррекция ~1: если у команды звёзды —
   чуть выше 1, если слабые/неизвестные — ниже 1. Флаг USE_SQUAD включает/выключает. */
let USE_SQUAD = false;

function playerRating(teamName, playerName, posTag, div){
  // явный рейтинг игрока, если есть
  const byTeam = (PLAYER_RATINGS && PLAYER_RATINGS[teamName]) || {};
  if(playerName && byTeam[playerName] !== undefined) return byTeam[playerName];
  // иначе базовая шкала по позиции; для ФНЛ — заниженная POS_BASE_FNL
  const teamDiv = div || divOf(DB.teams.find(t=>t.name===teamName)||{});
  const baseMap = (POS_BASE_FNL && teamDiv === 'fnl') ? POS_BASE_FNL : POS_BASE;
  return baseMap[posTag] !== undefined ? baseMap[posTag] : 70;
}

// сколько игроков каждой линии нужно по схеме (4-2-3-1 → 4 защитника, 5 полузащитников, 1 форвард)
function formationCounts(formation){
  const m = String(formation || '').match(/(\d)\s*-\s*(\d)\s*-\s*(\d)(?:\s*-\s*(\d))?/);
  if(!m) return { def: 4, mid: 4, fwd: 2 };
  const def = +m[1];
  if(m[4] !== undefined) return { def, mid: (+m[2]) + (+m[3]), fwd: +m[4] };
  return { def, mid: +m[2], fwd: +m[3] };
}

// стартовые 11 из заявки: 1 вратарь + линии по схеме, добор из остальных
function startersFromLineup(team){
  const rows = parseLineup(team.lineup);
  const pools = { gk: [], def: [], mid: [], fwd: [] };
  rows.forEach(r => {
    const tag = (r.label || '').toUpperCase().replace(/[^А-ЯЁ]/g, '');
    let key = 'mid';
    if(/ВР/.test(tag)) key = 'gk';
    else if(/ЗАЩ|ЦЗ|ДЕФ/.test(tag)) key = 'def';
    else if(/НАП|АТАК|ФОРВ/.test(tag)) key = 'fwd';
    r.names.forEach(name => pools[key].push({ name, pos: r.label }));
  });
  const need = formationCounts(team.formation);
  const picked = [];
  const take = (pool, n) => { pool.splice(0, n).forEach(x => picked.push(x)); };
  take(pools.gk, 1);
  take(pools.def, need.def);
  take(pools.mid, need.mid);
  take(pools.fwd, need.fwd);
  if(picked.length < 11){
    ['def', 'mid', 'fwd', 'gk'].forEach(k => {
      if(picked.length >= 11) return;
      take(pools[k], 11 - picked.length);
    });
  }
  return picked.slice(0, 11);
}

// коррекция состава {corr}: сила стартовых 11 / базовая сила того же набора позиций.
// Кэшируется по заявке и схеме: пересчёт на каждый матч матрицы не нужен.
const __squadCache = new Map();
function squadCorrection(teamIdx){
  const t = DB.teams[teamIdx];
  if(!t) return 1;
  const isFnl = divOf(t) === 'fnl';
  const key = teamIdx + '|' + (t.lineup || '') + '|' + (t.formation || '');
  const cached = __squadCache.get(key);
  if(cached !== undefined) return cached;
  const baseMap = isFnl ? POS_BASE_FNL : POS_BASE;
  const starters = startersFromLineup(t);
  let actual = 0, base = 0;
  starters.forEach(s => {
    const tag = (s.pos || '').toUpperCase().trim();
    actual += playerRating(t.name, s.name, tag, isFnl ? 'fnl' : 'rpl');
    base += baseMap[tag] !== undefined ? baseMap[tag] : 70;
  });
  const corr = base ? actual / base : 1;
  if(__squadCache.size > 500) __squadCache.clear();
  __squadCache.set(key, corr);
  return corr;
}

// применить к λ: сплющиваем коррекцию к единице, чтобы не доминировала над xG
function applySquad(lambda, teamIdx){
  if(!USE_SQUAD) return lambda;
  const c = squadCorrection(teamIdx);
  // damping: sqrt, чтобы коррекция ~0.9-1.1 не выстреливала в λ
  const damped = Math.sqrt(c);
  return lambda * damped;
}

const MAXG = 10;
function poissonArr(l, maxG){
  const top = Number.isFinite(maxG) ? maxG : MAXG;
  const a = []; let p = Math.exp(-l);
  for(let k=0;k<=top;k++){ a.push(p); p *= l/(k+1); }
  return a;
}
function matchProbs(lh, la, settings){
  // «хвост» распределения: для больших λ 10 голов мало, матрица обрезалась бы.
  // Берём максимум из базы и правила «λ + 6σ», чтобы сумма вероятностей была близка к 1.
  const lam = Math.max(0, Math.max(lh, la));
  const top = Math.max(MAXG, Math.ceil(lam + 6 * Math.sqrt(Math.max(lam, 0.01))));
  const ph = poissonArr(lh, top), pa = poissonArr(la, top);
  // ρ Диксона–Коулза ограничиваем: за пределами ±0.3 модель даёт нефизичные вероятности
  const rawRho = (settings || DB.settings || {}).dixonColes;
  const rhoNum = rawRho == null ? -0.08 : +rawRho;
  const rho = Number.isFinite(rhoNum) ? Math.max(-0.3, Math.min(0.3, rhoNum)) : -0.08;
  // корректирующий коэффициент Диксона–Коулза для низких счетов
  const dc = (i, j) => {
    if(i===0 && j===0) return 1 - lh*la*rho;
    if(i===0 && j===1) return 1 + lh*rho;
    if(i===1 && j===0) return 1 + la*rho;
    if(i===1 && j===1) return 1 - rho;
    return 1;
  };
  let pw=0, pd=0, pl=0, over=0, btts=0, best={p:0,h:0,a:0};
  const m = [];
  for(let i=0;i<=top;i++){
    m[i] = [];
    for(let j=0;j<=top;j++){
      const p = Math.max(0, ph[i]*pa[j]*dc(i,j)); m[i][j] = p;
      if(i>j) pw+=p; else if(i===j) pd+=p; else pl+=p;
      if(i+j>2.5) over+=p;
      if(i>0 && j>0) btts+=p;
      if(p>best.p) best={p,h:i,a:j};
    }
  }
  const s = pw+pd+pl;
  return {pw:pw/s, pd:pd/s, pl:pl/s, over25:over/s, btts:btts/s, best:{...best, p:best.p/s}, m, lh, la};
}

/* Разбор λ на множители: для экрана «почему так».
   Возвращает те же числа, что lambdas(), плюс вклад каждого коэффициента. */
function lambdaBreakdown(hi, ai, settings){
  const H = DB.teams[hi], A = DB.teams[ai];
  const div = divOf(H);
  const s = settings || (DB.league && DB.league[div]) || DB.settings ||
    { homeBoost: 1.10, awayPenalty: 0.95, dixonColes: -0.08 };
  const avgAtk = d => {
    const pool = DB.teams.filter(t => divOf(t) === d);
    const sum = pool.reduce((acc, t) => acc + t.xgf, 0);
    return (pool.length && sum > 0) ? sum / pool.length : 1;   // защита от пустой базы
  };
  const LH = avgAtk(divOf(H));
  const LA = avgAtk(divOf(A));
  const L = LH;                                              // для подписи: база домашней лиги
  const fh = adaptFactor(H), fa = adaptFactor(A);

  let Hatk = H.xgf, Hdef = H.xga, Aatk = A.xgf, Adef = A.xga;
  let dynamic = false;
  if(typeof USE_DYNAMIC !== 'undefined' && USE_DYNAMIC){
    const dH = dynXg(hi, true), dA = dynXg(ai, false);
    if(dH){ Hatk = dH.atk; Hdef = dH.def; }
    if(dA){ Aatk = dA.atk; Adef = dA.def; }
    dynamic = true;
  }

  const baseH = Hatk * Adef / LA;     // атака хозяев против обороны гостей, база лиги гостей
  const baseA = Aatk * Hdef / LH;     // атака гостей против обороны хозяев, база лиги хозяев
  const rawH = baseH * fh.atk * fa.def * s.homeBoost * (H.mod || 1);
  const rawA = baseA * fa.atk * fh.def * s.awayPenalty * (A.mod || 1);
  const squadH = rawH > 0 ? applySquad(rawH, hi) / rawH : 1;
  const squadA = rawA > 0 ? applySquad(rawA, ai) / rawA : 1;

  return {
    lh: rawH * squadH,
    la: rawA * squadA,
    div, L, dynamic,
    homeBoost: s.homeBoost,
    awayPenalty: s.awayPenalty,
    rho: s.dixonColes ?? -0.08,
    H: { name: H.name, atk: Hatk, def: Hdef, adaptAtk: fh.atk, adaptDef: fh.def, mod: H.mod || 1, squad: squadH, base: baseH },
    A: { name: A.name, atk: Aatk, def: Adef, adaptAtk: fa.atk, adaptDef: fa.def, mod: A.mod || 1, squad: squadA, base: baseA }
  };
}

/* Полный разбор матча для экрана «почему так»: λ с множителями,
   вероятности исходов, «честные» коэффициенты и топ-3 счёта. */
function matchBreakdown(hi, ai, settings){
  const b = lambdaBreakdown(hi, ai, settings);
  const probs = matchProbs(b.lh, b.la, settings);

  // 1/p с защитой от нуля: при p = 0 коэффициент не существует
  const fairOdds = p => (p > 0 ? Math.round((100 / p)) / 100 : null);

  const cells = [];
  probs.m.forEach((row, h) => row.forEach((p, a) => { if(p > 0) cells.push({ h, a, p }); }));
  cells.sort((x, y) => y.p - x.p);
  const top = cells.slice(0, 3);

  return Object.assign({}, b, {
    probs,
    odds: { pw: fairOdds(probs.pw), pd: fairOdds(probs.pd), pl: fairOdds(probs.pl) },
    top
  });
}

/* Факты для авто-разбора: только реальные поля команд и результаты расчёта. */
function matchInsight(hi, ai, breakdown){
  const bd = breakdown || matchBreakdown(hi, ai);
  const H = DB.teams[hi], A = DB.teams[ai];
  const p = bd.probs;
  const margin = p.pw - p.pl;
  const favorite = Math.abs(margin) < 0.12 ? 'even' : (margin > 0 ? 'home' : 'away');
  const total = bd.lh + bd.la;
  const tempo = total >= 3.2 ? 'high' : (total <= 2.4 ? 'low' : 'mid');
  const favName = favorite === 'home' ? H.name : (favorite === 'away' ? A.name : null);

  const factors = [];
  if(favorite === 'even') factors.push('исходы близки: разница между П1 и П2 меньше 12 п.п.');
  else factors.push(favName + ' — фаворит с перевесом ' + Math.round(Math.abs(margin) * 100) + ' п.п.');

  const homeEdge = bd.homeBoost >= 1.05;
  if(homeEdge) factors.push('домашнее поле даёт хозяевам ×' + bd.homeBoost.toFixed(2) + ' к λ');
  if(bd.awayPenalty < 0.99) factors.push('гостевой коэффициент ×' + bd.awayPenalty.toFixed(2));
  if(bd.H.adaptAtk > 1.02 || bd.H.adaptDef > 1.02) factors.push(H.name + ': адаптация новичка ещё влияет на λ');
  if(bd.A.adaptAtk > 1.02 || bd.A.adaptDef > 1.02) factors.push(A.name + ': адаптация новичка ещё влияет на λ');
  if(Math.abs(bd.H.squad - 1) > 0.02) factors.push('состав ' + H.name + ' корректирует λ на ×' + bd.H.squad.toFixed(2));
  if(Math.abs(bd.A.squad - 1) > 0.02) factors.push('состав ' + A.name + ' корректирует λ на ×' + bd.A.squad.toFixed(2));
  if(H.tactic || A.tactic) factors.push('тактика: ' + (H.tactic || '—') + ' против ' + (A.tactic || '—'));
  if(H.formation || A.formation) factors.push('схемы: ' + (H.formation || '—') + ' и ' + (A.formation || '—'));

  const top = bd.top[0] || null;
  return {
    favorite, favName, margin, tempo, total,
    factors,
    headline: favorite === 'even'
      ? 'Равный матч: ' + Math.round(p.pw * 100) + '% / ' + Math.round(p.pd * 100) + '% / ' + Math.round(p.pl * 100) + '%'
      : favName + ': ' + Math.round(Math.max(p.pw, p.pl) * 100) + '% на победу',
    tempoText: tempo === 'high' ? 'открытый матч, ожидаемый тотал ' + total.toFixed(2)
      : tempo === 'low' ? 'низовой сценарий, ожидаемый тотал ' + total.toFixed(2)
      : 'умеренный темп, ожидаемый тотал ' + total.toFixed(2),
    markets: {
      over25: p.over25,
      btts: p.btts,
      best: top ? { h: top.h, a: top.a, p: top.p } : null
    },
    expected: { lh: bd.lh, la: bd.la }
  };
}

/* ================== СИМУЛЯЦИЯ (чистая логика, без рендера) ================== */
const SIM_TICK_MS = 1000;   // 1 секунда = 1 игровая минута
const SIM_MINUTES = 90;

function simNewState(){
  return {round:1, matches:[], timer:null, schedule:null, standings:{}, scorers:{}, over:false, finRound:0};
}

function simShuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function simPoissonGoals(lam) {
  // то же распределение, что и в matchProbs(): без сжатия к среднему и с тем же
  // потолком MAXG, иначе живая симуляция расходится с расчётными вероятностями
  const L = Math.min(Math.max(lam, 0.01), MAXG);
  let k = 0, p = Math.exp(-L), s = p, r = Math.random();
  while (r > s && k < MAXG) { k++; p *= L / k; s += p; }
  return k;
}

// календарь: круговая система по дивизиону, второй круг — зеркальный
function simBuildSchedule(div){
  const idx = idxOf(div || simDiv), n = idx.length;
  let arr = simShuffle(idx);
  const first = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) pairs.push([arr[i], arr[n - 1 - i]]);
    first.push(pairs);
    arr = [arr[0], ...arr.slice(2), arr[1]];
  }
  return [...first, ...first.map(rs => rs.map(([h, a]) => [a, h]))];
}

// разбор состава: «Вр: ...», «Защ: ...» → подпись + массив имён.
// Поддерживается и формат подсказки «1. Вратарь — Фамилия».
const LINEUP_POS = { 'вратарь': 'Вр', 'защитник': 'Защ', 'полузащитник': 'ПЗ', 'нападающий': 'Нап' };
function parseLineup(lu){
  return (lu||'').split('\n').map(s=>{
    const alt = s.match(/^\s*\d+\.\s*(Вратарь|Защитник|Полузащитник|Нападающий)\s*[—–-]\s*(.+)$/i);
    if(alt){
      const names = alt[2].split(',').map(x=>x.trim()).filter(Boolean);
      return { label: LINEUP_POS[alt[1].toLowerCase()] || '', names };
    }
    const parts = s.split(':');
    const label = (parts[0]||'').trim();
    const names = (parts[1]!==undefined ? parts[1] : s).split(',').map(x=>x.trim()).filter(Boolean);
    return {label, names};
  }).filter(r=>r.names.length);
}

function simEmptyRow(name) {
  return {name, g:0, w:0, d:0, l:0, gf:0, ga:0, pts:0};
}

function simFinalizeRound(S) {
  S.matches.forEach(m => {
    const th = S.standings[m.home] || (S.standings[m.home] = simEmptyRow(m.home));
    const ta = S.standings[m.away] || (S.standings[m.away] = simEmptyRow(m.away));
    th.g++; ta.g++;
    th.gf += m.gh; th.ga += m.ga;
    ta.gf += m.ga; ta.ga += m.gh;
    if (m.gh > m.ga) { th.w++; ta.l++; th.pts += 3; }
    else if (m.gh < m.ga) { ta.w++; th.l++; ta.pts += 3; }
    else { th.d++; ta.d++; th.pts++; ta.pts++; }
  });
}

const SCORER_WEIGHTS = {'НАП':1.6, 'АТАКА':1.3, 'АП':1.1, 'ПЗ':0.6, 'ОП':0.35, 'ЗАЩ':0.25, 'ЦЗ':0.25};
function simPickScorer(teamIdx) {
  const t = DB.teams[teamIdx];
  if (!t || !t.lineup) return null;
  const W = SCORER_WEIGHTS;
  const rows = parseLineup(t.lineup).filter(r => !/^(ВР|Вр)/.test(r.label));
  const ws = [];
  rows.forEach(r => {
    const tag = (r.label || '').toUpperCase().replace(/[^А-Я]/g, '');
    const base = W[tag] ?? 0.6;
    r.names.forEach(n => ws.push({name: shortName(n), w: base}));
  });
  if (!ws.length) return null;
  const total = ws.reduce((s, x) => s + x.w, 0);
  let r = Math.random() * total;
  for (const x of ws) { r -= x.w; if (r <= 0) return x.name; }
  return ws[ws.length - 1].name;
}

function shortName(n){ const p = (n||'').split(' '); return p[p.length-1]; }

// пенальти: серия до 5 ударов (реализация ~76%), при равенстве — до первого промаха
function simPenalties(){
  let a = 0, b = 0;
  for (let i = 0; i < 5; i++) {
    if (Math.random() < 0.76) a++;
    if (Math.random() < 0.76) b++;
    if (i >= 4 && a !== b) return [a, b];
  }
  // предохранитель от бесконечного цикла при сломанном генераторе случайных чисел
  let guard = 0;
  while (a === b && guard++ < 50) { if (Math.random() < 0.76) a++; if (Math.random() < 0.76) b++; }
  return [a, b];
}

// матч стыков: 90 минут → доп. время (λ/3) → пенальти
function relegBuildMatch(rplName, fnlName){
  const H = DB.teams.find(t => t.name === rplName);
  const A = DB.teams.find(t => t.name === fnlName);
  const hi = DB.teams.indexOf(H), ai = DB.teams.indexOf(A);
  const { lh, la } = lambdas(hi, ai);
  let gh = simPoissonGoals(lh), ga = simPoissonGoals(la);
  const ev = [];
  const mins = n => Array.from({length:n}, () => 1 + Math.floor(Math.random() * 90));
  mins(gh).forEach(mn => ev.push({min:mn, home:true,  scorer: simPickScorer(hi) || 'Гол'}));
  mins(ga).forEach(mn => ev.push({min:mn, home:false, scorer: simPickScorer(ai) || 'Гол'}));
  let et = false, pen = null;
  if (gh === ga) {
    et = true;
    const oh = Math.random() < 1 - Math.exp(-lh / 3) ? 1 : 0;
    const oa = Math.random() < 1 - Math.exp(-la / 3) ? 1 : 0;
    if (oh) ev.push({min: 91 + Math.floor(Math.random() * 30), home:true,  scorer: simPickScorer(hi) || 'Гол', et:1});
    if (oa) ev.push({min: 91 + Math.floor(Math.random() * 30), home:false, scorer: simPickScorer(ai) || 'Гол', et:1});
    gh += oh; ga += oa;
    if (gh === ga) pen = simPenalties();
  }
  ev.sort((x, y) => x.min - y.min);
  let ch = 0, ca = 0; const log = [];
  ev.forEach(g => {
    if (g.home) ch++; else ca++;
    log.push(`⚽ ${g.min}' — ${g.scorer} (${ch}:${ca})${g.et ? ' (доп. вр.)' : ''}`);
  });
  if (pen) log.push(`🥅 Серия пенальти: ${pen[0]}:${pen[1]}`);
  const rplWin = pen ? pen[0] > pen[1] : gh > ga;
  return {rplName, fnlName, gh, ga, et, pen, log, rplWin};
}