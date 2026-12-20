'use strict';
// Programme de musculation (split upper/lower). kg = charge de départ conseillée (null = à saisir la première fois, aucune charge personnelle dans le code).
// step = incrément de charge quand la fourchette de reps est atteinte. rest = repos en secondes.
const PROGRAM = {
  days: { 2: 'Upper A', 4: 'Lower A', 6: 'Upper B', 0: 'Lower B' }, // getDay() : 0 = dimanche
  sessions: {
    'Upper A': [
      { id: 'dc', name: 'Développé couché barre', sets: 4, lo: 5, hi: 6, kg: null, step: 2.5, rest: 180 },
      { id: 'row', name: 'Rowing barre penchée', sets: 3, lo: 6, hi: 8, kg: null, step: 2.5, rest: 150 },
      { id: 'inc', name: 'Développé incliné haltères', sets: 3, lo: 8, hi: 10, kg: null, step: 2, rest: 120, note: 'Charge par main' },
      { id: 'ohp', name: 'Développé épaules haltères', sets: 3, lo: 6, hi: 8, kg: null, step: 2, rest: 120, note: 'Charge par main' },
      { id: 'curl', name: 'Curl haltères', sets: 3, lo: 8, hi: 10, kg: null, step: 2, rest: 90, note: 'Charge par main' },
      { id: 'tri', name: 'Extension triceps poulie', sets: 3, lo: 10, hi: 12, kg: null, step: 2.5, rest: 90 },
    ],
    'Lower A': [
      { id: 'sdt', name: 'Soulevé de terre', sets: 3, lo: 3, hi: 5, kg: null, step: 2.5, rest: 180, note: 'Seul jour de soulevé lourd' },
      { id: 'presse', name: 'Presse à cuisses', sets: 4, lo: 8, hi: 10, kg: null, step: 5, rest: 150 },
      { id: 'fentes', name: 'Fentes marchées haltères', sets: 3, lo: 10, hi: 10, kg: null, step: 2, rest: 120, note: '10 par jambe, charge par main' },
      { id: 'lcurl', name: 'Leg curl', sets: 3, lo: 10, hi: 12, kg: null, step: 2.5, rest: 90 },
      { id: 'lext', name: 'Leg extension', sets: 3, lo: 12, hi: 15, kg: null, step: 2.5, rest: 90 },
      { id: 'calf', name: 'Mollets debout', sets: 4, lo: 12, hi: 15, kg: null, step: 5, rest: 60 },
      { id: 'abs', name: 'Crunch banc décliné', sets: 3, lo: 12, hi: 15, kg: 0, step: 2.5, rest: 60, note: 'Poids du corps, fin de séance' },
    ],
    'Upper B': [
      { id: 'incb', name: 'Développé incliné barre ou machine', sets: 4, lo: 8, hi: 10, kg: null, step: 2.5, rest: 150 },
      { id: 'tv', name: 'Tirage vertical', sets: 3, lo: 8, hi: 10, kg: null, step: 2.5, rest: 120, note: 'Ou tractions' },
      { id: 'fly', name: 'Butterfly ou écartés poulie', sets: 3, lo: 12, hi: 15, kg: null, step: 2.5, rest: 90, note: 'Alterner butterfly et poulie' },
      { id: 'lat', name: 'Élévations latérales', sets: 3, lo: 12, hi: 15, kg: null, step: 1, rest: 60, note: 'Charge par main' },
      { id: 'rear', name: 'Oiseau ou face pull', sets: 2, lo: 15, hi: 15, kg: null, step: 2.5, rest: 60 },
      { id: 'curlinc', name: 'Curl incliné haltères', sets: 3, lo: 10, hi: 12, kg: null, step: 2, rest: 90, note: 'Charge par main' },
      { id: 'tri2', name: 'Extension triceps au-dessus de la tête (poulie)', sets: 3, lo: 10, hi: 12, kg: null, step: 2.5, rest: 90 },
      { id: 'dips', name: 'Dips assis machine (triceps)', sets: 2, lo: 10, hi: 12, kg: null, step: 2.5, rest: 90, note: 'Superset avec le curl' },
    ],
    'Lower B': [
      { id: 'squat', name: 'Squat barre (rack)', sets: 4, lo: 6, hi: 8, kg: null, step: 2.5, rest: 180, note: 'Smith machine en alternative' },
      { id: 'rdl', name: 'Soulevé de terre roumain', sets: 3, lo: 8, hi: 10, kg: null, step: 2.5, rest: 150 },
      { id: 'presse2', name: 'Presse à cuisses (pieds hauts)', sets: 3, lo: 10, hi: 12, kg: null, step: 5, rest: 120 },
      { id: 'hip', name: 'Hip thrust machine', sets: 3, lo: 10, hi: 10, kg: null, step: 5, rest: 120 },
      { id: 'lcurl', name: 'Leg curl', sets: 3, lo: 12, hi: 12, kg: null, step: 2.5, rest: 90 },
      { id: 'calf', name: 'Mollets debout', sets: 4, lo: 12, hi: 15, kg: null, step: 5, rest: 60 },
      { id: 'abs', name: 'Crunch banc décliné', sets: 3, lo: 12, hi: 15, kg: 0, step: 2.5, rest: 60, note: 'Poids du corps, fin de séance' },
      { id: 'abd', name: 'Abduction machine (optionnel)', sets: 2, lo: 15, hi: 15, kg: null, step: 2.5, rest: 60, note: 'Si le temps le permet' },
    ],
  },
};

