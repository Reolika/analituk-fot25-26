/* ================== ИСТОРИЯ МАТЧЕЙ И ВАЛИДАЦИЯ ==================
   Этап 1: хранилище реальных результатов, метрики модели, импорт CSV.
   Чистые функции (validationMetrics, factOutcome, matchOutcome) без DOM;
   рендер UI-вкладки — через функции, вызываемые из index.html. */
const HIST_KEY = 'rpl2627_history_v1';

// именную привязку храним как «название команды», чтобы пережить перестановку списков
function loadHistory(){
  try{
    const d = JSON.parse(localStorage.getItem(HIST_KEY));
    if(Array.isArray(d))
      return d
        .filter(m => m && typeof m.home === 'string' && typeof m.away === 'string'
          && m.home.length <= 60 && m.away.length <= 60 && m.home !== m.away
          && Number.isFinite(+m.gh) && Number.isFinite(+m.ga)
          && +m.gh >= 0 && +m.gh <= 20 && +m.ga >= 0 && +m.ga <= 20
          && Number.isFinite(+m.round) && +m.round >= 1 && +m.round <= 100)
        .map(m => Object.assign({}, m, { gh: +m.gh, ga: +m.ga, round: +m.round }));
  }catch(e){ console.warn('Аналитика РПЛ: не удалось прочитать историю - пусто.', e); }
  return [];
}
let HISTORY = loadHistory();

// Флаг связи с аккаунтом объявлен до saveHistory/queueCloudPush: иначе обращение
// к нему до инициализации дало бы TDZ-ошибку при сохранении в самом начале загрузки.
let LINKED_TO_ACCOUNT = false;
// флаг защиты от рекурсивного запуска облачной выгрузки из saveHistory/savePredictions
let __cloudPushBusy = false;

function saveHistory(){
  try{ localStorage.setItem(HIST_KEY, JSON.stringify(HISTORY)); }
  catch(e){ console.warn('Аналитика РПЛ: не удалось сохранить историю в localStorage.', e); }
  queueCloudPush();
}
function queueCloudPush(){
  if(!LINKED_TO_ACCOUNT) return;
  if(__cloudPushBusy) return;
  if(typeof window === 'undefined' || typeof document === 'undefined') return; // не в браузере
  __cloudPushBusy = true;
  setTimeout(() => {
    const fn = typeof pushDirtyToCloud === 'function' ? pushDirtyToCloud : null;
    Promise.resolve(fn ? fn() : null).catch(()=>{}).finally(() => { __cloudPushBusy = false; });
  }, 10);
}

// фактический исход: 0 = победа хозяев, 1 = ничья, 2 = победа гостей
const factOutcome = (gh, ga) => gh > ga ? 0 : (gh < ga ? 2 : 1);

// нормализованное имя для сопоставления CSV с базой (без регистра/тире/ё)
const normName = n => String(n||'').toLowerCase().replace(/[-\s]/g,'').replace('ё','е');

// ключ для дедупликации: пара команд + тур. Одна пара играет дважды за сезон,
// и одинаковые счета в разных турах допустимы — дубль только при полном совпадении.
function matchKey(home, away, round){
  return normName(home) + '|' + normName(away) + '|' + (round === undefined ? '' : round);
}
function isDuplicate(home, away, round){
  const k = matchKey(home, away, round);
  return HISTORY.some(m => matchKey(m.home, m.away, m.round) === k);
}

// прогноз модели (λ из статичных xG), возвращает probs[0,1,2] и вероятный исход
function predictHome(hi, ai){
  const { lh, la } = lambdas(hi, ai);
  const r = matchProbs(lh, la);
  const probs = [r.pw, r.pd, r.pl];
  return { probs, outcome: probs.indexOf(Math.max(...probs)) };
}

