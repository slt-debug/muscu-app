'use strict';
/* Muscu : suivi de séances. Données en local (localStorage), synchronisées via un dépôt GitHub privé. */

// ---------- Utilitaires ----------
const APP_VERSION = '101 (ajouts hors progression : compléments et remplaçants ne font plus progresser l\'exercice du programme)';
// Quelques consignes diffèrent sur Android (installation, appli de pas).
const ANDROID = /Android/i.test(navigator.userAgent);
const app = document.getElementById('app');
const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(kid));
  }
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, props, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(props || {})) el.setAttribute(k, v);
  for (const kid of kids.flat(Infinity)) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
function mount(...kids) { app.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false)); }
const pad2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const today = () => ymd(new Date());
const parseYmd = str => { const [y, m, d] = str.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = str => { const d = parseYmd(str); return `${d.getDate()} ${MOIS[d.getMonth()]}`; };
const fmtDateLong = str => { const d = parseYmd(str); return `${JOURS[d.getDay()]} ${d.getDate()} ${MOIS[d.getMonth()]}`; };
const fmtKg = n => (n == null || n === '' ? '' : String(Math.round(n * 100) / 100).replace('.', ','));
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const e1rm = (kg, reps) => Math.round(kg * (1 + reps / 30) * 10) / 10;
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);

// ---------- Stockage ----------
const KEY = 'muscu.v1', SKEY = 'muscu.settings';
function load(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}
function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* stockage indisponible */ } }
let db = Object.assign({ sessions: {}, body: {} }, load(KEY, {}));
let cfg = Object.assign({ owner: '', repo: '', path: 'data.json', token: '', sound: 'complet', volume: 1, timbre: 'alarme' }, load(SKEY, {}));
function save() { store(KEY, db); scheduleSync(); }

// ---------- Versions du programme ----------
// Le dashboard PC écrit programs.json dans le dépôt de données ({ versions: [{ id, label, from, days, sessions }] }).
// L'appli le lit à chaque synchro ; sans version reçue, elle utilise le programme intégré (program.js).
const PKEY = 'muscu.programs';
let programs = load(PKEY, null);
const BUILTIN = { id: 'p1', label: 'Programme 1', from: null, days: PROGRAM.days, sessions: PROGRAM.sessions };
function programFor(date) {
  const vs = (programs?.versions || []).filter(v => v.from && v.from <= date).sort((a, b) => a.from.localeCompare(b.from));
  return vs[vs.length - 1] || (programs?.versions || []).slice().sort((a, b) => a.from.localeCompare(b.from))[0] || BUILTIN;
}
// Tous les exercices connus (programme intégré puis versions, la plus récente l'emporte pour le nom).
const EXERCISES = {};
function fillExercises() {
  for (const k of Object.keys(EXERCISES)) delete EXERCISES[k];
  const all = [BUILTIN, ...(programs?.versions || []).slice().sort((a, b) => a.from.localeCompare(b.from))];
  for (const c of CATALOG) EXERCISES[c.id] = c; // réglages par défaut des remplaçants possibles
  for (const p of all) for (const list of Object.values(p.sessions)) for (const ex of list) EXERCISES[ex.id] = ex;
}
fillExercises();

function doneSets(entry) {
  return (entry?.sets || []).filter(x => x.done && x.reps > 0 && x.kg != null && x.kg >= 0);
}
// Historique d'un exercice, du plus ancien au plus récent (hors séance exclue).
// origin (exOrigin, program.js) : 'prog' au programme, 'extra' complément, 'swap' remplaçant.
function exHistory(exId, excludeId) {
  return Object.values(db.sessions)
    .filter(r => !r.deleted && r.id !== excludeId && r.entries?.[exId])
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(r => ({ date: r.date, name: r.name, sets: doneSets(r.entries[exId]), load: r.entries[exId].load || null,
      origin: exOrigin(r, exId, programFor(r.date).sessions?.[r.name] || null) }))
    .filter(x => x.sets.length);
}
function bestE1rm(sets) {
  const w = sets.filter(x => x.kg > 0);
  return w.length ? Math.max(...w.map(x => { const b = setBest(x); return e1rm(b.kg, b.reps); })) : null;
}
// Cardio (marche inclinée, vélo) : saisi en minutes, rangées dans reps (la charge reste 0) ; la marche inclinée
// garde aussi sa pente (st.pente, en %) et sa vitesse (st.vitesse, en km/h). Pas de 1RM, pas de minuteur de repos, pas de record.
const isCardio = ex => (ex.group || CATALOG.find(c => c.id === ex.id)?.group) === 'Cardio';
const hasSlope = ex => !!CATALOG.find(c => c.id === ex.id)?.slope;
const hasSpeed = ex => !!CATALOG.find(c => c.id === ex.id)?.speed;
const cardioNote = ex => (ex.note || '').replace(/^Reps = minutes,?\s*/i, '');
const cardioMinutes = sets => Math.max(0, ...sets.map(x => x.reps || 0));
const cardioPente = sets => sets.map(x => x.pente).filter(v => v != null).pop() ?? null;
const cardioVitesse = sets => sets.map(x => x.vitesse).filter(v => v != null).pop() ?? null;
// Double progression : toutes les séries au haut de la fourchette => on monte la charge.
// Cardio : une minute de plus à chaque séance, jusqu'au haut de la fourchette.
// v101 : seules les séances où l'exercice était au programme font progresser sa charge. kind : 'prog' (exercice
// prévu), 'extra' (complément) ou 'swap' (remplaçant). Un complément propose un repère sans progression ; un
// remplaçant suit ses propres séances de remplacement, à défaut un repère. prev : séries de la séance de référence.
function suggest(ex, excludeId, kind = 'prog') {
  const all = exHistory(ex.id, excludeId), progH = all.filter(x => x.origin === 'prog');
  if (kind === 'prog') {
    const hist = progH.length ? progH : all, out = suggestFrom(ex, hist);
    const lastProg = progH.at(-1), ignored = lastProg ? all.filter(x => x.origin !== 'prog' && x.date >= lastProg.date) : [];
    return { ...out, prev: hist.at(-1)?.sets || [], ignored: ignored.length ? { last: ignored.at(-1), n: ignored.length } : null };
  }
  const own = all.filter(x => x.origin === kind);
  if (kind === 'swap' && own.length) {
    const out = suggestFrom(ex, own);
    return { ...out, text: `En remplacement · ${out.text}`, prev: own.at(-1).sets };
  }
  // Repère : la dernière fois en complément (pour un complément), sinon au programme, sinon n'importe où.
  const ref = (kind === 'extra' && own.at(-1)) || progH.at(-1) || all.at(-1);
  const role = kind === 'swap' ? 'Remplaçant' : 'Ajouté hors programme';
  if (!ref) { const out = suggestFrom(ex, []); return { ...out, prev: [] }; }
  const where = ref.origin === 'prog' ? `au programme le ${fmtDate(ref.date)}` : `en ${ref.origin === 'swap' ? 'remplacement' : 'complément'} le ${fmtDate(ref.date)}`;
  if (isCardio(ex) || isPerso(ex) || perSet(ex)) {
    const out = suggestFrom(ex, [ref]);
    return { ...out, text: `${role}, sans effet sur le programme. ${out.text}`, prev: ref.sets };
  }
  const top = Math.max(...ref.sets.map(x => x.kg)), atTop = ref.sets.filter(x => x.kg === top);
  return { kg: top, reps: ex.lo, prev: ref.sets,
    text: `Repère (${where}) : ${fmtKg(top)} kg × ${atTop.map(x => x.reps).join(', ')}. ${role} : choisis ta charge, elle ne changera pas celle du programme.` };
}
// « 10 kg × 8, 8, 8 » quand toutes les séries ont la même charge, sinon « 10×8, 12×6 ».
const setsShort = sets => sets.length && !sets.some(x => x.loads) && sets.every(x => x.kg === sets[0].kg) ? `${fmtKg(sets[0].kg)} kg × ${sets.map(x => x.reps).join(', ')}` : sets.map(x => setTxt(x, fmtKg)).join(', ');
// Rôle d'un exercice de la liste de séance (viewSession) : complément, remplaçant ou prévu.
const sugKind = ex => ex.extra ? 'extra' : ex.swapOf ? 'swap' : 'prog';
// Proposition à partir d'un historique donné (double progression, cardio, Perso, fourchettes par série).
function suggestFrom(ex, hist) {
  if (isCardio(ex)) {
    const last = hist[hist.length - 1];
    if (!last) return { kg: 0, reps: ex.lo, pente: null, vitesse: null, text: `Première fois : ${ex.lo} min${hasSlope(ex) ? `, note la pente${hasSpeed(ex) ? ' et la vitesse' : ''} du tapis` : ''}.` };
    const mins = cardioMinutes(last.sets), pente = cardioPente(last.sets), vitesse = cardioVitesse(last.sets), target = Math.min(ex.hi, mins + 1);
    const done = `Dernière fois (${fmtDate(last.date)}) : ${mins} min${pente != null ? `, pente ${fmtKg(pente)} %` : ''}${vitesse != null ? `, vitesse ${fmtKg(vitesse)} km/h` : ''}.`;
    return { kg: 0, reps: Math.max(target, mins), pente, vitesse, text: mins >= ex.hi ? `${done} Durée maximale atteinte : garde ${ex.hi} min.` : `${done} Objectif : ${target} min.` };
  }
  // Perso : charges du programme rep par rep, sans progression ; rappel des séries arrêtées la dernière fois.
  if (isPerso(ex)) {
    const last = hist[hist.length - 1], plan = perSetPlan(ex), out = { kg: plan.sets[0].kg, reps: plan.sets[0].reps, sets: plan.sets };
    if (!last) return { ...out, text: 'Programme perso : charges du programme pré-remplies, rep par rep.' };
    const stops = last.sets.map((x, i) => Array.isArray(x.loads) && x.reps < x.loads.length ? `série ${i + 1} arrêtée après la rep ${x.reps}` : null).filter(Boolean);
    const n = last.sets.length;
    return { ...out, text: `Programme perso. Dernière fois (${fmtDate(last.date)}) : ${stops.length ? stops.join(', ') : `${n} série${n > 1 ? 's' : ''} complète${n > 1 ? 's' : ''}`}.` };
  }
  if (perSet(ex)) {
    const last = hist[hist.length - 1], plan = perSetPlan(ex, last?.sets);
    const s0 = plan.sets[0], out = { kg: s0.kg, reps: s0.reps, sets: plan.sets };
    const mode = ex.mode === 'top' ? 'top set puis −10 % à chaque série' : 'pyramide, chaque série progresse seule';
    if (!last) return { ...out, text: `Première fois (${mode}) : trouve une charge qui laisse 1 à 2 reps en réserve sur chaque série.` };
    const kgReps = s => s.map(x => `${x.kg == null ? '?' : fmtKg(x.kg)} × ${x.reps}`).join(', ');
    const summary = `${fmtDate(last.date)} : ${kgReps(last.sets)}`;
    const below = last.sets.some((x, i) => x.reps < rangeAt(ex, i)[0]) ? ' Série(s) sous leur fourchette : charge allégée.' : '';
    if (ex.mode === 'top') return { ...out, text: plan.up[0] ? `${summary}. Top set réussi : monte à ${fmtKg(s0.kg)} kg.` : `${summary}. Objectif top set : ${fmtKg(s0.kg)} kg × ${s0.reps}.${below}` };
    return { ...out, text: `${summary}. Objectif : ${kgReps(plan.sets)}.${below}` };
  }
  if (!hist.length) {
    return { kg: ex.kg, reps: ex.lo, text: ex.kg == null ? 'Première fois : trouve une charge qui laisse 1 à 2 reps en réserve.' : `Charge de départ conseillée : ${fmtKg(ex.kg)} kg.` };
  }
  const last = hist[hist.length - 1];
  const top = Math.max(...last.sets.map(x => x.kg));
  const atTop = last.sets.filter(x => x.kg === top);
  const full = atTop.length >= ex.sets && atTop.every(x => x.reps >= ex.hi);
  const verdict = last.load === 'up' ? ' (jugée trop légère)' : last.load === 'down' ? ' (jugée trop lourde)' : '';
  const summary = `${fmtDate(last.date)} : ${fmtKg(top)} kg × ${atTop.map(x => x.reps).join(', ')}${verdict}`;
  if (full) {
    return { kg: top + ex.step, reps: ex.lo, text: `${summary}. Objectif : monter à ${fmtKg(top + ex.step)} kg.` };
  }
  const minReps = Math.min(...atTop.map(x => x.reps));
  // Sous la fourchette : une rep de plus ne suffirait pas à y entrer, on allège (kgForReps, program.js).
  if (minReps < ex.lo && top > 0) {
    const kg = kgForReps(top, minReps, ex.lo, ex.step);
    return { kg, reps: ex.lo, text: `${summary}, sous la fourchette ${rangeTxt([ex.lo, ex.hi])}. Objectif : ${fmtKg(kg)} kg × ${ex.lo} pour revenir dans la fourchette.` };
  }
  const target = Math.min(ex.hi, minReps + 1);
  return { kg: top, reps: target, text: `${summary}. Objectif : ${fmtKg(top)} kg, ${target} reps sur chaque série.` };
}

// ---------- Séances ----------
function sessionId(date, name) { return `${date}_${name}`; }
// Fiche de la séance à modifier ; une séance supprimée repart de zéro (ses anciennes séries ne reviennent pas).
function sessionRec(date, name) {
  const id = sessionId(date, name), cur = db.sessions[id];
  return cur && !cur.deleted ? cur : (db.sessions[id] = { id, date, name, entries: {} });
}
function entryFor(ex, rec, sug) {
  const entry = rec?.entries?.[ex.id];
  if (entry) return entry;
  return { sets: Array.from({ length: ex.sets }, (_, i) => ({ kg: sug.sets?.[i]?.kg ?? sug.kg, reps: sug.sets?.[i]?.reps ?? sug.reps, rir: '', done: false, ...(sug.sets?.[i]?.loads ? { loads: [...sug.sets[i].loads] } : {}), ...(sug.pente != null ? { pente: sug.pente } : {}), ...(sug.vitesse != null ? { vitesse: sug.vitesse } : {}) })) };
}
function commit(date, name, ex, entry) {
  const rec = sessionRec(date, name);
  rec.entries[ex.id] = entry;
  entry.u = Date.now(); // heure de modification de l'exercice, pour la fusion (merge.js)
  rec.updatedAt = Date.now();
  rec.deleted = false;
  save();
}
function sessionVolume(rec) {
  let v = 0;
  for (const e of Object.values(rec.entries || {})) for (const x of doneSets(e)) v += setVolume(x);
  return Math.round(v);
}
function setsDone(rec) {
  return Object.values(rec?.entries || {}).reduce((n, e) => n + doneSets(e).length, 0);
}

// ---------- Chrono de séance ----------
// rec.clock = { start, end, pauseMs, pausedAt } en millisecondes ; chaque série validée garde son heure dans st.t.
// Sans « Terminer », la séance s'arrête à la dernière série validée dès qu'on n'est plus dans la séance du jour depuis 30 min.
const IDLE_MS = 30 * 60e3;
function lastSetTime(rec) {
  let t = 0;
  for (const e of Object.values(rec?.entries || {})) for (const x of e.sets || []) if (x.done && x.t > t) t = x.t;
  return t;
}
function clockLive(rec, now = Date.now()) {
  const c = rec?.clock;
  return !!(c?.start && !c.end && !c.pausedAt && rec.date === today() && now - Math.max(c.start, lastSetTime(rec)) < IDLE_MS);
}
function clockEnd(rec, now = Date.now()) {
  const c = rec.clock;
  if (c.end) return c.end;
  if (c.pausedAt) return c.pausedAt;
  return clockLive(rec, now) ? now : Math.max(c.start, lastSetTime(rec));
}
function sessionDuration(rec, now = Date.now()) {
  if (!rec?.clock?.start) return null;
  return Math.max(0, clockEnd(rec, now) - rec.clock.start - (rec.clock.pauseMs || 0));
}
// 2 287 000 ms => « 38:07 » ; plus d'une heure => « 1:02:05 »
function fmtClock(ms) {
  const s = Math.floor((ms || 0) / 1000), hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60;
  return hh ? `${hh}:${pad2(mm)}:${pad2(s % 60)}` : `${mm}:${pad2(s % 60)}`;
}
// 3 150 000 ms => « 52 min » ; 3 900 000 ms => « 1 h 05 »
function fmtMin(ms) {
  const m = Math.round(ms / 60e3);
  return m >= 60 ? `${Math.floor(m / 60)} h ${pad2(m % 60)}` : `${m} min`;
}
const fmtHour = t => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
function editClock(date, name, fn) {
  const rec = sessionRec(date, name);
  rec.clock = rec.clock || { start: null, end: null, pauseMs: 0, pausedAt: null };
  fn(rec.clock, Date.now());
  rec.clockU = rec.updatedAt = Date.now();
  rec.deleted = false;
  save();
}
// Le chrono affiché (en-tête de séance, bouton Terminer, barre du minuteur) avance chaque seconde.
setInterval(() => {
  document.querySelectorAll('[data-clock]').forEach(el => { el.textContent = fmtClock(sessionDuration(db.sessions[el.dataset.clock])); });
}, 1000);

// ---------- Minuteur de repos ----------
const timerEl = document.getElementById('timer');
let timer = null, audioCtx = null, audioStale = false;
// iOS 17+ : les bips se mélangent à la musique au lieu de la couper.
try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* non pris en charge */ }
// Sur iPhone, le son ne part que si le contexte audio a été débloqué pendant un toucher.
// Après un passage en arrière-plan, il peut rester « running » mais muet : on le recrée au toucher suivant.
function unlockAudio() {
  unlockSpeech();
  try {
    if (audioCtx && audioStale) { audioCtx.close().catch(() => {}); audioCtx = null; }
    audioStale = false;
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    // Un échantillon silencieux joué pendant le toucher termine le déblocage sur iOS.
    const src = audioCtx.createBufferSource();
    src.buffer = audioCtx.createBuffer(1, 1, 22050);
    src.connect(audioCtx.destination); src.start(0);
  } catch { /* pas d'audio */ }
}
function audioState() {
  const s = audioCtx ? audioCtx.state : 'pas encore créé';
  return `Audio : ${s}${navigator.audioSession ? `, session ${navigator.audioSession.type}` : ''}`;
}
['touchend', 'click'].forEach(ev => document.addEventListener(ev, unlockAudio, { passive: true }));
document.addEventListener('visibilitychange', () => { if (document.hidden) { audioStale = true; speechReady = false; } });
// Aperçu d'un son : « prépare-toi » à 30 s puis signal de fin (la voix a besoin de plus de temps pour parler).
function previewSound() { unlockAudio(); SOUNDS.prep(30); setTimeout(() => SOUNDS.end(), cfg.timbre === 'voix' ? 1500 : 600); }
// tone(fréquence Hz, départ s, durée s, volume, forme d'onde, options)
// Options : hold = son tenu à plein volume (plus fort qu'un son qui s'éteint), vib = [vitesse Hz, amplitude Hz] pour un trille.
function tone(freq, at, dur, vol, type = 'sine', { hold = false, vib = null } = {}) {
  if (!audioCtx) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime + at;
  o.type = type; o.frequency.value = freq; o.connect(g); g.connect(audioCtx.destination);
  // Le son le plus fort (0,45) atteint le maximum quand le curseur de volume est à 100 %.
  const peak = Math.min(1, Math.max(0.0002, vol / 0.45 * cfg.volume));
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.01);
  if (hold) { g.gain.setValueAtTime(peak, t + Math.max(0.01, dur - 0.02)); g.gain.linearRampToValueAtTime(0.0001, t + dur); }
  else g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  if (vib) {
    const lfo = audioCtx.createOscillator(), depth = audioCtx.createGain();
    lfo.frequency.value = vib[0]; depth.gain.value = vib[1]; lfo.connect(depth); depth.connect(o.frequency);
    lfo.start(t); lfo.stop(t + dur + 0.02);
  }
  o.start(t); o.stop(t + dur + 0.02);
}
// Coup de cloche : partiels inharmoniques qui s'éteignent lentement, comme une cloche de ring.
function bell(freq, at, dur) {
  [[1, 0.2], [2, 0.11], [2.76, 0.09], [5.4, 0.05]].forEach(([m, v]) => tone(freq * m, at, dur / Math.sqrt(m), v));
}
const HOLD = { hold: true };
// Chaque son définit les 4 signaux : minute, prépare-toi, top 3-2-1, fin.
const TIMBRES = {
  doux: { label: 'Doux', help: 'Bips ronds et graves, les plus discrets.',
    min: () => tone(520, 0, 0.18, 0.3),
    prep: () => { tone(660, 0, 0.16, 0.3); tone(660, 0.22, 0.16, 0.3); },
    tick: () => tone(1200, 0, 0.06, 0.35, 'triangle'),
    end: () => { tone(880, 0, 0.16, 0.4); tone(988, 0.2, 0.16, 0.4); tone(1320, 0.4, 0.5, 0.45); } },
  clair: { label: 'Clair', help: 'Bips aigus et tenus, dans la zone où le haut-parleur d\'un téléphone porte le mieux.',
    min: () => tone(1568, 0, 0.15, 0.45, 'triangle', HOLD),
    prep: () => { tone(1976, 0, 0.13, 0.45, 'triangle', HOLD); tone(1976, 0.2, 0.13, 0.45, 'triangle', HOLD); },
    tick: () => tone(2637, 0, 0.05, 0.45, 'triangle', HOLD),
    end: () => { tone(1568, 0, 0.15, 0.45, 'triangle', HOLD); tone(1976, 0.18, 0.15, 0.45, 'triangle', HOLD); tone(2637, 0.36, 0.45, 0.45, 'triangle', HOLD); } },
  alarme: { label: 'Alarme', help: 'Bip de montre digitale, sec et perçant. Le plus audible dans une salle bruyante.',
    min: () => tone(2730, 0, 0.12, 0.45, 'square', HOLD),
    prep: () => { tone(2730, 0, 0.1, 0.45, 'square', HOLD); tone(2730, 0.16, 0.1, 0.45, 'square', HOLD); },
    tick: () => tone(2730, 0, 0.04, 0.45, 'square', HOLD),
    end: () => [0, 0.12, 0.24, 0.5, 0.62, 0.74].forEach(d => tone(2730, d, 0.08, 0.45, 'square', HOLD)) },
  sifflet: { label: 'Sifflet', help: 'Coup de sifflet d\'arbitre avec trille : court, court, long.',
    min: () => tone(2400, 0, 0.2, 0.45, 'square', { hold: true, vib: [28, 180] }),
    prep: () => { tone(2400, 0, 0.16, 0.45, 'square', { hold: true, vib: [28, 180] }); tone(2400, 0.24, 0.16, 0.45, 'square', { hold: true, vib: [28, 180] }); },
    tick: () => tone(2400, 0, 0.05, 0.45, 'square', HOLD),
    end: () => { [0, 0.24].forEach(d => tone(2400, d, 0.16, 0.45, 'square', { hold: true, vib: [28, 180] })); tone(2400, 0.48, 0.7, 0.45, 'square', { hold: true, vib: [28, 180] }); } },
  cloche: { label: 'Cloche', help: 'Cloche de ring de boxe : le son résonne longtemps.',
    min: () => bell(1047, 0, 0.8),
    prep: () => { bell(1319, 0, 0.5); bell(1319, 0.25, 0.6); },
    tick: () => tone(2637, 0, 0.06, 0.45, 'triangle', HOLD),
    end: () => [0, 0.35, 0.7].forEach(d => bell(1047, d, 1.2)) },
};
// Voix : synthèse vocale de l'appareil, en français. `left` = secondes restantes du signal.
let speechReady = false;
function say(text) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR'; u.rate = 1.1; u.volume = cfg.volume;
    const v = speechSynthesis.getVoices().find(x => x.lang === 'fr-FR') || speechSynthesis.getVoices().find(x => x.lang.startsWith('fr'));
    if (v) u.voice = v;
    // Une annonce en retard (le « 3 » encore en cours) ne doit pas décaler les suivantes.
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  } catch { /* pas de synthèse vocale */ }
}
if ('speechSynthesis' in window) TIMBRES.voix = { label: 'Voix', help: 'Une voix annonce le temps restant : « encore 2 minutes », « 30 secondes », « 3, 2, 1 », « repos terminé ».',
  min: left => say(left === 60 ? 'Encore 1 minute' : `Encore ${left / 60} minutes`),
  prep: left => say(`${left} secondes`),
  tick: left => say(String(left)),
  end: () => say('Repos terminé') };
// Sur iPhone, la voix doit avoir parlé une première fois pendant un toucher pour pouvoir parler ensuite.
function unlockSpeech() {
  if (speechReady || cfg.timbre !== 'voix' || !('speechSynthesis' in window)) return;
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); speechReady = true; } catch { /* ignoré */ }
}
const timbre = () => TIMBRES[cfg.timbre] || TIMBRES.alarme;
const SOUNDS = { min: left => timbre().min(left), prep: left => timbre().prep(left), tick: left => timbre().tick(left), end: () => timbre().end() };
const SOUND_PROFILES = { off: 'Désactivé', discret: 'Discret', standard: 'Standard', complet: 'Complet' };
const SOUND_HELP = {
  off: 'Aucun son. La barre passe quand même à l\'orange les 10 dernières secondes.',
  discret: 'Un bip à 10 s, puis le signal de fin.',
  standard: 'Double bip à 30 s, tops à 3, 2, 1, puis le signal de fin.',
  complet: 'Un bip à chaque minute restante, double bip à 30 s et à 10 s, tops à 3, 2, 1, puis le signal de fin.',
};
// Signaux d'un profil pour un repos de `total` secondes : [{ left: secondes restantes, kind }]
function timerSignals(profile, total) {
  if (profile === 'off') return [];
  const ev = [];
  if (profile === 'complet') for (let m = 60; m < total; m += 60) ev.push({ left: m, kind: 'min' });
  if (profile !== 'discret' && total > 30) ev.push({ left: 30, kind: 'prep' });
  if (profile !== 'standard' && total > 10) ev.push({ left: 10, kind: 'prep' });
  if (profile !== 'discret') [3, 2, 1].forEach(left => ev.push({ left, kind: 'tick' }));
  ev.push({ left: 0, kind: 'end' });
  return ev;
}
function startTimer(seconds, label, sid) {
  unlockAudio();
  timer = { end: Date.now() + seconds * 1000, total: seconds, label, sid, played: new Set(), shown: null };
  tickTimer();
}
function stopTimer() { timer = null; renderTimer(); }
// Boutons −X / +X du bandeau (v83) : pas réglés dans Réglages › Minuteur de repos (cfg.restMinus, cfg.restPlus).
// Les signaux encore à venir après le changement peuvent rejouer ; réduire sous zéro termine le repos.
const REST_STEPS = [5, 10, 15, 30, 60];
const restStep = k => REST_STEPS.includes(cfg[k]) ? cfg[k] : (k === 'restMinus' ? 15 : 30);
function shiftTimer(sec) {
  if (!timer) return;
  const now = Date.now();
  timer.end = Math.max(now, timer.end + sec * 1000);
  timer.total = Math.max(1, timer.total + sec);
  const left = (timer.end - now) / 1000;
  for (const e of timerSignals(cfg.sound, timer.total)) if (e.left < left) timer.played.delete(e.kind + e.left);
  timer.shown = null; tickTimer();
}
function tickTimer() {
  if (!timer) return;
  const exact = (timer.end - Date.now()) / 1000;
  for (const e of timerSignals(cfg.sound, timer.total)) {
    const key = e.kind + e.left;
    if (timer.played.has(key) || exact > e.left) continue;
    timer.played.add(key);
    // Au retour d'arrière-plan, on ne rejoue pas d'un coup les signaux manqués, sauf la fin.
    if (e.kind === 'end' || exact > e.left - 1.5) SOUNDS[e.kind](e.left);
  }
  const left = Math.ceil(exact);
  if (timer.shown !== left) { timer.shown = left; renderTimer(); }
}
function renderTimer() {
  if (!timer) { timerEl.hidden = true; timerEl.className = ''; return; }
  const left = Math.ceil((timer.end - Date.now()) / 1000);
  timerEl.hidden = false;
  if (left <= 0) {
    timerEl.className = 'end';
    timerEl.replaceChildren(h('div', { class: 't' }, 'Repos terminé'), h('button', { onclick: stopTimer }, 'OK'));
    return;
  }
  timerEl.className = left <= 10 ? 'warn' : '';
  const minus = restStep('restMinus'), plus = restStep('restPlus');
  timerEl.replaceChildren(
    h('button', { class: 'gear', 'aria-label': 'Réglages du minuteur', onclick: openRestSheet }, gearIcon()),
    h('button', { 'aria-label': `Réduire le repos de ${minus} secondes`, onclick: () => shiftTimer(-minus) }, `−${minus} s`),
    h('div', { class: 't' }, `${Math.floor(left / 60)}:${pad2(left % 60)}`,
      db.sessions[timer.sid]?.clock?.start ? h('small', {}, 'Séance ', h('span', { 'data-clock': timer.sid }, fmtClock(sessionDuration(db.sessions[timer.sid])))) : null),
    h('button', { 'aria-label': `Allonger le repos de ${plus} secondes`, onclick: () => shiftTimer(plus) }, `+${plus} s`),
    h('button', { onclick: stopTimer }, 'Stop'));
}
setInterval(tickTimer, 100);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { tickTimer(); syncNow(); } });