// ---------- Fourchettes par série (partagé par l'appli et le dashboard) ----------
// mode 'top' : top set puis −10 % à chaque série (seule la 1re série fait monter la charge).
// mode 'pyr' : pyramide, chaque série a sa charge et progresse seule.
// mode 'perso' : une charge par répétition, loads = [[kg rep 1, kg rep 2, …], …] une liste par série (null = à saisir).
//   Le nombre de charges donne le nombre de reps : ranges = [[n, n], …] suit loads (même contrôle d'écart que les autres).
//   Pas de progression automatique : la séance reprend toujours les charges du programme.
// ranges = [[lo, hi], …], une par série ; lo/hi restent la fourchette globale (anciennes versions, statistiques).
const SET_MODES = { top: 'Top set', pyr: 'Pyramide', perso: 'Perso' };
const perSet = ex => !!SET_MODES[ex.mode] && Array.isArray(ex.ranges) && ex.ranges.length > 0;
const isPerso = ex => !!ex && ex.mode === 'perso' && Array.isArray(ex.loads) && ex.loads.length > 0;
const loadsAt = (ex, i) => ex.loads[Math.min(i, ex.loads.length - 1)];
function rangeAt(ex, i) {
  if (!perSet(ex)) return [ex.lo, ex.hi];
  return ex.ranges[Math.min(i, ex.ranges.length - 1)];
}
const rangeTxt = ([lo, hi]) => lo === hi ? String(lo) : `${lo}-${hi}`;
// Charges d'un exercice Perso : « 85 à 100 kg » (vide si aucune charge saisie).
function persoKgTxt(ex) {
  const all = ex.loads.flat().filter(v => typeof v === 'number');
  if (!all.length) return '';
  const lo = Math.min(...all), hi = Math.max(...all), f = n => String(n).replace('.', ',');
  return lo === hi ? `${f(lo)} kg` : `${f(lo)} à ${f(hi)} kg`;
}
// « 3 × 6 reps », ou « 6 / 6 / 5 reps » si les séries n'ont pas le même nombre de reps.
function persoRepsTxt(ex) {
  const n = Array.from({ length: ex.sets }, (_, i) => loadsAt(ex, i).length);
  return n.every(x => x === n[0]) ? `${ex.sets} × ${n[0]} reps` : `${n.join(' / ')} reps`;
}
function repsLabel(ex) {
  if (isPerso(ex)) { const kg = persoKgTxt(ex); return persoRepsTxt(ex) + (kg ? `, ${kg}` : ''); }
  return perSet(ex)
    ? Array.from({ length: ex.sets }, (_, i) => rangeTxt(rangeAt(ex, i))).join(' / ')
    : `${ex.sets} × ${rangeTxt([ex.lo, ex.hi])}`;
}
// Série saisie en mode Perso : st.loads (charge de chaque rep prévue) et st.reps (reps faites).
// st.kg = la charge la plus lourde des reps faites (records, courbes) ; le volume additionne chaque rep.
const _nums = a => a.filter(v => typeof v === 'number');
function persoSync(st) {
  if (!Array.isArray(st.loads)) return st;
  const w = _nums(st.loads.slice(0, st.reps > 0 ? st.reps : st.loads.length));
  st.kg = w.length ? Math.max(...w) : null;
  return st;
}
function setVolume(x) {
  if (Array.isArray(x.loads)) return _nums(x.loads.slice(0, x.reps)).reduce((a, b) => a + b, 0);
  return x.kg * x.reps;
}
// Pour le 1RM estimé : en Perso, la charge la plus lourde et le nombre de reps faites à cette charge.
function setBest(x) {
  if (!Array.isArray(x.loads)) return { kg: x.kg, reps: x.reps };
  const w = _nums(x.loads.slice(0, x.reps));
  if (!w.length) return { kg: x.kg, reps: x.reps };
  const kg = Math.max(...w);
  return { kg, reps: w.filter(v => v === kg).length };
}
// Texte court d'une série : « 100×6 », ou en Perso « 90-100×6 ».
function setTxt(x, fmt) {
  if (Array.isArray(x.loads)) {
    const w = _nums(x.loads.slice(0, x.reps));
    if (w.length) { const lo = Math.min(...w), hi = Math.max(...w); return `${lo === hi ? fmt(hi) : `${fmt(lo)}-${fmt(hi)}`}×${x.reps}`; }
  }
  return `${fmt(x.kg)}×${x.reps}`;
}
const roundStep = (kg, step) => step > 0 ? Math.round(kg / step) * step : Math.round(kg * 10) / 10;
// Charge pour revenir en bas de fourchette après des reps en dessous : 1RM d'Epley (kg × (1 + reps / 30)) ramené
// à « target » reps, arrondi au cran inférieur et au moins un cran sous la charge faite, jamais sous 0.
function kgForReps(kg, reps, target, step) {
  const s = step > 0 ? step : 0.5, k = kg * (1 + reps / 30) / (1 + target / 30);
  return Math.max(0, Math.min(Math.floor(k / s + 1e-9) * s, kg - s));
}
// Charges et reps visées série par série, d'après les séries validées de la dernière séance (dans l'ordre).
// up[i] : la série i a atteint le haut de sa fourchette la dernière fois.
function perSetPlan(ex, lastSets) {
  const sets = [], up = [];
  if (isPerso(ex)) { // charges du programme, sans progression
    for (let i = 0; i < ex.sets; i++) { const l = [...loadsAt(ex, i)]; sets.push(persoSync({ loads: l, reps: l.length })); up.push(false); }
    return { sets, up };
  }
  for (let i = 0; i < ex.sets; i++) {
    const [lo, hi] = rangeAt(ex, i), prev = lastSets?.[i];
    up.push(!!prev && prev.reps >= hi);
    if (ex.mode === 'top' && i > 0) {
      // −10 % arrondi au cran, et au moins un cran de moins (petites charges, lest), jamais sous 0.
      const base = sets[i - 1].kg, kg = base == null ? null : Math.max(0, Math.min(roundStep(base * 0.9, ex.step), base - ex.step));
      sets.push({ kg, reps: prev && kg != null && prev.kg === kg ? Math.min(hi, prev.reps + 1) : lo });
    } else if (!prev) sets.push({ kg: i === 0 ? ex.kg ?? null : sets[i - 1].kg, reps: lo });
    else if (prev.reps >= hi) sets.push({ kg: prev.kg + ex.step, reps: lo });
    else if (prev.reps < lo && prev.kg > 0) sets.push({ kg: kgForReps(prev.kg, prev.reps, lo, ex.step), reps: lo }); // sous la fourchette : on allège
    else sets.push({ kg: prev.kg, reps: Math.min(hi, prev.reps + 1) });
  }
  return { sets, up };
}