/* ---------- ВАЛИДАЦИЯ: метрики по всем матчам истории ---------- */
function validationMetrics(){
  const map = {};
  DB.teams.forEach((t,i)=> map[normName(t.name)] = i);
  const rows = []; let skipped = 0;
  HISTORY.forEach(m => {
    const hi = map[normName(m.home)], ai = map[normName(m.away)];
    if(hi === undefined || ai === undefined || hi === ai){ skipped++; return; }
    const p = predictHome(hi, ai);
    rows.push({
      fact: factOutcome(m.gh, m.ga),
      outcome: p.outcome,
      probs: p.probs,
      round: Number.isFinite(+m.round) ? +m.round : null,
      w: p.probs[0], d: p.probs[1], l: p.probs[2]
    });
  });
  const n = rows.length;
  if(!n) return { n:0, skipped };

  // точность исхода: где предсказанный исход совпал с фактом
  const acc = rows.filter(r => r.outcome === r.fact).length / n;
  // калибровка: средний |P(фактического исхода) − 1|
  const cal = rows.reduce((s,r) => s + Math.abs(r.probs[r.fact] - 1), 0) / n;
  // матрица прогноз×факт
  const conf = [[0,0,0],[0,0,0],[0,0,0]];
  rows.forEach(r => conf[r.outcome][r.fact]++);

  // log-loss по фактическому исходу (меньше — лучше)
  const logLoss = -rows.reduce((s,r) => s + Math.log(Math.max(1e-9, r.probs[r.fact])), 0) / n;

  // Brier score по трём исходам (меньше — лучше)
  const brier = rows.reduce((s,r) => {
    const y = [0,0,0]; y[r.fact] = 1;
    return s + (r.probs[0]-y[0])**2 + (r.probs[1]-y[1])**2 + (r.probs[2]-y[2])**2;
  }, 0) / n;

  // калибровка по бинам: для каждой вероятности исхода сравниваем прогноз и факт
  const bins = Array.from({length:10}, (_,i)=>({ lo:i/10, hi:(i+1)/10, n:0, sumP:0, sumY:0 }));
  rows.forEach(r => {
    [0,1,2].forEach(k => {
      const p = Math.min(1, Math.max(0, r.probs[k]));
      const y = (r.fact === k) ? 1 : 0;
      const b = bins[Math.min(9, Math.floor(p*10))];
      b.n++; b.sumP += p; b.sumY += y;
    });
  });
  const reliability = bins.filter(b => b.n > 0).map(b => ({
    lo:b.lo, hi:b.hi, n:b.n, pred:b.sumP/b.n, fact:b.sumY/b.n
  }));

  // точность по турам (только матчи с указанным туром)
  const byRound = {};
  rows.forEach(r => {
    if(r.round === null) return;
    const b = byRound[r.round] || (byRound[r.round] = { round:r.round, n:0, hits:0, ll:0 });
    b.n++;
    if(r.outcome === r.fact) b.hits++;
    b.ll += -Math.log(Math.max(1e-9, r.probs[r.fact]));
  });
  const rounds = Object.values(byRound)
    .map(b => ({ round:b.round, n:b.n, acc:b.hits/b.n, logLoss:b.ll/b.n }))
    .sort((a,b) => a.round - b.round);

  return { n, skipped, acc, cal, conf, logLoss, brier, reliability, rounds, inSample: true };
}

/* ---------- ИМПОРТ CSV ----------
   Строки вида:  home,away,gh,ga[,round]  или  home;away;gh;ga[;round].
   Кавычки поддерживаются ("Спартак, Кострома"). Тур опционален: если не указан,
   матч не считаем дублем по номеру тура. Заголовок первой строки пропускается,
   если он не парсится как матч. */