// Écran gardé allumé pendant une séance (icône soleil, réglage cfg.awake, activé par défaut).
// L'iPhone annule la demande dès qu'on quitte l'appli : elle est refaite au retour sur l'écran de séance.
let wakeLock = null;
async function keepAwake(on = true) {
  try {
    if (on && navigator.wakeLock && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* refusé */ }
}
const inSession = () => location.hash.startsWith('#/seance/');
document.addEventListener('visibilitychange', () => { if (!document.hidden && inSession() && cfg.awake !== false) keepAwake(true); });
window.addEventListener('hashchange', () => { if (!inSession()) keepAwake(false); });
// Mode salle (v78) : seulement la séance en cours, sans barre d'onglets ni balayage entre pages.
// Activé à la main (interrupteur) ou en touchant « Commencer » / « Reprendre », désactivé à la main ou à
// « Terminer la séance ». Non mémorisé : l'appli rouverte repart en mode normal.
let salleOn = false;
function setSalle(on) {
  salleOn = on; if (!on) ui.sallePlus = null;
  document.body.classList.toggle('salle', on && inSession());
}
function salleSwitch(after, withText = true) {
  return h('button', { type: 'button', class: 'sw-salle' + (salleOn ? ' on' : ''), role: 'switch', 'aria-checked': String(salleOn), 'aria-label': 'Mode salle',
    onclick: () => { setSalle(!salleOn); toast(salleOn ? 'Mode salle : seulement la séance en cours' : 'Mode salle désactivé'); after(); } },
    withText ? h('span', { class: 'lbl' }, 'Salle') : null, h('span', { class: 'track', 'aria-hidden': 'true' }, h('span', { class: 'knob' })));
}
function awakeButton() {
  const on = cfg.awake !== false;
  return h('button', { class: 'awake' + (on ? ' on' : ''), 'aria-pressed': String(on), 'aria-label': on ? 'Écran toujours allumé : activé' : 'Écran toujours allumé : désactivé',
    onclick: e => {
      cfg.awake = !on; store(SKEY, cfg); keepAwake(cfg.awake);
      e.currentTarget.replaceWith(awakeButton());
      toast(cfg.awake ? 'L’écran reste allumé pendant la séance' : 'L’iPhone peut se mettre en veille');
    } },
    s('svg', { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
      s('circle', { cx: 12, cy: 12, r: 4 }), s('path', { d: 'M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' })));
}
// Bandeau d'information de quelques secondes en bas de l'écran.
function toast(text) {
  let el = document.getElementById('toast');
  if (!el) { el = h('div', { id: 'toast', role: 'status' }); document.body.append(el); }
  el.textContent = text; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 2500);
}

// ---------- Graphiques ----------
function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
// series : [{name, cls, markers, points: [{t, v, label}]}] ; la 1re série pilote le survol.
// opt.target : ligne d'objectif en pointillés (comprise dans l'échelle) ; opt.color : couleur des séries.
function lineChart(series, unit, opt = {}) {
  const pts = series.flatMap(x => x.points);
  if (!pts.length) return h('p', { class: 'muted' }, 'Pas encore de données.');
  const W = 340, H = 200, m = { l: 40, r: 14, t: 14, b: 26 };
  let x0 = Math.min(...pts.map(p => p.t)), x1 = Math.max(...pts.map(p => p.t));
  if (x0 === x1) { x0 -= 864e5 * 3; x1 += 864e5 * 3; }
  const vals = pts.map(p => p.v).concat(opt.target != null ? [opt.target] : []);
  let y0 = Math.min(...vals), y1 = Math.max(...vals);
  const span = y1 - y0 || Math.max(1, y1 * 0.05);
  y0 -= span * 0.2; y1 += span * 0.2;
  const step = niceStep((y1 - y0) / 4);
  const ticks = [];
  for (let v = Math.ceil(y0 / step) * step; v <= y1 + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  const X = t => m.l + (t - x0) / (x1 - x0) * (W - m.l - m.r);
  const Y = v => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Graphique' });
  for (const v of ticks) {
    svg.append(s('line', { class: 'grid', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }),
      s('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmtKg(v)));
  }
  svg.append(s('line', { class: 'axis', x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b }));
  if (opt.target != null) svg.append(s('line', { class: 'target', x1: m.l, x2: W - m.r, y1: Y(opt.target), y2: Y(opt.target) }),
    s('text', { class: 'target-l', x: W - m.r, y: Y(opt.target) - 5, 'text-anchor': 'end' }, `objectif ${fmtKg(opt.target)}`));
  const dates = [...new Set(pts.map(p => p.t))].sort((a, b) => a - b);
  const xt = dates.length <= 2 ? dates : [dates[0], dates[Math.floor(dates.length / 2)], dates[dates.length - 1]];
  xt.forEach((t, i) => svg.append(s('text', { x: X(t), y: H - 8, 'text-anchor': i === 0 && xt.length > 1 ? 'start' : i === xt.length - 1 && xt.length > 1 ? 'end' : 'middle' }, fmtDate(ymd(new Date(t))))));
  for (const ser of [...series].reverse()) { // la série principale est dessinée en dernier, donc au-dessus
    const sorted = [...ser.points].sort((a, b) => a.t - b.t);
    if (ser.line !== false && sorted.length > 1) svg.append(s('polyline', { class: 'line', points: sorted.map(p => `${X(p.t)},${Y(p.v)}`).join(' ') }));
    for (const p of sorted) svg.append(s('circle', { class: 'dot' + (ser.raw ? ' raw' : '') + (ser.cls ? ' ' + ser.cls : ''), cx: X(p.t), cy: Y(p.v), r: ser.raw ? 3 : 4 }));
  }
  const cross = s('line', { class: 'cross', y1: m.t, y2: H - m.b, visibility: 'hidden' });
  svg.append(cross);
  const wrap = h('div', { class: 'chart', style: opt.color ? `--series-1:${opt.color}` : null }, svg);
  const tip = h('div', { class: 'tip', hidden: true });
  wrap.append(tip);
  // opt.tipAll : le survol montre aussi les points des autres séries (ajouts sur la courbe de 1RM).
  const lead = opt.tipAll || !series[0].points.length ? pts : series[0].points;
  const move = ev => {
    const r = svg.getBoundingClientRect();
    const vx = (ev.clientX - r.left) / r.width * W;
    let best = lead[0];
    for (const p of lead) if (Math.abs(X(p.t) - vx) < Math.abs(X(best.t) - vx)) best = p;
    cross.setAttribute('x1', X(best.t)); cross.setAttribute('x2', X(best.t)); cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.textContent = `${fmtDate(ymd(new Date(best.t)))} : ${fmtKg(best.v)} ${unit}${best.label ? ' (' + best.label + ')' : ''}`;
    const left = X(best.t) / W * r.width + 8;
    tip.style.left = Math.min(Math.max(left, 70), r.width - 70) + 'px';
    tip.style.top = (Y(best.v) / H * r.height + 8) + 'px';
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  if (series.length > 1) {
    wrap.append(h('div', { class: 'legend' }, series.map(x => h('span', {}, h('i', { style: x.cls === 'out' ? 'background:var(--card);box-shadow:inset 0 0 0 2px var(--ink-2)' : `background:${x.raw ? 'var(--muted)' : 'var(--series-1)'}` }), x.name))));
  }
  return wrap;
}

// ---------- Vues ----------
let ui = { active: undefined }; // undefined = pas encore choisi, null = tout replié
function setTab(name) {
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === name));
  const corps = document.querySelector('#tabs a[data-tab="corps"]');
  corps?.classList.toggle('due', remShown()); // pastille du rappel mensurations
  corps?.setAttribute('href', corpsHref()); // l'onglet Corps rouvre la dernière rubrique (Mesures ou Nutrition)
}
function nextTrainingDay() {
  for (let i = 1; i <= 7; i++) {
    const d = new Date(); d.setDate(d.getDate() + i);
    const n = programFor(ymd(d)).days[d.getDay()];
    if (n) return { day: JOURS[d.getDay()], name: n };
  }
}
function weekStart() {
  const d = new Date(); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return ymd(d);
}

// ---------- Adhérence au programme ----------
// Score d'une semaine et liste des écarts : calcul commun avec le dashboard (adherenceWeek, program.js).
const addDays = (d, n) => { const x = parseYmd(d); x.setDate(x.getDate() + n); return ymd(x); };
const adherence = (ws, upTo) => adherenceWeek(db.sessions, programFor, ws, upTo, today(), id => EXERCISES[id]);
// Semaines complètes d'affilée à 80 % ou plus, avant la semaine en cours.
function adherenceStreak() {
  const first = Object.values(db.sessions).filter(r => !r.deleted && setsDone(r) > 0).map(r => r.date).sort()[0];
  let n = 0;
  for (let ws = addDays(weekStart(), -7); first && addDays(ws, 6) >= first && n < 52; ws = addDays(ws, -7)) {
    const a = adherence(ws, addDays(ws, 6));
    if (a.score == null || a.score < 80) break;
    n++;
  }
  return n;
}
const adhColor = s => s == null ? 'var(--grid)' : s >= 85 ? 'var(--good)' : s >= 60 ? 'var(--warn)' : 'var(--bad)';
// Anneau autour du compteur de séances : remplissage et couleur = score d'adhérence.
function adherenceRing(label, score) {
  const r = 29, len = 2 * Math.PI * r;
  return s('svg', { viewBox: '0 0 70 70', class: 'adh-ring', 'aria-hidden': 'true' },
    s('circle', { cx: 35, cy: 35, r, fill: 'none', stroke: 'var(--field)', 'stroke-width': 6 }),
    score ? s('circle', { cx: 35, cy: 35, r, fill: 'none', stroke: adhColor(score), 'stroke-width': 6, 'stroke-linecap': 'round', 'stroke-dasharray': `${len * score / 100} ${len}`, transform: 'rotate(-90 35 35)' }) : null,
    s('text', { x: 35, y: 41, 'text-anchor': 'middle' }, label));
}
// Écarts d'un critère (adherenceWeek, program.js) : au plus 5 lignes, la plus récente en haut,
// chacune avec un lien vers la séance (exercice déplié).
const gapDay = d => `${JOURS[parseYmd(d).getDay()]} ${parseYmd(d).getDate()}`;
function gapText(g) {
  if (g.type === 'seance') return [`${g.name} non faite`, `prévue ${gapDay(g.date)}`];
  if (g.type === 'jour') return [g.name, g.plannedDate ? `faite ${gapDay(g.date)} au lieu de ${gapDay(g.plannedDate)}` : `faite ${gapDay(g.date)}, hors des jours prévus`];
  if (g.type === 'series') return [g.exName, `${g.name}, ${gapDay(g.date)} : ${g.done} série${g.done > 1 ? 's' : ''} sur ${g.of}`];
  const reps = [...new Set(g.sets.map(x => x.reps))].join(', '), kgs = [...new Set(g.sets.map(x => fmtKg(x.kg)))];
  const ranges = [...new Set(g.sets.map(x => rangeTxt(x.range)))].join(' / '), n = g.sets.length;
  return [`${g.exName} ${g.dir < 0 ? '↓' : '↑'}`, `${g.name}, ${gapDay(g.date)} : ${n} série${n > 1 ? 's' : ''} à ${reps} reps${kgs.length === 1 ? ` (${kgs[0]} kg)` : ''}, prévu ${ranges}. ${g.dir < 0 ? 'Charge trop lourde ?' : 'La charge montera à la prochaine séance.'}`];
}
function gapList(gaps) {
  if (!gaps.length) return null;
  const go1 = g => () => { ui.openEx = g.exId; location.hash = `#/seance/${encodeURIComponent(g.name)}/${g.date}`; };
  return h('div', { class: 'gaps' }, gaps.slice(0, 5).map(g => {
    const [t, sub] = gapText(g);
    return h('div', { class: 'gap' + (g.dir > 0 ? ' up' : '') }, h('b', {}, t), h('span', { class: 'sub' }, sub),
      g.type === 'seance' ? null : h('button', { class: 'linkbtn', onclick: go1(g) }, 'Voir la séance ›'));
  }), gaps.length > 5 ? h('span', { class: 'sub' }, `et ${gaps.length - 5} autre${gaps.length > 6 ? 's' : ''}`) : null);
}
// Détail de l'adhérence, déplié sous les tuiles du haut de la page Séance, avec les écarts sous chaque critère.
function adherenceDetails(a) {
  const streak = adherenceStreak();
  const line = (name, v, txt) => h('div', { class: 'adh-row' },
    h('span', {}, h('b', {}, name), h('small', {}, txt)), h('span', { class: 'adh-v', style: `color:${adhColor(v)}` }, v == null ? '–' : `${v} %`));
  return h('div', { class: 'card adh-det' },
    line('Séries', a.series, a.planned ? `${a.done} sur ${a.planned} prévues à date` : 'rien de prévu pour l\'instant'),
    gapList(a.gaps.filter(g => g.type === 'seance' || g.type === 'series')),
    line('Jours', a.jours, a.nRecs ? `${a.onDay} séance${a.onDay > 1 ? 's' : ''} sur ${a.nRecs} au jour prévu (± 1 jour)` : 'aucune séance faite'),
    gapList(a.gaps.filter(g => g.type === 'jour')),
    line('Reps', a.reps, a.ranged ? `${a.inRange} série${a.inRange > 1 ? 's' : ''} sur ${a.ranged} pas sous la fourchette` : 'aucune série validée'),
    gapList(a.gaps.filter(g => g.type === 'reps')),
    h('div', { class: 'adh-row total' }, h('b', {}, 'Score'), h('span', { class: 'adh-v', style: `color:${adhColor(a.score)}` }, a.score == null ? '–' : `${a.score} %`)),
    h('p', { class: 'sub' }, `Constance : ${streak ? `${plural(streak, 'semaine')} d'affilée à 80 % ou plus` : 'pas encore de semaine complète à 80 % ou plus'}. Score = moyenne des trois critères à date ; un jour de repos ou une séance pas encore commencée ne compte pas. Vert à partir de 85 %, orange de 60 à 84 %, rouge en dessous.`));
}

function viewHome() {
  setTab('home');
  const now = new Date();
  const prog = programFor(today());
  const todayName = prog.days[now.getDay()];
  const recs = Object.values(db.sessions).filter(r => !r.deleted && setsDone(r) > 0).sort((a, b) => b.date.localeCompare(a.date));
  const ws = weekStart();
  const weekRecs = recs.filter(r => r.date >= ws);
  const weekDone = weekRecs.length, weekDup = weekDone - new Set(weekRecs.map(r => r.name)).size;
  const todayRec = todayName && db.sessions[sessionId(today(), todayName)];
  const nxt = nextTrainingDay();
  const adh = adherence(ws, today());

  // Toucher la carte du jour (hors bouton) déplie ou replie la liste des autres séances, juste dessous.
  const toggleMore = ev => { if (ev.target.closest('a')) return; ui.homeMore = !ui.homeMore; ui.homeAdh = false; viewHome(); };
  const more = h('div', { class: 'more' }, h('span', {}, 'Autre séance'), h('span', { 'aria-hidden': 'true' }, ui.homeMore ? '⌃' : '›'));
  const hero = todayName
    ? h('div', { class: 'card hero', onclick: toggleMore, role: 'button', 'aria-expanded': String(!!ui.homeMore) },
      h('div', { class: 'sub' }, `Aujourd'hui, ${JOURS[now.getDay()]}`),
      h('h1', {}, todayName),
      h('div', { class: 'sub' }, `${prog.sessions[todayName].length} exercices${todayRec ? ` · ${setsDone(todayRec)} séries faites` : ''}`),
      h('div', { style: 'height:12px' }),
      h('a', { class: 'btn', href: `#/seance/${encodeURIComponent(todayName)}/${today()}`, onclick: () => { salleOn = true; } }, todayRec ? 'Reprendre' : 'Commencer'),
      more)
    : h('div', { class: 'card hero', onclick: toggleMore, role: 'button', 'aria-expanded': String(!!ui.homeMore) },
      h('div', { class: 'sub' }, `Aujourd'hui, ${JOURS[now.getDay()]}`),
      h('h1', {}, 'Jour de repos'),
      h('div', { class: 'sub' }, `Prochaine séance : ${nxt.day}, ${nxt.name}.`),
      more);

  // Interrupteur du mode salle, sur la ligne du titre comme dans la séance : ouvre la séance du jour
  // (un jour de repos, la prochaine séance prévue).
  const salleTarget = todayName || nxt?.name;
  mount(
    h('div', { class: 'salle-title home' }, h('h1', {}, 'Séance'),
      h('div', { class: 'row' }, syncChip(), salleTarget ? salleSwitch(() => { if (salleOn) go(`#/seance/${encodeURIComponent(salleTarget)}/${today()}`); else viewHome(); }) : null)),
    remindBanner(true),
    stepsCard(),
    // Carte du jour et compteur de la semaine côte à côte (poids dans Corps, séances passées dans Historique).
    // L'anneau autour du compteur montre l'adhérence au programme ; un toucher déplie son détail sous les tuiles
    // (un seul dépliage à la fois : il referme « Autre séance »).
    h('div', { class: 'home-top' }, hero, h('button', { class: 'card week', onclick: () => { ui.homeAdh = !ui.homeAdh; ui.homeMore = false; viewHome(); }, 'aria-expanded': String(!!ui.homeAdh), 'aria-label': `Cette semaine, adhérence ${adh.score ?? 'non calculée'}` },
      h('div', { class: 'sub' }, 'Cette semaine'), adherenceRing(`${weekDone}/${Object.values(prog.days).filter(Boolean).length}`, adh.score),
      h('div', { class: 'sub' }, adh.score == null ? 'adhérence –' : `adhérence ${adh.score} %`, weekDup ? [h('br'), `dont ${weekDup} en double`] : null),
      h('div', { class: 'more' }, h('span', {}, 'Détails'), h('span', { 'aria-hidden': 'true' }, ui.homeAdh ? '⌃' : '›')))),
    // Séances déjà faites cette semaine : grisées avec le(s) jour(s), mais toujours ouvrables.
    !ui.homeMore ? null : h('div', { class: 'grid2' }, Object.keys(prog.sessions).map(n => {
      const days = weekRecs.filter(r => r.name === n).map(r => r.date).sort().map(d => JOURS[parseYmd(d).getDay()]);
      return h('a', { class: 'btn secondary' + (days.length ? ' done' : ''), href: `#/seance/${encodeURIComponent(n)}/${today()}` }, n,
        days.length ? h('small', {}, `✓ ${days.join(', ')}`) : null);
    })),
    ui.homeAdh ? adherenceDetails(adh) : null,
    muscleWeekCard());
}

// Série en mode Perso : une case de charge par rep (pré-remplie d'après le programme), « Reps faites »
// pour une série arrêtée avant la fin, une validation par série. Série validée : cases figées, « Modifier » la rouvre.
function persoSetBlock(ex, entry, st, i, dev, save1, onValidated, redraw) {
  if (!Array.isArray(st.loads)) st.loads = isPerso(ex) && loadsAt(ex, i) ? [...loadsAt(ex, i)] : Array.from({ length: st.reps || 1 }, () => st.kg ?? null);
  const n = st.loads.length, made = st.done ? Math.min(n, st.reps || n) : n;
  const status = st.done ? (st.reps < n ? h('span', { class: 'st lo' }, `↓ arrêtée après la rep ${st.reps}`) : h('span', { class: 'st ok' }, '✓ complète')) : h('span', { class: 'st' }, 'à faire');
  const headRow = h('div', { class: 'pset-head' }, h('b', {}, `Série ${i + 1}`), status,
    st.done ? h('button', { class: 'linkbtn', onclick: () => { st.done = false; delete st.t; save1(); redraw(); } }, 'Modifier') : null);
  const grid = h('div', { class: 'pset-grid', style: `grid-template-columns:repeat(${Math.min(n, 6)}, minmax(0, 1fr))` });
  const inputs = [];
  if (!st.done) {
    st.loads.forEach((v, j) => {
      const inp = h('input', { type: 'text', inputmode: 'decimal', value: v == null ? '' : fmtKg(v), 'aria-label': `Série ${i + 1}, rep ${j + 1}, kg`, placeholder: 'kg' });
      inp.addEventListener('input', () => inp.classList.remove('err'));
      inp.addEventListener('change', () => { st.loads[j] = num(inp.value); persoSync(st); save1(); });
      inputs.push(inp);
      grid.append(h('label', { class: 'pcell' }, h('small', {}, `r${j + 1}`), inp));
    });
  } else {
    st.loads.forEach((v, j) => grid.append(h('span', { class: 'pcell val' + (j >= made ? ' off' : '') }, v == null ? '–' : fmtKg(v))));
  }
  const block = h('div', { class: 'pset' + (st.done ? ' done' : '') }, headRow, grid);
  if (st.done) return block;
  const sel = h('select', { 'aria-label': `Reps faites, série ${i + 1}` },
    [h('option', { value: String(n), selected: !(st.reps > 0 && st.reps < n) }, `Série complète (${n})`),
      ...Array.from({ length: n - 1 }, (_, k) => h('option', { value: String(k + 1), selected: st.reps === k + 1 }, `Arrêtée après la rep ${k + 1}`))]);
  sel.addEventListener('change', () => { st.reps = Number(sel.value); persoSync(st); save1(); });
  const warn = h('div', { class: 'set-warn', role: 'alert', hidden: true });
  const go = h('button', { class: 'btn small pset-go', onclick: () => {
    inputs.forEach((inp, j) => { st.loads[j] = num(inp.value); });
    st.reps = Number(sel.value);
    const miss = inputs.slice(0, st.reps).filter((inp, j) => typeof st.loads[j] !== 'number' || st.loads[j] < 0);
    if (miss.length) {
      miss.forEach(inp => inp.classList.add('err'));
      warn.textContent = 'Indique la charge de chaque rep faite avant de valider (0 si c\'est au poids du corps).';
      warn.hidden = false; miss[0].focus();
      return;
    }
    persoSync(st); st.done = true; st.t = Date.now();
    save1(); onValidated(); redraw();
  } }, `✓ Valider la série ${i + 1}`);
  block.append(h('label', { class: 'pset-reps' }, 'Reps faites', sel), warn, go);
  return block;
}

function viewSession(name, date) {
  setTab('home');
  const id = sessionId(date, name);
  // Exercices du programme actif à la date de la séance, plus ceux déjà saisis qui n'y sont plus (séance commencée avant un changement).
  const planned = programFor(date).sessions[name] || [];
  const rec = db.sessions[id]?.deleted ? undefined : db.sessions[id]; // séance supprimée : page vierge
  // Remplacements pour cette séance (rec.swaps = { prévu: remplaçant }) : le remplaçant garde le nombre de séries prévu
  // (moins celles déjà faites sur l'exercice prévu) avec sa propre fourchette et son propre repos.
  const list = [];
  for (const ex of planned) {
    const to = rec?.swaps?.[ex.id] && EXERCISES[rec.swaps[ex.id]];
    if (!to) { list.push(ex); continue; }
    const k = doneSets(rec.entries?.[ex.id]).length;
    if (k) list.push({ ...ex, sets: k, stoppedFor: to.name });
    list.push({ ...to, sets: Math.max(1, ex.sets - k), swapOf: ex });
  }
  // Exercices hors programme : compléments ajoutés pendant la séance (entry.extra) ou restes d'un ancien programme.
  list.push(...Object.keys(rec?.entries || {}).filter(x => !list.some(e => e.id === x) && EXERCISES[x])
    .map(x => rec.entries[x].extra ? { ...EXERCISES[x], extra: true } : EXERCISES[x]));
  if (!list.length) return go('#/');
  if (cfg.awake !== false) keepAwake(true);
  const total = list.reduce((n, ex) => n + ex.sets, 0);
  const sugs = Object.fromEntries(list.map(ex => [ex.id, suggest(ex, id, sugKind(ex))]));
  if (ui.openEx) { ui.active = ui.openEx; ui.openEx = null; } // lien « Voir la séance » d'un écart
  if (ui.active && !list.some(ex => ex.id === ui.active)) ui.active = undefined;
  if (ui.active === undefined) {
    const first = list.find(ex => doneSets(rec?.entries?.[ex.id]).length < ex.sets);
    ui.active = first ? first.id : null;
  }

  const redraw = () => { const y = window.scrollY; viewSession(name, date); window.scrollTo(0, y); };
  const prs = Object.fromEntries(list.map(ex => [ex.id, prTarget(ex, sugs[ex.id], id, rec?.entries?.[ex.id])]));

  const cards = list.map(ex => {
    const entry = entryFor(ex, rec, sugs[ex.id]);
    const nDone = doneSets(entry).length;
    const open = ui.active === ex.id;
    // Séries validées hors de leur fourchette (setDev, program.js) : flèche à côté des reps, pastille sur la carte.
    const devs = entry.sets.map((x, i) => x.done ? setDev(ex, i, x.reps) : 0);
    const nLo = devs.filter(d => d < 0).length, nHi = devs.filter(d => d > 0).length;
    const devTags = [nLo ? h('span', { class: 'dev-tag lo' }, `${nLo} hors fourchette`) : null, nHi ? h('span', { class: 'dev-tag hi' }, `${nHi} au-dessus`) : null];
    const head = h('button', { class: 'ex-head', onclick: () => { ui.active = open ? null : ex.id; redraw(); } },
      h('div', { class: 'grow' }, h('h3', {}, ex.name, ex.extra ? h('span', { class: 'extra-tag' }, '+ Complément') : null, perSet(ex) ? h('span', { class: 'mode-tag' }, SET_MODES[ex.mode]) : null, prs[ex.id] ? h('span', { class: 'pr-tag' }, 'PR') : null, devTags), h('div', { class: 'sub' }, isCardio(ex) ? `${ex.lo === ex.hi ? ex.lo : `${ex.lo} à ${ex.hi}`} min${cardioNote(ex) ? ' · ' + cardioNote(ex) : ''}` : isPerso(ex) ? `${persoRepsTxt(ex)} · charge par rep${ex.note ? ' · ' + ex.note : ''}` : `${repsLabel(ex)}${ex.note ? ' · ' + ex.note : ''}`),
        ex.swapOf ? h('span', { class: 'swaptag' }, `⇄ à la place de ${ex.swapOf.name}`) : ex.stoppedFor ? h('span', { class: 'swaptag' }, `⇄ arrêté, suite avec ${ex.stoppedFor}`) : null),
      h('span', { class: 'count' }, `${nDone}/${entry.sets.length}`));
    const card = h('div', { class: 'card' + (nDone >= ex.sets ? ' done' : '') + (open ? ' open' : '') + (ui.sallePlus === ex.id ? ' plus' : ''), 'data-ex': ex.id },
      h('div', { class: 'ex-top' }, head, h('button', { class: 'qbtn', 'aria-label': `Fiche de l'exercice ${ex.name}`, onclick: () => openFiche(ex, id) }, '?')));
    if (!open) return card;
    card.append(h('div', { class: 'hint' }, sugs[ex.id].text));
    // Exercice fait hors programme depuis sa dernière séance prévue : rappel qu'il n'a pas compté pour la progression.
    const ign = sugs[ex.id].ignored;
    if (ign) card.append(h('div', { class: 'ign-note' }, s('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('circle', { cx: 8, cy: 8, r: 6.5 }), s('path', { d: 'M8 7v4.2M8 4.6v.2' })),
      h('span', {}, `${ign.last.origin === 'swap' ? 'Le remplacement' : 'Le complément'} du ${fmtDate(ign.last.date)} (${ign.last.name}, ${setsShort(ign.last.sets)})${ign.n > 1 ? ` et ${ign.n - 1} autre${ign.n > 2 ? 's' : ''}` : ''} ${ign.n > 1 ? 'ne sont' : 'n\'est'} pas pris en compte : seules les séances où l'exercice est au programme font progresser la charge.`)));
    // Après une série validée : chrono, minuteur de repos, passage à l'exercice suivant quand tout est fait.
    const onValidated = () => {
      const c = db.sessions[id].clock;
      if (!c?.start || c.end || c.pausedAt) editClock(date, name, (k, now) => {
        if (!k.start) k.start = now;
        if (k.pausedAt) { k.pauseMs += now - k.pausedAt; k.pausedAt = null; }
        k.end = null;
      });
      if (ex.rest > 0) startTimer(ex.rest, ex.name, id);
      if (doneSets(entry).length >= entry.sets.length) {
        const idx = list.indexOf(ex);
        const nxt = list.slice(idx + 1).find(e => doneSets(db.sessions[id]?.entries?.[e.id]).length < e.sets);
        ui.active = nxt ? nxt.id : null;
      }
    };
    if (isPerso(ex) && !isCardio(ex)) entry.sets.forEach((st, i) => card.append(persoSetBlock(ex, entry, st, i, devs[i], () => commit(date, name, ex, entry), onValidated, redraw)));
    else card.append(isCardio(ex)
      // Libellés communs à l'appli et au dashboard : Durée (min), Pente (%), Vitesse (km/h) ; sur deux lignes s'il y en a plusieurs.
      ? (multi => h('div', { class: 'set cardio' + (hasSlope(ex) ? ' slope' : '') + (hasSpeed(ex) ? ' speed' : '') }, h('span'),
        h('span', { class: 'head' }, 'Durée', multi ? h('br') : ' ', '(min)'),
        hasSlope(ex) ? h('span', { class: 'head' }, 'Pente', h('br'), '(%)') : null,
        hasSpeed(ex) ? h('span', { class: 'head' }, 'Vitesse', h('br'), '(km/h)') : null, h('span')))(hasSlope(ex) || hasSpeed(ex))
      : h('div', { class: 'set' + (perSet(ex) ? ' ps' : '') }, h('span'), h('span', { class: 'head' }, 'kg'), h('span', { class: 'head' }, 'reps'), h('span', { class: 'head' }, 'réserve'), h('span')));
    // Séries de la dernière séance de cet exercice : chaque valeur qui en diffère (même numéro de série)
    // s'affiche en orange avec l'écart, pour voir ce qui change et fait un éventuel record.
    const prevSets = sugs[ex.id].prev || [];
    if (!isPerso(ex) || isCardio(ex)) entry.sets.forEach((st, i) => {
      const save1 = () => commit(date, name, ex, entry);
      const kgIn = h('input', { type: 'text', inputmode: 'decimal', value: st.kg == null ? '' : fmtKg(st.kg), 'aria-label': 'Charge en kg' });
      const repIn = h('input', { type: 'text', inputmode: 'numeric', value: st.reps == null ? '' : String(st.reps), 'aria-label': 'Répétitions' });
      const dKg = h('span', { class: 'dlt', 'aria-hidden': 'true' }), dReps = h('span', { class: 'dlt', 'aria-hidden': 'true' });
      // Cardio : minutes (dans reps, la charge reste 0) et, pour la marche inclinée, la pente (st.pente) et la vitesse (st.vitesse).
      const cardio = isCardio(ex), slope = cardio && hasSlope(ex), speed = cardio && hasSpeed(ex);
      if (cardio) repIn.setAttribute('aria-label', 'Durée en minutes');
      const penteIn = slope ? h('input', { type: 'text', inputmode: 'numeric', value: st.pente == null ? '' : String(st.pente), 'aria-label': 'Pente en %' }) : null;
      const dPente = h('span', { class: 'dlt', 'aria-hidden': 'true' });
      const vitIn = speed ? h('input', { type: 'text', inputmode: 'decimal', value: st.vitesse == null ? '' : fmtKg(st.vitesse), 'aria-label': 'Vitesse en km/h' }) : null;
      const dVit = h('span', { class: 'dlt', 'aria-hidden': 'true' });
      const markDiff = () => {
        for (const [input, d, key] of [[kgIn, dKg, 'kg'], [repIn, dReps, 'reps'], ...(penteIn ? [[penteIn, dPente, 'pente']] : []), ...(vitIn ? [[vitIn, dVit, 'vitesse']] : [])]) {
          const v = num(input.value), ref = prevSets[i]?.[key];
          const diff = v != null && ref != null ? Math.round((v - ref) * 100) / 100 : 0;
          input.classList.toggle('chg', !!diff);
          d.textContent = diff ? `${diff > 0 ? '+' : '−'}${fmtKg(Math.abs(diff))}` : '';
        }
      };
      markDiff();
      // Validation refusée (charge ou reps manquantes) : la case vide passe en rouge, un message dit quoi faire.
      const warn = h('div', { class: 'set-warn', role: 'alert', hidden: true });
      const clearWarn = () => { if (num(kgIn.value) != null) kgIn.classList.remove('err'); if (num(repIn.value) > 0) repIn.classList.remove('err'); if (!kgIn.matches('.err') && !repIn.matches('.err')) warn.hidden = true; };
      kgIn.addEventListener('input', clearWarn); repIn.addEventListener('input', clearWarn);
      kgIn.addEventListener('change', () => { st.kg = num(kgIn.value); save1(); markDiff(); });
      repIn.addEventListener('change', () => { st.reps = num(repIn.value); save1(); markDiff(); });
      if (penteIn) penteIn.addEventListener('change', () => { st.pente = num(penteIn.value); save1(); markDiff(); });
      if (vitIn) vitIn.addEventListener('change', () => { st.vitesse = num(vitIn.value); save1(); markDiff(); });
      const bump = (input, key, delta, min) => () => {
        const cur = num(input.value) ?? (key === 'kg' ? (ex.kg ?? 0) : 0);
        const nv = Math.max(min, Math.round((cur + delta) * 100) / 100);
        st[key] = nv; input.value = key === 'kg' || key === 'vitesse' ? fmtKg(nv) : String(nv); save1(); markDiff(); clearWarn();
      };
      const rir = h('select', { class: 'rir', 'aria-label': 'Répétitions en réserve' },
        ['', '0', '1', '2', '3', '4'].map(v => h('option', { value: v, selected: String(st.rir) === v }, v === '' ? '–' : v)));
      rir.addEventListener('change', () => { st.rir = rir.value; save1(); });
      const chk = h('button', { class: 'check' + (st.done ? ' on' : ''), 'aria-label': 'Série faite', onclick: () => {
        st.kg = cardio ? 0 : num(kgIn.value); st.reps = num(repIn.value);
        if (penteIn) st.pente = num(penteIn.value);
        if (vitIn) st.vitesse = num(vitIn.value);
        st.done = !st.done;
        if (st.done && !(st.reps > 0 && st.kg != null)) {
          st.done = false;
          kgIn.classList.toggle('err', st.kg == null); repIn.classList.toggle('err', !(st.reps > 0));
          warn.textContent = st.kg == null ? 'Indique la charge avant de valider (0 si c\'est au poids du corps).' : cardio ? 'Indique le nombre de minutes avant de valider.' : 'Indique le nombre de reps avant de valider.';
          warn.hidden = false;
          (st.kg == null ? kgIn : repIn).focus();
          return;
        }
        if (st.done) st.t = Date.now(); else delete st.t;
        commit(date, name, ex, entry);
        // Le chrono démarre seul à la première série validée ; une série validée après « Terminer » rouvre la séance.
        // Cardio : pas de repos, pas de minuteur (rest = 0).
        if (st.done) onValidated();
        redraw();
      } }, st.done ? '✓' : '○');
      // Série hors fourchette : flèche sous le numéro de série (à côté des reps, elle masquerait le chiffre sur 360 px).
      const dev = devs[i], flag = dev ? h('small', { class: 'flag ' + (dev < 0 ? 'lo' : 'hi'), title: dev < 0 ? 'Sous la fourchette' : 'Au-dessus de la fourchette' }, dev < 0 ? '↓' : '↑') : null;
      const repStep = h('div', { class: 'stepper' }, h('button', { onclick: bump(repIn, 'reps', -1, 0) }, '−'), h('div', { class: 'val' }, repIn, dReps), h('button', { onclick: bump(repIn, 'reps', 1, 0) }, '+'));
      // Juste après une série sous sa fourchette, un mot sous la série tant que la suivante n'est pas validée.
      const [lo, hi] = rangeAt(ex, i), lastDone = devs[i] < 0 && i + 1 < entry.sets.length && !entry.sets[i + 1].done && entry.sets.slice(0, i + 1).every(x => x.done);
      const devMsg = lastDone ? h('div', { class: 'dev-msg' }, `↓ ${st.reps} reps, sous la fourchette ${rangeTxt([lo, hi])}. Si c'est la charge, baisse-la d'un cran ou touche « Lourd ».`) : null;
      card.append(cardio
        ? h('div', { class: 'set cardio' + (slope ? ' slope' : '') + (speed ? ' speed' : '') }, h('span', { class: 'n' }, i + 1), repStep,
          slope ? h('div', { class: 'stepper' }, h('button', { onclick: bump(penteIn, 'pente', -1, 0) }, '−'), h('div', { class: 'val' }, penteIn, dPente), h('button', { onclick: bump(penteIn, 'pente', 1, 0) }, '+')) : null,
          speed ? h('div', { class: 'stepper' }, h('button', { onclick: bump(vitIn, 'vitesse', -0.5, 0) }, '−'), h('div', { class: 'val' }, vitIn, dVit), h('button', { onclick: bump(vitIn, 'vitesse', 0.5, 0) }, '+')) : null, chk)
        // Fourchettes par série : celle de la série s'affiche sous son numéro.
        : h('div', { class: 'set' + (perSet(ex) ? ' ps' : '') },
          h('span', { class: 'n' }, i + 1, perSet(ex) ? h('small', { class: 'rg' }, rangeTxt(rangeAt(ex, i))) : null, flag),
          h('div', { class: 'stepper' }, h('button', { onclick: bump(kgIn, 'kg', -ex.step, 0) }, '−'), h('div', { class: 'val' }, kgIn, dKg), h('button', { onclick: bump(kgIn, 'kg', ex.step, 0) }, '+')),
          repStep, rir, chk), warn, devMsg || '');
    });
    // Jugement de la charge : une seule flèche cochée à la fois, on la décoche en la touchant de nouveau. Aucun effet sur les charges proposées.
    const mark = kind => () => { entry.load = entry.load === kind ? null : kind; commit(date, name, ex, entry); redraw(); };
    // La rangée commence sous le bord gauche des boutons kg (colonne numéro 14 px + écart 4 px) et tout y fait 40 px de haut.
    const actRow = 'margin-top:8px;gap:6px;align-items:stretch;padding-left:18px';
    // Mode salle : réserve, boutons, ressenti et commentaire repliés derrière « Plus » (classe ex-more, style.css).
    const plus = ui.sallePlus === ex.id;
    card.append(h('button', { class: 'linkbtn salle-plus', 'aria-expanded': String(plus), onclick: () => { ui.sallePlus = plus ? null : ex.id; redraw(); } },
      plus ? 'Moins ‹' : 'Plus : réserve, commentaire, remplacer ›'));
    card.append(h('div', { class: 'row ex-more', style: actRow + ';flex-wrap:wrap' },
      h('button', { class: 'btn secondary small tight', onclick: () => { const last = entry.sets[entry.sets.length - 1]; const pl = last && (last.loads || (isPerso(ex) ? loadsAt(ex, entry.sets.length - 1) : null)); entry.sets.push({ kg: last?.kg ?? null, reps: pl ? pl.length : last?.reps ?? null, rir: '', done: false, ...(pl ? { loads: [...pl] } : {}) }); commit(date, name, ex, entry); redraw(); } }, '+ Série'),
      entry.sets.length > 1 ? h('button', { class: 'btn secondary small tight', onclick: () => { entry.sets.pop(); commit(date, name, ex, entry); redraw(); } }, '− Série') : null,
      h('a', { class: 'btn secondary small tight', href: `#/ex/${ex.id}` }, 'Historique'),
      planned.includes(ex) && nDone < ex.sets ? h('button', { class: 'btn secondary small tight', onclick: () => openSwap(ex, id, list.map(e => e.id), to => {
        swapExercise(date, name, ex, to); ui.active = to; redraw();
      }) }, '⇄ Remplacer') : null,
      ex.extra && !nDone ? h('button', { class: 'btn secondary small tight danger-txt', onclick: () => { removeExtra(date, name, ex.id); ui.active = undefined; redraw(); } }, 'Retirer') : null));
    // Commentaire libre de l'exercice pour cette séance : une ligne, qui s'agrandit pendant la saisie.
    // Enregistré à la sortie du champ (pas de redessin, pour ne pas perdre le clavier).
    const note = h('textarea', { class: 'ex-note', rows: 1, placeholder: '✎ Commentaire', 'aria-label': `Commentaire sur ${ex.name}` });
    note.value = entry.comment || '';
    const fit = () => { note.style.height = 'auto'; note.style.height = `${note.scrollHeight}px`; };
    note.addEventListener('focus', fit);
    note.addEventListener('input', fit);
    note.addEventListener('blur', () => { note.style.height = ''; });
    note.addEventListener('change', () => { const v = note.value.trim(); if (v) entry.comment = v; else delete entry.comment; commit(date, name, ex, entry); });
    card.append(h('div', { class: 'row ex-more', style: actRow + ';align-items:flex-start' },
      loadIcon('up', entry.load === 'up', mark('up')),
      loadIcon('down', entry.load === 'down', mark('down')),
      note));
    // Rappel du commentaire de la dernière séance de cet exercice.
    const prev = Object.values(db.sessions).filter(r => !r.deleted && r.date < date && r.entries?.[ex.id]?.comment).sort((a, b) => b.date.localeCompare(a.date))[0];
    if (prev) card.append(h('div', { class: 'sub ex-prev' }, `${cap(fmtDateLong(prev.date))} : « ${prev.entries[ex.id].comment} »`));
    if (ex.swapOf) card.append(h('button', { class: 'linkbtn', onclick: () => { unswapExercise(date, name, ex.swapOf, ex.id); ui.active = ex.swapOf.id; redraw(); } }, `↺ Revenir à ${ex.swapOf.name}`));
    return card;
  });

  const done = setsDone(rec);
  const c = rec?.clock, ended = !!c?.end;
  const clockAct = (label, fn) => h('button', { class: 'btn secondary small tight', onclick: () => { editClock(date, name, fn); redraw(); } }, label);
  let clockSub, clockBtn;
  if (!c?.start) { clockSub = 'Le chrono démarre à ta 1re série validée'; clockBtn = clockAct('▶ Démarrer', (k, now) => { k.start = now; }); }
  else if (ended) { clockSub = `Terminée · ${fmtHour(c.start)} → ${fmtHour(c.end)}`; clockBtn = clockAct('Reprendre', k => { k.end = null; }); }
  else if (c.pausedAt) { clockSub = 'En pause'; clockBtn = clockAct('▶ Reprendre', (k, now) => { k.pauseMs += now - k.pausedAt; k.pausedAt = null; }); }
  else if (clockLive(rec)) { clockSub = `Commencée à ${fmtHour(c.start)}`; clockBtn = clockAct('⏸ Pause', (k, now) => { k.pausedAt = now; }); }
  else { clockSub = `Arrêté à la dernière série (${fmtHour(clockEnd(rec))})`; clockBtn = null; }
  const finish = () => {
    editClock(date, name, (k, now) => {
      if (!k.start) k.start = now;
      // En pause, la séance se termine au moment de la pause ; si le chrono s'était arrêté seul, à la dernière série.
      k.end = k.pausedAt || clockEnd(db.sessions[id], now); k.pausedAt = null;
    });
    stopTimer();
    if (salleOn) { setSalle(false); toast('Séance terminée : mode salle désactivé'); }
    redraw();
  };
  document.body.classList.toggle('salle', salleOn);
  // Mode salle (version A) : en-tête compact (séance, séries, chrono), sans barre d'onglets ni carte du chrono.
  const head = salleOn
    ? h('div', { class: 'salle-head' },
      h('div', { class: 'grow' }, h('b', {}, name), h('div', { class: 'sub' }, `${done}/${total} séries · `, h('b', { 'data-clock': id }, fmtClock(sessionDuration(rec))))),
      awakeButton(), salleSwitch(() => redraw()))
    // Interrupteur toujours en haut à droite (comme la page Séance et l'en-tête du mode salle).
    : [h('div', { class: 'row between salle-top' }, h('a', { href: '#/' }, '‹ Accueil'), h('div', { class: 'row' }, awakeButton(), syncChip(), salleSwitch(() => redraw()))),
      h('h1', {}, name),
      h('div', { class: 'sub' }, `${cap(fmtDateLong(date))} · ${done}/${total} séries${rec ? ' · ' + sessionVolume(rec).toLocaleString('fr-FR') + ' kg de volume' : ''}`),
      h('div', { class: 'sclock' + (clockLive(rec) ? ' live' : '') },
        h('div', { class: 't' }, h('span', { 'data-clock': id }, fmtClock(sessionDuration(rec))), h('small', {}, clockSub)),
        clockBtn)];
  mount(
    head,
    cards,
    ended ? null : h('button', { class: 'btn add-ex', onclick: () => openAddExercise(id, list.map(e => e.id), name, exId => {
      addExtra(date, name, exId); ui.active = exId; redraw();
      document.querySelector(`[data-ex="${exId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }) }, '+ Ajouter un exercice'),
    done && !ended ? h('button', { class: 'btn end', style: 'margin-top:12px', onclick: finish }, '✓ Terminer la séance · ', h('span', { 'data-clock': id }, fmtClock(sessionDuration(rec)))) : null,
    ended ? h('div', { class: 'card', style: 'text-align:center;margin-top:12px' },
      h('b', {}, 'Séance terminée'),
      h('div', { class: 'sub' }, `${fmtMin(sessionDuration(rec))} · ${done} série${done > 1 ? 's' : ''} · ${fmtHour(c.start)} → ${fmtHour(c.end)}`),
      h('div', { style: 'height:10px' }),
      h('a', { class: 'btn secondary', href: '#/' }, 'Retour à l\'accueil')) : null,
    salleOn ? null : recordsCard(list, prs, ex => { ui.active = ex.id; redraw(); document.querySelector(`[data-ex="${ex.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }),
    // Suppression de la séance (confirmation dans un volet) : seulement s'il y a quelque chose à supprimer.
    !salleOn && rec && (done || rec.clock?.start || Object.values(rec.entries || {}).some(e => e.comment))
      ? h('button', { class: 'linkbtn danger del-sess', onclick: () => confirmDeleteSession(rec) }, 'Supprimer cette séance') : null);
}
function confirmDeleteSession(rec) {
  if (document.querySelector('.sheet-wrap')) return;
  const close = () => wrap.remove();
  const n = setsDone(rec), nc = Object.values(rec.entries || {}).filter(e => e.comment).length;
  const lost = [n ? `${n} série${n > 1 ? 's' : ''} validée${n > 1 ? 's' : ''}` : null, nc ? plural(nc, 'commentaire') : null, rec.clock?.start ? 'la durée' : null].filter(Boolean);
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Supprimer la séance' },
      h('span', { class: 'grab', 'aria-hidden': 'true' }),
      h('h2', { style: 'margin:4px 0 2px' }, `Supprimer ${rec.name} du ${fmtDateLong(rec.date)} ?`),
      h('p', { class: 'sub' }, `${lost.length ? `Effacé : ${lost.join(', ').replace(/, ([^,]*)$/, ' et $1')}. ` : ''}La suppression vaut aussi sur GitHub et sur le dashboard.`),
      h('button', { class: 'btn danger-fill', onclick: () => {
        rec.deleted = true; rec.updatedAt = Date.now();
        if (timer?.sid === rec.id) stopTimer();
        close(); save(); go('#/');
      } }, 'Supprimer la séance'),
      h('button', { class: 'btn secondary', onclick: close }, 'Annuler')));
  document.body.append(wrap);
}

// ---------- Records personnels ----------
// Un exercice vise un record quand l'objectif du jour (charge et reps proposées) dépasse, sur les séances passées,
// la charge la plus lourde validée (record de charge) ou, à une charge déjà soulevée, le meilleur nombre de reps
// à cette charge (record de reps). Battu = une série validée aujourd'hui dépasse l'un des deux.
function prTarget(ex, sug, sessionRecId, entry) {
  // Perso : seul le record de charge compte (les reps d'une série ne sont pas toutes à la même charge).
  if (isPerso(ex) && sug?.sets) sug = { kg: Math.max(0, ...sug.sets.map(x => x.kg ?? 0)), reps: 0 };
  if (sug?.kg == null || !(sug.kg > 0)) return null;
  const sets = exHistory(ex.id, sessionRecId).flatMap(x => x.sets).filter(x => x.kg > 0);
  if (!sets.length) return null; // première fois : pas de record à battre
  const maxKg = Math.max(...sets.map(x => x.kg));
  const bestAt = kg => Math.max(-1, ...sets.filter(x => x.kg === kg).map(x => x.reps));
  const doneToday = doneSets(entry).filter(x => x.kg > 0);
  let t = null;
  if (sug.kg > maxKg) t = { type: 'charge', goal: `${fmtKg(sug.kg)} kg`, detail: `Charge : record ${fmtKg(maxKg)} kg` };
  else if (bestAt(sug.kg) >= 0 && sug.reps > bestAt(sug.kg)) t = { type: 'reps', goal: `${fmtKg(sug.kg)} kg × ${sug.reps}`, detail: `Reps à ${fmtKg(sug.kg)} kg : record ${bestAt(sug.kg)}` };
  if (!t) return null;
  const heavier = doneToday.find(x => x.kg > maxKg);
  const moreReps = isPerso(ex) ? null : doneToday.find(x => bestAt(x.kg) >= 0 && x.reps > bestAt(x.kg));
  if (heavier) Object.assign(t, { done: `✓ ${fmtKg(heavier.kg)} kg`, detail: 'Nouveau record de charge' });
  else if (moreReps && !isPerso(ex)) Object.assign(t, { done: `✓ ${fmtKg(moreReps.kg)} kg × ${moreReps.reps}`, detail: `Nouveau record de reps à ${fmtKg(moreReps.kg)} kg` });
  return t;
}
function recordsCard(list, prs, open) {
  const rows = list.filter(ex => prs[ex.id]);
  return h('div', { class: 'card pr-card' },
    h('h3', {}, '🏆 Records à battre aujourd\'hui'),
    rows.length ? rows.map(ex => { const p = prs[ex.id]; return h('button', { class: 'pr-row' + (p.done ? ' ok' : ''), onclick: () => open(ex) },
      h('span', { class: 'n' }, ex.name), h('span', { class: 't' }, p.done || p.goal), h('span', { class: 'd' }, p.detail)); })
      : h('p', { class: 'sub' }, 'Aucun record visé aujourd\'hui.'));
}

// Fiche d'un exercice (bibliothèque library.js) dans un volet par-dessus la séance.
function openFiche(ex, sessionRecId) {
  if (document.querySelector('.sheet-wrap')) return;
  const lib = LIBRARY[ex.id];
  const close = () => wrap.remove();
  const link = (href, label, cls) => h('a', { class: 'btn small ' + cls, href, target: '_blank', rel: 'noopener' }, label);
  const fw = fitwillUrl(lib);
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet fiche', role: 'dialog', 'aria-label': `Fiche ${ex.name}` },
      h('span', { class: 'grab', 'aria-hidden': 'true' }),
      lib?.machine ? h('span', { class: 'machine' }, lib.machine.toUpperCase()) : null,
      h('h2', { style: 'margin:4px 0 6px' }, ex.name),
      lib ? h('div', { class: 'mus' }, lib.muscles.map(m => h('span', {}, m)), lib.secondary.map(m => h('span', { class: 'sec' }, m))) : null,
      lib ? [h('div', { class: 'lbl' }, 'Exécution'), h('ol', {}, lib.steps.map(s => h('li', {}, s))),
        h('div', { class: 'lbl' }, 'Erreurs fréquentes'), h('ul', { class: 'err' }, lib.errors.map(s => h('li', {}, s)))]
        : h('p', { class: 'sub' }, 'Pas encore de fiche rédigée pour cet exercice.'),
      ex.note ? h('p', { class: 'sub' }, `Consigne du programme : ${ex.note}`) : null,
      h('div', { class: 'grid2', style: 'margin-top:10px' },
        fw ? link(fw, 'Fiche Fitwill ↗', '') : null,
        link(youtubeUrl(lib, ex.name), 'Vidéos YouTube ↗', 'secondary')),
      h('p', { class: 'sub', style: 'margin-top:10px' }, suggest(ex, sessionRecId, sugKind(ex)).text),
      h('button', { class: 'btn secondary', style: 'margin-top:8px', onclick: close }, 'Fermer')));
  document.body.append(wrap);
}

// Remplacement pour une seule séance : les séries déjà faites restent sur l'exercice prévu, les autres passent au remplaçant.
function swapExercise(date, name, ex, toId) {
  const rec = sessionRec(date, name);
  const done = doneSets(rec.entries[ex.id]), now = Date.now();
  if (done.length) Object.assign(rec.entries[ex.id], { sets: rec.entries[ex.id].sets.filter(x => done.includes(x)), u: now });
  else if (rec.entries[ex.id]) { delete rec.entries[ex.id]; rec.removed = { ...rec.removed, [ex.id]: now }; }
  rec.swaps = { ...rec.swaps, [ex.id]: toId };
  rec.swapsU = rec.updatedAt = now; rec.deleted = false;
  save();
}
// Retour à l'exercice prévu : le remplaçant ne reste dans la séance que s'il a des séries faites.
function unswapExercise(date, name, ex, toId) {
  const rec = db.sessions[sessionId(date, name)];
  if (!rec?.swaps) return;
  const now = Date.now();
  rec.swaps = { ...rec.swaps }; delete rec.swaps[ex.id];
  if (rec.entries[toId] && !doneSets(rec.entries[toId]).length) { delete rec.entries[toId]; rec.removed = { ...rec.removed, [toId]: now }; }
  const e = rec.entries[ex.id];
  if (e && e.sets.length < ex.sets) { while (e.sets.length < ex.sets) { const l = e.sets[e.sets.length - 1]; e.sets.push({ kg: l.kg, reps: l.reps, rir: '', done: false, ...(l.loads ? { loads: [...l.loads] } : {}) }); } e.u = now; }
  rec.swapsU = rec.updatedAt = now;
  save();
}
// Exercice complémentaire (hors programme, choisi dans le catalogue) : séries et fourchette du catalogue,
// charges suggérées d'après l'historique. entry.extra le marque : hors score d'adhérence (program.js).
function addExtra(date, name, exId) {
  const ex = EXERCISES[exId], rec = sessionRec(date, name);
  if (!ex || rec.entries[exId]) return;
  const entry = entryFor(ex, null, suggest(ex, rec.id, 'extra'));
  entry.extra = true;
  commit(date, name, ex, entry);
}
// Retrait d'un complément tant qu'aucune série n'est validée (trace datée pour la fusion, merge.js).
function removeExtra(date, name, exId) {
  const rec = db.sessions[sessionId(date, name)];
  if (!rec?.entries?.[exId] || doneSets(rec.entries[exId]).length) return;
  const now = Date.now();
  delete rec.entries[exId];
  rec.removed = { ...rec.removed, [exId]: now };
  rec.updatedAt = now;
  save();
}
// Volet de choix d'un complément : recherche, filtre par groupe musculaire, dernière performance.
// opts.sub : sous-titre (l'éditeur de programme s'en sert : ce n'est plus un complément).
function openAddExercise(sessionRecId, taken, sessionName, onPick, opts = {}) {
  if (document.querySelector('.sheet-wrap')) return;
  const close = () => wrap.remove();
  const norm = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const groups = [...new Set(CATALOG.map(c => c.group).filter(Boolean))];
  let group = '';
  const option = c => {
    const o = EXERCISES[c.id] || c, busy = taken.includes(c.id), hist = exHistory(c.id, sessionRecId), last = hist[hist.length - 1];
    let perf = 'Jamais fait';
    if (last) {
      if (isCardio(o)) perf = `${fmtDate(last.date)} : ${cardioMinutes(last.sets)} min`;
      else { const top = Math.max(...last.sets.map(x => x.kg)); perf = `${fmtDate(last.date)} : ${fmtKg(top)} kg × ${last.sets.filter(x => x.kg === top).map(x => x.reps).join(', ')}`; }
    }
    const plan = isCardio(o) ? `${o.lo === o.hi ? o.lo : `${o.lo} à ${o.hi}`} min` : repsLabel(o);
    return h('button', { class: 'opt', disabled: busy, onclick: () => { close(); onPick(c.id); } },
      h('b', {}, o.name), h('span', { class: 'm' }, [LIBRARY[c.id]?.machine, plan].filter(Boolean).join(' · ')),
      h('span', { class: 'last' + (busy ? ' busy' : last ? '' : ' none') }, busy ? 'Déjà dans cette séance' : perf));
  };
  const search = h('input', { type: 'search', class: 'swapsearch', style: 'margin-top:10px', placeholder: `Chercher parmi les ${CATALOG.length} exercices`, oninput: () => fill() });
  const chips = h('div', { class: 'addchips' });
  const box = h('div');
  const fill = () => {
    chips.replaceChildren(...['', ...groups].map(g => h('button', { class: 'chipbtn' + (g === group ? ' on' : ''), 'aria-pressed': String(g === group), onclick: () => { group = g; fill(); } }, g || 'Tous')));
    const q = norm(search.value.trim());
    const found = CATALOG.filter(c => (!group || c.group === group) && (!q || norm(c.name).includes(q) || norm(LIBRARY[c.id]?.machine || '').includes(q)));
    if (!found.length) { box.replaceChildren(h('p', { class: 'sub' }, 'Aucun exercice trouvé.')); return; }
    box.replaceChildren(...(group || q ? found.map(option)
      : groups.flatMap(g => { const of = found.filter(c => c.group === g); return of.length ? [h('div', { class: 'lbl' }, g), ...of.map(option)] : []; })));
  };
  fill();
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet swap', role: 'dialog', 'aria-label': 'Ajouter un exercice' },
      h('span', { class: 'grab', 'aria-hidden': 'true' }),
      h('h2', { style: 'margin:4px 0 2px' }, 'Ajouter un exercice'),
      h('div', { class: 'sub' }, opts.sub || `En complément de ${sessionName} · hors score d'adhérence`),
      search, chips, box,
      h('button', { class: 'btn secondary', style: 'margin-top:10px', onclick: close }, 'Fermer')));
  document.body.append(wrap);
}

// Choix du remplaçant : variantes de la fiche, puis même groupe musculaire, ou recherche dans tout le catalogue.
function openSwap(ex, sessionRecId, taken, onPick) {
  if (document.querySelector('.sheet-wrap')) return;
  const close = () => wrap.remove();
  const norm = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const group = (CATALOG.find(c => c.id === ex.id) || ex).group;
  const variants = (LIBRARY[ex.id]?.variants || []).filter(v => EXERCISES[v] && v !== ex.id);
  const same = CATALOG.filter(c => c.group && c.group === group && c.id !== ex.id && !variants.includes(c.id));
  let showAll = !variants.length;
  const option = id => {
    const o = EXERCISES[id], busy = taken.includes(id), hist = exHistory(id, sessionRecId), last = hist[hist.length - 1];
    let perf = 'Jamais fait';
    if (last) { const top = Math.max(...last.sets.map(x => x.kg)); perf = `${fmtDate(last.date)} : ${fmtKg(top)} kg × ${last.sets.filter(x => x.kg === top).map(x => x.reps).join(', ')}`; }
    return h('button', { class: 'opt', disabled: busy, onclick: () => { close(); onPick(id); } },
      h('b', {}, o.name), h('span', { class: 'm' }, LIBRARY[id]?.machine || ''),
      h('span', { class: 'last' + (busy ? ' busy' : last ? '' : ' none') }, busy ? 'Déjà dans cette séance' : perf));
  };
  const search = h('input', { type: 'search', class: 'swapsearch', placeholder: `Chercher parmi les ${CATALOG.length} exercices`, oninput: () => fill() });
  const box = h('div');
  const fill = () => {
    const q = norm(search.value.trim());
    if (q) {
      const found = CATALOG.filter(c => c.id !== ex.id && (norm(c.name).includes(q) || norm(LIBRARY[c.id]?.machine || '').includes(q)));
      box.replaceChildren(...(found.length ? found.map(c => option(c.id)) : [h('p', { class: 'sub' }, 'Aucun exercice trouvé.')]));
      return;
    }
    box.replaceChildren(...[
      variants.length ? h('div', { class: 'lbl' }, 'Alternatives conseillées') : null, ...variants.map(option),
      !same.length ? null : showAll ? [h('div', { class: 'lbl' }, `Même groupe (${group})`), ...same.map(c => option(c.id))]
        : h('button', { class: 'linkbtn', onclick: () => { showAll = true; fill(); } }, `+ ${same.length} autres exercices (${group})`),
    ].flat().filter(Boolean));
  };
  fill();
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet swap', role: 'dialog', 'aria-label': `Remplacer ${ex.name}` },
      h('span', { class: 'grab', 'aria-hidden': 'true' }),
      h('h2', { style: 'margin:4px 0 2px' }, `Remplacer « ${ex.name} »`),
      h('div', { class: 'sub' }, `${LIBRARY[ex.id]?.muscles.join(', ') || group || ''} · seulement pour cette séance`),
      box, search,
      h('button', { class: 'btn secondary', style: 'margin-top:10px', onclick: close }, 'Annuler')));
  document.body.append(wrap);
}

// Flèche de jugement de la charge (style « teinte douce avec légende »).
function loadIcon(kind, on, onclick) {
  const up = kind === 'up';
  const svg = s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: up ? 'M12 19V5M5.5 11.5 12 5l6.5 6.5' : 'M12 5v14M5.5 12.5 12 19l6.5-6.5' }));
  return h('button', { type: 'button', class: `lchip ${kind}${on ? ' on' : ''}`, 'aria-pressed': on ? 'true' : 'false', 'aria-label': up ? 'Charge trop légère' : 'Charge trop lourde', onclick },
    svg, h('small', {}, up ? 'Léger' : 'Lourd'));
}
const loadTag = l => l === 'up' ? h('span', { class: 'tag up' }, '↑ Légère') : l === 'down' ? h('span', { class: 'tag down' }, '↓ Lourde') : '–';

// Historique : bilan de la semaine et deux rubriques (comme Réglages) qui ouvrent leur page.
const doneRecs = () => Object.values(db.sessions).filter(r => !r.deleted && setsDone(r) > 0).sort((a, b) => b.date.localeCompare(a.date));
const exRows = () => Object.values(EXERCISES).map(ex => ({ ex, hist: exHistory(ex.id) })).filter(x => x.hist.length);
const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const sessionsIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('rect', { x: 4, y: 5, width: 16, height: 15, rx: 2 }), s('path', { d: 'M4 10h16M9 3v4M15 3v4' }));
const exercisesIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M3 9v6M6 7v10M18 7v10M21 9v6M6 12h12' }));
function viewHistory(sub) {
  if (sub === 'seances') return viewHistorySessions();
  if (sub === 'exercices') return viewHistoryExercises();
  setTab('hist');
  const recs = doneRecs(), rows = exRows();
  const week = recs.filter(r => r.date >= weekStart()), timed = week.filter(r => r.clock?.start);
  const weekMs = timed.reduce((a, r) => a + sessionDuration(r), 0);
  mount(
    h('h1', {}, 'Historique'),
    h('div', { class: 'card' },
      h('b', {}, 'Cette semaine'),
      h('div', { class: 'list-item' }, h('span', {}, plural(week.length, 'séance')), h('span', { class: 'sub' }, timed.length ? `${fmtMin(weekMs)} au total` : 'durée non mesurée')),
      timed.length ? h('div', { class: 'list-item' }, h('span', {}, 'Durée moyenne'), h('span', { class: 'sub' }, fmtMin(weekMs / timed.length))) : null),
    recs.length || rows.length ? h('div', { class: 'navlist' },
      navRow('#/historique/seances', sessionsIcon(), '', 'Séances', recs.length ? `${plural(recs.length, 'séance')} · dernière ${recs[0].name}, ${fmtDate(recs[0].date)}` : 'Aucune séance'),
      navRow('#/historique/exercices', exercisesIcon(), 'ex', 'Exercices', `${plural(rows.length, 'exercice')} ${rows.length > 1 ? 'suivis' : 'suivi'} · 1RM, progression`))
      : h('p', { class: 'muted' }, 'Aucune donnée. Valide une série pendant une séance pour commencer.'));
}
// Force estimée par groupe musculaire, semaine par semaine (12 dernières). Pour chaque exercice : meilleur 1RM estimé
// de la semaine, rapporté à sa toute première semaine (= 100). Indice d'un groupe = moyenne de ses exercices déjà
// commencés, la dernière valeur connue d'un exercice étant reportée les semaines où il n'est pas fait.
// ---------- Séries par groupe musculaire et par semaine (v76, mêmes règles que le dashboard) ----------
// Une série compte quand elle est validée ; le cardio ne compte pas. Cible = séries prévues par semaine dans le
// programme actif le lundi de la semaine. Gris sous la cible, vert pile, orange au-delà.
const MUSCLES = ['Pecs', 'Dos', 'Épaules', 'Bras', 'Jambes', 'Abdos'], MUSCLE_PRIO = new Set(['Pecs', 'Bras', 'Jambes']);
const exGroupId = id => EXERCISES[id]?.group || CATALOG.find(c => c.id === id)?.group;
const muscleLabel = g => g + (MUSCLE_PRIO.has(g) ? ' ★' : '');
function muscleWeeks(n = 8) {
  const now = weekStart(), weeks = Array.from({ length: n }, (_, i) => addDays(now, -7 * (n - 1 - i)));
  const grid = Object.fromEntries(MUSCLES.map(g => [g, Object.fromEntries(weeks.map(w => [w, 0]))]));
  for (const r of Object.values(db.sessions)) {
    if (r.deleted) continue;
    const w = addDays(r.date, -((parseYmd(r.date).getDay() + 6) % 7));
    if (!(w in grid.Pecs)) continue;
    for (const [id, e] of Object.entries(r.entries || {})) { const g = exGroupId(id); if (grid[g]) grid[g][w] += doneSets(e).length; }
  }
  const target = Object.fromEntries(weeks.map(w => [w, progPlannedSets(programFor(w), e => e.group || exGroupId(e.id) || 'Jambes')]));
  return { weeks, grid, target, now };
}
const muscleZone = (n, t) => !n ? '' : !t ? 'neutral' : n > t ? 'hi' : n === t ? 'in' : 'lo';
// A : tableau des 8 dernières semaines (page Objectifs, et déplié sous les barres de la page Séance).
function muscleTable(m) {
  return [
    h('div', { class: 'mt-grid', role: 'table', 'aria-label': 'Séries par groupe musculaire et par semaine' },
      h('span'), m.weeks.map(w => h('span', { class: 'mt-w' + (w === m.now ? ' now' : '') }, `S${isoWeek(w)}`)), h('span', { class: 'mt-w' }, 'Cible'),
      MUSCLES.map(g => [h('span', { class: 'mt-g' }, muscleLabel(g)),
        m.weeks.map(w => { const n = m.grid[g][w], t = m.target[w][g] || 0;
          return h('span', { class: `mt-c ${muscleZone(n, t)}${w === m.now ? ' now' : ''}`, title: `${g}, semaine ${isoWeek(w)} : ${plural(n, 'série')}${t ? ` sur ${t} prévues` : ', pas de cible'}` }, n || ''); }),
        h('span', { class: 'mt-t' }, m.target[m.now][g] || '–')])),
    h('div', { class: 'mt-legend' }, [['lo', 'sous la cible'], ['in', 'cible atteinte'], ['hi', 'au-delà'], ['now', 'semaine en cours']].map(([c, l]) => h('span', {}, h('i', { class: c }), l)))];
}
function muscleTableCard() {
  const m = muscleWeeks();
  return h('div', { class: 'card mt-card' },
    h('div', { class: 'mt-head' }, h('b', {}, 'Séries par muscle'), h('span', { class: 'sub' }, `8 semaines · ${programFor(m.now).label}`)),
    muscleTable(m),
    h('p', { class: 'mt-note' }, '★ zones prioritaires. Chaque semaine est comparée au programme actif son lundi. Le cardio ne compte pas.'));
}
// B : barres de la semaine en cours (page Séance) ; le tableau des 8 semaines est sur la page Objectifs.
function muscleWeekCard() {
  const m = muscleWeeks(), w = m.now;
  const rows = MUSCLES.map(g => {
    const n = m.grid[g][w], t = m.target[w][g] || 0, over = t && n > t;
    const fill = !t ? 0 : over ? t / n * 100 : n / t * 100;
    const txt = !t ? (n ? `${plural(n, 'série')} · pas de cible` : 'pas prévu cette semaine') : over ? `+${n - t} au-delà` : n === t ? 'cible atteinte' : `reste ${t - n}`;
    return h('div', { class: 'mb-row' },
      h('span', { class: 'mb-g' }, muscleLabel(g)),
      h('div', { class: 'mb-bar' }, fill ? h('span', { class: 'mb-fill', style: `width:${fill}%;background-size:${over ? 100 : 100 / Math.max(fill, 1) * 100}% 100%` }) : null,
        over ? h('span', { class: 'mb-over', style: `left:${fill}%;width:${100 - fill}%` }) : null),
      h('span', { class: 'mb-txt' }, t ? h('b', {}, `${n} / ${t}`) : null, t ? ' · ' : null, h('span', { class: over ? 'hi' : t && n === t ? 'in' : '' }, txt)));
  });
  return h('div', { class: 'card mb-card' },
    h('div', { class: 'mt-head' }, h('b', {}, 'Séries par muscle'), h('span', { class: 'sub' }, 'semaine en cours')),
    rows);
}