// ---------- Adhérence au programme (partagé par l'appli et le dashboard) ----------
// Score d'une semaine (lundi ws) jusqu'au jour upTo inclus = moyenne des critères disponibles :
// séries validées ÷ prévues à date (plafonné à 100 %), séances faites le jour prévu (± 1 jour),
// séries qui ne sont pas sous leur fourchette. Une série au-dessus est signalée mais ne baisse pas le score
// (règle du 07/11/2026 : c'est la charge qui est trop légère, l'appli propose déjà de la monter).
// Le cardio (minutes) n'entre pas dans le critère des reps. La séance du jour n'est due que si elle est commencée.
// gaps : la liste des écarts, pour les afficher (type seance | series | jour | reps).
const _pd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const _fd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const _ad = (s, n) => { const d = _pd(s); d.setDate(d.getDate() + n); return _fd(d); };
const _done = e => (e?.sets || []).filter(x => x.done && x.reps > 0 && x.kg != null && x.kg >= 0);
const isCardioEx = ex => (ex.group || (typeof CATALOG !== 'undefined' && CATALOG.find(c => c.id === ex.id)?.group)) === 'Cardio';
// Écart d'une série validée : -1 sous sa fourchette, 1 au-dessus, 0 dedans (cardio ou sans fourchette : 0).
function setDev(ex, i, reps) {
  if (!ex || !(ex.hi > 0) || isCardioEx(ex) || !(reps > 0)) return 0;
  const [lo, hi] = rangeAt(ex, i);
  return reps < lo ? -1 : reps > hi ? 1 : 0;
}
// Exercice d'une entrée de séance, avec la fourchette affichée en séance : celle du programme, ou pour un
// remplaçant (r.swaps) sa propre fourchette, donnée par defs(id) (EXERCISES), à défaut celle de l'exercice prévu.
function planEx(list, r, exId, defs) {
  const p = list.find(x => x.id === exId);
  if (p) return p;
  const orig = list.find(x => r.swaps?.[x.id] === exId);
  return orig ? (defs && defs(exId)) || orig : null;
}
// Place d'un exercice dans une séance faite (v101, iPhone et dashboard) : 'prog' prévu au programme, 'extra' ajouté
// en complément (entry.extra, ou absent du programme de ce jour-là pour les anciennes séances), 'swap' remplaçant
// (valeur de r.swaps). list : exercices prévus pour cette séance à sa date (programFor), null si inconnu.
// Seules les occurrences 'prog' font progresser la charge proposée de l'exercice du programme.
function exOrigin(r, exId, list) {
  if (r?.entries?.[exId]?.extra) return 'extra';
  if (Object.values(r?.swaps || {}).includes(exId)) return 'swap';
  if (list && !list.some(x => x.id === exId)) return 'extra';
  return 'prog';
}
const EX_ORIGIN_TAG = { extra: 'Complément', swap: 'Remplaçant' };
function adherenceWeek(sessions, programFor, ws, upTo, todayStr, defs) {
  const end = _ad(ws, 6), days = Array.from({ length: 7 }, (_, i) => _ad(ws, i)).filter(d => d <= upTo);
  const nDone = r => Object.values(r.entries || {}).reduce((n, e) => n + _done(e).length, 0);
  const recs = Object.values(sessions).filter(r => !r.deleted && nDone(r) > 0 && r.date >= ws && r.date <= end);
  const near = (a, b) => Math.abs(_pd(a) - _pd(b)) <= 864e5 * 1.5;
  const gaps = [], plannedDays = [];
  let planned = 0;
  for (const d of days) {
    const p = programFor(d), name = p.days[_pd(d).getDay()];
    if (!name) continue;
    plannedDays.push({ d, name });
    if (d === todayStr && d === upTo && !sessions[`${d}_${name}`]?.entries) continue; // pas encore commencée
    const list = p.sessions[name] || [];
    planned += list.reduce((n, e) => n + e.sets, 0);
    // Séries non faites : séance absente de la semaine (faite un autre jour : écart « jour » seulement),
    // ou exercice avec moins de séries que prévu.
    const r = recs.find(x => x.name === name && near(x.date, d)) || recs.find(x => x.name === name);
    if (!r) { gaps.push({ type: 'seance', date: d, name }); continue; }
    for (const ex of list) {
      const id = r.swaps?.[ex.id] || ex.id, n = _done(r.entries?.[id]).length;
      if (n < ex.sets) gaps.push({ type: 'series', date: r.date, name, exId: id, exName: ex.name, done: n, of: ex.sets });
    }
  }
  const onDay = recs.filter(r => plannedDays.some(p => p.name === r.name && near(p.d, r.date)));
  for (const r of recs) if (!onDay.includes(r)) {
    const p = Array.from({ length: 7 }, (_, i) => _ad(ws, i)).find(d => programFor(d).days[_pd(d).getDay()] === r.name);
    gaps.push({ type: 'jour', date: r.date, name: r.name, plannedDate: p || null });
  }
  let inRange = 0, ranged = 0;
  for (const r of recs) {
    const list = programFor(r.date).sessions[r.name] || [];
    for (const [exId, e] of Object.entries(r.entries || {})) {
      if (e.extra) continue; // complément ajouté pendant la séance : hors score d'adhérence
      const ex = planEx(list, r, exId, defs);
      if (!ex || !(ex.hi > 0) || isCardioEx(ex)) continue;
      const out = { '-1': [], 1: [] };
      e.sets.forEach((x, i) => {
        if (!_done({ sets: [x] }).length) return;
        const dev = setDev(ex, i, x.reps);
        ranged++; if (dev >= 0) inRange++;
        if (dev) out[dev].push({ kg: x.kg, reps: x.reps, range: rangeAt(ex, i) });
      });
      for (const dir of [-1, 1]) if (out[dir].length) gaps.push({ type: 'reps', dir, date: r.date, name: r.name, exId, exName: ex.name, sets: out[dir] });
    }
  }
  const done = recs.reduce((n, r) => n + nDone(r), 0);
  const pct = (a, b) => b ? Math.min(100, Math.round(a / b * 100)) : null;
  const c = { series: pct(done, planned), jours: pct(onDay.length, recs.length), reps: pct(inRange, ranged) };
  const vals = Object.values(c).filter(v => v != null);
  gaps.sort((a, b) => b.date.localeCompare(a.date));
  return { ...c, score: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
    done, planned, onDay: onDay.length, nRecs: recs.length, inRange, ranged, gaps };
}