function csvDelimiter(line){
  const counts = { ',':0, ';':0, '\t':0 };
  let quoted = false;
  for(const ch of line){
    if(ch === '"') quoted = !quoted;
    else if(!quoted && ch in counts) counts[ch]++;
  }
  let best = ',';
  for(const d of [';', '\t', ',']) if(counts[d] > counts[best]) best = d;
  return best;
}
function parseCsvLine(line){
  const delim = csvDelimiter(line);
  const out = [];
  let cur = '', quoted = false;
  for(let i = 0; i < line.length; i++){
    const ch = line[i];
    if(quoted){
      if(ch === '"'){
        if(line[i + 1] === '"'){ cur += '"'; i++; }
        else quoted = false;
      } else cur += ch;
    } else if(ch === '"'){ quoted = true; }
    else if(ch === delim){ out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map(s => s.trim());
}
function importHistoryCSV(text){
  const map = {}; DB.teams.forEach((t,i)=> map[normName(t.name)] = i);
  const lines = String(text||'').split('\n').map(s=>s.trim()).filter(Boolean);
  let added = 0, bad = 0, dupSkipped = 0;
  lines.forEach(line => {
    const parts = parseCsvLine(line);
    if(parts.length < 4) { bad++; return; }
    const [home, away, ghStr, gaStr, roundStr] = parts;
    if(!home || !away || normName(home) === normName(away)) { bad++; return; }
    if(!/^\d+$/.test(ghStr) || !/^\d+$/.test(gaStr)) { bad++; return; }
    const gh = Number(ghStr), ga = Number(gaStr);
    if(gh < 0 || gh > 20 || ga < 0 || ga > 20) { bad++; return; }
    if(map[normName(home)] === undefined || map[normName(away)] === undefined){ bad++; return; }
    let round;
    if(roundStr !== undefined && roundStr !== ''){
      if(!/^\d+$/.test(roundStr)) { bad++; return; }
      round = Number(roundStr);
      if(round < 1 || round > 100) { bad++; return; }
    }
    if(isDuplicate(home, away, round)){ dupSkipped++; return; }
    const m = { home, away, gh, ga };
    if(round !== undefined) m.round = round;
    HISTORY.push(m);
    added++;
  });
  saveHistory();
  return { added, bad, skipped: bad, dupSkipped, total: HISTORY.length };
}

/* ---------- ДОБАВЛЕНИЕ / СБРОС ---------- */
function addHistoryMatch(home, away, gh, ga, round){
  if(isDuplicate(home, away, round))
    return { ok:false, msg: round ? `Матч ${home}–${away} в туре ${round} уже есть в истории.` : `Матч ${home}–${away} уже есть в истории.` };
  const m = { home, away, gh:+gh, ga:+ga };
  if(round !== undefined && round !== '' && Number.isFinite(+round)) m.round = +round;
  HISTORY.push(m);
  saveHistory();
  return { ok:true, msg:'Матч добавлен.' };
}
function clearHistory(){
  // «Очистить» убирает только личные матчи; общая база из Supabase остаётся
  if(typeof HISTORY !== 'undefined'){
    HISTORY = HISTORY.filter(m => m && m.shared);
  } else {
    HISTORY = [];
  }
  saveHistory();
}

/* ---------- ИСТОРИЯ ПРОГНОЗОВ ----------
   Пользователь сохраняет прогноз до матча; когда результат появляется в истории,
   прогноз автоматически сверяется с фактом (исход, Brier, log-loss). */
const PRED_KEY = 'rpl2627_predictions_v1';
function loadPredictions(){
  try{
    const d = JSON.parse(localStorage.getItem(PRED_KEY));
    if(Array.isArray(d)) return d.filter(p => p
      && typeof p.home === 'string' && typeof p.away === 'string'
      && Array.isArray(p.probs) && p.probs.length === 3
      && p.probs.every(x => Number.isFinite(x) && x >= 0 && x <= 1)
      && Number.isFinite(+p.lh) && Number.isFinite(+p.la));
  }catch(e){ console.warn('Аналитика РПЛ: не удалось прочитать прогнозы.', e); }
  return [];
}
function savePredictions(){
  try{ localStorage.setItem(PRED_KEY, JSON.stringify(PREDICTIONS)); }
  catch(e){ console.warn('Аналитика РПЛ: не удалось сохранить прогнозы в localStorage.', e); }
  queueCloudPush();
}
let PREDICTIONS = loadPredictions();

function addPrediction(home, away, probs, lh, la){
  const key = normName(home) + '|' + normName(away);
  PREDICTIONS = PREDICTIONS.filter(p => (normName(p.home)+'|'+normName(p.away)) !== key);
  PREDICTIONS.push({
    home, away,
    probs: [+probs[0], +probs[1], +probs[2]],
    lh: Number.isFinite(+lh) ? +lh : null,
    la: Number.isFinite(+la) ? +la : null,
    ts: Date.now()
  });
  savePredictions();
  return PREDICTIONS.length;
}
function clearPredictions(){ PREDICTIONS = []; savePredictions(); }

function evaluatePredictions(){
  const rows = [];
  PREDICTIONS.forEach(p => {
    const key = normName(p.home) + '|' + normName(p.away);
    const m = HISTORY.find(h => (normName(h.home)+'|'+normName(h.away)) === key);
    const pred = p.probs.indexOf(Math.max(...p.probs));
    if(!m){
      rows.push({ home:p.home, away:p.away, probs:p.probs, pred, fact:null, hit:null, pFact:null, brier:null });
      return;
    }
    const fact = factOutcome(m.gh, m.ga);
    const y = [0,0,0]; y[fact] = 1;
    const brier = (p.probs[0]-y[0])**2 + (p.probs[1]-y[1])**2 + (p.probs[2]-y[2])**2;
    rows.push({
      home:p.home, away:p.away, probs:p.probs, pred, fact,
      gh:m.gh, ga:m.ga, hit: pred === fact,
      pFact: p.probs[fact], brier
    });
  });
  const done = rows.filter(r => r.fact !== null);
  const n = done.length;
  const hits = done.filter(r => r.hit).length;
  return {
    rows, n, hits,
    acc: n ? hits / n : 0,
    brier: n ? done.reduce((s,r)=>s+r.brier, 0) / n : 0,
    logLoss: n ? -done.reduce((s,r)=>s+Math.log(Math.max(1e-9, r.pFact)),0)/n : 0,
    pending: rows.length - n
  };
}

/* ---------- КАЛИБРОВКА (Этап 2) ----------
   Перебор по сетке трёх параметров, максимизация суммы log(P(фактического исхода))
   по всем матчам истории с известными командами. Ничего не пишет в DB — только возвращает
   кандидата. Применяют отдельной функцией, если пользователь согласен.
   Минимум матчей: 5, иначе вернёт null. */
function calibrationCandidates(){
  return {
    homeBoost:   [1.00, 1.05, 1.10, 1.15, 1.20, 1.25, 1.30],
    awayPenalty: [0.80, 0.85, 0.90, 0.95, 1.00],
    dixonColes:  [-0.20, -0.15, -0.10, -0.05, 0.00]
  };
}
function leagueSettings(div){
  if(!DB.league) DB.league = {};
  if(!DB.league[div] || !Number.isFinite(DB.league[div].homeBoost)){
    DB.league[div] = { ...(DB.settings || { homeBoost:1.10, awayPenalty:0.95, dixonColes:-0.08 }) };
  }
  return DB.league[div];
}
function logLikelihoodFor(settings, div){
  const map = {}; DB.teams.forEach((t,i)=> map[normName(t.name)] = i);
  let sum = 0, used = 0;
  HISTORY.forEach(m => {
    const hi = map[normName(m.home)], ai = map[normName(m.away)];
    if(hi === undefined || ai === undefined || hi === ai) return;
    if(div && divOf(DB.teams[hi]) !== div) return;
    const { lh, la } = lambdas(hi, ai, settings);
    const r = matchProbs(lh, la, settings);
    const pFact = r[['pw','pd','pl'][factOutcome(m.gh, m.ga)]];
    sum += Math.log(Math.max(1e-9, pFact));
    used++;
  });
  return { sum, used };
}
function calibrateDivision(div){
  if(!DB.settings) DB.settings = { homeBoost:1.10, awayPenalty:0.95, dixonColes:-0.08 };
  const start = leagueSettings(div);
  const base = logLikelihoodFor(start, div);
  if(base.used < 5) return { ok:false, div, used: base.used, need: 5 };

  const cand = calibrationCandidates();
  let best = null, bestLL = -Infinity;
  cand.homeBoost.forEach(hb => cand.awayPenalty.forEach(ap => cand.dixonColes.forEach(dc => {
    const settings = { ...start, homeBoost:hb, awayPenalty:ap, dixonColes:dc };
    const { sum, used } = logLikelihoodFor(settings, div);
    if(used < 5) return;
    if(sum > bestLL){ bestLL = sum; best = { homeBoost:hb, awayPenalty:ap, dixonColes:dc, used, logLik:sum }; }
  })));
  if(!best) return { ok:false, div, used: base.used, need: 5 };

  DB.league[div] = { homeBoost:best.homeBoost, awayPenalty:best.awayPenalty, dixonColes:best.dixonColes };
  const gainPct = base.sum !== 0
    ? Math.round(((best.logLik - base.sum) / Math.abs(base.sum)) * 1000) / 10
    : 0;
  return { ok:true, div, ...best, baseLogLik: base.sum, gainPct };
}
function calibrateParams(){
  const rpl = calibrateDivision('rpl');
  const fnl = calibrateDivision('fnl');
  return { ok: rpl.ok || fnl.ok, rpl, fnl };
}

/* ================== ДИНАМИЧЕСКАЯ СИЛА (Этап 3) ==================
   Вместо статичных xG из базы — сила атаки/обороны каждой команды по её реальным
   матчам из истории, с учётом дом/гость и класса соперника. Окно — последние N матчей.
   Принцип: атака команды = её голы, нормированные на оборону соперников; оборона — наоборот.
   Поправочные коэффициенты дом/гость выводятся из той же истории. */

const DYN_WINDOW = 12;      // последние 12 матчей команды (оптимум по бэктесту базы)
const USE_ADV_KEY = 'rpl2627_use_advanced';
// Продвинутая модель: включает и форму по истории (USE_DYNAMIC), и силу состава (USE_SQUAD).
// Единый флаг — пользователь видит один переключатель; выключил — статичные xG из базы.
let USE_ADV = true;
let USE_DYNAMIC = true;     // сила по последним матчам (часть продвинутой модели)
USE_SQUAD = true;           // коррекция λ по силе состава (объявлена в model.js, включена продвинутой моделью)
// восстановить выбор пользователя (если однажды выключил продвинутую модель)
try{
  const v = localStorage.getItem(USE_ADV_KEY);
  if(v !== null) USE_ADV = v === '1';
  USE_DYNAMIC = USE_ADV;
  USE_SQUAD = USE_ADV;
}catch(e){ /* квоту/приватный режим игнорируем */ }
function setUseAdv(on){
  USE_ADV = !!on;
  USE_DYNAMIC = USE_ADV;
  USE_SQUAD = USE_ADV;
  try{ localStorage.setItem(USE_ADV_KEY, USE_ADV ? '1' : '0'); }catch(e){}
}

// голы/строение из истории по конкретной команде.
// Сортируем копию по дате (если есть) и туру: порядок загрузки из CSV/облака
// не должен влиять на то, какие матчи считаются «последними».
function histMatchesFor(teamName, windowLen){
  const nm = normName(teamName);
  const all = HISTORY.filter(m => normName(m.home)===nm || normName(m.away)===nm);
  const ordered = all.slice().sort((a, b) => {
    const da = a.match_date ? Date.parse(a.match_date) : NaN;
    const db = b.match_date ? Date.parse(b.match_date) : NaN;
    if(Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
    const ra = Number.isFinite(+a.round) ? +a.round : 0;
    const rb = Number.isFinite(+b.round) ? +b.round : 0;
    return ra - rb;
  });
  return ordered.slice(-(windowLen||DYN_WINDOW));
}

// грубые коэффициенты: насколько в среднем забивают/пропускают дома vs гостей.
// Считаем в рамках дивизиона, чтобы матчи РПЛ и ФНЛ не смешивались.
function dynHomeFactors(div){
  let home=0, away=0, n=0;
  const map = {}; DB.teams.forEach((t,i)=> map[normName(t.name)] = i);
  HISTORY.forEach(m => {
    const hi = map[normName(m.home)], ai = map[normName(m.away)];
    if(hi === undefined || ai === undefined) return;
    if(div && (divOf(DB.teams[hi]) !== div || divOf(DB.teams[ai]) !== div)) return;
    home += m.gh; away += m.ga; n++;
  });
  const avg = (home+away)/(2*n);
  return { homeGF: avg ? home/n/avg : 1, awayGA: avg ? away/n/avg : 1 };
}

// динамическая сила: {atk, def} для команды в масштабе «голов за матч» (~1–2, как xG).
// Дом/гость — поправкой к средним; класс соперника уже учтён в формуле λ (умножение на xga соперника),
// поэтому отдельная нормировка не добавляет информации, а только ломает масштаб.
function dynStrength(teamIdx, isHome, windowLen){
  const t = DB.teams[teamIdx];
  const ms = histMatchesFor(t.name, windowLen);
  if(!ms.length) return null;   // нет матчей — отступить к статике
  let gf=0, ga=0, n=0;
  ms.forEach(m => {
    const iAmHome = normName(m.home)===normName(t.name);
    gf += Math.max(0, iAmHome ? m.gh : m.ga);
    ga += Math.max(0, iAmHome ? m.ga : m.gh);
    n++;
  });
  const f = dynHomeFactors(divOf(t));
  const gfPer = (gf/n) * (isHome ? f.homeGF : 1/f.homeGF);
  const gaPer = (ga/n) * (isHome ? 1/f.homeGF : 1);
  return { atk: gfPer, def: gaPer, n };
}

// получить xG команды: либо статику из базы, либо динамику (если матчей достаточно)
function dynXg(teamIdx, isHome, windowLen){
  if(USE_DYNAMIC){
    const s = dynStrength(teamIdx, isHome, windowLen);
    if(s && s.n >= 4) return s;   // 1–3 матчей мало: выборка шумная, остаёмся на статике
  }
  return null;   // статика обрабатывается в lambdas
}

/* ================== ЧЕСТНЫЙ БЭКТЕСТ МОДЕЛЕЙ ==================
   Сравнивает модели так, как пользователь видит их в деле: для каждого матча
   прогноз считается ТОЛЬКО по уже сыгранным матчам (по турам раньше или тем же
   по числу тура ранее добавленным), без «подглядывания» в будущее. Так цифры
   соответствуют реальному качеству модели на новых матчах, а не по всей истории. */
function backtestModelVariant(dyn, squad){
  const map = {};
  DB.teams.forEach((t,i)=> map[normName(t.name)] = i);

  // хронологический порядок: по дате, затем по туру, затем по внутреннему порядку
  const ordered = HISTORY.slice().sort((a, b) => {
    const da = a.match_date ? Date.parse(a.match_date) : NaN;
    const db = b.match_date ? Date.parse(b.match_date) : NaN;
    if(Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
    const ra = Number.isFinite(+a.round) ? +a.round : Infinity;
    const rb = Number.isFinite(+b.round) ? +b.round : Infinity;
    return (ra - rb);
  });

  // сохраняем исходное состояние, чтобы восстановить после расчёта
  const savedHist = HISTORY;
  const savedDyn = typeof USE_DYNAMIC !== 'undefined' ? USE_DYNAMIC : false;
  const savedSquad = typeof USE_SQUAD !== 'undefined' ? USE_SQUAD : false;
  USE_DYNAMIC = !!dyn; USE_SQUAD = !!squad;

  const rows = []; let skipped = 0;
  let past = [];
  ordered.forEach(m => {
    const hi = map[normName(m.home)], ai = map[normName(m.away)];
    if(hi === undefined || ai === undefined || hi === ai){ skipped++; return; }
    // временно ограничиваем историю прошлыми матчами этого прогноза
    HISTORY = past;
    let p = null;
    try{ p = predictHome(hi, ai); }catch(e){ p = null; }
    HISTORY = savedHist;
    if(p){
      rows.push({ fact: factOutcome(+m.gh, +m.ga), outcome: p.outcome, probs: p.probs,
        round: Number.isFinite(+m.round) ? +m.round : null });
    }
    past.push(m);
  });

  // восстановление (важно даже при исключении)
  HISTORY = savedHist;
  USE_DYNAMIC = savedDyn; USE_SQUAD = savedSquad;

  const n = rows.length;
  if(!n) return { n:0, skipped };
  const acc = rows.filter(r => r.outcome === r.fact).length / n;
  const logLoss = -rows.reduce((s,r) => s + Math.log(Math.max(1e-9, r.probs[r.fact])), 0) / n;
  const brier = rows.reduce((s,r) => {
    const y=[0,0,0]; y[r.fact]=1;
    return s + (r.probs[0]-y[0])**2 + (r.probs[1]-y[1])**2 + (r.probs[2]-y[2])**2;
  }, 0) / n;
  return { n, acc, logLoss, brier, skipped };
}

/* ================== ПРИВЯЗКА К АККАУНТУ (облако-как-источник) ==================
   Пока пользователь не вошёл, личная история и прогнозы живут только в localStorage.
   После входа их источником становится облако (таблицы user_history / user_predictions):
     - при входе локальные данные один раз сливаются в облако, затем облако перезаписывает
       локальный кэш (то есть облако — источник правды);
     - все последующие правки пишутся и в облако, и в локальный кэш;
     - при выходе кэш остаётся на устройстве, но владельцем данных снова становится
       локальное хранилище, и облако больше не трогается, пока пользователь не войдёт снова.
   Флаг LINKED_TO_ACCOUNT показывает, что текущие локальные HISTORY/PREDICTIONS
   уже синхронизированы с облаком текущего пользователя. */

// подготовить файл личных матчей для облака (без общих shared-записей)
function myPersonalHistory(){
  return HISTORY.filter(m => m && !m.shared).map(m => ({
    home: m.home, away: m.away, gh: +m.gh, ga: +m.ga,
    round: Number.isFinite(+m.round) && +m.round >= 1 ? Math.round(+m.round) : 1
  }));
}

// Слить локальные личные матчи в облако: строки, которых ещё нет по паре+туру, добавить.
// Затем перезаписать локальный кэш данными облака (source of truth).
async function syncMyHistoryToCloud(){
  if(typeof remoteSignedIn !== 'function' || !remoteSignedIn()) return { ok:false, reason:'no-signin' };
  try{
    const local = myPersonalHistory();
    const cloud = await remoteLoadMyHistory();
    // объединить: облако дополняем локальными, которых там нет
    const cloudKeys = new Set(cloud.map(m => matchKey(m.home, m.away, m.round)));
    const merged = cloud.map(m => ({ home:m.home, away:m.away, gh:+m.gh, ga:+m.ga, round:+m.round }));
    local.forEach(m => {
      const k = matchKey(m.home, m.away, m.round);
      if(!cloudKeys.has(k)) merged.push(m);
    });
    await remoteReplaceMyHistory(merged);
    // облако — источник правды: пересчитать локальный кэш
    const fresh = merged.map(m => ({ home:m.home, away:m.away, gh:+m.gh, ga:+m.ga, round:+m.round }));
    HISTORY = HISTORY.filter(m => m && m.shared).concat(fresh.filter(m =>
      !HISTORY.some(h => h && h.shared && matchKey(h.home,h.away,h.round) === matchKey(m.home,m.away,m.round))
    ));
    saveHistory();
    return { ok:true };
  }catch(e){
    console.warn('Supabase: не удалось синхронизировать историю.', e);
    return { ok:false, reason:'error', error:String(e) };
  }
}

// Слить локальные прогнозы в облако: прогнозы по паре команд перезаписываются.
async function syncMyPredictionsToCloud(){
  if(typeof remoteSignedIn !== 'function' || !remoteSignedIn()) return { ok:false, reason:'no-signin' };
  try{
    const cloud = await remoteLoadMyPredictions();
    const byKey = {};
    cloud.forEach(p => byKey[remotePredKey(p.home, p.away)] = { home:p.home, away:p.away, probs:[+p.probs[0], +p.probs[1], +p.probs[2]], lh:(p.lh==null?null:+p.lh), la:(p.la==null?null:+p.la) });
    PREDICTIONS.forEach(p => byKey[remotePredKey(p.home, p.away)] = { home:p.home, away:p.away, probs:[+p.probs[0], +p.probs[1], +p.probs[2]], lh:(p.lh==null?null:+p.lh), la:(p.la==null?null:+p.la) });
    const merged = Object.values(byKey);
    await remoteReplaceMyPredictions(merged);
    // перечитать облако как источник правды
    const fresh = await remoteLoadMyPredictions();
    PREDICTIONS = fresh.map(p => ({ home:p.home, away:p.away, probs:[+p.probs[0], +p.probs[1], +p.probs[2]], lh:(p.lh==null?null:+p.lh), la:(p.la==null?null:+p.la), ts:Date.now() }));
    savePredictions();
    return { ok:true };
  }catch(e){
    console.warn('Supabase: не удалось синхронизировать прогнозы.', e);
    return { ok:false, reason:'error', error:String(e) };
  }
}

// Полная привязка при входе: слить историю и прогнозы в облако и пометить активную связь.
const OWNER_KEY = 'rpl_linked_owner';
function linkedOwner(){ try{ return localStorage.getItem(OWNER_KEY) || ''; }catch(e){ return ''; } }
function setLinkedOwner(v){ try{ v ? localStorage.setItem(OWNER_KEY, v) : localStorage.removeItem(OWNER_KEY); }catch(e){} }

async function linkAccountOnSignIn(){
  if(typeof remoteSignedIn !== 'function' || !remoteSignedIn()) return { ok:false, reason:'no-signin' };
  const me = (typeof remoteUserEmail === 'function' && remoteUserEmail()) ||
    (typeof REMOTE !== 'undefined' && REMOTE.session && REMOTE.session.user && REMOTE.session.user.id) || '';

  // на устройстве уже был другой аккаунт: чужие личные данные не отправляем и не смешиваем
  const owner = linkedOwner();
  if(owner && me && owner !== me){
    LINKED_TO_ACCOUNT = false;
    HISTORY = HISTORY.filter(m => m && m.shared);
    PREDICTIONS = [];
    saveHistory();
    savePredictions();
  }

  const h = await syncMyHistoryToCloud();
  const p = await syncMyPredictionsToCloud();
  if(h.ok && p.ok){
    LINKED_TO_ACCOUNT = true;
    setLinkedOwner(me);
  }
  return { ok:h.ok && p.ok, history:h, predictions:p };
}

// Записать текущие локальные данные в облако (используется после каждого изменения при активной связи).
// При сбое сети данные остаются локальными, а отправка повторяется с нарастающей паузой.
let __cloudRetry = 0;
async function pushDirtyToCloud(){
  if(!LINKED_TO_ACCOUNT) return { ok:false, reason:'not-linked' };
  try{
    if(typeof remoteSignedIn === 'function' && remoteSignedIn()){
      const h = await remoteReplaceMyHistory(myPersonalHistory());
      const p = await remoteReplaceMyPredictions(PREDICTIONS.map(x => ({
        home:x.home, away:x.away, probs:[+x.probs[0], +x.probs[1], +x.probs[2]],
        lh:(x.lh==null?null:+x.lh), la:(x.la==null?null:+x.la)
      })));
      void h; void p;
      __cloudRetry = 0;
      return { ok:true };
    }
    return { ok:false, reason:'no-signin' };
  }catch(e){
    console.warn('Supabase: не удалось записать изменения в облако.', e);
    __cloudRetry++;
    if(__cloudRetry <= 5){
      setTimeout(() => { if(LINKED_TO_ACCOUNT) queueCloudPush(); }, Math.min(30000, 2000 * __cloudRetry));
    }
    return { ok:false, reason:'error' };
  }
}
// при разлогине снять флаг синхронизации и убрать личный кэш устройства,
// иначе записи одного пользователя при следующем входе уедут в чужой аккаунт.
// Данные не теряются: если связь была активна, они уже лежат в облаке.
function unlinkAccount(){
  const wasLinked = LINKED_TO_ACCOUNT;
  LINKED_TO_ACCOUNT = false;
  setLinkedOwner('');
  if(!wasLinked) return;           // не синхронизировано — оставляем данные на устройстве
  HISTORY = HISTORY.filter(m => m && m.shared);
  PREDICTIONS = [];
  saveHistory();
  savePredictions();
}