function strengthCard() {
  const groupOf = ex => ex.group || CATALOG.find(c => c.id === ex.id)?.group || 'Autres';
  const weekOf = d => addDays(d, -((parseYmd(d).getDay() + 6) % 7));
  const exs = exRows().map(({ ex, hist }) => {
    const byWeek = {};
    for (const x of hist) { const v = bestE1rm(x.sets), w = weekOf(x.date); if (v != null && (byWeek[w] == null || v > byWeek[w])) byWeek[w] = v; }
    const ws = Object.keys(byWeek).sort();
    return ws.length ? { grp: groupOf(ex), byWeek, ws, base: byWeek[ws[0]] } : null;
  }).filter(e => e && e.grp !== 'Cardio');
  if (!exs.length) return null;
  const first = exs.map(e => e.ws[0]).sort()[0];
  const weeks = []; for (let w = first; w <= weekStart(); w = addDays(w, 7)) weeks.push(w);
  const shown = weeks.slice(-12);
  const series = [...HIST_GROUPS, 'Autres'].map(g => {
    const mine = exs.filter(e => e.grp === g);
    if (!mine.length) return null;
    const pts = shown.map(w => {
      const idx = mine.map(e => { const k = e.ws.filter(x => x <= w).pop(); return k ? e.byWeek[k] / e.base * 100 : null; }).filter(v => v != null);
      return idx.length ? idx.reduce((a, b) => a + b, 0) / idx.length : null;
    });
    return pts.some(v => v != null) ? { g, pts } : null;
  }).filter(Boolean);
  const all = series.flatMap(s => s.pts).filter(v => v != null).concat([100]);
  const lo = Math.min(...all) - 1, hi = Math.max(...all) + 1;
  const W = 200, H = 34, X = i => shown.length > 1 ? 4 + i / (shown.length - 1) * (W - 8) : W / 2, Y = v => H - 4 - (v - lo) / (hi - lo) * (H - 8);
  return h('div', { class: 'card strength' },
    h('b', {}, 'Force estimée par groupe'),
    h('div', { class: 'sub' }, `Indice 100 = première semaine de chaque exercice · ${plural(shown.length, 'semaine')}`),
    series.map(({ g, pts }) => {
      const p = pts.map((v, i) => v == null ? null : [X(i), Y(v)]).filter(Boolean);
      const gain = Math.round(pts.filter(v => v != null).pop() - 100);
      return h('div', { class: 'str-row' }, h('span', {}, g),
        s('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
          s('line', { class: 'base', x1: 0, x2: W, y1: Y(100), y2: Y(100) }),
          p.length > 1 ? s('polyline', { points: p.map(q => q.join(',')).join(' ') }) : null,
          s('circle', { cx: p[p.length - 1][0], cy: p[p.length - 1][1], r: 3 })),
        h('span', { class: 'v ' + (gain > 0 ? 'up' : gain < 0 ? 'down' : '') }, `${gain > 0 ? '+' : gain < 0 ? '−' : ''}${Math.abs(gain)} %`));
    }));
}
// Toutes les séances, groupées par semaine (du lundi), avec le nombre et le temps total de chaque semaine.
// Repère d'une séance : ✓ si aucune série hors fourchette, sinon le nombre sous (↓) et au-dessus (↑).
function devBadge(r) {
  const list = programFor(r.date).sessions[r.name] || [];
  let lo = 0, hi = 0, n = 0;
  for (const [exId, e] of Object.entries(r.entries || {})) {
    const ex = planEx(list, r, exId, id => EXERCISES[id]) || EXERCISES[exId];
    e.sets.forEach((x, i) => { if (!x.done) return; const d = setDev(ex, i, x.reps); n++; if (d < 0) lo++; if (d > 0) hi++; });
  }
  if (!n) return null;
  if (!lo && !hi) return h('span', { class: 'dev-tag ok', title: 'Toutes les séries dans la fourchette' }, '✓');
  return [lo ? h('span', { class: 'dev-tag lo', title: 'Séries sous la fourchette' }, `${lo} ↓`) : null, hi ? h('span', { class: 'dev-tag hi', title: 'Séries au-dessus de la fourchette' }, `${hi} ↑`) : null];
}
function viewHistorySessions() {
  setTab('hist');
  const weekOf = str => { const d = parseYmd(str); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return ymd(d); };
  const groups = [];
  for (const r of doneRecs()) {
    const w = weekOf(r.date);
    if (!groups.length || groups[groups.length - 1].w !== w) groups.push({ w, recs: [] });
    groups[groups.length - 1].recs.push(r);
  }
  mount(
    h('a', { class: 'back', href: '#/historique' }, '‹ Historique'),
    h('h1', {}, 'Séances'),
    groups.length ? groups.map(({ w, recs }) => {
      const ms = recs.filter(r => r.clock?.start).reduce((a, r) => a + sessionDuration(r), 0);
      return [h('div', { class: 'grp-head' }, h('span', {}, `Semaine du ${fmtDate(w)}`), h('span', {}, `${recs.length}${ms ? ' · ' + fmtMin(ms) : ''}`)),
        h('div', { class: 'card' }, recs.map(r => h('a', { class: 'list-item', href: `#/seance/${encodeURIComponent(r.name)}/${r.date}` },
          h('span', {}, `${cap(JOURS[parseYmd(r.date).getDay()].slice(0, 3))}. ${fmtDate(r.date)}, ${r.name}`),
          h('span', { class: 'sub' }, r.clock?.start ? fmtMin(sessionDuration(r)) : plural(setsDone(r), 'série'), devBadge(r)))))];
    }) : h('p', { class: 'muted' }, 'Aucune séance pour l\'instant.'));
}
// Exercices regroupés par groupe musculaire, avec recherche. Valeur = 1RM estimé de la dernière séance ;
// ↑ quand il dépasse celui d'il y a jusqu'à 3 séances.
const HIST_GROUPS = ['Pecs', 'Dos', 'Épaules', 'Bras', 'Jambes', 'Abdos', 'Cardio'];
function viewHistoryExercises() {
  setTab('hist');
  const norm = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const groupOf = ex => ex.group || CATALOG.find(c => c.id === ex.id)?.group || 'Autres';
  const rows = exRows().map(({ ex, hist }) => {
    const e = hist.map(x => bestE1rm(x.sets)).filter(v => v != null), last = hist[hist.length - 1];
    const ref = e.length > 1 ? e[Math.max(0, e.length - 4)] : null;
    return { ex, grp: groupOf(ex), best: bestE1rm(last.sets), n: last.sets.length, up: ref != null && e[e.length - 1] > ref, min: isCardio(ex) ? cardioMinutes(last.sets) : null };
  });
  const box = h('div');
  const search = h('input', { type: 'search', class: 'swapsearch', placeholder: 'Chercher un exercice', oninput: () => fill() });
  const fill = () => {
    const q = norm(search.value.trim());
    const shown = rows.filter(r => !q || norm(r.ex.name).includes(q));
    const order = [...HIST_GROUPS, 'Autres'];
    box.replaceChildren(...(shown.length ? order.filter(g => shown.some(r => r.grp === g)).flatMap(g => [
      h('div', { class: 'grp-head' }, h('span', {}, g)),
      h('div', { class: 'card' }, shown.filter(r => r.grp === g).sort((a, b) => a.ex.name.localeCompare(b.ex.name, 'fr')).map(r => h('a', { class: 'list-item', href: `#/ex/${r.ex.id}` },
        h('span', {}, r.ex.name),
        h('span', { class: 'sub' }, r.min != null ? `${r.min} min` : r.best ? `${fmtKg(r.best)} kg` : plural(r.n, 'série'), r.up ? h('span', { class: 'up-mark', title: 'En progression' }, ' ↑') : null))))])
      : [h('p', { class: 'muted' }, rows.length ? 'Aucun exercice trouvé.' : 'Aucune donnée pour l\'instant.')]));
  };
  fill();
  mount(
    h('a', { class: 'back', href: '#/historique' }, '‹ Historique'),
    h('h1', {}, 'Exercices'),
    rows.length ? search : null,
    box,
    rows.length ? h('p', { class: 'sub' }, 'Valeur = 1RM estimé de la dernière séance (durée pour le cardio) ; ↑ = en progression sur les dernières séances.') : null);
}

// Cardio : minutes des 12 dernières séances en barres, et total du mois en cours.
function cardioBars(hist) {
  if (!hist.length) return h('p', { class: 'muted' }, 'Pas encore de données.');
  const last = hist.slice(-12), mins = last.map(x => cardioMinutes(x.sets)), max = Math.max(...mins, 1);
  const month = today().slice(0, 7), inMonth = hist.filter(x => x.date.startsWith(month));
  const total = inMonth.reduce((a, x) => a + cardioMinutes(x.sets), 0);
  return h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('b', {}, `Ce mois-ci : ${total} min`), h('span', { class: 'sub' }, plural(inMonth.length, 'séance'))),
    h('div', { class: 'mbars', 'aria-label': `Minutes des ${last.length} dernières séances` }, last.map((x, i) => h('div', { class: 'col' }, h('b', {}, String(mins[i])), h('span', { style: `height:${Math.max(4, mins[i] / max * 80)}%` })))),
    h('div', { class: 'mdays' }, last.map(x => h('span', {}, fmtDate(x.date)))));
}
function viewExercise(exId) {
  setTab('hist');
  const ex = EXERCISES[exId];
  if (!ex) return go('#/historique');
  const hist = exHistory(exId);
  const back = exFrom.startsWith('#/seance/') ? h('a', { href: exFrom }, '‹ Séance') : h('a', { href: '#/historique/exercices' }, '‹ Exercices');
  if (isCardio(ex)) return mount(back, h('h1', {}, ex.name), h('div', { class: 'sub' }, 'Minutes par séance'), cardioBars(hist),
    hist.length ? h('details', { open: true }, h('summary', {}, 'Détail des séances'),
      h('table', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Durée (min)'), hasSlope(ex) ? h('th', {}, 'Pente (%)') : null, hasSpeed(ex) ? h('th', {}, 'Vitesse (km/h)') : null),
        [...hist].reverse().map(x => { const p = cardioPente(x.sets), v = cardioVitesse(x.sets); return h('tr', {}, h('td', {}, fmtDate(x.date)), h('td', {}, String(cardioMinutes(x.sets))),
          hasSlope(ex) ? h('td', {}, p != null ? fmtKg(p) : '–') : null, hasSpeed(ex) ? h('td', {}, v != null ? fmtKg(v) : '–') : null); }))) : null);
  // v101 : la ligne suit les séances au programme (celles qui font progresser) ; les ajouts sont des points creux à part.
  const ptOf = x => ({ t: parseYmd(x.date).getTime(), v: bestE1rm(x.sets), label: x.sets.map(s2 => setTxt(s2, fmtKg)).join(' ') + (EX_ORIGIN_TAG[x.origin] ? `, ${EX_ORIGIN_TAG[x.origin].toLowerCase()}` : '') });
  const pts = hist.filter(x => x.origin === 'prog').map(ptOf).filter(p => p.v != null);
  const outPts = hist.filter(x => x.origin !== 'prog').map(ptOf).filter(p => p.v != null);
  const series = outPts.length ? [{ name: 'au programme (progression)', points: pts }, { name: 'ajout ou remplacement', points: outPts, line: false, cls: 'out' }] : [{ name: '1RM estimé', points: pts }];
  mount(
    // Ouvert depuis une séance ou depuis la liste des exercices : on revient d'où l'on vient.
    exFrom.startsWith('#/seance/') ? h('a', { href: exFrom }, '‹ Séance') : h('a', { href: '#/historique/exercices' }, '‹ Exercices'),
    h('h1', {}, ex.name),
    h('div', { class: 'sub' }, '1RM estimé par séance (formule d\'Epley, meilleure série)'),
    pts.length + outPts.length ? lineChart(series, 'kg', { tipAll: true }) : h('p', { class: 'muted' }, hist.length ? 'Exercice au poids du corps : pas de courbe de 1RM.' : 'Pas encore de données.'),
    h('details', { open: true }, h('summary', {}, 'Détail des séances'),
      h('table', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Séries (kg × reps)'), h('th', {}, 'Charge')),
        [...hist].reverse().map(x => h('tr', {}, h('td', {}, fmtDate(x.date), EX_ORIGIN_TAG[x.origin] ? h('span', { class: 'extra-tag' }, EX_ORIGIN_TAG[x.origin]) : null),
          h('td', {}, x.sets.map(s2 => setTxt(s2, fmtKg)).join('  ')), h('td', {}, loadTag(x.load)))))),
    outPts.length || hist.some(x => x.origin !== 'prog') ? h('p', { class: 'sub' }, 'Compléments et remplacements restent dans l\'historique et les records, mais ne font pas progresser la charge proposée au programme.') : null);
}

// Mensurations suivies en plus du poids. La clé est celle stockée dans data.json.
const MEASURES = [
  { key: 'waist', label: 'Tour de taille', short: 'T. de taille', better: 'down', hint: 'au niveau du nombril, ventre relâché' },
  { key: 'chest', label: 'Tour de poitrine', short: 'Poitrine', better: 'up', hint: 'sous les aisselles, à hauteur des mamelons, après une expiration normale' },
  { key: 'biceps', label: 'Tour de biceps', short: 'Biceps', better: 'up', hint: 'bras détendu le long du corps, à l\'endroit le plus large' },
  { key: 'thigh', label: 'Tour de cuisse', short: 'Cuisse', better: 'up', hint: 'à mi-cuisse, debout, jambe détendue' },
];

// Ouvre la saisie dépliée de Corps (depuis le bandeau du rappel, y compris sur la page Séance).
function openEntry(mode = 'mesures') { ui.bodyEntry = mode; go('#/corps'); }
// Saisie dépliée sous la carte « Dernière pesée » : mensurations, ou poids et masse grasse (correction de Withings).
// Un champ vide montre en gris la dernière valeur connue, pour comparer.
function entryForm(mode) {
  const existing = d => db.body[d] && !db.body[d].deleted ? db.body[d] : null;
  const label = { poids: 'Poids (kg)', mg: 'Masse grasse (%)', ...Object.fromEntries(MEASURES.map(m => [m.key, `${m.label} (cm)`])) };
  const unit = k => k === 'poids' ? 'kg' : k === 'mg' ? '%' : 'cm';
  const lastOther = (k, d) => Object.values(db.body).filter(b => !b.deleted && b[k] != null && b.date !== d).sort((a, b) => b.date.localeCompare(a.date))[0];
  const fDate = h('input', { type: 'date', value: today() });
  const seg = h('div', { class: 'pills' });
  const body = h('div');
  const msg = h('div', { class: 'form-msg', role: 'alert', hidden: true });
  const say = (text, kind) => { msg.textContent = text; msg.className = 'form-msg ' + kind; msg.hidden = !text; };
  let inputs = {}, cleared = {};
  const fill = () => {
    seg.replaceChildren(...[['mesures', 'Mensurations'], ['poids', 'Poids / MG']].map(([m, t]) =>
      h('button', { type: 'button', class: m === mode ? 'on' : '', onclick: () => { mode = ui.bodyEntry = m; fill(); } }, t)));
    const e = existing(fDate.value), refDates = new Set();
    inputs = {}; cleared = {}; say('');
    const fields = (mode === 'mesures' ? MEASURES.map(m => m.key) : ['poids', 'mg']).map(k => {
      const ref = lastOther(k, fDate.value);
      if (ref && e?.[k] == null) refDates.add(ref.date);
      const inp = inputs[k] = h('input', { type: 'text', inputmode: 'decimal', value: e?.[k] != null ? fmtKg(e[k]) : '', placeholder: ref ? fmtKg(ref[k]) : unit(k) });
      inp.addEventListener('input', () => { inp.classList.remove('err'); delete cleared[k]; });
      // ✕ : efface une valeur déjà enregistrée ce jour-là (saisie par erreur).
      const x = e?.[k] != null ? h('button', { type: 'button', class: 'clear-x', 'aria-label': `Effacer ${label[k]}`, onclick: () => { inp.value = ''; cleared[k] = true; inp.focus(); } }, '✕') : null;
      return h('label', { class: 'field' }, h('span', {}, label[k], e?.src?.[k] === 'withings' ? h('span', { class: 'wb' }, '⚖') : null), h('div', { class: 'in-x' }, inp, x));
    });
    body.replaceChildren(...[h('div', { class: 'grid2' }, fields),
      refDates.size ? h('p', { class: 'sub' }, `En gris : dernière valeur (${[...refDates].sort().map(fmtDate).join(', ')}), pour comparer.`) : null,
      mode === 'poids' ? h('p', { class: 'sub' }, '⚖ = valeur importée de Withings. Une correction faite ici est conservée : l\'import ne l\'écrasera plus pour ce jour-là.') : null,
      mode === 'mesures' ? h('details', {}, h('summary', { class: 'sub' }, 'Comment mesurer'),
        h('p', { class: 'sub' }, 'Mètre ruban à plat, non serré, le matin, toujours au même endroit et du même côté du corps.'),
        h('ul', { class: 'sub' }, MEASURES.map(m => h('li', {}, `${m.label} : ${m.hint}.`)))) : null].filter(Boolean));
  };
  fDate.addEventListener('change', fill);
  fill();
  // Limites de vraisemblance : au-delà, c'est presque toujours une faute de frappe.
  const LIMITS = { poids: [30, 300], mg: [3, 60], ...Object.fromEntries(MEASURES.map(m => [m.key, [10, 200]])) };
  const short = { poids: 'Poids', mg: 'Masse grasse', ...Object.fromEntries(MEASURES.map(m => [m.key, m.short])) };
  const ok = h('button', { class: 'btn', style: 'margin-top:10px', onclick: () => {
    if (!fDate.value) { say('Choisis une date.', 'warn'); return; }
    const raw = Object.entries(inputs).map(([k, i]) => [k, i.value.trim(), num(i.value)]);
    const bad = raw.filter(([k, t, v]) => t && (v == null || v < LIMITS[k][0] || v > LIMITS[k][1]));
    if (bad.length) {
      bad.forEach(([k]) => inputs[k].classList.add('err'));
      const [k, t] = bad[0];
      say(`${short[k]} : ${t} ${unit(k)} semble faux (entre ${LIMITS[k][0]} et ${LIMITS[k][1]}).`, 'bad');
      return;
    }
    const vals = Object.fromEntries(raw.map(([k, , v]) => [k, v]));
    if (Object.values(vals).every(v => v == null) && !Object.keys(cleared).length) {
      say(mode === 'mesures' ? 'Saisis au moins une mesure (les valeurs grises sont les précédentes, pour comparer).' : 'Saisis au moins le poids ou la masse grasse.', 'warn');
      return;
    }
    const prev = existing(fDate.value) || {};
    const rec = { ...prev, id: fDate.value, date: fDate.value, deleted: false, updatedAt: Date.now() };
    for (const [k, v] of Object.entries(vals)) rec[k] = cleared[k] ? null : v ?? prev[k] ?? null;
    // Une valeur changée ou effacée à la main n'est plus « Withings » ; l'import ne l'écrasera plus pour ce jour-là.
    for (const k of ['poids', 'mg']) if (cleared[k] || (vals[k] != null && vals[k] !== prev[k])) rec.src = { ...rec.src, [k]: 'manuel' };
    // Plus aucune valeur ce jour-là : la fiche est supprimée.
    if (['poids', 'mg', ...MEASURES.map(m => m.key)].every(k => rec[k] == null)) rec.deleted = true;
    db.body[fDate.value] = rec;
    ui.bodyEntry = null; save(); render();
  } }, 'Enregistrer');
  return h('div', { class: 'card entry', role: 'group', 'aria-label': 'Saisir une mesure' },
    seg, h('label', { class: 'field' }, h('span', {}, 'Date'), fDate), body, msg, ok);
}

function viewBody() {
  store(CORPS_SUB, 'mesures'); setTab('corps');
  const list = Object.values(db.body).filter(b => !b.deleted).sort((a, b) => a.date.localeCompare(b.date));
  const pts = key => list.filter(b => b[key] != null).map(b => ({ t: parseYmd(b.date).getTime(), v: b[key] }));
  const wPts = pts('poids');
  const avg = wPts.map(p => {
    const win = wPts.filter(q => q.t <= p.t && q.t > p.t - 7 * 864e5);
    return { t: p.t, v: Math.round(win.reduce((a, q) => a + q.v, 0) / win.length * 10) / 10 };
  });
  const last = [...list].reverse().find(b => b.poids != null);
  const prevW = [...list].reverse().filter(b => b.poids != null)[1];

  // Bilan des mensurations : dernière valeur et évolution depuis la première mesure.
  const summaryRows = MEASURES.map(m => {
    const p = pts(m.key); if (!p.length) return null;
    const first = p[0].v, lastV = p[p.length - 1].v, d = Math.round((lastV - first) * 10) / 10;
    const good = d === 0 ? '' : (m.better === 'down' ? d < 0 : d > 0) ? 'up' : 'down';
    return h('tr', {}, h('td', {}, m.short), h('td', {}, `${fmtKg(lastV)} cm`),
      h('td', { class: 'delta ' + good }, p.length > 1 ? `${d > 0 ? '+' : ''}${fmtKg(d)} cm` : 'première mesure'));
  }).filter(Boolean);

  mount(
    h('div', { class: 'row between' }, h('h1', {}, 'Corps'), syncChip()),
    corpsSeg('mesures'),
    remindBanner(),
    // Carte de la dernière pesée ; sa ligne « Saisir » déplie le formulaire de saisie juste dessous.
    h('div', { class: 'card fold' },
      last ? [h('div', { class: 'row between' }, h('span', { class: 'sub' }, `Dernière pesée, ${fmtDate(last.date)}${last.src?.poids === 'withings' && last.withings?.at ? ' ' + fmtHour(last.withings.at) : ''}`),
        last.src?.poids === 'withings' ? h('span', { class: 'wb' }, '⚖ Withings') : srcOf('poids') === 'manuel' ? h('span', { class: 'wb man' }, '✎ Manuel') : null),
      h('div', { class: 'row', style: 'align-items:baseline;gap:18px' }, h('div', { class: 'big' }, `${fmtKg(last.poids)} kg`),
        last.mg != null ? h('div', { class: 'mid' }, `${fmtKg(last.mg)} %`) : null),
      prevW ? h('div', { class: 'sub delta ' + (last.poids <= prevW.poids ? 'up' : 'down') }, `${last.poids - prevW.poids > 0 ? '+' : ''}${fmtKg(Math.round((last.poids - prevW.poids) * 10) / 10)} kg depuis ${fmtDate(prevW.date)}`) : null]
        : h('div', { class: 'sub' }, 'Aucune pesée pour l\'instant.'),
      h('button', { class: 'more', 'aria-expanded': String(!!ui.bodyEntry), onclick: () => { ui.bodyEntry = ui.bodyEntry ? null : 'mesures'; viewBody(); } },
        h('span', {}, 'Saisir'), h('span', { 'aria-hidden': 'true' }, ui.bodyEntry ? '⌃' : '›'))),
    ui.bodyEntry ? entryForm(ui.bodyEntry) : null,
    summaryRows.length ? [h('h2', {}, 'Évolution des mensurations'),
      h('div', { class: 'card' }, h('table', {}, h('tr', {}, h('th', {}, 'Mesure'), h('th', {}, 'Dernière'), h('th', {}, 'Depuis la 1re')), summaryRows))] : null,
    h('h2', {}, 'Poids'),
    wPts.length ? lineChart([{ name: 'Moyenne 7 jours', points: avg }, { name: 'Pesée', points: wPts, raw: true, line: false }], 'kg') : h('p', { class: 'muted' }, 'Aucune pesée.'),
    pts('mg').length ? [h('h2', {}, 'Masse grasse'), lineChart([{ name: 'Masse grasse', points: pts('mg') }], '%')] : null,
    MEASURES.map(m => pts(m.key).length ? [h('h2', {}, m.label), lineChart([{ name: m.label, points: pts(m.key) }], 'cm')] : null),
    h('details', {}, h('summary', {}, 'Toutes les mesures'),
      h('table', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'kg'), h('th', {}, '% gras'), MEASURES.map(m => h('th', {}, m.short)), h('th', {})),
        [...list].reverse().map(b => h('tr', {}, h('td', {}, fmtDate(b.date)), h('td', {}, fmtKg(b.poids) || '–'), h('td', {}, fmtKg(b.mg) || '–'), MEASURES.map(m => h('td', {}, fmtKg(b[m.key]) || '–')),
          h('td', {}, Object.values(b.src || {}).includes('withings') ? h('span', { class: 'wb' }, '⚖') : b.poids != null || b.mg != null ? h('span', { class: 'mb' }, '✎') : ''))))));
}

// ---------- Synchronisation GitHub ----------
const sync = { state: cfgOk() ? 'idle' : 'off', at: null, msg: '', log: [] };
let syncTimer = null, syncing = false, syncStartedAt = 0;
// Journal visible dans Réglages : permet de voir ce que fait la synchro sur le téléphone.
function slog(msg) {
  const d = new Date();
  sync.log.unshift(`${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}  ${msg}`);
  sync.log.length = Math.min(sync.log.length, 10);
  const el = document.getElementById('sync-log');
  if (el) el.textContent = sync.log.join('\n');
}
const wait = ms => new Promise(r => setTimeout(r, ms));
function cfgOk() { return !!(cfg.owner && cfg.repo && cfg.token); }
function syncChip() {
  const label = { off: 'Local seulement', idle: 'Synchro en attente', busy: sync.phase === 'withings' ? 'Withings…' : 'Synchro…', ok: `Synchronisé ${sync.at || ''}`, err: 'Erreur de synchro' }[sync.state];
  return h('span', { class: 'chip sync ' + (sync.state === 'ok' ? 'ok' : sync.state === 'err' ? 'err' : ''), onclick: () => syncNow(true) }, label);
}
function explainError(msg) {
  if (/Load failed|Failed to fetch|NetworkError/i.test(msg)) return 'impossible de joindre GitHub (vérifie ta connexion).';
  if (/401/.test(msg)) return 'jeton refusé (401). Vérifie qu\'il est bien copié en entier et qu\'il n\'a pas expiré.';
  if (/403/.test(msg)) return 'accès refusé (403). Le jeton doit avoir la permission « Contents : Read and write » sur le dépôt muscu-data.';
  if (/404/.test(msg)) return 'dépôt introuvable (404). Vérifie le compte et le nom du dépôt, et que le jeton couvre bien muscu-data.';
  if (msg === 'hors ligne') return 'pas de réseau pour le moment.';
  return msg;
}
const FIELD_LABELS = { owner: 'Compte GitHub', repo: 'Dépôt de données', path: 'Fichier', token: 'Jeton d\'accès' };
const missingFields = () => Object.keys(FIELD_LABELS).filter(k => !cfg[k]).map(k => FIELD_LABELS[k]);
function syncMessage() {
  if (sync.state === 'off') { const m = missingFields(); return m.length ? `Il manque : ${m.join(', ')}. Les textes gris sont des exemples, pas des valeurs saisies.` : 'Renseigne les 4 champs pour activer la synchro.'; }
  if (sync.state === 'busy') return 'Synchronisation en cours…';
  if (sync.state === 'ok') return `Synchronisé à ${sync.at}. ${sync.info || ''}`;
  if (sync.state === 'err') return `Échec : ${explainError(sync.msg)}`;
  return 'Prêt. Touche le bouton pour synchroniser.';
}
function refreshChips() {
  document.querySelectorAll('.chip.sync').forEach(c => c.replaceWith(syncChip()));
  const line = document.getElementById('sync-line');
  if (line) { line.textContent = syncMessage(); line.className = 'sync-line ' + (sync.state === 'ok' ? 'ok' : sync.state === 'err' ? 'err' : ''); }
  const sum = document.getElementById('sync-sum');
  if (sum) sum.replaceChildren(...syncSummary());
  const btn = document.getElementById('sync-btn');
  if (btn) {
    const busy = sync.state === 'busy', flash = Date.now() < (sync.flashUntil || 0);
    btn.disabled = busy;
    btn.classList.toggle('busy', busy);
    btn.classList.toggle('success', !busy && flash && sync.state === 'ok');
    btn.classList.toggle('fail', !busy && flash && sync.state === 'err');
    btn.textContent = busy ? 'Synchronisation…' : flash && sync.state === 'ok' ? '✓ Synchronisé' : flash && sync.state === 'err' ? '✕ Échec' : 'Synchroniser maintenant';
  }
}
function scheduleSync() {
  if (!cfgOk()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, 4000);
}
const ghUrl = () => `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${cfg.path}`;
const ghHeaders = () => ({ Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
// fetch avec délai maximum : sans lui, une requête bloquée laisserait la synchro « en cours » indéfiniment.
// data.json grossit avec les années (0,9 Mo pour 2 ans, environ 10 s en 4G) : ses lectures et écritures ont 60 s,
// les petits fichiers 15 s.
const BIG_MS = 60000;
async function ghFetch(url, opt, ms = 15000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opt, signal: ctl.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? `délai dépassé (${ms / 1000} s sans réponse de GitHub)` : e.message); }
  finally { clearTimeout(t); }
}
async function ghGet() {
  slog('Lecture du fichier sur GitHub…');
  const r = await ghFetch(ghUrl(), { headers: ghHeaders(), cache: 'no-store' }, BIG_MS);
  slog(`Lecture : réponse ${r.status}`);
  if (r.status === 404) return { sha: null, data: null };
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const j = await r.json();
  return { sha: j.sha, data: await ghContent(ghUrl(), j, BIG_MS) };
}
// Contenu d'un fichier du dépôt. Au-delà de 1 Mo, GitHub renvoie un contenu vide (encoding « none ») :
// on le redemande alors au format brut, qui va jusqu'à 100 Mo.
async function ghContent(url, j, ms) {
  if (j.encoding !== 'none' && j.content) return decodeContent(j);
  const r = await ghFetch(url, { headers: { ...ghHeaders(), Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' }, ms);
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  return JSON.parse(await r.text());
}
async function ghPut(data, sha) {
  // Sans indentation : le fichier grossit presque deux fois moins vite.
  const body = { message: `sync ${new Date().toISOString()}`, content: btoa(unescape(encodeURIComponent(JSON.stringify(data)))) };
  if (sha) body.sha = sha;
  slog('Envoi des données vers GitHub…');
  const r = await ghFetch(ghUrl(), { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) }, BIG_MS);
  slog(`Envoi : réponse ${r.status}`);
  if (r.status === 409 || r.status === 422) { const e = new Error('conflit'); e.conflict = true; throw e; }
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
}
// Fusion exercice par exercice, partagée avec le dashboard (merge.js) : deux appareils qui modifient
// la même séance ne s'écrasent plus.
const merge = mergeData;

// Programme : lecture seule de programs.json (écrit par le dashboard PC, à côté du fichier de données).
// Renvoie true si une nouvelle version est arrivée. Un échec ici ne fait pas échouer la synchro des séances.
async function pullPrograms() {
  try {
    const url = ghUrl().replace(/[^/]+$/, 'programs.json');
    const r = await ghFetch(url, { headers: ghHeaders(), cache: 'no-store' });
    if (r.status === 404 || !r.ok) return false;
    const j = await r.json();
    const p = await ghContent(url, j);
    if (!Array.isArray(p.versions) || JSON.stringify(p.versions) === JSON.stringify(programs?.versions)) return false;
    programs = { versions: p.versions }; store(PKEY, programs); fillExercises();
    slog(`Programme reçu : ${programFor(today()).label}`);
    return true;
  } catch (e) { slog(`Programme non lu : ${e.message}`); return false; }
}
async function syncNow(manual, forceWithings) {
  const isManual = manual === true;
  slog(isManual ? 'Appui sur « Synchroniser maintenant »' : 'Synchro automatique');
  if (!cfgOk()) { slog(`Annulé : il manque ${missingFields().join(', ')}`); sync.state = 'off'; if (isManual) go('#/sync'); return; }
  // Une synchro bloquée depuis plus de 3 min ne doit pas empêcher les suivantes (lecture et envoi de data.json : 60 s chacun au plus).
  if (syncing && Date.now() - syncStartedAt < 180000) { slog('Une synchro est déjà en cours, appui ignoré'); return; }
  if (!navigator.onLine) { slog('Annulé : le téléphone indique « hors ligne »'); if (isManual) { sync.state = 'err'; sync.msg = 'hors ligne'; refreshChips(); } return; }
  syncing = true; syncStartedAt = Date.now(); sync.state = 'busy'; refreshChips();
  let localChanged = false;
  try {
    if (!(await verifyAccess())) throw new Error('compte non autorisé');
    await pullWithings(); // réglage « automatique » à jour avant l'import
    const wi = await withingsFetch(forceWithings === true, isManual);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const remote = await ghGet();
        const merged = merge(db, remote.data);
        if (wi?.days) { const r = applyDays(merged.body, wi.days, Date.now()); Object.assign(merged.body, r.out); wi.count = r.count; }
        const changedRemote = JSON.stringify(merged) !== JSON.stringify({ sessions: remote.data?.sessions || {}, body: remote.data?.body || {} });
        localChanged = JSON.stringify(merged) !== JSON.stringify(db);
        db = merged; store(KEY, db);
        if (changedRemote) await ghPut(merged, remote.sha);
        break;
      } catch (e) { if (!e.conflict || attempt) throw e; }
    }
    if (wi) {
      const before = activity;
      try { await withingsSave(wi); } catch (e) { slog(`État Withings non écrit : ${e.message}`); }
      if (activity !== before) localChanged = true;
    }
    if (await pullPrograms()) localChanged = true;
    if (await pullReminder()) localChanged = true;
    if (await pullGoals()) localChanged = true;
    if (await pullSupp()) localChanged = true;
    if (await pullSleepInbox(isManual || forceWithings === true)) localChanged = true;
    if (await pullSleep(isManual)) localChanged = true;
    if (!wi?.stepDays && await pullActivity()) localChanged = true;
    sync.state = 'ok'; const d = new Date(); sync.at = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; sync.msg = '';
    const nS = Object.values(db.sessions).filter(r => !r.deleted).length, nB = Object.values(db.body).filter(b => !b.deleted).length;
    sync.info = `${nS} séance${nS > 1 ? 's' : ''} et ${nB} mesure${nB > 1 ? 's' : ''} sur GitHub.`;
  } catch (e) { sync.state = 'err'; sync.msg = String(e.message || e); slog(`Échec : ${sync.msg}`); }
  // L'état « en cours » reste visible au moins 0,8 s, même si la réponse de GitHub est très rapide.
  if (isManual) await wait(Math.max(0, 800 - (Date.now() - syncStartedAt)));
  syncing = false;
  if (sync.state === 'ok') slog(`Terminé : ${sync.info}`);
  if (isManual) { sync.flashUntil = Date.now() + 2000; setTimeout(refreshChips, 2100); }
  refreshChips();
  if (accessState() !== 'ok') return render(); // compte retiré de la liste : écran « Appli réservée »
  // Des données distantes sont arrivées : on redessine les vues de lecture (pas la séance en cours de saisie).
  // (la page Exercices garde sa recherche en cours : pas de redessin.)
  // (Corps n'est pas redessiné pendant une saisie dépliée : les champs en cours seraient perdus.)
  // (Réglages aussi : ses résumés d'objectifs et de données suivies dépendent des fichiers reçus.)
  const readOnlyView = ['', '#/', '#/historique', '#/historique/seances', '#/reglages'].includes(location.hash) || (location.hash === '#/corps' && !ui.bodyEntry)
    || location.hash === '#/objectifs' || location.hash === '#/corps/nutrition' || location.hash === '#/corps/sommeil' || location.hash.startsWith('#/ex/');
  if (localChanged && readOnlyView) render();
  if (location.hash === '#/withings' && wConnected()) render(); // résultat de l'import
  if (location.hash === '#/sources' && srcOf('sommeil') === 'sante') render(); // état des nuits du raccourci
}

// ---------- Réglages, export / import ----------
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function toCsv() {
  const lines = ['date;seance;exercice;serie;kg;reps;reserve;charge;duree_seance_min'];
  for (const r of Object.values(db.sessions).filter(x => !x.deleted).sort((a, b) => a.date.localeCompare(b.date))) {
    const dur = r.clock?.start ? Math.round(sessionDuration(r) / 60e3) : '';
    for (const [exId, e] of Object.entries(r.entries || {})) {
      doneSets(e).forEach((x, i) => lines.push([r.date, r.name, EXERCISES[exId]?.name || exId, i + 1, String(x.kg).replace('.', ','), x.reps, x.rir, e.load === 'up' ? 'trop legere' : e.load === 'down' ? 'trop lourde' : '', dur].join(';')));
    }
  }
  return lines.join('\n');
}
// Ligne de liste qui ouvre une rubrique de Réglages
function navRow(href, icon, icCls, title, summary, summaryId) {
  return h('a', { class: 'navrow', href },
    h('span', { class: 'ic ' + icCls }, icon),
    h('span', {}, h('b', {}, title), h('small', { id: summaryId }, summary)),
    h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
}
const syncIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4' }));
const progIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01' }));
const progSummary = () => `${programFor(today()).label}${pdoc?.draft ? ' · brouillon en cours' : ''}`;
const saveIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M12 3v12M7 10l5 5 5-5M4 20h16' }));
function syncSummary() {
  const st = { off: ['', 'Non configurée'], idle: ['', 'Prête'], busy: ['', 'Synchronisation…'], ok: ['ok', `Synchronisé à ${sync.at || ''}`], err: ['err', 'Erreur de synchro'] }[sync.state];
  return [h('span', { class: 'dot ' + st[0] }), st[1]];
}
// ---------- Balance Withings ----------
// L'iPhone importe lui-même pesées et pas à chaque synchro (ouverture de l'appli, retour dessus), au plus toutes les 2 min.
// Identifiants et jetons Withings : seulement dans cet iPhone (muscu.withings.auth), ni OneDrive ni GitHub.
// withings.json du dépôt privé : réglage « récupération automatique » partagé avec le dashboard, et état du dernier import.
const WKEY = 'muscu.withings', WAUTH = 'muscu.withings.auth';
let wstate = load(WKEY, null), wauth = load(WAUTH, {}), wMsg = '';
const W_API = load('muscu.wapi', null) || 'https://wbsapi.withings.net'; // surchargé uniquement pour les tests
const W_AUTH_URL = 'https://account.withings.com/oauth2_user/authorize2';
// Page relais déclarée chez Withings comme adresse de retour : elle renvoie la réponse vers l'appli.
const W_RELAY = location.origin + location.pathname.replace(/[^/]*$/, '') + 'withings-callback.html';
const W_SINCE = '2026-10-26'; // date de départ de l'import
const W_YEAR = 365 * 864e5, W_EVERY = 120e3;
const wConnected = () => !!wauth.refreshToken;
const hasStepsScope = () => /user\.activity/.test(wauth.scope || '');
const decodeContent = j => JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, '')))));
async function pullWithings() {
  try {
    const r = await ghFetch(ghUrl().replace(/[^/]+$/, 'withings.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return; // 404 : Withings jamais connecté
    wstate = await ghContent(r.url, await r.json()); store(WKEY, wstate);
  } catch (e) { slog(`État Withings non lu : ${e.message}`); }
}
// Lit un fichier JSON du dépôt privé, le transforme et le réécrit. fn renvoie null : rien à écrire.
async function updateRepoJson(name, fn, message) {
  const url = ghUrl().replace(/[^/]+$/, name);
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await ghFetch(url, { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok && r.status !== 404) throw new Error(`GitHub ${r.status}`);
    const j = r.status === 404 ? null : await r.json();
    const next = fn(j ? await ghContent(url, j) : {});
    if (!next) return null;
    const body = { message: `${message} ${new Date().toISOString()}`, content: btoa(unescape(encodeURIComponent(JSON.stringify(next, null, 1)))) };
    if (j) body.sha = j.sha;
    const p = await ghFetch(url, { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
    if (p.status === 409 || p.status === 422) continue;
    if (!p.ok) throw new Error(`GitHub ${p.status}`);
    return next;
  }
  throw new Error('conflit, réessaie');
}
// Le jeton passe dans le corps de la requête : un en-tête Authorization serait bloqué par Safari (CORS de Withings).
async function wpost(p, params) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(W_API + p, { method: 'POST', body: new URLSearchParams(params), signal: ctl.signal });
    const j = await r.json().catch(() => ({}));
    if (j.status !== 0) throw new Error(`Withings : erreur ${j.status ?? r.status}${j.error ? ` (${j.error})` : ''}`);
    return j.body;
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'Withings : délai dépassé (15 s)' : e.message); }
  finally { clearTimeout(t); }
}
function keepTokens(b) {
  Object.assign(wauth, { accessToken: b.access_token, refreshToken: b.refresh_token, expiresAt: Date.now() + (b.expires_in || 10800) * 1000, refreshedAt: Date.now(), scope: b.scope || wauth.scope });
  store(WAUTH, wauth);
}
async function wToken() {
  if (wauth.accessToken && wauth.expiresAt > Date.now() + 60e3) return wauth.accessToken;
  // Withings remplace le jeton de rafraîchissement à chaque usage : le nouveau est enregistré aussitôt.
  keepTokens(await wpost('/v2/oauth2', { action: 'requesttoken', grant_type: 'refresh_token', client_id: wauth.clientId, client_secret: wauth.clientSecret, refresh_token: wauth.refreshToken }));
  return wauth.accessToken;
}
function withingsConnect(clientId, clientSecret) {
  const state = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => pad2(b.toString(16))).join('');
  Object.assign(wauth, { clientId, clientSecret, state }); store(WAUTH, wauth);
  location.href = `${W_AUTH_URL}?${new URLSearchParams({ response_type: 'code', client_id: clientId, scope: 'user.metrics,user.activity', redirect_uri: W_RELAY, state })}`;
}
// Retour de la page d'accord Withings, via la page relais : ?code=…&state=…
async function finishWithingsAuth(q) {
  try {
    if (q.get('error')) throw new Error(`accès refusé (${q.get('error')})`);
    if (!wauth.state || q.get('state') !== wauth.state) throw new Error('réponse Withings inattendue, recommence la connexion');
    delete wauth.state;
    keepTokens(await wpost('/v2/oauth2', { action: 'requesttoken', grant_type: 'authorization_code', client_id: wauth.clientId, client_secret: wauth.clientSecret, code: q.get('code'), redirect_uri: W_RELAY }));
    wMsg = 'Connectée. Premier import en cours…';
  } catch (e) { wMsg = `Connexion impossible : ${e.message}`; store(WAUTH, wauth); }
  if (location.hash === '#/withings') render();
  syncNow(false, wConnected());
}
async function withingsDisconnect() {
  for (const k of ['accessToken', 'refreshToken', 'expiresAt', 'refreshedAt', 'lastError', 'lastStepsError', 'lastTry']) delete wauth[k];
  store(WAUTH, wauth);
  const next = await updateRepoJson('withings.json', d => ({ ...d, connected: false, by: 'iphone', statusAt: Date.now() }), 'withings');
  if (next) { wstate = next; store(WKEY, wstate); }
}

const r1 = v => Math.round(v * 10) / 10;
// Pesées depuis W_SINCE, une par jour : la première du matin, avec la masse grasse de cette même pesée
// (sinon la première masse grasse du jour).
async function wFetchDays(token) {
  const groups = [];
  let offset = 0;
  for (let page = 0; page < 50; page++) {
    const b = await wpost('/measure', {
      action: 'getmeas', meastypes: '1,6', category: '1', access_token: token,
      startdate: String(Math.floor(parseYmd(W_SINCE).getTime() / 1000)), enddate: String(Math.floor(Date.now() / 1000)),
      ...(offset ? { offset: String(offset) } : {}),
    });
    groups.push(...(b.measuregrps || []));
    if (!b.more) break;
    offset = b.offset;
  }
  const days = {};
  for (const g of groups.sort((a, b) => a.date - b.date)) {
    const val = t => { const m = (g.measures || []).find(x => x.type === t); return m ? r1(m.value * 10 ** m.unit) : null; };
    const d = ymd(new Date(g.date * 1000)), w = val(1), f = val(6);
    if (d < W_SINCE) continue;
    const cur = days[d] || (days[d] = { at: null, poids: null, mg: null });
    if (w != null && cur.poids == null) { cur.poids = w; cur.at = g.date * 1000; if (f != null) cur.mg = f; }
    else if (f != null && cur.mg == null) cur.mg = f;
    if (cur.at == null) cur.at = g.date * 1000;
  }
  return days;
}
// Priorité à Withings : une pesée remplace la saisie manuelle du même jour, sauf si la saisie a été corrigée
// après un import précédent de ce jour-là. Une journée supprimée après import n'est pas recréée.
function applyDays(body, days, now) {
  const out = {};
  let count = 0;
  for (const [d, w] of Object.entries(days)) {
    const raw = body[d];
    if (raw && raw.deleted && raw.withings && raw.withings.at === w.at) continue;
    const cur = raw && !raw.deleted ? raw : null;
    const prevW = cur && cur.withings;
    if (prevW && prevW.at === w.at && prevW.poids === w.poids && prevW.mg === w.mg) continue;
    const rec = { ...(cur || {}), id: d, date: d, deleted: false };
    const src = { ...((cur && cur.src) || {}) }, replaced = { ...((prevW && prevW.replaced) || {}) };
    let changed = false;
    for (const k of ['poids', 'mg']) {
      if (w[k] == null) continue;
      if (prevW && cur[k] != null && cur[k] !== prevW[k]) continue; // corrigé à la main après l'import
      if (!prevW && cur && cur[k] != null && cur[k] !== w[k]) replaced[k] = cur[k];
      if (rec[k] !== w[k] || src[k] !== 'withings') changed = true;
      rec[k] = w[k];
      src[k] = 'withings';
    }
    rec.src = src;
    rec.withings = { at: w.at, poids: w.poids, mg: w.mg, importedAt: now, ...(Object.keys(replaced).length ? { replaced } : {}) };
    rec.updatedAt = now;
    out[d] = rec;
    if (changed) count++;
  }
  return { out, count };
}
// Pas quotidiens depuis W_SINCE (le jour en cours est partiel).
async function wFetchSteps(token) {
  const days = {};
  let offset = 0;
  for (let page = 0; page < 50; page++) {
    const b = await wpost('/v2/measure', {
      action: 'getactivity', startdateymd: W_SINCE, enddateymd: today(), data_fields: 'steps', access_token: token,
      ...(offset ? { offset: String(offset) } : {}),
    });
    for (const a of b.activities || []) if (a.date >= W_SINCE && a.steps != null) days[a.date] = { pas: Math.round(a.steps) };
    if (!b.more) break;
    offset = b.offset;
  }
  return days;
}
// Nuits depuis W_SINCE (résumé par nuit : durées des phases en secondes, fréquences, appareil source).
// Clé : la date du réveil. Même autorisation que les pas (user.activity).
const SLEEP_FIELDS = 'total_sleep_time,total_timeinbed,deepsleepduration,lightsleepduration,remsleepduration,wakeupduration,wakeupcount,durationtosleep,durationtowakeup,sleep_score,hr_average,hr_min,rr_average,breathing_disturbances_intensity';
// sleepSeen : ce que Withings a renvoyé au dernier appel (nombre de nuits brutes, appareils), gardé même à zéro
// dans withings.json pour savoir si l'import a eu lieu.
let sleepSeen = null;
async function wFetchSleep(token) {
  const nights = {};
  let offset = 0;
  sleepSeen = { count: 0, models: [] };
  for (let page = 0; page < 50; page++) {
    const b = await wpost('/v2/sleep', {
      action: 'getsummary', startdateymd: W_SINCE, enddateymd: today(), data_fields: SLEEP_FIELDS, access_token: token,
      ...(offset ? { offset: String(offset) } : {}),
    });
    for (const n of b.series || []) {
      sleepSeen.count++;
      if (n.model != null && !sleepSeen.models.includes(String(n.model))) sleepSeen.models.push(String(n.model));
      const d = n.date || (n.enddate ? ymd(new Date(n.enddate * 1000)) : null);
      if (!d || d < W_SINCE) continue;
      const x = n.data || {};
      const prev = nights[d];
      // Deux nuits le même jour (sieste, appareil en double) : on garde la plus longue.
      if (prev && (prev.total || 0) >= (x.total_sleep_time || 0)) continue;
      nights[d] = {
        start: n.startdate ? n.startdate * 1000 : null, end: n.enddate ? n.enddate * 1000 : null,
        total: x.total_sleep_time ?? null, inbed: x.total_timeinbed ?? null,
        deep: x.deepsleepduration ?? null, light: x.lightsleepduration ?? null, rem: x.remsleepduration ?? null, awake: x.wakeupduration ?? null,
        wakeups: x.wakeupcount ?? null, latency: x.durationtosleep ?? null, outLatency: x.durationtowakeup ?? null,
        score: x.sleep_score ?? null, hr: x.hr_average ?? null, hrMin: x.hr_min ?? null, rr: x.rr_average ?? null,
        model: n.model ?? null, modelId: n.model_id ?? null, modified: n.modified ?? null,
      };
    }
    if (!b.more) break;
    offset = b.offset;
  }
  return nights;
}
// Déroulé d'une nuit (hypnogramme) : états minute par minute, regroupés en blocs.
// hyp = { t0 (ms), s: [[début en min depuis t0, durée en min, état]] } ; état 0 éveillé, 1 léger, 2 profond, 3 paradoxal.
// Withings limite chaque demande à moins de 24 h : une demande par nuit.
async function wFetchHypno(token, night) {
  if (!night.start || !night.end) return null;
  const from = Math.floor(night.start / 1000) - 600, to = Math.min(Math.floor(night.end / 1000) + 600, from + 86000);
  const b = await wpost('/v2/sleep', { action: 'get', startdate: String(from), enddate: String(to), access_token: token });
  const blocks = [];
  for (const x of (b.series || []).filter(x => x.startdate && x.enddate && x.state != null).sort((a, z) => a.startdate - z.startdate)) {
    const st = Math.round((x.startdate * 1000 - night.start) / 60e3), dur = Math.round((x.enddate - x.startdate) / 60);
    const last = blocks[blocks.length - 1];
    if (last && last[2] === x.state && Math.abs(last[0] + last[1] - st) <= 1) last[1] += dur;
    else if (dur > 0) blocks.push([st, dur, x.state]);
  }
  return { t0: night.start, s: blocks };
}
const HYP_PER_SYNC = 7; // nuits sans déroulé complétées à chaque synchro (les plus récentes d'abord)
// Étape Withings de la synchro. force : « Importer maintenant » (ignore le réglage automatique et le délai) ;
// manual : appui sur la pastille de synchro (ignore seulement le délai). Renvoie null s'il n'y a rien à faire.
async function withingsFetch(force, manual) {
  if (!wConnected()) return null;
  const wPoids = srcOf('poids') === 'withings', wPas = srcOf('pas') === 'withings';
  const wSleep = hasStepsScope() && srcOf('sommeil') === 'withings';
  if (!wPoids && !wPas && !wSleep) return null; // Données suivies : rien ne vient de Withings
  if (!force && wstate?.auto === false) return null;
  if (!force && !manual && Date.now() - (wauth.lastTry || 0) < W_EVERY) return null;
  wauth.lastTry = Date.now(); store(WAUTH, wauth);
  slog('Import Withings…'); sync.phase = 'withings'; refreshChips();
  try {
    const token = await wToken();
    const days = wPoids ? await wFetchDays(token) : {};
    let steps = null, stepsError = null;
    // Pas : un échec ne fait pas échouer l'import des pesées.
    if (wPas && hasStepsScope()) { try { steps = await wFetchSteps(token); } catch (e) { stepsError = String(e.message || e); } }
    // Nuits : même principe, un échec n'empêche ni les pesées ni les pas.
    let sleep = null, sleepError = null;
    if (wSleep) { try { sleep = await wFetchSleep(token); } catch (e) { sleepError = String(e.message || e); slog(`Nuits Withings : ${sleepError}`); } }
    // Déroulé des nuits qui n'en ont pas encore (hyp vide = demandé, rien reçu : pas redemandé).
    if (sleep) {
      const todo = Object.keys(sleep).sort().reverse().filter(d => sleepData?.nights?.[d]?.hyp === undefined).slice(0, HYP_PER_SYNC);
      for (const d of todo) {
        try { sleep[d].hyp = await wFetchHypno(token, sleep[d]) || { t0: sleep[d].start, s: [] }; }
        catch (e) { sleepError = `déroulé : ${e.message || e}`; slog(`Déroulé de la nuit du ${d} : ${e.message || e}`); break; }
      }
    }
    return { days, steps, stepsError, sleep, sleepError, sleepSeen: wSleep ? sleepSeen : null, count: 0, stepDays: 0, sleepNights: 0 };
  } catch (e) { const error = String(e.message || e); slog(error); return { error }; }
  finally { sync.phase = ''; refreshChips(); }
}
// Après l'envoi de data.json : pas dans activity.json, puis état du dernier import (pour le dashboard).
async function withingsSave(wi) {
  const now = Date.now();
  if (wi.steps) {
    const next = await updateRepoJson('activity.json', d => {
      const old = d.days || {};
      wi.stepDays = Object.keys(wi.steps).filter(k => old[k]?.pas !== wi.steps[k].pas).length;
      return wi.stepDays ? { days: { ...old, ...wi.steps }, since: W_SINCE, updatedAt: now } : null;
    }, 'withings pas');
    if (next) { activity = next; store(AKEY, activity); }
  }
  if (wi.sleep) {
    // sleep.json : nuits importées (nights) ; les notes du matin (notes) y seront rangées à part, jamais écrasées par l'import.
    const next = await updateRepoJson('sleep.json', d => {
      const old = d.nights || {};
      // Le déroulé déjà reçu est conservé quand le résumé de la nuit est réimporté sans lui.
      for (const k of Object.keys(wi.sleep)) if (wi.sleep[k].hyp === undefined && old[k]?.hyp !== undefined) wi.sleep[k].hyp = old[k].hyp;
      const changed = Object.keys(wi.sleep).filter(k => JSON.stringify(old[k]) !== JSON.stringify(wi.sleep[k]));
      wi.sleepNights = changed.length;
      return changed.length ? { ...d, nights: { ...old, ...wi.sleep }, since: W_SINCE, src: 'withings', updatedAt: now } : null;
    }, 'withings nuits');
    if (next) { sleepData = next; store(SLKEY, sleepData); }
  }
  if (wi.error) wauth.lastError = wi.error;
  else Object.assign(wauth, { lastImport: now, lastCount: wi.count, lastStepDays: wi.stepDays, lastError: null, lastStepsError: wi.stepsError });
  store(WAUTH, wauth);
  if (!wi.error) Object.assign(wauth, { lastSleepNights: wi.sleepNights, lastSleepError: wi.sleepError });
  store(WAUTH, wauth);
  wMsg = wi.error ? `Échec : ${wi.error}` : `Import terminé : ${importTxt(wi.count, wi.stepDays, wi.sleepNights)}.`;
  const patch = wi.error ? { lastError: wi.error }
    : { connected: true, by: 'iphone', steps: hasStepsScope(), lastImport: now, lastCount: wi.count, lastError: null, lastStepsError: wi.stepsError, lastSleepError: wi.sleepError, since: W_SINCE, validUntil: wauth.refreshedAt + W_YEAR,
      ...(wi.sleepSeen ? { sleepSeen: { ...wi.sleepSeen, at: now } } : {}) };
  // Écrit quand quelque chose change, sinon au plus une fois par heure (évite un commit à chaque ouverture).
  const next = await updateRepoJson('withings.json', d => {
    const changed = (d.lastError ?? null) !== (patch.lastError ?? null) || (d.lastStepsError ?? null) !== (patch.lastStepsError ?? d.lastStepsError ?? null)
      || (d.lastSleepError ?? null) !== (patch.lastSleepError ?? d.lastSleepError ?? null)
      || (wi.sleepSeen && (d.sleepSeen?.count !== wi.sleepSeen.count || String(d.sleepSeen?.models) !== String(wi.sleepSeen.models)))
      || (!wi.error && d.connected !== true) || wi.count > 0 || wi.stepDays > 0 || wi.sleepNights > 0 || now - (d.statusAt || 0) > 3600e3;
    return changed ? { ...d, ...patch, statusAt: now } : null;
  }, 'withings');
  if (next) { wstate = next; store(WKEY, wstate); }
}
const importTxt = (count, stepDays, nights) => `${count ? `${plural(count, 'pesée')} importée${count > 1 ? 's' : ''}` : 'aucune nouvelle pesée'}${stepDays ? `, pas sur ${plural(stepDays, 'jour')}` : ''}${nights ? `, ${plural(nights, 'nuit')}` : ''}`;
// Pas quotidiens (activity.json), écrits par l'import Withings ci-dessus.
const SLKEY = 'muscu.sleep';
let sleepData = load(SLKEY, { nights: {} });
// Nuits du raccourci iOS « Nuits Muscu » (v88, source « sante ») : fichiers sleep/inbox/*.csv de muscu-data (sleep.js).
// Chaque fichier couvre les 8 derniers jours : la nuit la plus ancienne peut être coupée, on garde les 7 suivantes.
// Une nuit déjà reçue n'est remplacée que par une version au moins aussi longue. Les fichiers des jours passés sont
// supprimés une fois rangés ; celui du jour reste, il dit au raccourci qu'il a déjà envoyé ce matin.
// sleep.json garde inbox = { at: dernier passage qui a trouvé des fichiers, file: dernier fichier, bad, unknown }.
let inboxTry = 0;
const SLEEP_HISTO_RE = /^\d{4}-\d{2}-\d{2}-histo\.csv$/i;
async function pullSleepInbox(manual) {
  if (srcOf('sommeil') !== 'sante') return false;
  if (!manual && Date.now() - inboxTry < W_EVERY) return false;
  inboxTry = Date.now();
  const base = ghUrl().replace(/[^/]+$/, 'sleep/inbox');
  try {
    const r = await ghFetch(base, { headers: ghHeaders(), cache: 'no-store' });
    if (r.status === 404) return false; // rien encore déposé
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const files = (await r.json()).filter(f => f.type === 'file' && /^\d{4}-\d{2}-\d{2}.*\.csv$/i.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
    if (!files.length) return false;
    const nights = {}, unknown = [];
    let bad = 0, histo = null;
    for (const f of files) {
      const t = await ghFetch(`${base}/${encodeURIComponent(f.name)}`, { headers: { ...ghHeaders(), Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' });
      if (!t.ok) throw new Error(`GitHub ${t.status} (${f.name})`);
      const p = parseSleepCsv(await t.text());
      bad += p.bad; for (const u of p.unknown) if (!unknown.includes(u)) unknown.push(u);
      // Fichier <jour>-histo.csv (v91) : rattrapage ponctuel de 185 jours par une copie du raccourci.
      const isHisto = SLEEP_HISTO_RE.test(f.name);
      const d0 = parseYmd(f.name.slice(0, 10)); d0.setDate(d0.getDate() - (isHisto ? 186 : 7));
      const got = sleepNights(p.samples, ymd(d0));
      for (const [d, n] of Object.entries(got)) if (!nights[d] || nights[d].total <= n.total) nights[d] = n;
      if (isHisto) { const ks = Object.keys(got).sort(); histo = { n: ks.length, from: ks[0] || null, to: ks[ks.length - 1] || null }; }
    }
    const now = Date.now(), last = files[files.length - 1].name;
    let added = 0;
    const next = await updateRepoJson('sleep.json', d => {
      const old = d.nights || {}, out = { ...old };
      for (const [k, n] of Object.entries(nights)) {
        const o = old[k];
        if (o && o.src === 'sante' && (o.total || 0) > n.total) continue;
        const { recvAt, ...oo } = o || {};
        if (o && JSON.stringify(oo) === JSON.stringify(n)) continue;
        out[k] = { ...n, recvAt: now }; added++;
      }
      const inbox = { at: now, file: last, bad, unknown, histo: histo ? { at: now, ...histo } : d.inbox?.histo };
      const same = !histo && d.inbox && d.inbox.file === last && d.inbox.bad === bad && String(d.inbox.unknown) === String(unknown);
      if (!added && same) return null;
      return { ...d, nights: out, inbox, src: 'sante', updatedAt: now };
    }, 'raccourci nuits');
    if (next) { sleepData = next; store(SLKEY, sleepData); }
    slog(`Raccourci : ${files.length} fichier${files.length > 1 ? 's' : ''}, ${plural(added, 'nuit')} rangée${added > 1 ? 's' : ''}`);
    // Ménage : les fichiers des jours passés sont rangés dans sleep.json ; celui du rattrapage dès qu'il est rangé.
    for (const f of files.filter(f => f.name.slice(0, 10) < today() || SLEEP_HISTO_RE.test(f.name))) {
      try {
        await ghFetch(`${base}/${encodeURIComponent(f.name)}`, { method: 'DELETE', headers: ghHeaders(), body: JSON.stringify({ message: `raccourci nuits : ${f.name} rangé`, sha: f.sha }) });
      } catch (e) { slog(`${f.name} non supprimé : ${e.message}`); }
    }
    if (sleepData.inboxError) { delete sleepData.inboxError; store(SLKEY, sleepData); }
    return !!next;
  } catch (e) {
    slog(`Nuits du raccourci non lues : ${e.message}`);
    sleepData = { ...sleepData, inboxError: String(e.message || e) }; store(SLKEY, sleepData);
    return false;
  }
}
const AKEY = 'muscu.activity';
let activity = load(AKEY, { days: {} });
async function pullActivity() {
  try {
    const r = await ghFetch(ghUrl().replace(/[^/]+$/, 'activity.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return false;
    const next = await ghContent(r.url, await r.json());
    if (JSON.stringify(next) === JSON.stringify(activity)) return false;
    activity = next; store(AKEY, activity);
    return true; // nouveaux pas : la page Séance est redessinée
  } catch (e) { slog(`Pas non lus : ${e.message}`); return false; }
}
const stepGoal = () => goals?.pas || 10000; // objectif de pas réglé dans la page Objectifs
const fmtInt = n => Math.round(n).toLocaleString('fr-FR');
const fmtK = n => `${(Math.round(n / 100) / 10).toLocaleString('fr-FR')}k`;
// Numéro de semaine ISO 8601 d'une date 'AAAA-MM-JJ' (la semaine 1 contient le premier jeudi de l'année).
function isoWeek(d) {
  const x = parseYmd(d); x.setDate(x.getDate() + 3 - (x.getDay() + 6) % 7);
  const jan4 = new Date(x.getFullYear(), 0, 4);
  return 1 + Math.round(((x - jan4) / 864e5 - 3 + (jan4.getDay() + 6) % 7) / 7);
}
// Tuile d'adhérence de la page Objectifs : même modèle et mêmes couleurs que la tuile des pas
// (gris sous 85 %, vert à partir de 85 %). Semaine passée calculée sur ses 7 jours, semaine en cours à date.
// Les semaines d'avant le début du suivi (premier programme daté ou première séance) restent vides.
const ADH_GOAL = 85;
function weeklyAdherenceCard(full) {
  const firsts = [...(programs?.versions || []).map(v => v.from), ...Object.values(db.sessions).filter(r => !r.deleted && setsDone(r) > 0).map(r => r.date)].filter(Boolean).sort();
  if (!firsts.length) return null;
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(weekStart(), -7 * (7 - i)));
  const scores = weeks.map((ws, i) => addDays(ws, 6) < firsts[0] ? null : adherence(ws, i === 7 ? today() : addDays(ws, 6)).score);
  const cur = scores[7], H = 78;
  // Demi-largeur, à côté des pas (pleine largeur si les pas ne sont pas suivis) : chiffre seulement sur
  // la semaine en cours, numéros de semaine seuls.
  return h('div', { class: full ? 'card adh-full' : 'card half' },
    h('b', { class: 'tt' }, 'Adhérence'),
    h('div', { class: 'big' }, cur != null ? `${cur} %` : '–'),
    cur == null ? h('div', { class: 'sub' }, 'rien de prévu')
      : h('div', { class: cur >= ADH_GOAL ? 'steps-ok' : 'sub' }, cur >= ADH_GOAL ? '✓ objectif' : `${ADH_GOAL - cur} pt${ADH_GOAL - cur > 1 ? 's' : ''} sous ${ADH_GOAL} %`),
    h('div', { class: 'stepbars', 'aria-hidden': 'true' }, weeks.map((ws, i) => scores[i] == null ? h('div', { class: 'col empty' }, h('span'))
      : h('div', { class: 'col' + (scores[i] >= ADH_GOAL ? ' ok' : '') + (i === 7 ? ' now' : '') }, i === 7 ? h('b', {}, String(scores[i])) : null, h('span', { style: `height:${Math.max(3, scores[i] / 100 * H)}%` }))),
      h('i', { style: `bottom:${ADH_GOAL / 100 * H}%` })),
    h('div', { class: 'stepdays' }, weeks.map((ws, i) => h('span', { class: i === 7 ? 'today' : '' }, String(isoWeek(ws))))));
}
// Tuile des pas de la page Objectifs : une barre par semaine (lundi → dimanche, 8 dernières semaines),
// hauteur = moyenne de pas par jour sur les jours terminés ; la semaine en cours est hachurée.
function weeklyStepsCard() {
  const all = activity?.days || {}, goal = stepGoal();
  if (srcOf('pas') === 'off' || !Object.keys(all).length) return null;
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(weekStart(), -7 * (7 - i)));
  const avgOf = ws => { const v = Array.from({ length: 7 }, (_, i) => addDays(ws, i)).filter(d => d < today() && all[d]).map(d => all[d].pas); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const avgs = weeks.map(avgOf), cur = avgs[7];
  const M = Math.max(goal * 1.25, ...avgs.map(v => v || 0)), H = 78;
  // Demi-largeur, à côté de l'adhérence : chiffre seulement sur la semaine en cours, numéros de semaine seuls.
  return h('div', { class: 'card half' },
    h('div', { class: 'row between' }, h('b', { class: 'tt' }, 'Pas · moy./jour'),
      srcOf('pas') === 'manuel' ? h('span', { class: 'wb man', title: 'Saisie manuelle' }, '✎') : h('span', { class: 'wb', title: 'Withings' }, '⚖')),
    h('div', { class: 'big' }, cur != null ? fmtInt(cur) : '–'),
    cur == null ? h('div', { class: 'sub' }, 'aucun jour terminé')
      : h('div', { class: cur >= goal ? 'steps-ok' : 'sub' }, cur >= goal ? '✓ objectif' : `${fmtInt(goal - cur)} sous l'objectif`),
    h('div', { class: 'stepbars', 'aria-hidden': 'true' }, weeks.map((ws, i) => avgs[i] == null ? h('div', { class: 'col empty' }, h('span'))
      : h('div', { class: 'col' + (avgs[i] >= goal ? ' ok' : '') + (i === 7 ? ' now' : '') }, i === 7 ? h('b', {}, fmtK(avgs[i])) : null, h('span', { style: `height:${Math.max(3, avgs[i] / M * H)}%` }))),
      h('i', { style: `bottom:${goal / M * H}%` })),
    h('div', { class: 'stepdays' }, weeks.map((ws, i) => h('span', { class: i === 7 ? 'today' : '' }, String(isoWeek(ws))))));
}
// Pas saisis à la main (Données suivies › Manuel) : ceux de la veille, journée complète. Un appui sur une barre
// de la semaine corrige ce jour-là. Écrits dans activity.json comme ceux de Withings, avec src: 'manuel'.
let stepMsg = '';
function manualStepsCard() {
  const all = activity?.days || {}, goal = stepGoal(), yest = addDays(today(), -1);
  const day = ui.stepDay && ui.stepDay < today() ? ui.stepDay : yest, v = all[day]?.pas;
  const week = Array.from({ length: 7 }, (_, i) => addDays(weekStart(), i));
  const M = Math.max(goal * 1.25, ...week.map(d => all[d]?.pas || 0)), H = 78;
  const inp = h('input', { type: 'text', inputmode: 'numeric', placeholder: v != null ? fmtInt(v) : 'ex. 8 432', 'aria-label': `Pas du ${fmtDate(day)}` });
  const save = async () => {
    const n = num(inp.value.replace(/\s/g, ''));
    if (n == null || n < 0 || n > 150000) { stepMsg = 'Indique un nombre de pas.'; return viewHome(); }
    const rec = { pas: Math.round(n), src: 'manuel', at: Date.now() };
    stepMsg = 'Enregistrement…'; viewHome();
    try {
      // Sans synchro GitHub, les pas restent sur cet iPhone.
      activity = cfgOk() ? await updateRepoJson('activity.json', d => ({ ...d, days: { ...(d.days || {}), [day]: rec }, updatedAt: Date.now() }), 'pas')
        : { ...activity, days: { ...all, [day]: rec } };
      store(AKEY, activity); ui.stepDay = null; stepMsg = '';
    } catch (e) { stepMsg = `Non enregistré : ${e.message}`; }
    viewHome();
  };
  const col = d => {
    const x = d < today() ? all[d]?.pas : null;
    const attrs = d < today() ? { onclick: () => { ui.stepDay = d; stepMsg = ''; viewHome(); } } : {};
    const sel = d === day ? ' sel' : '';
    if (x == null) return h('div', { class: 'col empty' + sel, ...attrs }, h('span'));
    return h('div', { class: 'col' + (x >= goal ? ' ok' : '') + sel, ...attrs }, h('b', {}, fmtK(x)), h('span', { style: `height:${Math.max(3, x / M * H)}%` }));
  };
  const editing = v == null || !!ui.stepDay;
  return h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('span', { class: 'sub' }, day === yest ? `Pas d'hier, ${JOURS[parseYmd(day).getDay()]}` : `Pas du ${fmtDateLong(day)}`), h('span', { class: 'wb man' }, '✎ Manuel')),
    h('div', { class: 'row', style: 'align-items:baseline;gap:12px' }, h('div', { class: 'big' }, v != null ? fmtInt(v) : '–'),
      v == null ? h('span', { class: 'sub' }, 'pas encore saisis')
        : h('span', { class: v >= goal ? 'steps-ok' : 'sub' }, v >= goal ? '✓ objectif atteint' : `${fmtInt(goal - v)} sous l'objectif`)),
    editing ? [h('form', { class: 'step-in', onsubmit: e => { e.preventDefault(); save(); } }, inp, h('button', { class: 'btn small' }, 'OK')),
      h('div', { class: 'sub' }, stepMsg || (ANDROID ? 'Le chiffre est dans l\'appli de pas du téléphone ou de la montre (Google Fit, Samsung Health…).'
        : 'Le chiffre est dans l\'app Santé de l\'iPhone (Parcourir › Activité › Pas).'))] : null,
    h('div', { class: 'stepbars' }, week.map(col), h('i', { style: `bottom:${goal / M * H}%` })),
    h('div', { class: 'stepdays' }, week.map((d, i) => h('span', { class: d === day ? 'today' : '' }, ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'][i]))));
}
// Carte des pas de la page Séance : le jour en cours (partiel, mis à jour à chaque import Withings), puis la semaine
// du lundi au dimanche avec le nombre de pas en milliers sur chaque barre (jour en cours hachuré, jours à venir vides).
function stepsCard() {
  const mode = srcOf('pas');
  if (mode === 'off') return null;
  if (mode === 'manuel') return manualStepsCard();
  const all = activity?.days || {};
  if (!Object.keys(all).length) return null;
  const t = all[today()]?.pas, y = all[ymd(new Date(Date.now() - 864e5))]?.pas;
  const at = wauth.lastImport || activity.updatedAt;
  const week = []; { const d = parseYmd(weekStart()); for (let i = 0; i < 7; i++) { week.push(ymd(d)); d.setDate(d.getDate() + 1); } }
  const wDone = week.filter(d => d < today() && all[d]).map(d => all[d].pas);
  const M = Math.max(stepGoal() * 1.25, ...week.map(d => all[d]?.pas || 0));
  const H = 78; // part de la colonne laissée à la barre, le reste pour le chiffre
  const col = d => {
    const v = d > today() ? null : all[d]?.pas;
    if (v == null) return h('div', { class: 'col empty' }, h('span'));
    return h('div', { class: 'col' + (v >= stepGoal() ? ' ok' : '') + (d === today() ? ' now' : '') },
      h('b', {}, fmtK(v)), h('span', { style: `height:${Math.max(3, v / M * H)}%` }));
  };
  return h('div', { class: 'card' },
    h('div', { class: 'row between' }, h('span', { class: 'sub' }, `Pas aujourd'hui${t != null && at && ymd(new Date(at)) === today() ? ` · mis à jour à ${fmtHour(at)}` : ''}`), h('span', { class: 'wb' }, '⚖ Withings')),
    h('div', { class: 'row', style: 'align-items:baseline;gap:12px' }, h('div', { class: 'big' }, t != null ? fmtInt(t) : '–'),
      t == null ? h('span', { class: 'sub' }, `pas encore de données${y != null ? ` · hier ${fmtInt(y)}${y >= stepGoal() ? ' ✓' : ''}` : ''}`)
        : h('span', { class: t >= stepGoal() ? 'steps-ok' : 'sub' }, t >= stepGoal() ? '✓ objectif atteint' : `encore ${fmtInt(stepGoal() - t)} pour ${fmtInt(stepGoal())}`)),
    h('div', { class: 'sub' }, wDone.length
      ? `Cette semaine : ${(k => `${k} jour${k > 1 ? 's' : ''}`)(wDone.filter(x => x >= stepGoal()).length)} sur ${wDone.length} à ${fmtInt(stepGoal())} · moyenne ${fmtInt(wDone.reduce((a, b) => a + b, 0) / wDone.length)}`
      : 'La semaine commence aujourd\'hui.'),
    h('div', { class: 'stepbars', 'aria-hidden': 'true' }, week.map(col), h('i', { style: `bottom:${stepGoal() / M * H}%` })),
    h('div', { class: 'stepdays' }, week.map(d => h('span', { class: d === today() ? 'today' : '' }, ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'][week.indexOf(d)]))));
}
async function setWithingsAuto(auto) {
  wstate = await updateRepoJson('withings.json', d => ({ ...d, auto, autoAt: Date.now() }), 'withings réglage');
  store(WKEY, wstate);
}
const scaleIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('rect', { x: 4, y: 4, width: 16, height: 16, rx: 4 }), s('path', { d: 'M8.5 10a5 5 0 0 1 7 0M12 10.5 13.5 8' }));
const lastWithings = () => Object.values(db.body).filter(b => !b.deleted && b.withings?.at).sort((a, b) => b.withings.at - a.withings.at)[0];
const whenTxt = ms => `${fmtDate(ymd(new Date(ms)))} ${fmtHour(ms)}`;
function withingsSummary() {
  if (!wConnected()) return 'Non connectée';
  if (wstate?.auto === false) return 'Désactivée · saisie manuelle';
  const l = lastWithings();
  return `Automatique${l ? ` · dernière pesée ${whenTxt(l.withings.at)}` : ''}`;
}
// Nuits reçues de Withings : nombre, dernière nuit, appareil source (sert aussi à vérifier ce que Withings renvoie).
function sleepRow(kv) {
  const keys = Object.keys(sleepData?.nights || {}).sort();
  if (!keys.length) return null; // balance seule : rien à signaler
  const n = sleepData.nights[keys[keys.length - 1]];
  const hm = sec => sec == null ? '–' : `${Math.floor(sec / 3600)} h ${pad2(Math.round(sec / 60) % 60)}`;
  const phases = n.deep != null || n.rem != null ? ` (profond ${hm(n.deep)}, paradoxal ${hm(n.rem)})` : ' (sans phases)';
  const models = [...new Set(keys.map(k => sleepData.nights[k].model).filter(m => m != null))].join(', ');
  const hyp = n.hyp === undefined ? '' : n.hyp.s.length ? ` · déroulé reçu (${n.hyp.s.length} blocs)` : ' · pas de déroulé';
  return kv('Nuits', `${plural(keys.length, 'nuit')} · dernière le ${fmtDate(keys[keys.length - 1])} : ${hm(n.total)}${phases}${hyp}${models ? ` · source ${models}` : ''}`);
}
function viewWithings() {
  setTab('set');
  const head = [h('div', { class: 'row between' }, h('a', { href: '#/sources' }, '‹ Données suivies'), syncChip()), h('h1', {}, 'Balance Withings')];
  const note = wMsg ? h('p', { class: 'sub', role: 'status' }, wMsg) : null;
  if (!wConnected()) {
    const field = (label, inp) => h('label', { class: 'field' }, h('span', {}, label), inp);
    const id = h('input', { value: wauth.clientId || '', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    const secret = h('input', { type: 'password', placeholder: wauth.clientSecret ? 'Laisser vide pour garder l\'actuel' : '', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'sub' });
    const connect = () => {
      const cid = id.value.trim(), cs = secret.value.trim() || wauth.clientSecret || '';
      if (!cid || !cs) { err.textContent = 'Renseigne le Client ID et le Secret.'; return; }
      wMsg = ''; withingsConnect(cid, cs);
    };
    return mount(head,
      h('div', { class: 'card' },
        h('b', {}, 'Connecter la balance'),
        h('div', { class: 'sub' }, 'Identifiants de ton application sur developer.withings.com. Ils restent sur ce téléphone.'),
        field('Client ID', id), field('Secret', secret),
        h('button', { class: 'btn', disabled: !cfgOk(), onclick: connect }, 'Se connecter à Withings'),
        cfgOk() ? h('div', { class: 'sub' }, 'Ouvre la page Withings : choisis le compte de la balance, accepte, l\'appli revient ici.')
          : h('div', { class: 'sub' }, 'Configure d\'abord la synchronisation GitHub.'),
        err),
      note,
      h('div', { class: 'card sub' }, 'Adresse de retour à déclarer chez Withings : ', h('b', {}, W_RELAY)));
  }
  const st = wstate || {}, l = lastWithings();
  const msg = h('div', { class: 'sub' });
  const tog = h('input', { type: 'checkbox', class: 'switch', checked: st.auto !== false, disabled: !cfgOk(), 'aria-label': 'Récupération automatique' });
  tog.addEventListener('change', async () => {
    tog.disabled = true; msg.textContent = 'Enregistrement…';
    try {
      await setWithingsAuto(tog.checked);
      msg.textContent = tog.checked ? 'Activée : pesées et pas importés à chaque ouverture de l\'appli.' : 'Désactivée : plus rien n\'est importé, la saisie reste manuelle.';
    } catch (e) { tog.checked = !tog.checked; msg.textContent = `Échec : ${e.message}`; }
    tog.disabled = false;
  });
  const lastStep = Object.keys(activity?.days || {}).sort().pop();
  const kv = (k, v) => [h('span', { class: 'sub' }, k), h('span', {}, v)];
  let confirmOff = false;
  const offBtn = h('button', { class: 'btn danger', onclick: async () => {
    if (!confirmOff) { confirmOff = true; offBtn.textContent = 'Confirmer la déconnexion'; return; }
    offBtn.disabled = true;
    try { await withingsDisconnect(); wMsg = 'Déconnectée : plus rien n\'est importé.'; } catch (e) { wMsg = `Échec : ${e.message}`; }
    viewWithings();
  } }, 'Déconnecter');
  mount(head,
    h('div', { class: 'card' },
      h('label', { class: 'row between' }, h('span', {}, h('b', {}, 'Récupération automatique'), h('div', { class: 'sub' }, 'À chaque ouverture de l\'appli')), tog),
      cfgOk() ? msg : h('div', { class: 'sub' }, 'Configure d\'abord la synchronisation GitHub.')),
    h('div', { class: 'card' },
      h('div', { class: 'kvg' },
        kv('État', 'Connectée sur ce téléphone'),
        l ? kv('Dernière pesée', `${whenTxt(l.withings.at)} · ${fmtKg(l.withings.poids)} kg${l.withings.mg != null ? ` · ${fmtKg(l.withings.mg)} %` : ''}`) : null,
        lastStep ? kv('Pas', `${fmtInt(activity.days[lastStep].pas)} le ${fmtDate(lastStep)}`) : null,
        wauth.lastImport ? kv('Dernier import', `${whenTxt(wauth.lastImport)} · ${importTxt(wauth.lastCount || 0, wauth.lastStepDays || 0)}`) : null,
        kv('Depuis le', fmtDate(W_SINCE)),
        wauth.lastError ? kv('Erreur', wauth.lastError) : null,
        wauth.lastStepsError ? kv('Erreur pas', wauth.lastStepsError) : null,
        sleepRow(kv),
        wauth.lastSleepError ? kv('Erreur nuits', wauth.lastSleepError) : null)),
    note,
    h('button', { class: 'btn', disabled: !cfgOk(), onclick: () => { wMsg = 'Import en cours…'; viewWithings(); syncNow(true, true); } }, 'Importer maintenant'),
    offBtn,
    h('p', { class: 'sub' }, 'Désactivée, plus rien n\'est importé et la saisie reste manuelle. Sans réseau, l\'import se fera à la prochaine ouverture.'));
}

// ---------- Rappel mensurations ----------
// Réglage partagé dans reminders.json du dépôt privé : lu par le dashboard et par l'automate qui envoie
// la notification ntfy. « Demain » ne masque le rappel que sur cet iPhone, jusqu'au lendemain.
const RKEY = 'muscu.reminder', RSNOOZE = 'muscu.reminder.snooze';
let reminder = load(RKEY, null);
const remCfg = () => ({ ...REMINDER_DEFAULT, ...(reminder?.mensurations || {}) });
const remStatus = () => reminderStatus(db.body, remCfg(), today());
// Pas de bandeau avant la toute première mesure : c'est la carte « Bien démarrer » (page Objectifs) qui y invite.
const remShown = () => remStatus().isDue && !!remStatus().last && load(RSNOOZE, '') !== today();
async function pullReminder() {
  try {
    const r = await ghFetch(ghUrl().replace(/[^/]+$/, 'reminders.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return false; // 404 : jamais réglé, valeurs par défaut
    const next = await ghContent(r.url, await r.json());
    if (JSON.stringify(next) === JSON.stringify(reminder)) return false;
    reminder = next; store(RKEY, reminder);
    return true;
  } catch (e) { slog(`Rappel non lu : ${e.message}`); return false; }
}
async function saveReminder(patch) {
  reminder = await updateRepoJson('reminders.json', d => ({ ...d, mensurations: { ...REMINDER_DEFAULT, ...(d.mensurations || {}), ...patch, updatedAt: Date.now() } }), 'rappel');
  store(RKEY, reminder);
}
function remindBanner(long) {
  if (!remShown()) return null;
  const s = remStatus();
  return h('div', { class: 'remind', role: 'status' },
    h('b', {}, '⌀ Mensurations à mettre à jour'),
    h('div', { class: 'sub' }, s.last ? `Dernière mesure il y a ${plural(s.daysSince, 'jour')}${long ? ` (${fmtDate(s.last)}). Le matin à jeun, avant la séance.` : '.'}` : 'Aucune mensuration enregistrée pour l\'instant.'),
    h('div', { class: 'acts' },
      h('button', { class: 'btn small', onclick: () => openEntry('mesures') }, 'Saisir'),
      h('button', { class: 'btn small secondary', onclick: () => { store(RSNOOZE, today()); render(); } }, 'Demain')));
}
const remindSummary = () => { const r = remCfg(); return r.on ? `Toutes les ${r.weeks > 1 ? `${r.weeks} semaines` : 'semaines'}, le ${REMINDER_DAYS[r.day]}` : 'Désactivé'; };
function viewReminder() {
  setTab('set');
  const r = remCfg(), s = remStatus();
  const msg = h('p', { class: 'sub', role: 'status' });
  const apply = async patch => {
    if (!cfgOk()) { msg.textContent = 'Configure d\'abord la synchronisation GitHub.'; return; }
    msg.textContent = 'Enregistrement…';
    try { await saveReminder(patch); viewReminder(); } catch (e) { msg.textContent = `Échec : ${e.message}`; }
  };
  const pills = (cls, opts, cur, key) => h('div', { class: 'pills ' + cls },
    opts.map(([v, t]) => h('button', { type: 'button', class: v === cur ? 'on' : '', onclick: () => v !== cur && apply({ [key]: v }) }, t)));
  const tog = h('input', { type: 'checkbox', class: 'switch', checked: r.on, 'aria-label': 'Rappel activé' });
  tog.addEventListener('change', () => apply({ on: tog.checked }));
  const checks = h('div', { class: 'checks' }, MEASURES.map(m => {
    const c = h('input', { type: 'checkbox', checked: r.measures.includes(m.key) });
    c.addEventListener('change', () => {
      const next = MEASURES.map(x => x.key).filter(k => k === m.key ? c.checked : r.measures.includes(k));
      if (!next.length) { c.checked = true; msg.textContent = 'Garde au moins une mesure.'; return; }
      apply({ measures: next });
    });
    return h('label', {}, c, m.short);
  }));
  const hour = h('select', {}, h('option', { value: '' }, 'Pas de notification'),
    Array.from({ length: 16 }, (_, i) => i + 6).map(x => h('option', { value: String(x), selected: r.notifyHour === x }, `${x} h`)));
  if (r.notifyHour == null) hour.value = '';
  hour.addEventListener('change', () => apply({ notifyHour: hour.value === '' ? null : Number(hour.value) }));
  const next = s.isDue ? 'maintenant' : fmtDateLong(s.due);
  mount(
    h('a', { class: 'back', href: '#/reglages' }, '‹ Réglages'),
    h('h1', {}, 'Rappel mensurations'),
    h('div', { class: 'card' }, h('label', { class: 'row between' }, h('b', {}, 'Rappel activé'), tog)),
    r.on ? h('div', { class: 'card' },
      h('div', { class: 'sub' }, 'Fréquence'),
      pills('p4', [1, 2, 3, 4].map(w => [w, `${w} sem.`]), r.weeks, 'weeks'),
      h('div', { class: 'sub' }, 'Jour du rappel'),
      pills('p7', [1, 2, 3, 4, 5, 6, 0].map(d => [d, REMINDER_DAYS[d][0].toUpperCase()]), r.day, 'day'),
      h('div', { class: 'sub' }, 'Mesures à faire'), checks,
      h('label', { class: 'field', style: 'margin-top:14px' }, h('span', {}, 'Notification sur le téléphone (ntfy), ce jour-là'), hour)) : null,
    msg,
    h('div', { class: 'card sub' }, s.last ? `Dernière mesure : ${fmtDate(s.last)}` : 'Aucune mensuration enregistrée.',
      r.on ? [h('br'), h('b', { style: 'color:var(--ink)' }, `Prochain rappel : ${next}`)] : null),
    h('p', { class: 'sub' }, 'Le rappel apparaît en haut de Séance et de Corps, avec une pastille sur l\'onglet Corps, jusqu\'à la saisie. Si rien n\'est saisi, la notification revient chaque semaine le même jour.'));
}

// ---------- Objectifs ----------
// Objectifs de poids, masse grasse et pas, saisis dans l'appli et partagés dans goals.json du dépôt privé.
// Chaque carte : valeur actuelle (moyenne 7 jours), objectif, part du chemin faite depuis le point de départ, courbe.
const GKEY = 'muscu.goals';
let goals = load(GKEY, null);
async function pullGoals() {
  try {
    const r = await ghFetch(ghUrl().replace(/[^/]+$/, 'goals.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return false; // 404 : aucun objectif saisi
    const next = await ghContent(r.url, await r.json());
    if (JSON.stringify(next) === JSON.stringify(goals)) return false;
    goals = next; store(GKEY, goals);
    return true;
  } catch (e) { slog(`Objectifs non lus : ${e.message}`); return false; }
}
async function saveGoals(patch) {
  goals = await updateRepoJson('goals.json', d => ({ ...d, ...patch, updatedAt: Date.now() }), 'objectifs');
  store(GKEY, goals);
}

// ---------- Nutrition : compléments alimentaires (v81) ----------
// Onglet Corps › Nutrition (#/corps/nutrition). Fiches et prises dans supplements.json du dépôt privé ; règles dans
// reminder.js, partagées avec l'automate qui envoie le rappel ntfy. Chaque changement est gardé sur l'iPhone puis fusionné
// avec le fichier (le plus récent l'emporte, fiche par fiche et prise par prise) : une case cochée hors connexion part
// à la synchro suivante. Le sélecteur Mesures | Nutrition est mémorisé : l'onglet Corps rouvre la dernière rubrique.
const SUKEY = 'muscu.supp', SUDIRTY = 'muscu.supp.dirty', CORPS_SUB = 'muscu.corps.sub';
let supp = load(SUKEY, null) || { items: {}, log: {} }, suppDirty = load(SUDIRTY, false), suppRev = 0, suppQueue = Promise.resolve();
const SUPP_UNITS = ['g', 'mg', 'µg', 'UI', 'gélules', 'comprimés', 'doses', 'ml'];
const SUPP_HOUR = { matin: 8, midi: 12, avant: 17, apres: 20, soir: 21 };
const corpsHref = () => { const sub = load(CORPS_SUB, 'mesures'); return sub === 'nutrition' ? '#/corps/nutrition' : sub === 'sommeil' && sleepShown() ? '#/corps/sommeil' : '#/corps'; };
const isTrainDay = d => !!programFor(d).days?.[parseYmd(d).getDay()];
const trainDaysNow = () => { const ds = programFor(today()).days || {}; return [0, 1, 2, 3, 4, 5, 6].filter(d => ds[d]); };
const suppItems = () => Object.values(supp.items || {}).filter(it => !it.deleted)
  .sort((a, b) => SUPP_MOMENTS.findIndex(m => m[0] === a.moment) - SUPP_MOMENTS.findIndex(m => m[0] === b.moment) || (a.from || '').localeCompare(b.from || '') || a.name.localeCompare(b.name));
function suppTouch(mut) {
  mut(); supp.updatedAt = Date.now(); suppRev++;
  store(SUKEY, supp); suppDirty = true; store(SUDIRTY, true);
  suppPush();
}
// Envoi vers GitHub, un à la fois. Une modification faite pendant l'envoi reste à envoyer (suppRev).
function suppPush() {
  const run = suppQueue.then(async () => {
    if (!suppDirty || !cfgOk() || !navigator.onLine) return;
    const rev = suppRev, mine = { ...supp, trainDays: trainDaysNow() };
    const res = await updateRepoJson('supplements.json', d => suppMerge(d, mine), 'complements');
    supp = suppMerge(res, supp); supp.trainDays = res.trainDays; store(SUKEY, supp);
    if (rev === suppRev) { suppDirty = false; store(SUDIRTY, false); }
  });
  suppQueue = run.catch(e => slog(`Compléments non envoyés : ${e.message}`));
  return suppQueue;
}
async function pullSupp() {
  try {
    // Jours de séance changés au programme : l'automate de rappel doit les connaître.
    if (Object.keys(supp.items || {}).length && JSON.stringify(supp.trainDays || null) !== JSON.stringify(trainDaysNow())) { suppDirty = true; store(SUDIRTY, true); }
    await suppPush();
    const r = await ghFetch(ghUrl().replace(/[^/]+$/, 'supplements.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return false; // 404 : aucun complément saisi
    const next = suppMerge(await ghContent(r.url, await r.json()), supp);
    if (JSON.stringify(next) === JSON.stringify(supp)) return false;
    supp = next; store(SUKEY, supp);
    return true;
  } catch (e) { slog(`Compléments non lus : ${e.message}`); return false; }
}
// Sommeil : 3e rubrique, seulement si le sommeil est suivi et qu'au moins une nuit est arrivée (règle validée, maquette Sommeil 3).
const corpsSeg = cur => h('nav', { class: `pills corps-seg${sleepShown() ? ' p3' : ''}`, 'aria-label': 'Rubrique' },
  [['mesures', '#/corps', 'Mesures'], ['nutrition', '#/corps/nutrition', 'Nutrition'], ...(sleepShown() ? [['sommeil', '#/corps/sommeil', 'Sommeil']] : [])].map(([k, href, t]) =>
    h('a', { href, class: k === cur ? 'on' : null, 'aria-current': k === cur ? 'page' : null }, t)));
// 30 derniers jours, aujourd'hui à la fin : 'ok' pris, 'miss' oublié, 'n' pas prévu (ou aujourd'hui pas encore pris).
function suppDays(it) {
  const d0 = today();
  return Array.from({ length: 30 }, (_, i) => {
    const d = addDays(d0, i - 29);
    if (!suppDue(it, d, isTrainDay(d))) return 'n';
    return suppTaken(supp, d, it.id) ? 'ok' : d === d0 ? 'n' : 'miss';
  });
}
// d : jour à cocher ou décocher (aujourd'hui par défaut ; v98 : un des 7 derniers jours depuis la carte de correction).
function suppToggle(it, d = today()) {
  const on = suppTaken(supp, d, it.id);
  suppTouch(() => { supp.log = supp.log || {}; supp.log[d] = { ...(supp.log[d] || {}), [it.id]: { on: !on, u: Date.now() } }; });
  viewNutrition();
}
// 7 derniers jours, aujourd'hui à la fin.
const suppWeek = () => Array.from({ length: 7 }, (_, i) => addDays(today(), i - 6));
// Prises oubliées sur les 6 jours passés (aujourd'hui n'est pas encore un oubli).
const suppWeekMiss = items => suppWeek().slice(0, 6).reduce((n, x) => n + items.filter(it => suppDue(it, x, isTrainDay(x)) && !suppTaken(supp, x, it.id)).length, 0);
// Feuille « 7 derniers jours » (maquette Oublis B2) : une ligne par complément prévu au moins un jour, une case par jour ; toucher coche ou décoche.
function openSuppWeek(items) {
  if (document.querySelector('.sheet-wrap')) return;
  const d = today(), week = suppWeek(), ini = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
  const tick = () => s('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, s('path', { d: 'M3 7.5l2.6 2.6L11 4.5' }));
  const grid = h('div', { class: 'card supp-week' });
  const fill = () => {
    const rows = items.map(it => ({ it, due: week.map(x => suppDue(it, x, isTrainDay(x))) })).filter(r => r.due.some(Boolean));
    grid.replaceChildren(...[h('span', {}), week.map(x => h('span', { class: 'wk-h' + (x === d ? ' now' : '') }, ini[parseYmd(x).getDay()], h('br'), String(parseYmd(x).getDate()))),
      rows.map(({ it, due }) => [h('span', { class: 'wk-name' }, it.name), week.map((x, i) => {
        if (!due[i]) return h('span', { class: 'wk-c n', 'aria-label': `${it.name}, ${fmtDateLong(x)} : pas prévu` }, h('i'));
        const on = suppTaken(supp, x, it.id), st = on ? 'ok' : x === d ? 'todo' : 'miss';
        return h('button', { type: 'button', class: 'wk-c ' + st, 'aria-pressed': String(on), 'aria-label': `${it.name}, ${fmtDateLong(x)} : ${on ? 'pris' : 'pas pris'}`,
          onclick: () => { suppTouch(() => { supp.log = supp.log || {}; supp.log[x] = { ...(supp.log[x] || {}), [it.id]: { on: !on, u: Date.now() } }; }); fill(); } }, h('i', {}, tick()));
      })])].flat(Infinity));
  };
  fill();
  // La page se redessine à la fermeture (cases du jour, barres des 30 jours, nombre d'oublis).
  const close = () => { wrap.remove(); if (location.hash === '#/corps/nutrition') viewNutrition(); };
  const wrap = h('div', { class: 'sheet-wrap' }, h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet supp-week-sheet', role: 'dialog', 'aria-label': '7 derniers jours' }, h('span', { class: 'grab', 'aria-hidden': 'true' }),
      h('div', { class: 'row between' }, h('h2', { style: 'margin:4px 0' }, '7 derniers jours'), h('button', { type: 'button', class: 'btn ok-btn', onclick: close }, 'OK')),
      h('div', { class: 'sub', style: 'margin-bottom:10px' }, 'Touche une case pour cocher ou décocher une prise.'),
      grid,
      h('div', { class: 'supp-legend' }, h('span', {}, h('i', { class: 'ok r' }), 'pris'), h('span', {}, h('i', { class: 'miss r' }), 'oublié'), h('span', {}, h('i', { class: 'n r' }), 'pas prévu'))));
  document.body.append(wrap);
}
function viewNutrition() {
  store(CORPS_SUB, 'nutrition'); setTab('corps');
  const d = today(), train = isTrainDay(d), items = suppItems();
  const due = items.filter(it => suppDue(it, d, train));
  const done = due.filter(it => suppTaken(supp, d, it.id)).length;
  const tick = () => s('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, s('path', { d: 'M3 7.5l2.6 2.6L11 4.5' }));
  const row = it => {
    const on = suppTaken(supp, d, it.id);
    const sub = [it.days === 'train' ? 'Jours de séance' : it.days === 'rest' ? 'Jours de repos' : '', it.note || ''].filter(Boolean).join(' · ');
    return h('button', { type: 'button', class: 'supp-row' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: () => suppToggle(it) },
      h('span', { class: 'tick' }, tick()),
      h('span', { class: 'grow' }, h('b', {}, it.name), sub ? h('small', {}, sub) : null),
      h('span', { class: 'dose' }, suppDoseTxt(it)));
  };
  const line = it => {
    const days = suppDays(it), ok = days.filter(x => x === 'ok').length, miss = days.filter(x => x === 'miss').length;
    // v85 : tuile compacte, crayon seul à droite du nom (la tuile elle-même n'est pas un lien).
    return h('div', { class: 'supp-item' },
      h('b', { class: 'grow' }, it.name, suppPaused(it, d) ? h('span', { class: 'pause-tag' }, 'En pause') : null),
      h('a', { class: 'supp-edit', href: `#/corps/nutrition/${encodeURIComponent(it.id)}`, 'aria-label': `Modifier ${it.name}` },
        s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: 'M4 20h4L19 9l-4-4L4 16v4z M13.5 6.5l4 4' }))),
      h('span', { class: 'supp-bars', role: 'img', 'aria-label': ok + miss ? `${ok} prises sur ${ok + miss} prévues en 30 jours` : 'aucune prise prévue en 30 jours' },
        days.map(x => h('i', { class: x })), h('small', {}, ok + miss ? `${Math.round(100 * ok / (ok + miss))} %` : '–')));
  };
  // v99 (maquette Oublis B2) : le tableau des 7 derniers jours s'ouvre dans une feuille depuis un bouton de la carte Aujourd'hui.
  const miss = suppWeekMiss(items);
  const weekBtn = items.length ? h('button', { type: 'button', class: 'supp-week-btn', onclick: () => openSuppWeek(items) },
    s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('rect', { x: 3, y: 5, width: 18, height: 16, rx: 2 }), s('path', { d: 'M3 10h18M8 3v4M16 3v4' })),
    'Corriger les 7 derniers jours', miss ? h('span', { class: 'miss-n' }, `${miss} oubli${miss > 1 ? 's' : ''}`) : null) : null;
  mount(
    h('div', { class: 'row between' }, h('h1', {}, 'Corps'), syncChip()),
    corpsSeg('nutrition'),
    due.length ? h('div', { class: 'card supp-today' },
      h('div', { class: 'row between' }, h('b', {}, 'Aujourd\'hui'), h('span', { class: 'sub' }, `${done}/${due.length} pris`)),
      SUPP_MOMENTS.map(([m, label]) => { const l = due.filter(it => it.moment === m); return l.length ? [h('div', { class: 'supp-moment' }, label), l.map(row)] : null; }), weekBtn)
      : items.length ? h('div', { class: 'card supp-today' }, h('div', { class: 'sub' }, 'Aucune prise prévue aujourd\'hui.'), weekBtn) : null,
    h('div', { class: 'row between supp-h' }, h('h2', {}, 'Mes compléments'), items.length ? h('span', { class: 'sub' }, '30 derniers jours') : null),
    items.length ? [h('div', { class: 'card supp-list' }, items.map(line)),
      h('div', { class: 'supp-legend' }, h('span', {}, h('i', { class: 'ok' }), 'pris'), h('span', {}, h('i', { class: 'miss' }), 'oublié'), h('span', {}, h('i', { class: 'n' }), 'pas prévu'), h('span', {}, '· aujourd\'hui à droite'))]
      : h('p', { class: 'sub' }, 'Aucun complément pour l\'instant. Ajoute ceux que tu prends : une case à cocher chaque jour, et un rappel sur le téléphone si tu veux.'),
    h('a', { class: 'btn add-ex', href: '#/corps/nutrition/nouveau' }, '+ Ajouter un complément'),
    h('div', { class: 'row between supp-h' }, h('h2', {}, 'Macros'), h('span', { class: 'sub' }, 'plus tard')),
    h('div', { class: 'card supp-soon sub' }, 'Place réservée au suivi des macros (protéines, glucides, lipides, calories), conçu dans une étape suivante.'),
    cfgOk() ? null : h('p', { class: 'sub' }, 'Sans synchronisation GitHub, les compléments restent sur cet iPhone et aucun rappel n\'est envoyé.'));
}
// Fiche d'un complément (#/corps/nutrition/<id>, ou /nouveau).
function viewSuppEdit(id) {
  store(CORPS_SUB, 'nutrition'); setTab('corps');
  const isNew = id === 'nouveau', cur = isNew ? null : supp.items?.[id];
  if (!isNew && (!cur || cur.deleted)) return go('#/corps/nutrition');
  const f = cur ? { ...cur } : { name: '', dose: null, unit: 'g', moment: 'matin', days: 'all', note: '', remind: null };
  const wasPaused = !!cur && suppPaused(cur, today());
  let paused = wasPaused;
  const iName = h('input', { type: 'text', value: f.name, placeholder: 'ex. Créatine', autocapitalize: 'sentences' });
  const iDose = h('input', { type: 'text', inputmode: 'decimal', value: f.dose != null ? fmtKg(f.dose) : '', placeholder: 'ex. 5' });
  const iUnit = h('select', {}, SUPP_UNITS.map(u => h('option', { value: u, selected: u === f.unit }, u)));
  const iNote = h('input', { type: 'text', value: f.note || '', placeholder: 'ex. avec un repas' });
  // Choix exclusif sans redessiner la page (les champs saisis restent).
  const choice = (cls, opts, key) => {
    const wrap = h('div', { class: cls, role: 'group' });
    const paint = () => wrap.querySelectorAll('button').forEach(b => { const on = b.dataset.v === f[key]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    opts.forEach(([v, t]) => wrap.append(h('button', { type: 'button', 'data-v': v, onclick: () => { f[key] = v; paint(); if (key === 'moment' && iHour && !tRem.checked) iHour.value = String(SUPP_HOUR[v]); } }, t)));
    paint(); return wrap;
  };
  const tRem = h('input', { type: 'checkbox', class: 'switch', checked: f.remind != null, 'aria-label': 'Rappel' });
  const iHour = h('select', { 'aria-label': 'Heure du rappel', disabled: f.remind == null },
    Array.from({ length: 18 }, (_, i) => i + 5).map(x => h('option', { value: String(x) }, `${x} h`)));
  iHour.value = String(f.remind ?? SUPP_HOUR[f.moment] ?? 8);
  tRem.addEventListener('change', () => { iHour.disabled = !tRem.checked; });
  const tPause = h('input', { type: 'checkbox', class: 'switch', checked: paused, 'aria-label': 'En pause' });
  tPause.addEventListener('change', () => { paused = tPause.checked; });
  const msg = h('p', { class: 'sub', role: 'status' });
  const saveIt = () => {
    const name = iName.value.trim();
    if (!name) { msg.textContent = 'Donne un nom au complément.'; iName.focus(); return; }
    const dose = iDose.value.trim() === '' ? null : num(iDose.value);
    if (iDose.value.trim() !== '' && (dose == null || dose <= 0)) { msg.textContent = 'Dose : un nombre, par exemple 5 ou 2,5.'; iDose.focus(); return; }
    const t = today(), off = (cur?.off || []).map(p => p.slice());
    if (paused && !wasPaused) off.push([t, null]);
    if (!paused && wasPaused) { const p = off.find(([a, b]) => t >= a && (b == null || t < b)) || off.find(([a, b]) => b == null); if (p) { if (p[0] >= t) off.splice(off.indexOf(p), 1); else p[1] = t; } }
    const nid = cur?.id || 's' + Date.now().toString(36);
    const it = { id: nid, name, dose, unit: iUnit.value, moment: f.moment, days: f.days, note: iNote.value.trim(), remind: tRem.checked ? Number(iHour.value) : null,
      off, from: cur?.from || t, deleted: false, u: Date.now() };
    suppTouch(() => { supp.items = { ...(supp.items || {}), [nid]: it }; });
    go('#/corps/nutrition');
  };
  const del = () => {
    if (!confirm(`Supprimer « ${cur.name} » ? Il disparaît de la liste et des rappels.`)) return;
    suppTouch(() => { supp.items = { ...supp.items, [cur.id]: { ...cur, deleted: true, u: Date.now() } }; });
    go('#/corps/nutrition');
  };
  mount(
    h('a', { class: 'back', href: '#/corps/nutrition' }, '‹ Nutrition'),
    h('h1', {}, isNew ? 'Nouveau complément' : cur.name),
    h('div', { class: 'card entry' },
      h('label', { class: 'field' }, h('span', {}, 'Nom'), iName),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'Dose'), iDose), h('label', { class: 'field' }, h('span', {}, 'Unité'), iUnit))),
    h('div', { class: 'card' },
      h('div', { class: 'sub' }, 'Moment'), choice('supp-chips', SUPP_MOMENTS, 'moment'),
      h('div', { class: 'sub' }, 'Jours'), choice('pills p3 supp-days', SUPP_DAYS, 'days'),
      h('label', { class: 'field', style: 'margin-bottom:0' }, h('span', {}, 'Consigne (facultatif)'), iNote)),
    h('div', { class: 'card supp-sw' },
      h('div', { class: 'row' }, h('span', { class: 'grow' }, h('b', {}, 'Rappel'), h('small', {}, 'Notification si pas coché à l\'heure dite')), iHour, tRem),
      isNew ? null : h('div', { class: 'row' }, h('span', { class: 'grow' }, h('b', {}, 'En pause'), h('small', {}, 'Masqué du jour, sans compter d\'oubli')), tPause)),
    msg,
    h('div', { class: 'row supp-acts' }, h('button', { class: 'btn', onclick: saveIt }, 'Enregistrer'), isNew ? null : h('button', { class: 'btn danger', onclick: del }, 'Supprimer')),
    h('p', { class: 'sub' }, 'Le rappel passe par ntfy, comme celui des mensurations : il peut arriver jusqu\'à une demi-heure après l\'heure choisie, et partir quand même si la case a été cochée sans réseau.'));
}

// ---------- Corps › Sommeil (v89, maquettes Sommeil 1 et Plan B · 3) ----------
// Nuits de sleep.json (Withings ou raccourci Santé) ; calculs partagés avec le dashboard dans sleep.js.
// « Mon réveil » : sleep.json notes[date du réveil] = { n: 1-5, tags, txt, u }, gardé sur l'iPhone puis fusionné
// avec le fichier (le plus récent gagne, jour par jour) ; une note prise hors connexion part à la synchro suivante.
const SLNDIRTY = 'muscu.sleep.notesDirty';
let sleepNotesDirty = load(SLNDIRTY, false), sleepPullTry = 0;
const sleepGoal = () => goals?.sommeil || SLEEP_GOAL_DEF;
const sleepShown = () => srcOf('sommeil') !== 'off' && Object.keys(sleepData?.nights || {}).length > 0;
const sleepNotesMerge = (a, b) => { const o = { ...(a || {}) }; for (const [d, x] of Object.entries(b || {})) if (!o[d] || (x.u || 0) > (o[d].u || 0)) o[d] = x; return o; };
async function pushSleepNotes() {
  if (!sleepNotesDirty || !cfgOk() || !navigator.onLine) return;
  const mine = sleepData.notes || {};
  const next = await updateRepoJson('sleep.json', d => {
    const notes = sleepNotesMerge(d.notes, mine);
    return JSON.stringify(notes) === JSON.stringify(d.notes || {}) ? null : { ...d, notes };
  }, 'sommeil note');
  if (next) sleepData = { ...sleepData, notes: sleepNotesMerge(next.notes, sleepData.notes) };
  sleepNotesDirty = false; store(SLNDIRTY, false); store(SLKEY, sleepData);
}
// Relit sleep.json (nuits rangées par un autre passage, notes) ; toutes les 2 min au plus, sauf synchro manuelle.
async function pullSleep(manual) {
  if (srcOf('sommeil') === 'off' && !sleepNotesDirty) return false;
  try {
    await pushSleepNotes();
    if (!manual && Date.now() - sleepPullTry < W_EVERY) return false;
    sleepPullTry = Date.now();
    const r = await ghFetch(ghUrl().replace(/[^/]+$/, 'sleep.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return false; // 404 : aucune nuit encore
    const rem = await ghContent(r.url, await r.json());
    const next = { ...rem, notes: sleepNotesMerge(rem.notes, sleepData.notes), ...(sleepData.inboxError ? { inboxError: sleepData.inboxError } : {}) };
    if (JSON.stringify(next) === JSON.stringify(sleepData)) return false;
    sleepData = next; store(SLKEY, sleepData);
    return true;
  } catch (e) { slog(`Nuits non lues : ${e.message}`); return false; }
}
function sleepSaveNote(d, note) {
  sleepData = { ...sleepData, notes: { ...(sleepData.notes || {}), [d]: { ...note, u: Date.now() } } };
  store(SLKEY, sleepData); sleepNotesDirty = true; store(SLNDIRTY, true);
  pushSleepNotes().catch(e => slog(`Note du réveil non envoyée : ${e.message}`));
}
const sleepCtx = () => ({
  notes: sleepData.notes || {},
  sessions: new Set(doneRecs().map(r => r.date)),
  steps: Object.fromEntries(Object.entries(activity?.days || {}).filter(([, x]) => x?.pas != null).map(([d, x]) => [d, x.pas])),
});
// « Mon réveil » : note de 1 à 5, ce qui s'est passé la veille, note libre. La carte se redessine seule.
function sleepNoteCard(d) {
  const saved = sleepData.notes?.[d];
  const draft = ui.sleepDraft?.d === d ? ui.sleepDraft : (ui.sleepDraft = { d, n: saved?.n ?? null, tags: [...(saved?.tags || [])], txt: saved?.txt || '', dirty: false });
  let card;
  const redraw = () => { const c = sleepNoteCard(d); card.replaceWith(c); card = c; };
  const txt = h('input', { type: 'text', value: draft.txt, placeholder: 'Réveillé à 3 h, rêve agité', oninput: e => { draft.txt = e.target.value; draft.dirty = true; } });
  card = h('div', { class: 'card sl-note' },
    h('div', { class: 'row between' }, h('b', {}, 'Mon réveil'), h('small', { class: saved && !draft.dirty ? 'ok' : '' }, saved && !draft.dirty ? 'Enregistré' : saved ? 'modifié, pas encore enregistré' : 'pas encore noté')),
    h('div', { class: 'sub' }, 'Comment as-tu dormi ?'),
    h('div', { class: 'sl-notes' }, [1, 2, 3, 4, 5].map(v => h('button', { type: 'button', class: draft.n === v ? 'on' : '', 'aria-pressed': String(draft.n === v), 'aria-label': `Note ${v} sur 5`, onclick: () => { draft.n = v; draft.dirty = true; redraw(); } }, String(v)))),
    h('div', { class: 'sl-scale' }, h('span', {}, 'très mal'), h('span', {}, 'très bien')),
    h('div', { class: 'sub' }, 'Hier'),
    h('div', { class: 'sl-tags' }, SLEEP_TAGS.map(([id, label]) => {
      const on = draft.tags.includes(id);
      return h('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { draft.tags = on ? draft.tags.filter(t => t !== id) : [...draft.tags, id]; draft.dirty = true; redraw(); } }, label);
    })),
    h('label', { class: 'field' }, h('span', {}, 'Note libre'), txt),
    h('button', { class: 'btn', disabled: draft.n == null, onclick: () => { sleepSaveNote(d, { n: draft.n, tags: draft.tags, txt: draft.txt.trim() }); draft.dirty = false; redraw(); } }, 'Enregistrer'));
  return card;
}
const SLEEP_AW_PER = 'muscu.sleep.awPer'; // période des graphiques « Dans le temps » (30, 90, 180 jours ou 'all'), propre au téléphone
function viewSleep() {
  store(CORPS_SUB, 'sommeil'); setTab('corps');
  const nights = sleepData.nights || {}, d0 = today(), goal = sleepGoal();
  const keys = Object.keys(nights).sort(), lastD = keys[keys.length - 1], n = nights[lastD];
  const isToday = lastD === d0, sante = srcOf('sommeil') === 'sante';
  const nuitDu = d => `${parseYmd(sleepAddDays(d, -1)).getDate()} au ${parseYmd(d).getDate()}`;
  const all = keys.map(d => ({ d, ...nights[d] }));
  const usualWakeups = (() => { const w = all.slice(-30).map(x => x.wakeups).filter(x => x != null); return w.length ? w.reduce((a, v) => a + v, 0) / w.length : null; })();
  const srcTxt = n.src === 'sante' ? `◆ Raccourci Santé${n.recvAt ? ` · ${ymd(new Date(n.recvAt)) === d0 ? 'reçue' : fmtDate(ymd(new Date(n.recvAt)))} ${fmtHour(n.recvAt)}` : ''}` : `⚖ Withings${n.model ? ` · ${n.model}` : ''}`;
  const tot = sleepM(n.total), diff = tot - goal;
  const cycles = sleepCycles(n);
  const week = Array.from({ length: 7 }, (_, i) => { const d = sleepAddDays(d0, i - 6); return { d, n: nights[d] }; });
  const wk = week.filter(x => x.n), wAvg = wk.length ? wk.reduce((a, x) => a + sleepM(x.n.total), 0) / wk.length : null;
  const last30 = sleepRange(nights, sleepAddDays(d0, -29), d0);
  const day3 = d => JOURS[parseYmd(d).getDay()].slice(0, 3);
  const dash = location.origin + location.pathname.replace(/[^/]*$/, '') + 'dashboard/#/corps/sommeil';
  mount(
    h('div', { class: 'row between' }, h('h1', {}, 'Corps'), syncChip()),
    corpsSeg('sommeil'),
    sante && !isToday ? h('div', { class: 'card sl-miss' },
      h('b', {}, `La nuit du ${nuitDu(d0)} n'est pas encore arrivée`),
      h('span', {}, `Dernière nuit reçue : du ${nuitDu(lastD)}. Le raccourci n'a pas encore tourné ce matin, ou la montre n'avait pas encore transmis la nuit. Rien à faire : le prochain passage renvoie les 7 dernières nuits, celle-ci comprise.`),
      h('a', { class: 'btn', href: SHORTCUT_RUN }, 'Importer mes nuits maintenant'),
      h('small', {}, `Pour ne pas attendre : ouvre le raccourci « ${SHORTCUT_NAME} », puis reviens ici, la nuit s'affiche à la synchro.`)) : null,
    h('div', { class: `card sl-night${isToday ? '' : ' old'}` },
      h('div', { class: 'row between' }, h('b', {}, isToday ? 'Cette nuit' : `Dernière nuit reçue (${nuitDu(lastD).replace(' au ', ' → ')})`), h('small', {}, srcTxt)),
      h('div', { class: 'sl-big' }, h('b', {}, sleepHm(tot)), h('span', { class: diff < 0 ? 'down' : 'up' }, `${diff < 0 ? '−' : '+'}${sleepHm(Math.abs(diff))} vs objectif ${sleepHm(goal)}`)),
      h('div', { class: 'sub' }, `Coucher ${sleepClock(n.start)} · lever ${sleepClock(n.end)}${n.wakeups != null ? ` · ${plural(n.wakeups, 'réveil')}` : ''}`),
      n.deep != null ? sleepPhaseBar(n) : h('div', { class: 'sub small' }, 'Phases non transmises pour cette nuit.'),
      n.hyp?.s?.length ? h('div', { class: 'sl-hyp-box' },
        h('div', { class: 'row between' }, h('b', {}, 'Déroulé de la nuit'), cycles != null ? h('small', {}, plural(cycles, 'cycle')) : null),
        sleepHypno(n), h('div', { class: 'sub small' }, sleepHypNote(n, usualWakeups))) : null),
    sleepNoteCard(d0),
    h('div', { class: 'sl-head' }, h('b', {}, '7 dernières nuits'), wAvg != null ? h('small', {}, `moyenne ${sleepHm(wAvg)}`) : null),
    h('div', { class: 'card' }, sleepStack(week, 110, goal, day3), h('div', { class: 'sub small' }, `Pointillé orange : objectif ${sleepHm(goal)}`)),
    // Dans le temps (v96, maquette Sommeil 4) : durée, chaque phase et temps éveillé, une seule période.
    (() => {
      const per = sleepAwakePerOk(load(SLEEP_AW_PER, 30)) ? load(SLEEP_AW_PER, 30) : 30, S = sleepTrendSeries(nights, d0, per, 'total', goal);
      return [h('div', { class: 'sl-head' }, h('b', {}, 'Dans le temps'), h('small', {}, plural(S.n, 'nuit'))),
        sleepAwakePer(per, v => { store(SLEEP_AW_PER, v); viewSleep(); }),
        sleepTrendCards(nights, d0, per, goal, false)];
    })(),
    h('div', { class: 'sl-head' }, h('b', {}, 'Ce qui change tes nuits'), h('small', {}, '30 dernières nuits')),
    sleepCorCard(last30, sleepCtx()),
    h('a', { class: 'sl-link', href: dash, target: '_blank', rel: 'noopener' }, 'Régularité et périodes longues sur le dashboard ›'));
}

// ---------- Données suivies ----------
// Origine du poids et des pas, partagée dans goals.json (sources). Sans réglage : tout vient de Withings
// si la balance est connectée, sinon poids saisi à la main et pas non suivis.
const SRC_LABEL = { withings: 'Withings', manuel: 'manuel', off: 'non suivis' };
// Sommeil (v86) : 'withings', 'sante' (raccourci iOS, v88) ou 'off' ; sans réglage, suivi dès que Withings est connecté.
function srcOf(k) {
  const v = goals?.sources?.[k];
  if (v) return v;
  return wConnected() || wstate?.connected ? 'withings' : k === 'poids' ? 'manuel' : 'off';
}
const sourcesSummary = () => `Poids : ${SRC_LABEL[srcOf('poids')]} · Pas : ${SRC_LABEL[srcOf('pas')]}${{ withings: ' · Sommeil : Withings', sante: ' · Sommeil : Raccourci' }[srcOf('sommeil')] || ''}`;
const SHORTCUT_NAME = 'Nuits Muscu';
const SHORTCUT_RUN = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT_NAME)}`;
// Carte Sommeil en source Raccourci : mise en place (3 étapes, cochées dès la première nuit reçue) et état.
function shortcutCards() {
  const keys = Object.keys(sleepData?.nights || {}).filter(k => sleepData.nights[k].src === 'sante').sort();
  const ok = keys.length > 0, inbox = sleepData?.inbox;
  const steps = [
    ['Créer un jeton pour le raccourci', `Sur GitHub, un jeton limité au dépôt ${cfg.repo || 'muscu-data'}, droit Contents en lecture et écriture. Distinct de celui de l'appli : il se révoque seul.`, h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'Ouvrir GitHub › Jetons ›')],
    [`Installer le raccourci « ${SHORTCUT_NAME} »`, 'Le guide montre chaque action à ajouter dans l\'app Raccourcis. Le jeton se colle dans la première.', h('a', { href: '#/sources/raccourci' }, 'Voir le guide pas à pas ›')],
    ['Le lancer chaque matin', 'Automatisation « Quand j\'ouvre Météo » (ou une autre appli du matin), exécution immédiate. Chaque passage renvoie les 7 dernières nuits : un matin oublié se rattrape seul.', h('a', { href: '#/sources/raccourci/auto' }, 'Voir comment créer l\'automatisation ›')],
  ];
  const kv = (k, v) => [h('span', { class: 'sub' }, k), h('span', {}, v)];
  const lastN = keys[keys.length - 1], n = lastN && sleepData.nights[lastN];
  const prevDay = d => { const x = parseYmd(d); x.setDate(x.getDate() - 1); return x; };
  const models = [...new Set(keys.map(k => sleepData.nights[k].model).filter(Boolean))].join(', ');
  return [
    h('div', { class: 'card sc-setup' },
      h('div', { class: 'row between' }, h('b', {}, 'Mise en place'), h('span', { class: 'sub' }, 'une seule fois')),
      steps.map(([t, d, link], i) => h('div', { class: 'sc-step' },
        h('span', { class: `sc-dot${ok ? ' done' : ''}`, 'aria-hidden': 'true' }, ok ? '✓' : String(i + 1)),
        h('span', {}, h('b', {}, t), h('small', {}, d), link)))),
    h('div', { class: 'card' }, h('b', {}, 'État'),
      ok ? h('div', { class: 'kvg' },
        kv('Dernière nuit', `nuit du ${prevDay(lastN).getDate()} au ${fmtDate(lastN)}${n.recvAt ? ` · reçue le ${fmtDate(ymd(new Date(n.recvAt)))} à ${fmtHour(n.recvAt)}` : ''}`),
        kv('Nuits reçues', `${keys.length} depuis le ${fmtDate(keys[0])}`),
        models ? kv('Source', `${models} (via Santé)`) : null,
        inbox?.unknown?.length ? kv('À signaler', `valeurs inconnues : ${inbox.unknown.join(', ')}`) : null,
        inbox?.bad ? kv('À signaler', `${plural(inbox.bad, 'ligne')} illisible${inbox.bad > 1 ? 's' : ''} dans ${inbox.file}`) : null,
        sleepData.inboxError ? kv('Erreur', sleepData.inboxError) : null)
        : h('div', { class: 'sub' }, sleepData?.inboxError ? `Erreur de lecture : ${sleepData.inboxError}`
          : inbox?.unknown?.length ? `Fichier reçu, mais aucune nuit reconnue (valeurs inconnues : ${inbox.unknown.join(', ')}).`
          : 'Aucune nuit reçue pour l\'instant. Termine la mise en place, puis lance le raccourci une première fois.'),
      h('a', { class: 'btn secondary', href: SHORTCUT_RUN }, 'Importer mes nuits maintenant'),
      h('div', { class: 'sub' }, `Ouvre le raccourci « ${SHORTCUT_NAME} ». Reviens ensuite dans l'appli : la nuit apparaît à la synchro suivante.`),
      ok ? [h('a', { class: 'sc-histo', href: '#/sources/raccourci/histo' }, 'Rattraper 6 mois d\'historique ›'),
        h('div', { class: 'sub small' }, inbox?.histo ? `Fait le ${fmtDate(ymd(new Date(inbox.histo.at)))} : ${plural(inbox.histo.n, 'nuit')}` : 'Une fois, pour remplir tout de suite la courbe du temps éveillé sur 3 ou 6 mois.')] : null),
  ];
}
const sleepNightCount = () => Object.keys(sleepData?.nights || {}).length;
function viewSources() {
  setTab('set');
  const msg = h('p', { class: 'sub', role: 'status' });
  const apply = async (k, v) => {
    if (!cfgOk()) { msg.textContent = 'Configure d\'abord la synchronisation GitHub.'; return; }
    msg.textContent = 'Enregistrement…';
    try {
      await saveGoals({ sources: { poids: srcOf('poids'), pas: srcOf('pas'), sommeil: srcOf('sommeil'), [k]: v } });
      viewSources();
      if (v === 'withings' && wConnected()) syncNow(false, true); // premier import de la donnée choisie
      if (v === 'sante') syncNow(true); // nuits déjà déposées par le raccourci
    } catch (e) { msg.textContent = `Échec : ${e.message}`; }
  };
  const pills = (k, opts) => h('div', { class: `pills src p${opts.length}` },
    opts.map(([v, t]) => h('button', { type: 'button', class: srcOf(k) === v ? 'on' : '', onclick: () => srcOf(k) !== v && apply(k, v) }, t)));
  const needW = srcOf('poids') === 'withings' || srcOf('pas') === 'withings' || srcOf('sommeil') === 'withings';
  const nN = sleepNightCount(), lastN = Object.keys(sleepData?.nights || {}).sort().pop();
  const sleepSub = srcOf('sommeil') === 'sante' ? 'Un raccourci iOS lit tes nuits dans Apple Santé (Apple Watch ou autre) et les dépose dans ton dépôt privé. Phases et déroulé compris.'
    : srcOf('sommeil') === 'withings' && !(wConnected() || wstate?.connected) ? 'Les nuits viennent de Withings : connecte d\'abord ton compte dans Balance Withings.'
    : srcOf('sommeil') === 'off' ? `Les nuits ne sont pas importées et la rubrique Sommeil est masquée.${nN ? ' Les nuits déjà reçues sont gardées.' : ''}`
    : nN ? `${plural(nN, 'nuit')} reçue${nN > 1 ? 's' : ''}, la dernière le ${fmtDate(lastN)} · importées de Withings à chaque ouverture de l'appli.`
    : 'Aucune nuit reçue de Withings. Ne fonctionne qu\'avec un appareil Withings : les nuits de l\'Apple Watch ne sont pas transmises (choisis alors Raccourci).';
  mount(
    h('a', { class: 'back', href: '#/reglages' }, '‹ Réglages'),
    h('h1', {}, 'Données suivies'),
    h('div', { class: 'card' }, h('b', {}, 'Poids et masse grasse'),
      pills('poids', [['withings', '⚖ Balance Withings'], ['manuel', '✎ Saisie manuelle']]),
      h('div', { class: 'sub' }, srcOf('poids') === 'withings'
        ? 'Chaque pesée de la balance est importée à l\'ouverture de l\'appli. Une correction reste possible dans Corps › Saisir.'
        : 'Tu saisis ta pesée dans Corps › Saisir. La courbe utilise la moyenne sur 7 jours, même avec une pesée par semaine.')),
    h('div', { class: 'card' }, h('b', {}, 'Pas quotidiens'),
      pills('pas', [['withings', '⚖ Withings'], ['manuel', '✎ Manuel'], ['off', 'Non suivis']]),
      h('div', { class: 'sub' }, {
        withings: 'Importés de Withings à chaque ouverture de l\'appli.',
        manuel: 'Tu saisis les pas de la veille dans la carte Pas de la page Séance.',
        off: 'Les cartes de pas disparaissent et l\'objectif de pas n\'est plus demandé.',
      }[srcOf('pas')])),
    h('div', { class: 'card' }, h('b', {}, 'Sommeil'),
      pills('sommeil', [['withings', '⚖ Withings'], ['sante', '◆ Raccourci'], ['off', 'Non suivi']]),
      h('div', { class: 'sub' }, sleepSub),
      srcOf('sommeil') !== 'off' ? h('label', { class: 'row between sl-goal-set' }, h('span', {}, h('b', {}, 'Objectif par nuit'), h('small', {}, 'Durée de sommeil visée (7 à 9 h conseillées)')),
        h('select', { onchange: async e => {
          const v = Number(e.target.value); e.target.disabled = true; msg.textContent = 'Enregistrement…';
          try { await saveGoals({ sommeil: v }); msg.textContent = `Objectif de sommeil : ${sleepHm(v)}.`; } catch (err) { msg.textContent = `Échec : ${err.message}`; }
          e.target.disabled = false;
        } }, Array.from({ length: 13 }, (_, i) => 360 + i * 15).map(m => h('option', { value: String(m), selected: m === sleepGoal() }, sleepHm(m))))) : null),
    srcOf('sommeil') === 'sante' ? shortcutCards() : null,
    msg,
    h('div', { class: 'navlist' }, navRow('#/withings', scaleIcon(), 'scale', 'Balance Withings',
      needW ? withingsSummary() : `${withingsSummary()} · inutile avec ces choix`)));
}
// Guide pas à pas du raccourci « Nuits Muscu » (#/sources/raccourci, #/sources/raccourci/auto pour l'automatisation).
// Les adresses sont celles du dépôt réglé dans la synchro, avec un bouton Copier.
function viewShortcutGuide(part) {
  if (part === 'histo') return viewShortcutHisto();
  setTab('set');
  const api = `https://api.github.com/repos/${cfg.owner || 'TON-COMPTE'}/${cfg.repo || 'muscu-data'}/contents/sleep/inbox/`;
  const copy = text => h('button', { type: 'button', class: 'btn small secondary sc-copy', onclick: async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copié'; } catch { b.textContent = 'Copie impossible'; }
    setTimeout(() => { b.textContent = 'Copier'; }, 1500);
  } }, 'Copier');
  const code = text => h('div', { class: 'sc-code' }, h('code', {}, text), copy(text));
  const v = t => h('span', { class: 'sc-var' }, t); // variable magique du raccourci
  const act = (n, color, title, ...body) => h('div', { class: 'card sc-act' },
    h('div', { class: 'row' }, h('span', { class: `sc-num ${color}`, 'aria-hidden': 'true' }, String(n)), h('b', {}, title)),
    h('div', { class: 'sc-body' }, ...body));
  const p = (...k) => h('p', {}, ...k);
  const headers = [p('En-têtes (deux) :'), code('Authorization'), p('valeur : Bearer, une espace, puis ', v('Jeton')), code('Accept'), code('application/vnd.github+json')];
  const autoCard = h('div', { class: 'card sc-act', id: 'sc-auto' },
    h('b', {}, 'Automatisation, onglet Automatisation de Raccourcis'),
    h('div', { class: 'sc-body' },
      p('+ › App › choisis ', h('b', {}, 'Météo'), ' (ou une autre appli ouverte chaque matin : Mail, Horloge…) › coche ', h('b', {}, 'Est ouverte'), '.'),
      p('Choisis ', h('b', {}, 'Exécuter immédiatement'), ' et décoche ', h('b', {}, 'Notifier à l\'exécution'), '.'),
      p('Suivant › choisis le raccourci ', h('b', {}, SHORTCUT_NAME), '.'),
      p('Le raccourci n\'envoie qu\'une fois par matin : les ouvertures suivantes s\'arrêtent dès la première action. L\'iPhone est forcément déverrouillé quand tu ouvres une appli, donc Santé est lisible.')));
  mount(
    h('a', { class: 'back', href: '#/sources' }, '‹ Données suivies'),
    h('h1', {}, `Raccourci « ${SHORTCUT_NAME} »`),
    h('p', { class: 'sub' }, 'À faire une fois, dans l\'app Raccourcis de l\'iPhone : + en haut à droite, nomme le raccourci « ', SHORTCUT_NAME, ' », puis ajoute les actions ci-dessous dans l\'ordre (champ « Rechercher des actions »). Les mots ', v('ainsi'), ' sont des variables : touche le champ et choisis-les dans la barre au-dessus du clavier.'),
    h('div', { class: 'card sc-act' }, h('b', {}, 'Avant de commencer : le jeton'),
      h('div', { class: 'sc-body' },
        p('Sur github.com › Settings › Developer settings › Fine-grained tokens › Generate new token.'),
        p('Nom : Raccourci Nuits · Expiration : 1 an · Repository access : Only select repositories › ', h('b', {}, cfg.repo || 'muscu-data'), '.'),
        p('Permissions › Repository › Contents : ', h('b', {}, 'Read and write'), '. Generate, puis copie le jeton (il commence par github_pat_).'),
        h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'Ouvrir la page GitHub ›'))),
    act(1, 'g', 'Texte', p('Colle le jeton.'), p('Puis action ', h('b', {}, 'Définir une variable'), ' : nom ', v('Jeton'), ', valeur ', v('Texte'), '.')),
    act(2, 'g', 'Date actuelle, puis Formater la date', p('Format de date : Personnalisé, chaîne :'), code('yyyy-MM-dd'),
      p('Puis ', h('b', {}, 'Définir une variable'), ' : ', v('Jour'), ' = ', v('Date formatée'), '.')),
    act(3, 'b', 'Obtenir le contenu de l\'URL (déjà envoyé ce matin ?)', p('URL : l\'adresse ci-dessous, suivie de ', v('Jour'), ' puis de .csv'), code(api),
      p('Afficher plus › Méthode : GET.'), ...headers),
    act(4, 'o', 'Si', p('Si ', v('Contenu de l\'URL'), ' ', h('b', {}, 'ne contient pas'), ' le texte ', h('b', {}, 'Not Found'), ' : action ', h('b', {}, 'Arrêter ce raccourci'), ' (le fichier du jour existe déjà). Supprime le « Sinon » ; « Fin du si » reste.')),
    act(5, 'r', 'Rechercher des échantillons de santé', p('Type : ', h('b', {}, 'Analyse du sommeil'), '.'),
      p('Ajouter un filtre : Date de début ', h('b', {}, 'est dans les 8 derniers jours'), '.'),
      p('Trier par : Date de début, ', h('b', {}, 'Ordre chronologique croissant'), '. Limite : désactivée.'),
      p('Au premier lancement, l\'iPhone demande l\'accès à Santé : autorise le sommeil.'),
      p('Réglages de l\'iPhone › Apps › Raccourcis › Avancé : active ', h('b', {}, 'Autoriser le partage de grandes quantités de données'), ', sinon l\'envoi de 8 nuits est refusé.')),
    act(6, 'o', 'Répéter avec chaque élément', p('Dans ', v('Échantillons de santé'), '. À l\'intérieur, une action ', h('b', {}, 'Texte'), ' qui contient, séparés par des points-virgules, sans espace :'),
      p(v('Élément de répétition › Date de début'), ';', v('Élément de répétition › Date de fin'), ';', v('Élément de répétition'), ';', v('Élément de répétition › Source')),
      p('La 3e variable est l\'élément lui-même : il donne la phase (Core, Deep, REM, Awake…). Pour la 4e, touche la variable et choisis la propriété ', h('b', {}, 'Source'), ' : sans elle, l\'appli ne sait pas quel appareil a enregistré la nuit.'),
      p('Pour les deux dates : touche la variable › Format de date : ', h('b', {}, 'ISO 8601'), ', avec l\'heure.')),
    act(7, 'g', 'Combiner le texte', p(v('Résultats de la répétition'), ', avec ', h('b', {}, 'Nouvelles lignes'), '.')),
    act(8, 'g', 'Encoder en base64', p(v('Texte combiné'), ' · Afficher plus › Sauts de ligne : ', h('b', {}, 'Aucun'), ' (sinon GitHub refuse le fichier).')),
    act(9, 'o', 'Nom du fichier : la nuit de cette nuit est-elle là ?',
      p(h('b', {}, 'Obtenir l\'élément de la liste'), ' : Dernier élément de ', v('Échantillons de santé'), '.'),
      p(h('b', {}, 'Obtenir les détails des échantillons de santé'), ' : Date de fin. Puis ', h('b', {}, 'Formater la date'), ' : Personnalisé ', h('code', {}, 'yyyy-MM-dd'), '.'),
      p('Si ', v('Date formatée'), ' est ', v('Jour'), ' : action ', h('b', {}, 'Texte'), ' = ', v('Jour'), '.'),
      p('Sinon : action ', h('b', {}, 'Texte'), ' = ', v('Jour'), '-', v('Date actuelle'), ' au format personnalisé ', h('code', {}, 'HHmm'), '.'),
      p('Après « Fin du si » : ', h('b', {}, 'Définir une variable'), ' ', v('Fichier'), ' = ', v('Si le résultat'), '.'),
      p('Ainsi le fichier du jour n\'existe que si la nuit est complète : un passage plus tard dans la matinée la renverra.')),
    act(10, 'b', 'Obtenir le contenu de l\'URL (envoi)', p('URL : l\'adresse ci-dessous, suivie de ', v('Fichier'), ' puis de .csv'), code(api),
      p('Méthode : ', h('b', {}, 'PUT'), '.'), ...headers,
      p('Corps de la requête : JSON, deux champs Texte :'), code('message'), p('valeur : Nuits du raccourci'), code('content'), p('valeur : ', v('Texte encodé en base64'))),
    act(11, 'r', 'Afficher une notification', p('Texte : Nuits envoyées à Muscu.'),
      p('Si rien n\'arrive dans l\'appli, lance le raccourci à la main depuis Raccourcis : l\'aperçu de l\'action 10 montre la réponse de GitHub.')),
    autoCard,
    h('p', { class: 'sub' }, 'Le jeton reste dans le raccourci, sur cet iPhone : ne partage pas ce raccourci. Pour le révoquer, supprime-le sur GitHub ; l\'appli garde son propre jeton.'));
  if (part === 'auto') requestAnimationFrame(() => autoCard.scrollIntoView({ block: 'start' }));
}
// Rattrapage ponctuel de 6 mois (#/sources/raccourci/histo, v91) : copie du raccourci qui envoie 185 jours
// dans sleep/inbox/<jour>-histo.csv ; pullSleepInbox le range puis le supprime.
const SHORTCUT_HISTO = `${SHORTCUT_NAME} historique`;
function viewShortcutHisto() {
  setTab('set');
  const v = t => h('span', { class: 'sc-var' }, t);
  const p = (...k) => h('p', {}, ...k);
  const act = (n, title, ...body) => h('div', { class: 'card sc-act' },
    h('div', { class: 'row' }, h('span', { class: 'sc-num b', 'aria-hidden': 'true' }, String(n)), h('b', {}, title)),
    h('div', { class: 'sc-body' }, ...body));
  const hi = sleepData?.inbox?.histo;
  // Chaque action du raccourci : garder, supprimer, changer ou ajouter (v92, maquette Éveil 4).
  const TAGS = { keep: 'Garder', del: 'Supprimer', chg: 'Changer', add: 'Ajouter' };
  const tag = k => h('span', { class: `sc-tag ${k}` }, TAGS[k]);
  const row = (title, k, ...body) => h('div', { class: 'sc-row' }, h('div', { class: 'row between' }, h('b', {}, title), tag(k)), ...body);
  const li = (...k) => h('li', {}, ...k);
  mount(
    h('a', { class: 'back', href: '#/sources/raccourci' }, `‹ Raccourci « ${SHORTCUT_NAME} »`),
    h('h1', {}, 'Rattraper 6 mois de nuits'),
    h('p', { class: 'sub' }, `À faire une seule fois, après avoir installé « ${SHORTCUT_NAME} ». On en fait une copie qui envoie 185 jours au lieu de 8, on la lance à la main, puis on la supprime. Le raccourci du matin ne change pas.`),
    act(1, 'Dupliquer le raccourci',
      p('Dans Raccourcis, appui long sur « ', SHORTCUT_NAME, ' » › ', h('b', {}, 'Dupliquer'), '. Ouvre la copie, touche son nom en haut › ', h('b', {}, 'Renommer'), ' : « ', SHORTCUT_HISTO, ' ».'),
      h('p', { class: 'sub small' }, 'Le nom doit être exact : le bouton de l\'étape 3 l\'appelle par ce nom. Tout ce qui suit se fait dans la copie, jamais dans l\'original.')),
    act(2, 'Modifier la copie, action par action',
      h('div', { class: 'sc-tags' }, Object.keys(TAGS).map(tag)),
      row('1 et 2 · Jeton, date du jour', 'keep'),
      row('3 · Obtenir le contenu de l\'URL (GET)', 'del', p('Glisse l\'action vers la gauche › Supprimer. Elle vérifiait si le fichier du matin existait déjà.')),
      row('4 · Si … ne contient pas Not Found', 'del',
        p('Trois lignes à faire disparaître : ', h('b', {}, 'Si'), ', ', h('b', {}, 'Arrêter ce raccourci'), ' et ', h('b', {}, 'Fin du si'), '. Supprime le « Si », puis vérifie que les deux autres sont partis.'),
        h('div', { class: 'sc-warn' }, 'Un « Arrêter ce raccourci » oublié fait s\'arrêter la copie sans rien envoyer.')),
      row('5 · Rechercher des échantillons de santé', 'chg',
        p('Filtre « Date de début est dans les ', h('s', {}, '8'), ' derniers jours » : touche le 8 et tape ', h('b', {}, '185'), '.'),
        h('p', { class: 'sub small' }, 'Le reste ne bouge pas : Analyse du sommeil, ordre chronologique croissant, limite désactivée.')),
      row('6, 7, 8 · Répéter, Combiner, base64', 'keep'),
      row('9 · Nom du fichier', 'del', p('Supprime tout le bloc, en partant du bas :'),
        h('ol', { class: 'sc-list' },
          li('Définir une variable ', v('Fichier'), ' = ', v('Si le résultat')), li('Fin du si'), li('Texte ', v('Jour'), '-HHmm, puis Sinon'), li('Texte ', v('Jour')),
          li('Si ', v('Date formatée'), ' est ', v('Jour')), li('Formater la date'), li('Obtenir les détails des échantillons de santé'), li('Obtenir l\'élément de la liste'))),
      row('9 bis · Nouveau nom du fichier', 'add',
        p('Juste après « Encoder en base64 », deux actions :'),
        p(h('b', {}, 'Texte'), ' : insère la variable ', v('Jour'), ' (barre au-dessus du clavier), puis tape ', h('b', {}, '-histo'), ', sans espace.'),
        h('div', { class: 'sc-show' }, 'Le champ affiche : ', v('Jour'), '-histo'),
        p(h('b', {}, 'Définir une variable'), ' : nom ', v('Fichier'), ', valeur ', v('Texte'), ', celui de l\'action juste au-dessus (pas le Texte du jeton de l\'action 1).')),
      row('10 · Obtenir le contenu de l\'URL (PUT)', 'keep',
        p('Vérifie seulement que l\'URL finit par ', v('Fichier'), '.csv. Si la variable est vide ou rouge, touche-la et choisis à nouveau ', v('Fichier'), '.')),
      row('11 · Afficher une notification', 'chg', p('Facultatif : texte « Historique envoyé à Muscu », pour la distinguer du raccourci du matin.'))),
    h('div', { class: 'card sc-act' }, h('b', {}, 'La copie, une fois modifiée'),
      h('ol', { class: 'sc-list' },
        li('Texte (jeton) › variable ', v('Jeton')), li('Date actuelle, Formater la date › variable ', v('Jour')), li('Rechercher des échantillons de santé, ', h('b', {}, '185 jours')),
        li('Répéter avec chaque élément'), li('Combiner le texte'), li('Encoder en base64'), li(h('b', {}, 'Texte ', v('Jour'), '-histo › variable ', v('Fichier'))),
        li('Obtenir le contenu de l\'URL (PUT)'), li('Afficher une notification')),
      h('p', { class: 'sub small' }, 'Pas d\'automatisation pour cette copie : elle se lance une seule fois, à la main. Le réglage Raccourcis › Avancé › Autoriser le partage de grandes quantités de données reste activé.')),
    act(3, 'La lancer une fois',
      p('Lecture de Santé et envoi : une à deux minutes, garde l\'écran allumé. La notification confirme. En cas d\'échec, lance-la depuis l\'éditeur : l\'aperçu de l\'action PUT montre la réponse de GitHub.'),
      h('a', { class: 'btn', href: `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT_HISTO)}` }, `Lancer « ${SHORTCUT_HISTO} »`)),
    act(4, 'Revenir dans Muscu',
      p('À la synchro suivante, l\'appli range les nuits dans l\'historique (une nuit déjà reçue n\'est pas écrasée par une plus courte), puis supprime le fichier. Tu peux ensuite supprimer la copie du raccourci.'),
      hi ? h('div', { class: 'sc-ok' }, `Historique : ${plural(hi.n, 'nuit')} rangée${hi.n > 1 ? 's' : ''}${hi.from ? `, du ${fmtDate(hi.from)} au ${fmtDate(hi.to)}` : ''}`) : null));
}
const PERIODS = [['1m', '1 mois', 30], ['3m', '3 mois', 91], ['6m', '6 mois', 182], ['1a', '1 an', 365], ['all', 'Tout', null]];
// Moyenne des valeurs sur les 7 jours qui finissent à t (points {t, v}).
const avg7 = (pts, t) => { const w = pts.filter(p => p.t <= t && p.t > t - 7 * 864e5); return w.length ? w.reduce((a, p) => a + p.v, 0) / w.length : null; };
function goalCard(title, unit, pts, target, color, fmt) {
  const last = pts[pts.length - 1];
  if (!last) return h('div', { class: 'card goal' }, h('div', { class: 'row between' }, h('b', {}, title), target != null ? h('span', { class: 'sub' }, `objectif ${fmt(target)} ${unit}`) : null), h('p', { class: 'sub' }, 'Pas encore de mesure.'));
  const cur = avg7(pts, last.t), ago = avg7(pts, last.t - 28 * 864e5);
  const depart = goals?.depart || ymd(new Date(pts[0].t));
  const start = (pts.find(p => p.t >= parseYmd(depart).getTime()) || pts[0]).v;
  const part = target != null && start !== target ? Math.max(0, Math.min(100, Math.round((start - cur) / (start - target) * 100))) : null;
  const per = (PERIODS.find(p => p[0] === ui.objPeriod) || PERIODS[1])[2];
  const shown = per ? pts.filter(p => p.t > Date.now() - per * 864e5) : pts;
  const avgPts = shown.map(p => ({ t: p.t, v: r1(avg7(pts, p.t)) }));
  return h('div', { class: 'card goal' },
    h('div', { class: 'row between' }, h('b', {}, title), h('span', { class: 'sub' }, target != null ? `objectif ${fmt(target)} ${unit}` : 'pas d\'objectif')),
    h('div', { class: 'row', style: 'align-items:baseline;gap:10px;flex-wrap:wrap' }, h('div', { class: 'big' }, `${fmt(r1(cur))} ${unit}`),
      h('span', { class: 'sub' }, `moyenne 7 jours${ago != null ? ` · ${cur - ago > 0 ? '+' : ''}${fmt(r1(cur - ago))} en 4 sem.` : ''}`)),
    part != null ? [h('div', { class: 'track' }, h('i', { style: `width:${part}%;background:${color || 'var(--series-1)'}` })),
      h('div', { class: 'sub' }, `${part} % du chemin depuis ${fmt(start)} ${unit} · encore ${fmt(r1(Math.abs(cur - target)))} ${unit === '%' ? 'pt' : unit}`)] : null,
    shown.length ? lineChart([{ name: 'Moyenne 7 jours', points: avgPts }, { name: 'Mesure', points: shown, raw: true, line: false }], unit, { target, color }) : h('p', { class: 'sub' }, 'Aucune mesure sur cette période.'),
    // Choix de la période de la courbe, sous celle-ci (il ne concerne que cette carte).
    h('div', { class: 'pills p5', style: 'margin:6px 0 0' }, PERIODS.map(([k, t]) => h('button', { type: 'button', class: (ui.objPeriod || '3m') === k ? 'on' : '', onclick: () => { ui.objPeriod = k; viewGoals(); } }, t))));
}
// Réglages › Objectifs : poids cible, pas par jour et point de départ (la masse grasse n'est plus suivie dans Objectifs).
const goalsSummary = () => [goals?.poids != null ? `poids ${fmtKg(goals.poids)} kg` : null, srcOf('pas') !== 'off' ? `${fmtInt(stepGoal())} pas / jour` : null].filter(Boolean).join(' · ');
function viewGoalSettings() {
  setTab('set');
  const g = goals || {};
  const firstBody = Object.values(db.body).filter(b => !b.deleted).map(b => b.date).sort()[0];
  const fld = (label, key, ph) => { const i = h('input', { type: 'text', inputmode: 'decimal', value: g[key] != null ? fmtKg(g[key]) : '', placeholder: ph }); return [h('label', { class: 'field' }, h('span', {}, label), i), i]; };
  const [fP, iP] = fld('Poids cible (kg)', 'poids', 'ex. 90'), [fS, iS] = fld('Pas / jour', 'pas', '10000');
  const iD = h('input', { type: 'date', value: g.depart || firstBody || today() });
  const msg = h('p', { class: 'sub', role: 'status' });
  mount(
    h('a', { class: 'back', href: '#/reglages' }, '‹ Réglages'),
    h('h1', {}, 'Objectifs'),
    h('div', { class: 'card entry' },
      h('div', { class: 'grid2' }, fP, srcOf('pas') !== 'off' ? fS : null), // pas non suivis : pas d'objectif de pas
      h('label', { class: 'field' }, h('span', {}, 'Point de départ'), iD),
      h('p', { class: 'sub' }, 'Le point de départ sert à calculer la part du chemin faite vers le poids cible. Un objectif de poids laissé vide n\'est pas affiché.'),
      msg,
      h('button', { class: 'btn', onclick: async () => {
        if (!cfgOk()) { msg.textContent = 'Configure d\'abord la synchronisation GitHub.'; return; }
        msg.textContent = 'Enregistrement…';
        try { await saveGoals({ poids: num(iP.value), pas: srcOf('pas') === 'off' ? (g.pas ?? null) : num(iS.value) ? Math.round(num(iS.value)) : null, depart: iD.value || null }); msg.textContent = 'Objectifs enregistrés.'; }
        catch (e) { msg.textContent = `Échec : ${e.message}`; }
      } }, 'Enregistrer')));
}
// Carte « Bien démarrer » pour un nouvel utilisateur : trois étapes qui se cochent seules ; elle disparaît
// quand tout est fait.
// ---------- Choix du programme au premier lancement ----------
// Proposé tant que le dépôt n'a pas de programs.json. L'appli ne l'écrit que s'il n'existe pas encore
// (sinon elle charge celui du dépôt) : elle ne remplace jamais un programme fait dans le dashboard.
const hasProgram = () => !!programs?.versions?.length;
const dayList = t => [1, 2, 3, 4, 5, 6, 0].filter(d => t.days[d]).map(d => `${cap(JOURS[d].slice(0, 3))} ${t.days[d]}`);
function viewProgramChoice() {
  setTab('obj');
  if (!ui.tpl) ui.tpl = TEMPLATES[0].id;
  const t = TEMPLATES.find(x => x.id === ui.tpl) || TEMPLATES[0];
  const msg = h('p', { class: 'sub', role: 'status' });
  const start = async () => {
    if (!cfgOk()) return go('#/sync');
    msg.textContent = 'Enregistrement…';
    try {
      const v = { id: 'p1', label: t.label, from: today(), days: t.days, sessions: JSON.parse(JSON.stringify(t.sessions)) };
      const res = await updateRepoJson('programs.json', d => Array.isArray(d.versions) && d.versions.length ? null : { versions: [v] }, 'programme');
      if (res) { programs = { versions: res.versions }; store(PKEY, programs); fillExercises(); slog(`Programme choisi : ${t.label}`); }
      else await pullPrograms(); // un programme existait déjà dans le dépôt : on le garde
      go('#/objectifs');
    } catch (e) { msg.textContent = `Non enregistré : ${e.message}`; }
  };
  mount(
    h('a', { class: 'back', href: '#/objectifs' }, '‹ Objectifs'),
    h('h1', {}, 'Choisis ton programme'),
    h('p', { class: 'sub' }, 'Tu pourras le modifier ensuite dans Réglages › Programme, ou dans le dashboard.'),
    TEMPLATES.map(x => {
      const n = Object.values(x.sessions).reduce((a, l) => a + l.length, 0), sel = x.id === t.id;
      return h('button', { class: 'card tpl' + (sel ? ' sel' : ''), 'aria-pressed': String(sel), onclick: () => { ui.tpl = x.id; viewProgramChoice(); } },
        h('b', {}, x.label),
        h('span', { class: 'sub' }, `${x.desc} · ${n} exercices`),
        h('span', { class: 'days' }, dayList(x).map(d => h('span', {}, d))),
        sel ? Object.entries(x.sessions).map(([name, list]) => h('div', { class: 'tpl-s' }, h('b', {}, name),
          list.map(e => h('div', { class: 'sub' }, `${e.name} · ${isCardio(e) ? `${e.lo} à ${e.hi} min` : repsLabel(e)}`)))) : null);
    }),
    cfgOk() ? null : h('p', { class: 'sub' }, 'Règle d\'abord la synchronisation GitHub : le programme est enregistré dans ton dépôt.'),
    h('button', { class: 'btn', onclick: start }, cfgOk() ? `Commencer avec ${t.label}` : 'Régler la synchronisation'),
    msg);
}
// ---------- Éditeur de programme sur le téléphone (v75) ----------
// Même principe que le dashboard, mêmes règles (progedit.js) : un brouillon partagé, enregistré au fil de l'eau
// dans programs.json, puis « Appliquer » à une date. Chaque écriture vérifie que le fichier n'a pas changé depuis
// sa lecture : sinon le programme est rechargé, sans rien écraser. Restent sur le dashboard : historique des
// versions, correction d'une version passée, impact détaillé par muscle, création d'un exercice hors catalogue.
let pdoc = null, pdocAt = 0, pLoading = false, pLoadErr = '', pState = { msg: '', err: false }, pQueue = Promise.resolve(), pTimer = null;
const pKept = { ranges: new Map(), loads: new Map() };
const pGroupOf = e => e.group || CATALOG.find(c => c.id === e.id)?.group || 'Jambes';
const pRest = s => s >= 60 ? (s % 60 ? `${Math.floor(s / 60)} min ${s % 60}` : `${s / 60} min`) : `${s} s`;
const pEnc = encodeURIComponent;
// Versions triées ; sans fichier, le programme intégré compte comme la première (depuis la première séance).
function pVersions() {
  const vs = (pdoc?.versions || []).slice().sort((a, b) => a.from.localeCompare(b.from));
  if (vs.length) return vs;
  const first = Object.values(db.sessions).filter(r => !r.deleted).map(r => r.date).sort()[0] || today();
  return [{ ...BUILTIN, from: first }];
}
const pActive = () => { const vs = pVersions(); return vs.filter(v => v.from <= today()).pop() || vs[0]; };
const pBase = () => { const D = pdoc?.draft; return (D && pVersions().find(v => v.id === D.baseId)) || pActive(); };
// Clé de comparaison d'un exercice avec la version de départ (étiquette « modifié »).
const pExKey = e => JSON.stringify([e.name, e.sets, e.lo, e.hi, e.mode || '', e.ranges || null, e.loads || null, e.rest, e.step, e.kg ?? null, e.note || '']);
async function loadPdoc() {
  const url = ghUrl().replace(/[^/]+$/, 'programs.json');
  const r = await ghFetch(url, { headers: ghHeaders(), cache: 'no-store' });
  if (r.status === 404) return { versions: [], draft: null, updatedAt: null };
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const p = await ghContent(url, await r.json());
  if (!p || !Array.isArray(p.versions)) throw new Error('programme illisible');
  return { versions: p.versions, draft: p.draft || null, updatedAt: p.updatedAt || null };
}
function pStatusPaint() {
  const el = document.getElementById('pstat');
  if (el) { el.textContent = pState.msg; el.className = 'pe-stat' + (pState.err ? ' err' : ''); }
}
// Une écriture à la fois : deux envois partis ensemble se croiraient « modifiés ailleurs ».
function pSave() { clearTimeout(pTimer); pTimer = null; const run = pQueue.then(pWrite); pQueue = run.catch(() => {}); return run; }
function pSaveSoon() {
  clearTimeout(pTimer);
  pState = { msg: 'Modifié, enregistrement…', err: false }; pStatusPaint();
  pTimer = setTimeout(pSave, 800);
}
async function pWrite() {
  const next = { versions: pdoc.versions, draft: pdoc.draft, updatedAt: Date.now() };
  if (!validPrograms(next)) { pState = { msg: 'Réglage incomplet : non enregistré, vérifie les cases.', err: true }; pStatusPaint(); return false; }
  pState = { msg: 'Enregistrement…', err: false }; pStatusPaint();
  try {
    await updateRepoJson('programs.json', d => {
      if ((d.updatedAt || null) !== (pdoc.updatedAt || null)) { const e = new Error(PROG_STALE); e.stale = true; throw e; }
      return next;
    }, 'programme (téléphone)');
    pdoc.updatedAt = next.updatedAt;
    programs = { versions: pdoc.versions }; store(PKEY, programs); fillExercises();
    const d = new Date();
    pState = { msg: `Enregistré à ${pad2(d.getHours())}:${pad2(d.getMinutes())}`, err: false }; pStatusPaint();
    return true;
  } catch (e) {
    if (e.stale) {
      try { pdoc = await loadPdoc(); pdocAt = Date.now(); } catch { /* relu à la prochaine ouverture */ }
      pState = { msg: `${PROG_STALE} (dashboard) : version rechargée, vérifie ta dernière modification.`, err: true };
      if (location.hash.startsWith('#/prog')) render();
      return false;
    }
    pState = { msg: `Non enregistré : ${e.message}`, err: true }; pStatusPaint();
    return false;
  }
}
const pStatus = () => h('p', { id: 'pstat', class: 'pe-stat' + (pState.err ? ' err' : ''), role: 'status' }, pState.msg);
const pBack = (href, label) => h('a', { class: 'back', href }, `‹ ${label}`);
function pSheet(title, buttons) {
  if (document.querySelector('.sheet-wrap')) return;
  const close = () => wrap.remove();
  const wrap = h('div', { class: 'sheet-wrap' }, h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': title }, h('span', { class: 'grab', 'aria-hidden': 'true' }),
      h('h2', { style: 'margin:4px 0 10px' }, title),
      h('div', { class: 'pe-sheet' }, buttons.map(([label, cls, fn]) => h('button', { class: 'btn ' + cls, onclick: () => { close(); fn(); } }, label)),
        h('button', { class: 'btn secondary', onclick: close }, 'Fermer'))));
  document.body.append(wrap);
}
// Exercice pris dans le catalogue (ou un exercice déjà connu), prêt à entrer dans le programme.
function pNewExercise(id) {
  const src = CATALOG.find(c => c.id === id) || EXERCISES[id];
  if (!src) return null;
  const e = JSON.parse(JSON.stringify(src));
  e.group = e.group || pGroupOf(e);
  if (e.kg === undefined) e.kg = null;
  return e;
}

function viewProg(parts) {
  setTab('set');
  if (!cfgOk()) return mount(pBack('#/reglages', 'Réglages'), h('h1', {}, 'Programme'),
    h('p', { class: 'sub' }, 'Règle d\'abord la synchronisation GitHub : le programme est enregistré dans ton dépôt privé.'),
    h('a', { class: 'btn', href: '#/sync' }, 'Régler la synchronisation'));
  // Relu en arrivant sur l'accueil du programme (au plus toutes les 30 s), jamais pendant un enregistrement en attente.
  const stale = !pdoc || (parts.length === 1 && Date.now() - pdocAt > 30e3 && !pTimer);
  if (stale && !pLoading) {
    pLoading = true; pLoadErr = '';
    loadPdoc().then(p => { pdoc = p; pdocAt = Date.now(); })
      .catch(e => { pLoadErr = e.message; })
      .finally(() => { pLoading = false; if (location.hash.startsWith('#/prog')) render(); });
  }
  if (!pdoc) return mount(pBack('#/reglages', 'Réglages'), h('h1', {}, 'Programme'),
    h('p', { class: 'sub' }, pLoadErr ? `Programme non lu : ${pLoadErr}. Vérifie la connexion, puis reviens sur cette page.` : 'Chargement du programme…'));
  if (parts[1] === 's' && parts[2] != null) return parts[3] != null ? pExercise(parts[2], Number(parts[3])) : pSession(parts[2]);
  if (parts[1] === 'appliquer') return pApplyView();
  return pHome();
}

// 1. Semaine et séances
function pHome() {
  const D = pdoc.draft, vs = pVersions(), active = pActive();
  const head = [pBack('#/reglages', 'Réglages'), h('h1', {}, 'Programme')];
  const next = vs.find(v => v.from > today());
  if (!D) {
    return mount(head,
      h('div', { class: 'card' },
        h('b', {}, active.label), h('div', { class: 'sub' }, `actif depuis le ${fmtDate(active.from)}`),
        next ? h('div', { class: 'sub' }, `${next.label} prévu à partir du ${fmtDate(next.from)}`) : null,
        h('div', { class: 'pe-days ro' }, PROG_DAYS.map(d => h('span', { class: active.days[d] ? '' : 'off' }, h('b', {}, cap(JOURS[d]).slice(0, 3)), active.days[d] || 'Repos'))),
        Object.entries(active.sessions).map(([n, l]) => h('div', { class: 'pe-srow ro' }, h('b', {}, n), h('span', { class: 'sub' }, `${plural(l.length, 'exercice')} · ≈ ${progEstMinutes(l, pGroupOf)} min`)))),
      h('button', { class: 'btn', onclick: () => { pdoc.draft = progNewDraft(vs, null, pGroupOf); pSaveSoon(); render(); } }, 'Modifier le programme'),
      h('p', { class: 'sub' }, 'Tu modifies un brouillon : rien ne change dans tes séances tant que tu ne l\'as pas appliqué. Le même brouillon se retrouve sur le dashboard.'),
      pStatus());
  }
  const base = pBase(), changes = progDiff(base, D, pGroupOf), names = Object.keys(D.sessions);
  const abandon = () => {
    if (!confirm('Abandonner le brouillon ? Toutes ses modifications seront perdues.')) return;
    pdoc.draft = null; pSave(); render();
  };
  const days = h('div', { class: 'pe-days' }, PROG_DAYS.map(d => {
    const sel = h('select', { 'aria-label': cap(JOURS[d]) }, h('option', { value: '' }, 'Repos'), names.map(n => h('option', { value: n, selected: D.days[d] === n }, n)));
    sel.addEventListener('change', () => { if (sel.value) D.days[d] = sel.value; else delete D.days[d]; D.updatedAt = Date.now(); pSaveSoon(); render(); });
    return h('label', { class: D.days[d] ? '' : 'off' }, h('span', {}, cap(JOURS[d]).slice(0, 3)), sel);
  }));
  const tag = n => !base.sessions[n] ? 'nouvelle' : changes.some(c => c.startsWith(`${n} :`)) ? 'modifiée' : '';
  const sessions = h('div', { class: 'card pe-list' }, names.length ? names.map(n => {
    const l = D.sessions[n], t = tag(n), onDays = PROG_DAYS.filter(d => D.days[d] === n).map(d => cap(JOURS[d]).slice(0, 3)).join(', ');
    return h('a', { class: 'pe-srow', href: `#/prog/s/${pEnc(n)}` },
      h('span', { class: 'grow' }, h('b', {}, n), t ? h('span', { class: 'pe-tag' }, t) : null,
        h('small', {}, `${onDays || 'aucun jour'} · ${plural(l.length, 'exercice')} · ${plural(l.reduce((a, e) => a + e.sets, 0), 'série')} · ≈ ${progEstMinutes(l, pGroupOf)} min`)),
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
  }) : h('p', { class: 'sub' }, 'Aucune séance : crée-en une avec « + Séance ».'));
  const addSession = () => {
    const nn = (prompt('Nom de la nouvelle séance (par exemple « Full body »)') || '').trim();
    if (!nn) return;
    if (D.sessions[nn]) { alert('Ce nom existe déjà.'); return; }
    D.sessions[nn] = []; pSaveSoon(); go(`#/prog/s/${pEnc(nn)}`);
  };
  const tpl = h('select', { class: 'pe-tpl', 'aria-label': 'Partir d\'un modèle' }, h('option', { value: '' }, 'Partir d\'un modèle…'), TEMPLATES.map(t => h('option', { value: t.id }, t.label)));
  tpl.addEventListener('change', () => {
    const t = TEMPLATES.find(x => x.id === tpl.value);
    if (!t || !confirm(`Remplacer tout le brouillon par le modèle « ${t.label} » ? Les séances déjà faites restent dans l'historique.`)) { tpl.value = ''; return; }
    D.days = JSON.parse(JSON.stringify(t.days)); D.sessions = JSON.parse(JSON.stringify(t.sessions));
    for (const list of Object.values(D.sessions)) for (const e of list) e.group = e.group || pGroupOf(e);
    pSaveSoon(); render();
  });
  mount(head,
    h('div', { class: 'pe-draft' },
      h('div', {}, h('b', {}, D.fixOf ? `Correction de « ${D.label} »` : `Brouillon « ${D.label} »`), ` · ${plural(changes.length, 'changement')}`),
      h('div', { class: 'sub' }, D.fixOf ? 'Corrige la version en cours, sans en créer une nouvelle.' : 'Rien ne change dans tes séances tant que tu ne l\'as pas appliqué.'),
      h('div', { class: 'pe-actions' },
        h('a', { class: 'btn small', href: '#/prog/appliquer' }, D.fixOf ? 'Enregistrer…' : 'Appliquer…'),
        h('button', { class: 'btn small danger', onclick: abandon }, 'Abandonner'))),
    pStatus(),
    h('div', { class: 'card' }, h('div', { class: 'pe-h' }, h('b', {}, 'Semaine'), h('span', { class: 'sub' }, `${active.label} actif depuis le ${fmtDate(active.from)}`)), days),
    sessions,
    h('div', { class: 'pe-actions' }, h('button', { class: 'btn add-ex', onclick: addSession }, '+ Séance'), tpl));
}

// 2. Exercices d'une séance
function pSession(name) {
  const D = pdoc.draft, list = D?.sessions[name];
  if (!list) return go('#/prog');
  const base = pBase(), bl = base.sessions[name] || [];
  const redraw = () => { const y = window.scrollY; render(); window.scrollTo(0, y); };
  const move = (i, dir) => { const j = i + dir; if (j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; pSaveSoon(); redraw(); };
  const rename = () => {
    const nn = (prompt('Nouveau nom de la séance', name) || '').trim();
    if (!nn || nn === name) return;
    if (D.sessions[nn]) { alert('Ce nom existe déjà.'); return; }
    D.sessions = Object.fromEntries(Object.entries(D.sessions).map(([k, v]) => [k === name ? nn : k, v]));
    for (const k of Object.keys(D.days)) if (D.days[k] === name) D.days[k] = nn;
    pSaveSoon(); location.replace(`#/prog/s/${pEnc(nn)}`);
  };
  const more = () => pSheet(name, [
    ['Dupliquer la séance', 'secondary', () => { let nn = `${name} (copie)`; while (D.sessions[nn]) nn += ' bis'; D.sessions[nn] = JSON.parse(JSON.stringify(list)); pSaveSoon(); go(`#/prog/s/${pEnc(nn)}`); }],
    ['Supprimer la séance', 'danger', () => {
      if (!confirm(`Supprimer la séance « ${name} » du brouillon ? Les séances déjà faites restent dans l'historique.`)) return;
      delete D.sessions[name];
      for (const k of Object.keys(D.days)) if (D.days[k] === name) delete D.days[k];
      pSaveSoon(); go('#/prog');
    }]]);
  const onDays = PROG_DAYS.filter(d => D.days[d] === name).map(d => cap(JOURS[d])).join(', ') || 'aucun jour';
  const rows = list.map((e, i) => {
    const o = bl.find(x => x.id === e.id), t = !o ? 'nouveau' : pExKey(o) !== pExKey(e) ? 'modifié' : '';
    const plan = isCardio(e) ? `${e.lo === e.hi ? e.lo : `${e.lo} à ${e.hi}`} min` : `${perSet(e) ? SET_MODES[e.mode] + ' · ' : ''}${repsLabel(e)}`;
    return h('div', { class: 'pe-exrow' + (t ? ' chg' : '') },
      h('span', { class: 'pe-ord' },
        h('button', { 'aria-label': `Monter ${e.name}`, disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
        h('button', { 'aria-label': `Descendre ${e.name}`, disabled: i === list.length - 1, onclick: () => move(i, 1) }, '↓')),
      h('a', { class: 'grow', href: `#/prog/s/${pEnc(name)}/${i}` }, h('b', {}, e.name), t ? h('span', { class: 'pe-tag' }, t) : null,
        h('small', {}, `${plan} · repos ${pRest(e.rest)}`)),
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
  });
  const removed = bl.filter(o => !list.some(x => x.id === o.id));
  const add = () => openAddExercise(null, list.map(x => x.id), name, id => {
    const e = pNewExercise(id); if (!e) return;
    list.push(e); pSaveSoon(); redraw();
  }, { sub: `Dans le brouillon, séance ${name}` });
  // Effet du brouillon : durée de la séance et séries par semaine des groupes qu'elle travaille.
  const m = progEstMinutes(list, pGroupOf), mo = base.sessions[name] ? progEstMinutes(bl, pGroupOf) : null;
  const pd = progPlannedSets(D, pGroupOf), pb = progPlannedSets(base, pGroupOf);
  const groups = [...new Set(list.map(pGroupOf).filter(g => g !== 'Cardio'))];
  const eff = [`${name} ≈ ${m} min${mo != null && mo !== m ? ` (${m > mo ? '+' : ''}${m - mo} min)` : ''}`,
    ...groups.map(g => { const v = pd[g] || 0, dv = v - (pb[g] || 0); return `${g} ${v} séries par semaine${dv ? ` (${dv > 0 ? '+' : ''}${dv})` : ''}`; })];
  mount(
    pBack('#/prog', 'Programme'),
    h('div', { class: 'pe-title' }, h('h1', {}, name),
      h('button', { class: 'btn small secondary', onclick: rename }, 'Renommer'),
      h('button', { class: 'btn small secondary', 'aria-label': 'Autres actions : dupliquer, supprimer', onclick: more }, '⋯')),
    h('p', { class: 'sub' }, `${cap(onDays)} · ${D.fixOf ? 'correction' : 'brouillon'} « ${D.label} ». Touche un exercice pour le régler, les flèches pour changer l'ordre.`),
    pStatus(),
    rows.length ? rows : h('p', { class: 'sub' }, 'Aucun exercice pour l\'instant.'),
    removed.length ? h('div', { class: 'pe-removed' }, h('small', {}, 'Retirés de cette séance'),
      removed.map(o => h('div', { class: 'pe-rmrow' }, h('span', {}, o.name), h('button', { class: 'linkbtn', onclick: () => { list.push(JSON.parse(JSON.stringify(o))); pSaveSoon(); redraw(); } }, '↺ Remettre')))) : null,
    h('button', { class: 'btn add-ex', onclick: add }, '+ Ajouter un exercice'),
    h('div', { class: 'card pe-eff' }, h('b', {}, 'Effet du brouillon'), h('span', {}, eff.join(' · ')),
      groups.length ? h('small', {}, 'Zone conseillée : 10 à 20 séries par semaine et par groupe.') : null));
}

// 3. Réglage d'un exercice
function pExercise(name, i) {
  const D = pdoc.draft, list = D?.sessions[name], e = list?.[i];
  if (!e) return go(D?.sessions[name] ? `#/prog/s/${pEnc(name)}` : '#/prog');
  const o = (pBase().sessions[name] || []).find(x => x.id === e.id);
  const cardio = isCardio(e);
  const redraw = () => { const y = window.scrollY; render(); window.scrollTo(0, y); };
  const changed = (again = true) => { pSaveSoon(); if (again) redraw(); };
  const plan = x => isCardio(x) ? `${x.lo === x.hi ? x.lo : `${x.lo} à ${x.hi}`} min` : `${perSet(x) ? SET_MODES[x.mode].toLowerCase() + ' ' : ''}${repsLabel(x)}`;
  const numIn = (label, value, onSet, opts = {}) => {
    const inp = h('input', { type: 'text', inputmode: opts.int ? 'numeric' : 'decimal', value: value == null ? '' : fmtKg(value), placeholder: opts.ph || '', 'aria-label': label });
    inp.addEventListener('change', () => { const v = num(inp.value); onSet(v != null && v >= 0 ? (opts.int ? Math.round(v) : v) : null); });
    return inp;
  };
  // Séries
  const setsRow = h('div', { class: 'pe-line' }, h('span', {}, 'Séries'),
    h('span', { class: 'pe-step' },
      h('button', { 'aria-label': 'Une série de moins', disabled: e.sets <= 1, onclick: () => { e.sets = Math.max(1, e.sets - 1); progFixRanges(e, pKept); changed(); } }, '−'),
      h('b', {}, e.sets),
      h('button', { 'aria-label': 'Une série de plus', disabled: e.sets >= 10, onclick: () => { e.sets = Math.min(10, e.sets + 1); progFixRanges(e, pKept); changed(); } }, '+')));
  // Mode des séries
  const modes = cardio ? null : h('div', { class: 'pe-block' }, h('span', {}, 'Mode des séries'),
    h('div', { class: 'pe-modes' }, [['', 'Identique'], ...Object.entries(SET_MODES)].map(([v, l]) => {
      const on = (e.mode || '') === v;
      return h('button', { class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { if (on) return; if (v) e.mode = v; else delete e.mode; progFixRanges(e, pKept); changed(); } }, l);
    })));
  // Fourchettes ou charges
  const rangePair = (lo, hi, onLo, onHi) => [numIn('Minimum', lo, onLo, { int: true }), h('span', { class: 'pe-a' }, 'à'), numIn('Maximum', hi, onHi, { int: true })];
  let reps;
  if (cardio || !perSet(e)) {
    reps = h('div', { class: 'pe-block' }, h('span', {}, cardio ? 'Durée (min)' : 'Fourchette de reps'),
      h('div', { class: 'pe-range' }, rangePair(e.lo, e.hi,
        v => { if (v == null || v < 1) return redraw(); e.lo = v; if (e.lo > e.hi) e.hi = e.lo; changed(); },
        v => { if (v == null || v < 1) return redraw(); e.hi = v; if (e.lo > e.hi) e.lo = e.hi; changed(); })));
  } else if (isPerso(e)) {
    reps = h('div', { class: 'pe-block' }, h('span', {}, 'Charge de chaque rep (kg), par série'),
      e.loads.map((l, si) => h('div', { class: 'pe-loads' },
        h('div', { class: 'pe-h' }, h('b', {}, `S${si + 1}`), h('small', {}, plural(l.length, 'rep')),
          h('span', { class: 'pe-actions' },
            h('button', { class: 'btn small secondary', disabled: l.length >= 30, onclick: () => { l.push(l[l.length - 1] ?? null); progFixRanges(e, pKept); changed(); } }, '+ rep'),
            h('button', { class: 'btn small secondary', disabled: l.length <= 1, onclick: () => { l.pop(); progFixRanges(e, pKept); changed(); } }, '− rep'))),
        h('div', { class: 'pe-cells' }, l.map((v, j) => h('label', {}, h('small', {}, `r${j + 1}`),
          numIn(`Série ${si + 1}, rep ${j + 1}, kg`, v, x => { l[j] = x; changed(false); }, { ph: '–' })))))));
  } else {
    reps = h('div', { class: 'pe-block' }, h('span', {}, 'Fourchette de reps, par série'),
      e.ranges.map((r, si) => h('div', { class: 'pe-range' }, h('b', {}, `S${si + 1}`), rangePair(r[0], r[1],
        v => { if (v == null || v < 1) return redraw(); r[0] = v; if (r[0] > r[1]) r[1] = r[0]; progFixRanges(e, pKept); changed(); },
        v => { if (v == null || v < 1) return redraw(); r[1] = v; if (r[0] > r[1]) r[0] = r[1]; progFixRanges(e, pKept); changed(); }))));
  }
  // Repos, pas, charge de départ, consigne
  const note = h('input', { type: 'text', value: e.note || '', placeholder: 'par exemple « Charge par main »', 'aria-label': 'Consigne' });
  note.addEventListener('change', () => { const v = note.value.trim(); if (v) e.note = v; else delete e.note; changed(false); });
  const fields = h('div', { class: 'card pe-fields' },
    h('label', {}, h('span', {}, 'Repos (secondes)'), numIn('Repos en secondes', e.rest, v => { if (v == null) return redraw(); e.rest = v; changed(false); }, { int: true })),
    cardio ? null : h('label', {}, h('span', {}, 'Pas de charge (kg)'), numIn('Pas de charge en kg', e.step, v => { if (v == null) return redraw(); e.step = v; changed(false); })),
    cardio || isPerso(e) ? null : h('label', {}, h('span', {}, 'Charge de départ (kg)'), numIn('Charge de départ en kg', e.kg, v => { e.kg = v; changed(false); }, { ph: '–' })),
    h('label', { class: 'wide' }, h('span', {}, 'Consigne'), note));
  const replace = () => openSwap(e, null, list.map(x => x.id), id => {
    const ne = pNewExercise(id); if (!ne) return;
    list[i] = ne; changed();
  });
  const remove = () => {
    if (!confirm(`Retirer « ${e.name} » de la séance ${name} ?`)) return;
    list.splice(i, 1); pSaveSoon(); go(`#/prog/s/${pEnc(name)}`);
  };
  mount(
    pBack(`#/prog/s/${pEnc(name)}`, name),
    h('h1', { class: 'pe-exname' }, e.name),
    h('p', { class: 'sub' }, `${pGroupOf(e)} · ${o ? (pExKey(o) === pExKey(e) ? 'inchangé' : `avant : ${plan(o)}`) : 'nouveau dans la séance'}`),
    h('div', { class: 'card pe-card' }, cardio ? null : setsRow, modes, reps),
    fields,
    h('div', { class: 'pe-actions two' },
      h('button', { class: 'btn secondary', onclick: replace }, '⇄ Remplacer'),
      h('button', { class: 'btn danger', onclick: remove }, 'Retirer de la séance')),
    h('p', { class: 'sub' }, 'Enregistré au fil de l\'eau dans le brouillon. Remplacer donne au nouvel exercice son propre historique.'),
    pStatus());
}

// 4. Appliquer à une date (ou enregistrer la correction d'une version)
let pApplying = false;
function pApplyView() {
  const D = pdoc.draft;
  if (!D) return go('#/prog');
  const vs = pVersions(), last = vs[vs.length - 1], base = pBase(), changes = progDiff(base, D, pGroupOf);
  const warn = ui.pWarn; ui.pWarn = false;
  const nm = progNextMonday(today()), min = addDays(last.from, 1);
  const choices = [nm > last.from ? ['lundi', nm, `Lundi prochain · ${fmtDate(nm)}`, 'conseillé'] : null,
    today() > last.from ? ['auj', today(), `Aujourd'hui · ${fmtDate(today())}`, ''] : null].filter(Boolean);
  if (!ui.pDate || !['lundi', 'auj', 'autre'].includes(ui.pDate.k) || (ui.pDate.k !== 'autre' && !choices.some(c => c[0] === ui.pDate.k)))
    ui.pDate = { k: choices[0]?.[0] || 'autre', other: nm > last.from ? nm : min };
  const from = () => ui.pDate.k === 'autre' ? ui.pDate.other : choices.find(c => c[0] === ui.pDate.k)[1];
  const err = h('p', { class: 'pe-stat err', role: 'alert' });
  const labelIn = h('input', { type: 'text', value: D.label, 'aria-label': 'Nom de la version' });
  const dateIn = h('input', { type: 'date', value: ui.pDate.other, min, 'aria-label': 'Date de début' });
  dateIn.addEventListener('change', () => { ui.pDate = { k: 'autre', other: dateIn.value }; render(); });
  const radio = (k, label, hint) => h('label', { class: 'pe-radio' + (ui.pDate.k === k ? ' on' : '') },
    h('input', { type: 'radio', name: 'pdate', checked: ui.pDate.k === k, onchange: () => { ui.pDate = { ...ui.pDate, k }; render(); } }),
    h('span', { class: 'grow' }, label), hint ? h('small', {}, hint) : null);
  const apply = async () => {
    if (pApplying) return;
    pApplying = true; err.textContent = 'Vérification…';
    try {
      // D'abord nos propres enregistrements en attente, puis relecture : si le dashboard a modifié le programme
      // entre-temps, on le montre au lieu d'écraser.
      if (pTimer && !(await pSave())) { err.textContent = 'Brouillon non enregistré : rien n\'a été appliqué.'; return; }
      await pQueue;
      let fresh;
      try { fresh = await loadPdoc(); } catch (e) { err.textContent = `Programme non relu : ${e.message}. Rien n'a été appliqué.`; return; }
      if ((fresh.updatedAt || null) !== (pdoc.updatedAt || null)) { pdoc = fresh; pdocAt = Date.now(); ui.pWarn = true; render(); return; }
      const r = progApply(pdoc, vs, D.fixOf ? null : from(), labelIn.value.trim(), pGroupOf);
      if (r.error) { err.textContent = r.error; return; }
      const keep = pdoc, tried = { ...r.doc, updatedAt: keep.updatedAt };
      pdoc = tried;
      if (!(await pSave())) { if (pdoc === tried) { pdoc = keep; err.textContent = 'Échec de l\'enregistrement : rien n\'a été appliqué.'; } return; }
      toast(D.fixOf ? `Correction de ${D.label} enregistrée` : `${labelIn.value.trim() || D.label} : à partir du ${fmtDate(from())}`);
      ui.pDate = null; go('#/prog');
    } finally { pApplying = false; }
  };
  mount(
    pBack('#/prog', 'Programme'),
    h('h1', {}, D.fixOf ? `Corriger « ${D.label} »` : `Appliquer « ${D.label} »`),
    h('div', { class: 'card pe-changes' }, h('b', {}, `Changements (${changes.length})`),
      changes.length ? changes.map(c => h('div', {}, `• ${c}`)) : h('div', { class: 'sub' }, 'Aucun pour l\'instant.')),
    warn ? h('div', { class: 'pe-warn', role: 'alert' }, 'Le programme a été modifié sur le dashboard depuis ton brouillon : je l\'ai rechargé sans rien écraser. Vérifie les changements ci-dessus, puis applique.') : null,
    D.fixOf ? h('p', { class: 'sub' }, 'La version garde sa date de début ; la correction s\'applique aussi aux semaines déjà passées de cette version.')
      : h('div', { class: 'card pe-dates' }, h('b', {}, 'À partir de'),
        choices.map(c => radio(c[0], c[2], c[3])),
        radio('autre', 'Une autre date', ''),
        ui.pDate.k === 'autre' ? dateIn : null,
        h('small', {}, 'Une semaine est jugée avec le programme actif à son lundi : commencer un lundi garde des statistiques propres.')),
    h('label', { class: 'pe-name' }, h('span', {}, 'Nom de la version'), labelIn),
    err,
    h('button', { class: 'btn', onclick: apply }, D.fixOf ? 'Enregistrer la correction' : `Appliquer le ${fmtDate(from())}`),
    h('a', { class: 'btn secondary', href: '#/prog', style: 'margin-top:8px' }, 'Annuler'));
}

function startCard() {
  const body = Object.values(db.body).filter(b => !b.deleted);
  const steps = [
    { done: hasProgram(), text: 'Choisis ton programme', go: '#/programme', label: 'Programme ›' },
    { done: goals?.poids != null, text: 'Fixe tes objectifs (poids cible, pas)', go: '#/cibles', label: 'Objectifs ›' },
    { done: Object.values(db.sessions).some(r => !r.deleted && setsDone(r) > 0), text: 'Fais ta première séance', go: '#/', label: 'Séance ›' },
    { done: body.some(b => b.poids != null) && body.some(b => MEASURES.some(m => b[m.key] != null)), text: 'Note ta première pesée et tes mensurations', go: null, label: 'Corps ›' },
  ];
  if (steps.every(s => s.done)) return null;
  return h('div', { class: 'card start' },
    h('b', { class: 'tt' }, 'Bien démarrer'),
    steps.map(s => h('div', { class: 'todo' + (s.done ? ' ok' : '') },
      h('span', { class: 'c', 'aria-hidden': 'true' }, s.done ? '✓' : ''),
      h('span', {}, s.text),
      s.done ? h('span', { class: 'sub' }, 'Fait') : h('a', { href: s.go || '#/corps', onclick: s.go ? null : ev => { ev.preventDefault(); openEntry(body.some(b => b.poids != null) ? 'mesures' : 'poids'); } }, s.label))));
}
function viewGoals() {
  setTab('obj');
  const list = Object.values(db.body).filter(b => !b.deleted).sort((a, b) => a.date.localeCompare(b.date));
  const pts = key => list.filter(b => b[key] != null).map(b => ({ t: parseYmd(b.date).getTime(), v: b[key] }));
  mount(
    h('div', { class: 'row between' }, h('h1', {}, 'Objectifs'), syncChip()),
    startCard(),
    // Pas et adhérence sur la même ligne ; sans pas, l'adhérence prend toute la largeur.
    (ws => ws ? h('div', { class: 'duo' }, ws, weeklyAdherenceCard()) : weeklyAdherenceCard(true))(weeklyStepsCard()),
    goalCard(['Poids', srcOf('poids') === 'manuel' ? h('span', { class: 'wb man', style: 'margin-left:8px' }, '✎ Manuel') : null], 'kg', pts('poids'), goals?.poids ?? null, null, fmtKg),
    strengthCard(),
    muscleTableCard());
}

function viewSettings() {
  setTab('set');
  syncEditing = false; // une modification de connexion abandonnée n'est pas reprise au retour
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  mount(
    h('div', { class: 'row between' }, h('h1', {}, 'Réglages'), syncChip()),
    h('div', { class: 'navlist' },
      navRow('#/prog', progIcon(), 'prog', 'Programme', progSummary()),
      navRow('#/repos', timerIcon(), '', 'Minuteur de repos', restSummary()),
      navRow('#/sync', syncIcon(), 'gh', 'Synchronisation GitHub', syncSummary(), 'sync-sum'),
      navRow('#/sources', scaleIcon(), 'scale', 'Données suivies', sourcesSummary()),
      navRow('#/rappel', '⌀', 'remind-ic', 'Rappel mensurations', remindSummary()),
      navRow('#/cibles', '◎', 'goal-ic', 'Objectifs', goalsSummary()),
      navRow('#/sauvegarde', saveIcon(), 'data', 'Sauvegarde', 'Exporter, importer')),
    standalone ? null : [h('h2', {}, ANDROID ? 'Installer sur le téléphone' : 'Installer sur l\'iPhone'),
      h('p', { class: 'sub' }, (ANDROID ? 'Dans Chrome : menu ⋮ en haut à droite, puis « Installer l\'application » (ou « Ajouter à l\'écran d\'accueil »).'
        : 'Dans Safari : bouton Partager, puis « Sur l\'écran d\'accueil ».') + ' L\'appli s\'ouvrira ensuite en plein écran et fonctionnera sans réseau.')],
    h('h2', {}, 'À propos'),
    h('p', { class: 'sub' }, `Version ${APP_VERSION}`),
    h('p', { class: 'sub' }, 'Une fois par jour, l\'appli indique à son auteur qu\'elle a été ouverte : ton numéro d\'ami (pas ton nom), la version et le type de téléphone. Rien sur tes séances, ton poids ou tes mesures.'),
    h('p', { class: 'sub' }, (p => `${p.label}${p.from ? ` · depuis le ${fmtDate(p.from)}` : ''}`)(programFor(today()))),
    h('p', { class: 'sub' }, `Double progression : quand toutes les séries atteignent le haut de la fourchette de reps, l'appli propose de monter la charge. ${Object.keys(db.sessions).length} séances et ${Object.keys(db.body).length} mesures enregistrées.`));
}
// Connexion GitHub : champs modifiables au premier réglage ou après « Modifier la connexion », sinon résumé en lecture seule.
let syncEditing = false;
function viewSync() {
  setTab('set');
  const editing = syncEditing || !cfgOk();
  const fieldInputs = {};
  const f = (key, label, type = 'text', ph = '') => {
    // En modification, le jeton n'est pas réaffiché : champ vide = on garde l'actuel.
    const keepToken = key === 'token' && cfgOk();
    const i = h('input', { type, value: keepToken ? '' : cfg[key], placeholder: keepToken ? 'Laisser vide pour garder l\'actuel' : ph, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    fieldInputs[key] = i;
    // Premier réglage : chaque champ est enregistré dès qu'il est rempli, comme avant.
    if (!cfgOk()) i.addEventListener('change', () => { cfg[key] = i.value.trim(); store(SKEY, cfg); sync.state = cfgOk() ? 'idle' : 'off'; });
    return h('label', { class: 'field' }, h('span', {}, label), i);
  };
  const readFields = () => {
    for (const [k, inp] of Object.entries(fieldInputs)) { const v = inp.value.trim(); if (k !== 'token' || v) cfg[k] = v; }
    if (!cfg.path) cfg.path = 'data.json';
    store(SKEY, cfg);
    sync.state = cfgOk() ? 'idle' : 'off';
  };
  const syncBtn = h('button', { class: 'btn', id: 'sync-btn', onclick: (ev) => {
    // Retour immédiat à l'appui : l'animation et la vibration partent avant tout le reste.
    const b = ev.currentTarget;
    b.classList.remove('pressed'); void b.offsetWidth; b.classList.add('pressed');
    try { navigator.vibrate?.(30); } catch { /* iOS ne vibre pas */ }
    try {
      // Premier réglage : on relit les champs, sur iPhone l'événement « change » peut ne pas être parti avant le toucher.
      if (Object.keys(fieldInputs).length) readFields();
      if (!cfgOk()) { slog(`Appui sur « Synchroniser maintenant ». Annulé : il manque ${missingFields().join(', ')}`); sync.flashUntil = Date.now() + 2000; sync.state = 'off'; refreshChips(); return; }
      syncNow(true);
    } catch (e) { sync.state = 'err'; sync.msg = String(e.message || e); sync.flashUntil = Date.now() + 2000; refreshChips(); }
  } }, 'Synchroniser maintenant');
  const fields = [
    f('owner', 'Compte GitHub (à saisir)', 'text', 'Exemple : ton-pseudo'),
    f('repo', 'Dépôt de données (à saisir)', 'text', 'Exemple : muscu-data'),
    f('path', 'Fichier', 'text', 'Exemple : data.json'),
    f('token', 'Jeton d\'accès (à saisir)', 'password', 'Colle le jeton ici')];
  let card;
  if (!cfgOk()) card = h('div', { class: 'card' }, fields, syncBtn);
  else if (editing) card = h('div', { class: 'card' }, fields,
    h('div', { class: 'grid2' },
      h('button', { class: 'btn secondary', onclick: () => { syncEditing = false; viewSync(); } }, 'Annuler'),
      h('button', { class: 'btn', onclick: () => { readFields(); syncEditing = false; viewSync(); syncNow(true); } }, 'Enregistrer')));
  else card = [
    h('div', { class: 'card' },
      h('dl', { class: 'kv' },
        h('dt', {}, 'Compte'), h('dd', {}, cfg.owner), h('dt', {}, 'Dépôt'), h('dd', {}, cfg.repo),
        h('dt', {}, 'Fichier'), h('dd', {}, cfg.path), h('dt', {}, 'Jeton'), h('dd', {}, 'enregistré ✓')),
      h('button', { class: 'btn secondary', onclick: () => { syncEditing = true; viewSync(); } }, 'Modifier la connexion')),
    syncBtn];
  mount(
    h('div', { class: 'row between' }, h('a', { class: 'back', href: '#/reglages' }, '‹ Réglages'), syncChip()),
    h('h1', {}, 'Synchronisation GitHub'),
    h('p', { class: 'sub' }, 'Tes données sont enregistrées sur le téléphone, puis copiées dans un dépôt GitHub privé pour les retrouver sur ton PC.'),
    card,
    editing && cfgOk() ? null : h('div', { class: 'sync-line ' + (sync.state === 'ok' ? 'ok' : sync.state === 'err' ? 'err' : ''), id: 'sync-line', role: 'status' }, syncMessage()),
    h('details', {}, h('summary', { class: 'sub' }, 'Journal de la synchro'),
      h('pre', { id: 'sync-log', class: 'sync-log' }, sync.log.length ? sync.log.join('\n') : 'Aucune tentative pour l\'instant.')));
  refreshChips(); // aligne le bouton sur l'état réel (par exemple une synchro déjà en cours)
}
// Contrôle d'une sauvegarde avant import : un mauvais fichier ne doit rien mélanger aux données (puis à GitHub).
// Renvoie la raison du refus, ou null si le fichier a bien la forme d'un export de l'appli.
function backupProblem(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'ce n\'est pas une sauvegarde Muscu';
  if (!d.sessions && !d.body) return 'ni séances ni mesures dedans (est-ce bien un « Exporter JSON » de l\'appli ?)';
  const isColl = c => c == null || (typeof c === 'object' && !Array.isArray(c));
  if (!isColl(d.sessions) || !isColl(d.body)) return 'format inattendu';
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  for (const [id, r] of Object.entries(d.sessions || {})) {
    if (!r || typeof r !== 'object' || r.id !== id || !DAY.test(r.date || '') || typeof r.name !== 'string' || (r.entries != null && typeof r.entries !== 'object'))
      return `séance « ${String(id).slice(0, 40)} » illisible`;
    for (const e of Object.values(r.entries || {})) if (!e || !Array.isArray(e.sets)) return `séance du ${fmtDate(r.date)} : exercice illisible`;
  }
  for (const [id, b] of Object.entries(d.body || {})) {
    if (!b || typeof b !== 'object' || !DAY.test(b.date || '') || b.id !== id) return `mesure « ${String(id).slice(0, 40)} » illisible`;
    for (const k of ['poids', 'mg', ...MEASURES.map(m => m.key)]) if (b[k] != null && typeof b[k] !== 'number') return `mesure du ${fmtDate(b.date)} : valeur non numérique`;
  }
  return null;
}
function viewBackup() {
  setTab('set');
  const fileIn = h('input', { type: 'file', accept: 'application/json', hidden: true });
  fileIn.addEventListener('change', async () => {
    let data;
    try { data = JSON.parse(await fileIn.files[0].text()); } catch { alert('Fichier invalide : ce n\'est pas un fichier JSON.'); return; }
    const err = backupProblem(data);
    if (err) { alert(`Fichier refusé : ${err}. Rien n'a été importé.`); return; }
    const nS = Object.keys(data.sessions || {}).length, nB = Object.keys(data.body || {}).length;
    db = merge(db, data); save(); alert(`Import terminé : ${plural(nS, 'séance')} et ${plural(nB, 'mesure')} fusionnées.`); viewBackup();
  });
  mount(
    h('a', { class: 'back', href: '#/reglages' }, '‹ Réglages'),
    h('h1', {}, 'Sauvegarde'),
    h('p', { class: 'sub' }, 'Copie de toutes tes séances et mesures dans un fichier, indépendamment de GitHub. Le CSV s\'ouvre dans Excel.'),
    h('div', { class: 'grid2' },
      h('button', { class: 'btn secondary', onclick: () => download(`muscu-${today()}.json`, JSON.stringify(db, null, 1), 'application/json') }, 'Exporter JSON'),
      h('button', { class: 'btn secondary', onclick: () => download(`muscu-${today()}.csv`, toCsv(), 'text/csv') }, 'Exporter CSV')),
    h('div', { style: 'height:10px' }),
    h('button', { class: 'btn secondary', onclick: () => fileIn.click() }, 'Importer un JSON'), fileIn,
    h('p', { class: 'sub', style: 'margin-top:8px' }, 'L\'import fusionne le fichier avec tes données : rien n\'est effacé, la version la plus récente de chaque séance l\'emporte.'));
}

// ---------- Réglages du minuteur de repos (page dédiée et volet ouvert depuis le minuteur) ----------
const timerIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('circle', { cx: 12, cy: 13, r: 8 }), s('path', { d: 'M12 9v4l2.5 2M9 2h6' }));
// Icône « curseurs de réglage » (trois glissières)
const gearIcon = () => s('svg', { viewBox: '0 0 24 24' }, s('path', { d: 'M3 6h11M18 6h3M3 12h4M11 12h10M3 18h13M20 18h1' }),
  s('circle', { cx: 16, cy: 6, r: 2 }), s('circle', { cx: 9, cy: 12, r: 2 }), s('circle', { cx: 18, cy: 18, r: 2 }));
function restSummary() {
  return cfg.sound === 'off' ? 'Désactivé' : `${SOUND_PROFILES[cfg.sound]} · ${timbre().label} · ${Math.round(cfg.volume * 100)} %`;
}
// compact = volet du minuteur : pas de textes d'aide ni de test, pour tenir sur un écran.
function restControls(compact = false) {
  const radios = (entries, isOn, pick, cls) => {
    const btns = entries.map(([k, label]) => h('button', { type: 'button', role: 'radio', 'data-k': k, onclick: () => { pick(k); paint(); } }, label));
    const paint = () => { for (const b of btns) { const on = isOn(b.dataset.k); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); } help(); };
    return { el: h('div', { class: cls, role: 'radiogroup' }, btns), paint };
  };
  const soundHelp = h('p', { class: 'sub' }), timbreHelp = h('p', { class: 'sub' });
  const help = () => { soundHelp.textContent = SOUND_HELP[cfg.sound]; timbreHelp.textContent = timbre().help; };
  const profiles = radios(Object.entries(SOUND_PROFILES), k => k === cfg.sound, k => {
    cfg.sound = k; store(SKEY, cfg);
    // Aperçu : on fait entendre le signal de fin, sauf si le son est désactivé.
    unlockAudio(); if (k !== 'off') SOUNDS.end();
  }, 'seg');
  const timbres = radios(Object.entries(TIMBRES).map(([k, t]) => [k, t.label]), k => TIMBRES[k] === timbre(), k => {
    cfg.timbre = k; store(SKEY, cfg); previewSound();
  }, 'seg seg3');
  // Pas des boutons −X / +X du bandeau ; le bandeau se redessine tout de suite s'il est affiché.
  const stepGroup = key => radios(REST_STEPS.map(v => [String(v), `${v} s`]), k => Number(k) === restStep(key), k => {
    cfg[key] = Number(k); store(SKEY, cfg); renderTimer();
  }, 'seg seg5');
  const minusSteps = stepGroup('restMinus'), plusSteps = stepGroup('restPlus');
  profiles.paint(); timbres.paint(); minusSteps.paint(); plusSteps.paint();
  const volLabel = h('span', {}, `Volume : ${Math.round(cfg.volume * 100)} %`);
  const volIn = h('input', { type: 'range', min: '10', max: '100', step: '5', value: String(Math.round(cfg.volume * 100)) });
  volIn.addEventListener('input', () => { cfg.volume = volIn.value / 100; volLabel.textContent = `Volume : ${volIn.value} %`; });
  // Au relâchement du curseur : on enregistre et on fait entendre le signal de fin au nouveau volume.
  volIn.addEventListener('change', () => { store(SKEY, cfg); unlockAudio(); SOUNDS.end(); });
  const audioLine = h('p', { class: 'sub', role: 'status' }, audioState());
  return [
    h('h3', { class: 'sub3' }, 'Signaux'), compact ? null : soundHelp, profiles.el,
    h('h3', { class: 'sub3' }, 'Son'), compact ? null : timbreHelp, timbres.el,
    h('label', { class: 'vol' }, volLabel, volIn),
    h('h3', { class: 'sub3' }, 'Boutons du bandeau'),
    compact ? null : h('p', { class: 'sub' }, 'Ce qu\'enlève ou ajoute un toucher pendant un repos. Réduire plus que le temps restant termine le repos.'),
    h('div', { class: 'sub' }, 'Réduire le repos'), minusSteps.el,
    h('div', { class: 'sub' }, 'Allonger le repos'), plusSteps.el,
    compact ? null : [
      h('button', { class: 'btn secondary', onclick: () => {
        previewSound();
        // L'état se lit après un court délai, le temps que le contexte audio démarre.
        setTimeout(() => { audioLine.textContent = audioState(); }, 400);
      } }, 'Tester le son'),
      audioLine],
  ];
}
function viewRest() {
  setTab('set');
  mount(
    h('a', { class: 'back', href: '#/reglages' }, '‹ Réglages'),
    h('h1', {}, 'Minuteur de repos'),
    h('p', { class: 'sub' }, 'Ces réglages s\'ouvrent aussi pendant un repos, avec le bouton de réglage de la barre du minuteur.'),
    restControls());
}
function openRestSheet() {
  if (document.querySelector('.sheet-wrap')) return;
  const close = () => wrap.remove();
  const wrap = h('div', { class: 'sheet-wrap' },
    h('div', { class: 'dim', onclick: close }),
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': 'Minuteur de repos' },
      h('span', { class: 'grab', 'aria-hidden': 'true' }),
      h('h2', { style: 'margin:0' }, 'Minuteur de repos'),
      restControls(true),
      h('button', { class: 'btn', onclick: close }, 'OK')));
  document.body.append(wrap);
}

// ---------- Routage ----------
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
// Page d'où l'on a ouvert le détail d'un exercice (pour son lien de retour).
// ---------- Accès réservé (access.js) ----------
// L'appli ne s'ouvre qu'une fois le compte GitHub du jeton reconnu dans la liste. Le résultat est gardé sur le
// téléphone (muscu.access) : l'appli marche ensuite hors ligne, la vérification est refaite à chaque synchro.
// Un appareil déjà réglé avant ce contrôle reste ouvert jusqu'à sa première synchro, qui le vérifie.
const ACKEY = 'muscu.access';
let access = load(ACKEY, null);
function accessState() {
  if (access?.hash && !hashAllowed(access.hash)) return 'refused';
  return cfgOk() ? 'ok' : 'setup';
}
// Vérifie le compte pendant une synchro. Faux seulement si GitHub répond et que le compte n'est pas sur la liste ;
// réseau ou jeton en erreur : on laisse la synchro faire son travail (et afficher son erreur).
async function verifyAccess() {
  try {
    const a = await checkAccess(cfg.token);
    access = { login: a.login, hash: a.hash, at: Date.now() }; store(ACKEY, access);
    if (!a.ok) slog(`Compte ${a.login} non autorisé`);
    pingUsage(a.ok ? `ouverture/${usageLabel(a.hash)}` : 'refus', a.ok ? `v${APP_VERSION.split(' ')[0]} · ${deviceKind()}` : `Appli · ${deviceKind()}`);
    return a.ok;
  } catch (e) { slog(`Accès non vérifié : ${e.message}`); return true; }
}
function viewGate(state) {
  document.body.classList.add('gate');
  if (state === 'refused') {
    return mount(h('div', { class: 'gate-box' },
      h('div', { class: 'gate-ic', 'aria-hidden': 'true' }, '🔒'),
      h('h1', {}, 'Appli réservée'),
      h('p', { class: 'sub' }, 'Le compte GitHub ', h('b', {}, access.login || '?'), ' n\'est pas sur la liste des personnes autorisées.'),
      h('p', { class: 'sub' }, 'Si quelqu\'un t\'a donné cette appli, demande-lui de t\'ajouter, en lui donnant ton nom GitHub.'),
      h('button', { class: 'btn secondary', onclick: () => {
        access = null; store(ACKEY, null); cfg.token = ''; store(SKEY, cfg); sync.state = 'off'; render();
      } }, 'Changer de compte')));
  }
  const inputs = {};
  const f = (key, label, type, ph) => {
    inputs[key] = h('input', { type, value: key === 'token' ? '' : cfg[key] || ({ path: 'data.json', repo: 'muscu-data' }[key] || ''), placeholder: ph, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
    return h('label', { class: 'field' }, h('span', {}, label), inputs[key]);
  };
  const msg = h('p', { class: 'form-msg', role: 'alert', hidden: true });
  const say = t => { msg.textContent = t; msg.hidden = false; };
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Vérifier et commencer');
  const form = h('form', { class: 'card', onsubmit: async ev => {
    ev.preventDefault();
    const c = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()]));
    if (!c.path) c.path = 'data.json';
    if (!c.owner || !c.repo || !c.token) return say('Renseigne le compte, le dépôt et le jeton.');
    btn.disabled = true; btn.textContent = 'Vérification…'; msg.hidden = true;
    try {
      const a = await checkAccess(c.token);
      access = { login: a.login, hash: a.hash, at: Date.now() }; store(ACKEY, access);
      if (!a.ok) { pingUsage('refus', `Appli · ${deviceKind()}`); return render(); } // écran « Appli réservée », rien n'est enregistré
      const r = await ghFetch(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`, { headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (r.status === 404) throw new Error('Dépôt introuvable : vérifie le compte et le nom du dépôt, et que le jeton y a accès.');
      if (!r.ok) throw new Error(`GitHub ${r.status}`);
      Object.assign(cfg, c); store(SKEY, cfg); sync.state = 'idle';
      document.body.classList.remove('gate');
      go('#/objectifs'); syncNow();
    } catch (e) {
      const m = String(e.message || e);
      say(/GitHub 401/.test(m) ? 'Jeton refusé par GitHub : vérifie-le ou crée-en un nouveau.' : /^Dépôt/.test(m) ? m : `Vérification impossible, réessaie (${m}).`);
      btn.disabled = false; btn.textContent = 'Vérifier et commencer';
    }
  } },
    f('owner', 'Compte GitHub', 'text', 'ton nom d\'utilisateur'),
    f('repo', 'Dépôt de données', 'text', 'muscu-data'),
    f('path', 'Fichier', 'text', 'data.json'),
    f('token', 'Jeton d\'accès', 'password', 'github_pat_…'),
    msg, btn);
  mount(
    h('h1', {}, 'Bienvenue'),
    h('p', { class: 'sub' }, 'Cette appli est réservée à un cercle privé. Connecte ton dépôt GitHub pour commencer : l\'appli vérifie que ton compte est autorisé.'),
    form,
    h('p', { class: 'sub' }, 'Pas encore de dépôt ? Le mode d\'emploi est sur ', h('a', { href: 'https://github.com/slt-debug/muscu-data-template', target: '_blank', rel: 'noopener' }, 'github.com/slt-debug/muscu-data-template'), '.'),
    h('p', { class: 'sub small' }, 'L\'appli signale à son auteur, une fois par jour, qu\'elle est utilisée (sans aucune donnée personnelle). Détails dans Réglages › À propos.'));
}
let lastHash = '', exFrom = '';
function render() {
  const st = accessState();
  if (st !== 'ok') return viewGate(st);
  document.body.classList.remove('gate');
  document.body.classList.toggle('salle', salleOn && location.hash.startsWith('#/seance/')); // mode salle : seulement sur la séance
  if (location.hash.startsWith('#/ex/') && !lastHash.startsWith('#/ex/')) exFrom = lastHash;
  lastHash = location.hash;
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  window.scrollTo(0, 0);
  switch (parts[0]) {
    case 'seance': return viewSession(parts[1], parts[2] || today());
    case 'historique': return viewHistory(parts[1]);
    case 'ex': return viewExercise(parts[1]);
    case 'corps': return parts[1] === 'nutrition' ? (parts[2] ? viewSuppEdit(parts[2]) : viewNutrition()) : parts[1] === 'sommeil' && sleepShown() ? viewSleep() : viewBody();
    case 'reglages': return viewSettings();
    case 'repos': return viewRest();
    case 'sync': return viewSync();
    case 'sauvegarde': return viewBackup();
    case 'sources': return parts[1] === 'raccourci' ? viewShortcutGuide(parts[2]) : viewSources();
    case 'withings': return viewWithings();
    case 'rappel': return viewReminder();
    case 'objectifs': return viewGoals();
    case 'cibles': return viewGoalSettings();
    case 'programme': return viewProgramChoice();
    case 'prog': return viewProg(parts);
    default: return viewHome();
  }
}
let slideFrom = 0; // sens du glissement de la page qui arrive après un balayage (1 = depuis la droite, -1 = depuis la gauche)
window.addEventListener('hashchange', () => {
  ui.active = undefined;
  if (location.hash !== '#/corps') ui.bodyEntry = null; // la saisie dépliée se referme en quittant Corps
  render();
  if (slideFrom) { app.animate?.([{ transform: `translateX(${slideFrom * 28}%)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: 200, easing: 'ease-out' }); slideFrom = 0; }
});

// ---------- Balayage entre les pages ----------
// Sur les 4 pages principales : gauche = page suivante de la barre du bas, droite = précédente.
// Sur une sous-page : droite = retour à la page parente. Rien pendant une séance, sur un champ, un curseur,
// un élément qui défile de côté, ni avec un volet ouvert.
const MAIN_PAGES = ['#/objectifs', '#/', '#/historique', '#/corps', '#/reglages'];
function parentPage(hash) {
  if (hash.startsWith('#/historique/')) return '#/historique';
  if (hash.startsWith('#/corps/nutrition/')) return '#/corps/nutrition';
  if (hash.startsWith('#/ex/')) return exFrom.startsWith('#/seance/') ? exFrom : '#/historique/exercices';
  if (hash === '#/withings' || hash.startsWith('#/sources/')) return '#/sources';
  if (hash === '#/programme') return '#/objectifs';
  if (hash === '#/prog') return '#/reglages';
  if (hash.startsWith('#/prog/')) { const p = hash.split('/'); return p[2] === 's' && p.length > 4 ? p.slice(0, 4).join('/') : '#/prog'; }
  if (['#/repos', '#/sync', '#/sauvegarde', '#/sources', '#/rappel', '#/cibles'].includes(hash)) return '#/reglages';
  return null;
}
function swipeTarget(dir) { // dir = 1 : balayage vers la gauche (suivante), -1 : vers la droite
  const hash = location.hash === '' ? '#/' : location.hash;
  if (hash.startsWith('#/seance/')) return null;
  const i = MAIN_PAGES.indexOf(hash === '#/corps/nutrition' || hash === '#/corps/sommeil' ? '#/corps' : hash);
  if (i >= 0) { const to = MAIN_PAGES[i + dir] || null; return to === '#/corps' ? corpsHref() : to; }
  return dir < 0 ? parentPage(hash) : null;
}
const scrollsSideways = el => { for (; el && el.nodeType === 1; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true; return false; };
let swipe = null;
document.addEventListener('touchstart', e => {
  const t = e.touches[0];
  swipe = e.touches.length !== 1 || document.querySelector('.sheet-wrap') || e.target.closest('input, textarea, select, #tabs, #timer') || scrollsSideways(e.target)
    ? null : { x: t.clientX, y: t.clientY, at: Date.now() };
}, { passive: true });
document.addEventListener('touchend', e => {
  if (!swipe) return;
  const t = e.changedTouches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
  const quick = Date.now() - swipe.at < 800;
  swipe = null;
  if (!quick || Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
  const dir = dx < 0 ? 1 : -1, to = swipeTarget(dir);
  if (!to) return;
  slideFrom = dir;
  go(to);
}, { passive: true });
window.addEventListener('online', () => syncNow());
db.sessions = migrateSessions(db.sessions); store(KEY, db); // renomme les anciennes fiches (Haut/Bas => Upper/Lower)
// Retour de la connexion Withings (page relais) : ?code=…&state=… On nettoie l'adresse avant d'afficher.
const wReturn = new URLSearchParams(location.search);
const isWReturn = wReturn.has('code') || wReturn.has('error');
if (isWReturn) history.replaceState(null, '', location.pathname + '#/withings');
else if (!location.hash) history.replaceState(null, '', location.pathname + '#/objectifs'); // page d'ouverture de l'appli
render();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
if (isWReturn) finishWithingsAuth(wReturn); // lance lui-même la synchro avec le premier import
else syncNow();
