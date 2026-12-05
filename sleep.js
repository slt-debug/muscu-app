'use strict';
// Nuits venues d'Apple Santé par le raccourci iOS « Nuits Muscu » (v88, plan B : Withings ne transmet pas les nuits de l'Apple Watch).
// Le raccourci dépose dans muscu-data un fichier sleep/inbox/<jour>.csv (ou <jour>-<HHmm>.csv si la nuit du jour manque encore),
// une ligne par échantillon d'« Analyse du sommeil » des 8 derniers jours : début;fin;valeur;source.
// Ces fonctions en tirent des nuits au même format que l'import Withings (sleep.json, nights[date du réveil]).

// Valeur Santé → phase. 0 éveillé, 1 léger (« Essentiel » chez Apple), 2 profond, 3 paradoxal ; 'asleep' = endormi sans phase ;
// 'inbed' = au lit. Reconnaît les libellés français et anglais, avec ou sans accents.
function sleepPhase(v) {
  const t = String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (!t) return null;
  if (/profond|deep/.test(t)) return 2;
  if (/paradox|\brem\b/.test(t)) return 3;
  if (/essentiel|core|leger|light/.test(t)) return 1;
  if (/eveill|awake/.test(t)) return 0;
  if (/\blit\b|\bbed\b|inbed/.test(t)) return 'inbed';
  if (/endormi|asleep|sommeil|unspecified|non specifie/.test(t)) return 'asleep';
  return null;
}
// Date du raccourci : ISO 8601 (2026-11-27T07:12:03+01:00), « 2026-11-27 07:12 » ou « 27/11/2026 07:12 » (heure locale).
function sleepWhen(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(.*)$/);
  if (m) {
    if (/[zZ]|[+-]\d{2}:?\d{2}/.test(m[7])) { const t = Date.parse(s.replace(' ', 'T')); return isNaN(t) ? null : t; }
    return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\D+(\d{1,2})[:h](\d{2})(?::(\d{2}))?/);
  if (m) return new Date(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime();
  return null;
}
// Texte du fichier → { samples: [{ s, e, p, src }], bad: lignes illisibles, unknown: valeurs non reconnues }
function parseSleepCsv(text) {
  const samples = [], unknown = [];
  let bad = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const sep = line.includes(';') ? ';' : line.includes('\t') ? '\t' : ',';
    const f = line.split(sep).map(x => x.trim());
    if (/^(debut|début|start)/i.test(f[0])) continue; // en-tête
    const s = sleepWhen(f[0]), e = sleepWhen(f[1]), p = sleepPhase(f[2]);
    if (s == null || e == null || e <= s) { bad++; continue; }
    if (p == null) { if (!unknown.includes(f[2])) unknown.push(f[2]); continue; }
    samples.push({ s, e, p, src: f.slice(3).join(sep).trim() || null });
  }
  return { samples, bad, unknown };
}
const sleepYmd = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// Échantillons → nuits { date du réveil: nuit }. Durées en secondes, heures en ms, comme l'import Withings.
// Un écart de plus de 3 h sépare deux nuits. Plusieurs sources (montre, iPhone) : on garde celle qui a les phases.
// Les chevauchements d'une même source sont coupés (l'Apple Watch en écrit parfois). Moins de 30 min de sommeil : ignoré.
// Deux nuits le même jour (sieste) : la plus longue. minDate : nuits plus anciennes ignorées (début du fichier, peut-être coupée).
function sleepNights(samples, minDate) {
  const sl = samples.filter(x => x.p !== 'inbed').sort((a, b) => a.s - b.s), beds = samples.filter(x => x.p === 'inbed');
  const sessions = [];
  for (const x of sl) {
    const cur = sessions[sessions.length - 1];
    if (cur && x.s <= cur.end + 3 * 3600e3) { cur.list.push(x); cur.end = Math.max(cur.end, x.e); }
    else sessions.push({ list: [x], end: x.e });
  }
  const nights = {};
  for (const ses of sessions) {
    const by = {};
    for (const x of ses.list) {
      const k = x.src || '', b = by[k] || (by[k] = { staged: 0, asleep: 0 });
      if (x.p === 1 || x.p === 2 || x.p === 3) b.staged += x.e - x.s; else if (x.p === 'asleep') b.asleep += x.e - x.s;
    }
    const src = Object.keys(by).sort((a, b) => (by[b].staged * 10 + by[b].asleep) - (by[a].staged * 10 + by[a].asleep))[0];
    const blocks = [];
    let cursor = -Infinity;
    for (const x of ses.list.filter(x => (x.src || '') === src)) {
      const s = Math.max(x.s, cursor);
      if (x.e <= s) continue;
      blocks.push({ s, e: x.e, p: x.p }); cursor = x.e;
    }
    const isSleep = b => b.p !== 0;
    const first = blocks.findIndex(isSleep);
    if (first < 0) continue;
    let last = blocks.length - 1;
    while (!isSleep(blocks[last])) last--;
    const sec = list => Math.round(list.reduce((a, b) => a + b.e - b.s, 0) / 1000);
    const mid = blocks.slice(first, last + 1);
    const total = sec(mid.filter(isSleep));
    if (total < 1800) continue;
    const staged = mid.some(b => b.p === 1 || b.p === 2 || b.p === 3);
    const start = blocks[0].s, end = blocks[blocks.length - 1].e, date = sleepYmd(end);
    if (minDate && date < minDate) continue;
    // Au lit : union des plages « au lit » qui touchent la nuit, sinon du premier au dernier échantillon.
    const bed = beds.filter(b => b.e > start - 2 * 3600e3 && b.s < end + 2 * 3600e3).sort((a, b) => a.s - b.s);
    let inbed = 0, bc = -Infinity;
    for (const b of bed) { const s = Math.max(b.s, bc); if (b.e > s) { inbed += b.e - s; bc = b.e; } }
    inbed = bed.length ? Math.round(inbed / 1000) : Math.round((end - start) / 1000);
    const hypS = [];
    if (staged) for (const b of blocks) {
      const st = b.p === 'asleep' ? 1 : b.p, m0 = Math.round((b.s - start) / 60e3), d = Math.round((b.e - b.s) / 60e3);
      const prev = hypS[hypS.length - 1];
      if (prev && prev[2] === st && Math.abs(prev[0] + prev[1] - m0) <= 1) prev[1] += d;
      else if (d > 0) hypS.push([m0, d, st]);
    }
    const n = {
      start, end, total, inbed,
      deep: staged ? sec(mid.filter(b => b.p === 2)) : null,
      light: staged ? sec(mid.filter(b => b.p === 1 || b.p === 'asleep')) : null,
      rem: staged ? sec(mid.filter(b => b.p === 3)) : null,
      awake: sec(mid.filter(b => b.p === 0)),
      wakeups: mid.filter((b, i) => b.p === 0 && i > 0 && mid[i - 1].p !== 0).length,
      latency: sec(blocks.slice(0, first)), outLatency: sec(blocks.slice(last + 1)),
      score: null, hr: null, hrMin: null, rr: null,
      model: src || null, src: 'sante',
      hyp: { t0: start, s: hypS },
    };
    if (!nights[date] || nights[date].total < n.total) nights[date] = n;
  }
  return nights;
}

// ---------- Rubrique Corps › Sommeil (v89), mêmes calculs sur l'iPhone et le dashboard ----------
// Objectif de sommeil : goals.json sommeil (minutes), 7 h par défaut (bas de la plage 7-9 h conseillée à l'adulte).
const SLEEP_GOAL_DEF = 420;
// Phases : clé de la nuit, nom, couleur, rôle, fourchette habituelle chez l'adulte en minutes (nuit de 7 h environ :
// profond 13-23 %, paradoxal 20-25 %, léger 50-60 %, éveillé moins de 5 %), true si c'est le haut qui est hors norme.
const SLEEP_PH = [
  ['deep', 'Profond', '#185FA5', 'Récupération physique', [54, 96], false],
  ['rem', 'Paradoxal', '#7F77DD', 'Mémoire, émotions', [84, 108], false],
  ['light', 'Léger', '#85B7EB', 'Transition entre cycles', [210, 258], false],
  ['awake', 'Éveillé', '#F0997B', 'Réveils nocturnes', [0, 24], true],
];
// Ce qu'on coche dans « Mon réveil » (ce qui s'est passé la veille).
const SLEEP_TAGS = [['cafe', 'Café après 14 h'], ['alcool', 'Alcool'], ['ecrans', 'Écrans au lit'], ['repas', 'Repas tardif'], ['stress', 'Stress'], ['sieste', 'Sieste']];
const sleepM = sec => sec == null ? null : Math.round(sec / 60);
// 6 h 52, ou 16 min sous l'heure
const sleepHm = m => m == null ? '–' : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m) % 60).padStart(2, '0')}`;
const sleepClock = t => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sleepAddDays = (d, k) => { const [y, m, j] = d.split('-').map(Number); return sleepYmd(new Date(y, m - 1, j + k)); };
// Heure de coucher en minutes après midi (21 h = 540, 1 h du matin = 780) : comparable d'une nuit à l'autre.
const sleepBedMin = n => { const d = new Date(n.start); return (d.getHours() * 60 + d.getMinutes() + 720) % 1440; };
// Nuits datées entre from et to (dates du réveil), plus anciennes d'abord.
const sleepRange = (nights, from, to) => Object.keys(nights || {}).filter(d => d >= from && d <= to).sort().map(d => ({ d, ...nights[d] }));
// Cycles : épisodes de paradoxal séparés d'au moins 20 min. null sans déroulé.
function sleepCycles(n) {
  const s = n.hyp?.s || [];
  if (!s.length) return null;
  let c = 0, lastEnd = -Infinity;
  for (const [m, d, st] of s) if (st === 3) { if (m - lastEnd >= 20) c++; lastEnd = m + d; }
  return c;
}
// Phrase sous le déroulé : où tombent le profond et le paradoxal, et réveils comparés à l'habitude.
function sleepHypNote(n, usualWakeups) {
  const s = n.hyp?.s || [];
  if (!s.length) return '';
  const end = s[s.length - 1][0] + s[s.length - 1][1], half = end / 2;
  const part = (st, first) => { let a = 0, b = 0; for (const [m, d, x] of s) if (x === st) { const inFirst = Math.max(0, Math.min(m + d, half) - m); a += inFirst; b += d - inFirst; } return a + b ? (first ? a : b) / (a + b) : null; };
  const deepFirst = part(2, true), remSecond = part(3, false);
  if (usualWakeups != null && n.wakeups != null && n.wakeups >= Math.max(3, usualWakeups + 2)) return `${n.wakeups} réveils, plus que d'habitude (${Math.round(usualWakeups)}) : nuit plus fragmentée.`;
  if (deepFirst == null) return 'Pas de sommeil profond enregistré cette nuit.';
  if (deepFirst >= 0.6 && (remSecond == null || remSecond >= 0.55)) return 'Profond surtout en début de nuit, paradoxal de plus en plus long vers le matin : nuit typique.';
  return 'Profond et paradoxal répartis autrement que d\'habitude (en général, profond en début de nuit et paradoxal vers le matin).';
}
// Statistiques d'une phase sur une liste de nuits (minutes) : moyenne, part de la nuit, mini, maxi, nuits hors fourchette.
function sleepPhaseStats(list, ph) {
  const [key, , , , band, inv] = ph;
  const rows = list.filter(n => n[key] != null).map(n => ({ d: n.d, v: sleepM(n[key]) }));
  if (!rows.length) return null;
  const vals = rows.map(r => r.v), avg = vals.reduce((a, v) => a + v, 0) / vals.length;
  const tot = list.filter(n => n[key] != null).reduce((a, n) => a + sleepM(n.total), 0) / rows.length;
  const isOut = v => inv ? v > band[1] : v < band[0];
  return { rows, avg, pct: tot ? Math.round(avg / tot * 100) : null, min: Math.min(...vals), max: Math.max(...vals), out: vals.filter(isOut).length, isOut };
}
// Écart type des heures de coucher (minutes).
function sleepRegularity(list) {
  const b = list.filter(n => n.start).map(sleepBedMin);
  if (b.length < 3) return null;
  const m = b.reduce((a, v) => a + v, 0) / b.length;
  return Math.sqrt(b.reduce((a, v) => a + (v - m) ** 2, 0) / b.length);
}
// « Ce qui change vos nuits » : écart moyen entre les nuits avec et sans chaque facteur (la veille de la date du réveil).
// ctx = { notes: { date: { n, tags } }, sessions: Set des dates avec séance, steps: { date: pas } }.
// Affiché à partir de 10 nuits de chaque côté (SLEEP_COR_MIN) ; sinon rangé dans pending avec les effectifs.
const SLEEP_COR_MIN = 10;
function sleepCorrelations(list, ctx) {
  const metric = {
    total: { get: n => sleepM(n.total), txt: v => `${v > 0 ? '+' : '−'}${Math.round(Math.abs(v))} min de sommeil`, scale: 45 },
    deep: { get: n => sleepM(n.deep), txt: v => `${v > 0 ? '+' : '−'}${Math.round(Math.abs(v))} min de profond`, scale: 30 },
    note: { get: n => ctx.notes?.[n.d]?.n ?? null, txt: v => `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(1).replace('.', ',')} pt de ressenti`, scale: 1.5 },
  };
  const veille = n => sleepAddDays(n.d, -1);
  const F = [
    ['Séance de muscu dans la journée', 'séances', n => ctx.sessions?.has(veille(n)), 'deep'],
    ['Plus de 10 000 pas', 'pas', n => ctx.steps?.[veille(n)] == null ? null : ctx.steps[veille(n)] > 10000, 'total'],
    ...SLEEP_TAGS.map(([id, label]) => [label, 'mon réveil', n => ctx.notes?.[n.d] ? (ctx.notes[n.d].tags || []).includes(id) : null, 'total']),
    ['Coucher avant 23 h 30', 'nuits', n => n.start ? sleepBedMin(n) < 690 : null, 'note'],
  ];
  const ready = [], pending = [];
  for (const [f, src, test, mk] of F) {
    const M = metric[mk], yes = [], no = [];
    for (const n of list) { const t = test(n), v = M.get(n); if (t == null || v == null) continue; (t ? yes : no).push(v); }
    const nTxt = `${yes.length} nuit${yes.length > 1 ? 's' : ''} avec, ${no.length} sans`;
    if (yes.length < SLEEP_COR_MIN || no.length < SLEEP_COR_MIN) { pending.push({ f, src, n: nTxt }); continue; }
    const delta = yes.reduce((a, v) => a + v, 0) / yes.length - no.reduce((a, v) => a + v, 0) / no.length;
    ready.push({ f, src, n: nTxt, v: M.txt(delta), good: delta >= 0, w: Math.min(100, Math.round(Math.abs(delta) / M.scale * 100)), abs: Math.abs(delta) / M.scale });
  }
  ready.sort((a, b) => b.abs - a.abs);
  return { ready, pending };
}

// ---------- Rendu partagé (iPhone et dashboard : même h() de la page, mêmes classes sl-*) ----------
const sleepDay = d => { const [y, m, j] = d.split('-').map(Number); return new Date(y, m - 1, j).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }); };
const SL_LANE = { 0: 0, 3: 1, 1: 2, 2: 3 }; // état → ligne du déroulé (éveillé, paradoxal, léger, profond)
const SL_STATE_COL = { 0: '#F0997B', 3: '#7F77DD', 1: '#85B7EB', 2: '#185FA5' };
const SL_STATE_NAME = { 0: 'éveillé', 3: 'paradoxal', 1: 'léger', 2: 'profond' };
// Déroulé d'une nuit : 4 lignes, une barre par bloc, heures pleines en dessous.
function sleepHypno(n, lane = 22) {
  const s = n.hyp.s, total = s[s.length - 1][0] + s[s.length - 1][1];
  const ticks = [];
  const t0 = new Date(n.hyp.t0), first = new Date(t0); first.setMinutes(0, 0, 0); first.setHours(first.getHours() + 1);
  for (let t = first.getTime(); t < n.hyp.t0 + total * 60e3; t += 3600e3) ticks.push(h('span', { style: `left:${(t - n.hyp.t0) / 60e3 / total * 100}%` }, `${new Date(t).getHours()} h`));
  return h('div', { class: 'sl-hyp' },
    h('div', { class: 'sl-hyp-row' },
      h('div', { class: 'sl-lanes', style: `grid-template-rows:repeat(4,${lane}px)` }, ['Éveillé', 'Paradoxal', 'Léger', 'Profond'].map(t => h('span', {}, t))),
      h('div', { class: 'sl-hyp-area', role: 'img', style: `height:${lane * 4}px;--lane:${lane}px`, 'aria-label': `Déroulé de la nuit, de ${sleepClock(n.start)} à ${sleepClock(n.end)}` },
        s.map(([m, d, st]) => h('span', { title: `${sleepClock(n.hyp.t0 + m * 60e3)} : ${SL_STATE_NAME[st]}, ${d} min`, style: `left:${m / total * 100}%;width:${d / total * 100}%;top:${SL_LANE[st] * lane + 1}px;height:${lane - 2}px;background:${SL_STATE_COL[st]}` })))),
    h('div', { class: 'sl-ticks' }, ticks));
}
// Barre des phases d'une nuit et sa légende.
function sleepPhaseBar(n) {
  const v = SLEEP_PH.map(p => [p, sleepM(n[p[0]]) || 0]);
  return [
    h('div', { class: 'sl-bar', role: 'img', 'aria-label': `Phases de la nuit : ${v.map(([p, m]) => `${p[1].toLowerCase()} ${sleepHm(m)}`).join(', ')}` },
      v.filter(([, m]) => m > 0).map(([p, m]) => h('span', { style: `flex:${m};background:${p[2]}` }))),
    h('div', { class: 'sl-legend' }, v.map(([p, m]) => h('span', {}, h('i', { style: `background:${p[2]}` }), ` ${p[1]}`, h('b', {}, sleepHm(m))))),
  ];
}
// Colonnes empilées (profond en bas, éveillé en haut) et ligne d'objectif.
function sleepStack(days, height, goal, label, dot) {
  const top = Math.max(goal, ...days.map(x => x.n ? sleepM(x.n.total) + (sleepM(x.n.awake) || 0) : 0)) * 1.12, k = height / top;
  return h('div', { class: 'sl-stack-wrap' },
    h('div', { class: 'sl-stack', style: `height:${height}px;grid-template-columns:repeat(${days.length},minmax(0,1fr))` },
      days.map(x => h('div', { class: 'sl-col', title: x.n ? `${label(x.d)} : ${sleepHm(sleepM(x.n.total))} de sommeil` : `${label(x.d)} : pas de nuit` },
        x.n ? (x.n.deep != null ? ['awake', 'light', 'rem', 'deep'].map(key => h('span', { style: `height:${(sleepM(x.n[key]) || 0) * k}px;background:${SLEEP_PH.find(p => p[0] === key)[2]}` }))
          : [h('span', { style: `height:${sleepM(x.n.total) * k}px;background:var(--axis)` })]) : null)),
      h('span', { class: 'sl-goal', style: `bottom:${goal * k}px` })),
    h('div', { class: 'sl-lbls', style: `grid-template-columns:repeat(${days.length},minmax(0,1fr))` }, days.map(x => h('span', {}, label(x.d), dot ? [h('br'), h('i', { class: 'sl-sess' + (dot(x.d) ? ' on' : '') })] : null))));
}
// Petit graphique d'une phase : fourchette habituelle en gris, barres (foncées si hors fourchette), moyenne en pointillé.
function sleepPhaseCard(list, ph, height, extra) {
  const st = sleepPhaseStats(list, ph);
  if (!st) return null;
  const [, name, color, role, band] = ph;
  const max = Math.max(...st.rows.map(r => r.v), band[1]) * 1.15, y = v => v / max * height;
  return h('div', { class: 'card sl-ph' },
    h('div', { class: 'row between' }, h('span', {}, h('b', {}, h('i', { class: 'sl-dot', style: `background:${color}` }), ' ', name), extra ? h('small', {}, role) : null),
      h('span', { class: `sl-badge${st.out ? ' out' : ''}` }, st.out ? `${`${st.out} nuit${st.out > 1 ? 's' : ''}`} hors fourchette` : 'Dans la norme')),
    h('div', { class: 'sl-ph-val' }, h('b', {}, sleepHm(st.avg)), h('span', { class: 'sub' }, `${st.pct} % de la nuit · min ${sleepHm(st.min)} · max ${sleepHm(st.max)}`)),
    h('div', { class: 'sl-ph-chart', style: `height:${height}px;grid-template-columns:repeat(${st.rows.length},minmax(0,1fr))` },
      h('span', { class: 'sl-band', style: `bottom:${y(band[0])}px;height:${y(band[1]) - y(band[0])}px` }),
      st.rows.map(r => h('span', { class: 'sl-pbar', title: `${sleepDay(r.d)} : ${sleepHm(r.v)}`, style: `height:${y(r.v)}px;background:${color};opacity:${st.isOut(r.v) ? 1 : .7}` })),
      h('span', { class: 'sl-avg', style: `bottom:${y(st.avg)}px` })));
}
function sleepCorCard(list, ctx) {
  const { ready, pending } = sleepCorrelations(list, ctx);
  return h('div', { class: 'card sl-cor' },
    ready.map(c => h('div', { class: 'sl-cor-row' },
      h('div', { class: 'row between' }, h('span', {}, c.f), h('b', { class: c.good ? 'up' : 'down' }, c.v)),
      h('span', { class: 'sl-cor-track' }, h('span', { class: c.good ? 'up' : 'down', style: `width:${c.w}%` })),
      h('small', {}, `${c.n} · ${c.src}`))),
    ready.length ? null : h('p', { class: 'sub' }, `Pas encore assez de nuits : chaque facteur s'affiche dès ${SLEEP_COR_MIN} nuits avec et ${SLEEP_COR_MIN} sans.`),
    h('p', { class: 'sub small sl-cor-foot' }, `Écart avec les nuits sans ce facteur. Affiché à partir de ${SLEEP_COR_MIN} nuits de chaque côté ; une corrélation n'est pas une cause.`));
}
// ---------- Temps éveillé par nuit sur 1, 3 ou 6 mois (v90) ----------
// Minutes éveillé entre l'endormissement et le dernier réveil (champ awake), une valeur par jour de la période
// (null si pas de nuit), moyenne de chaque semaine lundi → dimanche (nuits reçues seulement), comparaison
// avec la période d'avant (s'il y a au moins 5 nuits et un tiers de la période d'avant reçue), nuits au-dessus de la fourchette habituelle.
// 'all' (v93, maquette Éveil 5) : de la première nuit reçue à aujourd'hui, sans comparaison.
const SLEEP_AWAKE_PERS = [[30, '1 mois'], [90, '3 mois'], [180, '6 mois'], ['all', 'Tout']];
const sleepAwakePerOk = v => SLEEP_AWAKE_PERS.some(p => p[0] === v);
function sleepAwakeSeries(nights, d0, per) {
  const all = per === 'all';
  if (all) {
    const first = Object.keys(nights || {}).filter(d => d <= d0 && nights[d]?.awake != null).sort()[0] || d0;
    per = Math.max(2, Math.round((new Date(d0 + 'T12:00:00') - new Date(first + 'T12:00:00')) / 864e5) + 1);
  }
  const val = d => { const n = nights?.[d]; return n && n.awake != null ? sleepM(n.awake) : null; };
  const mean = a => { const b = a.filter(x => x != null); return b.length ? b.reduce((s, x) => s + x, 0) / b.length : null; };
  const days = Array.from({ length: per }, (_, i) => { const d = sleepAddDays(d0, i - per + 1); return { d, v: val(d) }; });
  // Semaines du lundi au dimanche (v95, maquette Éveil 7 · B) : i0..i1 = jours de la période, v = moyenne des nuits reçues.
  const weeks = []; let wk = null;
  days.forEach((x, i) => {
    if (!wk || new Date(x.d + 'T12:00:00').getDay() === 1) { wk = { i0: i, i1: i, vs: [] }; weeks.push(wk); }
    wk.i1 = i; if (x.v != null) wk.vs.push(x.v);
  });
  for (const w of weeks) { w.v = mean(w.vs); w.n = w.vs.length; delete w.vs; }
  const vals = days.filter(x => x.v != null), prev = Array.from({ length: per }, (_, i) => val(sleepAddDays(d0, i - 2 * per + 1))).filter(x => x != null);
  const band = SLEEP_PH.find(p => p[0] === 'awake')[4];
  const avg = mean(vals.map(x => x.v));
  const worst = vals.reduce((w, x) => !w || x.v > w.v ? x : w, null);
  return { days, weeks, all, first: vals[0]?.d || null, n: vals.length, avg, prevAvg: !all && vals.length >= 5 && prev.length >= Math.max(5, per / 3) ? mean(prev) : null, out: vals.filter(x => x.v > band[1]).length, limit: band[1], worst };
}
const sleepAwakePerLabel = per => per === 'all' ? 'tout l\'historique' : per === 30 ? 'le mois' : `les ${per / 30} mois`;
// Sélecteur 1 mois | 3 mois | 6 mois | Tout.
function sleepAwakePer(per, onPer) {
  return h('div', { class: 'sl-aw-per', role: 'group', 'aria-label': 'Période de la courbe' }, SLEEP_AWAKE_PERS.map(([v, t]) =>
    h('button', { type: 'button', class: v === per ? 'on' : '', 'aria-pressed': String(v === per), onclick: () => onPer(v) }, t)));
}
// Histogramme en SVG (largeur W, mise à l'échelle par le CSS) : zone et limite habituelles, une barre par nuit,
// moyenne de chaque semaine en paliers, minutes à gauche, dates en bas.
const SL_MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
function sleepAwakeChart(S, W, H, fine) {
  const per = S.days.length, X0 = 30, PW = W - X0 - 6, TOP = 8, BOT = H - 18;
  const top = Math.max(45, Math.ceil(Math.max(...S.days.map(x => x.v || 0)) / 15) * 15), step = top > 90 ? 30 : 15;
  const slot = PW / per, xs = i => X0 + (i + 0.5) * slot, ys = m => BOT - Math.min(m, top) / top * (BOT - TOP), f = n => n.toFixed(1);
  // Paliers : un trait horizontal sur les jours de chaque semaine, reliés en escalier ; une semaine sans nuit coupe le trait.
  const steps = () => { let p = '', pen = false; S.weeks.forEach(w => { if (w.v == null) { pen = false; return; } const y = f(ys(w.v)), xa = f(X0 + w.i0 * slot); p += `${pen ? 'L' : 'M'}${xa} ${y}H${f(X0 + (w.i1 + 1) * slot)}`; pen = true; }); return p; };
  // Une barre par nuit (v94, maquette Éveil 6 · A) : claire sous la limite habituelle, foncée au-dessus.
  const gap = Math.min(1.5, slot * 0.2), bw = Math.max(0.8, slot - 2 * gap);
  const bars = hi => S.days.map((x, i) => x.v == null || (x.v > S.limit) !== hi ? '' : `M${f(X0 + i * slot + gap)} ${BOT}V${f(Math.min(ys(x.v), BOT - 1))}h${f(bw)}V${BOT}Z`).join('');
  const yt = []; for (let g = 0; g <= top; g += step) yt.push(g);
  const xt = [];
  S.days.forEach((x, i) => {
    const [, mo, dd] = x.d.split('-').map(Number);
    const mid = per <= 90 && (fine || S.all); // 1er et 15 du mois, avec le jour
    const tick = per <= 31 ? (per - 1 - i) % 7 === 0 : mid ? dd === 1 || dd === 15 : dd === 1;
    if (tick) xt.push(s('text', { x: f(xs(i)), y: H - 4, 'text-anchor': xs(i) > X0 + PW - 22 ? 'end' : xs(i) < X0 + 22 ? 'start' : 'middle' }, per <= 31 || mid ? `${dd} ${SL_MOIS[mo - 1]}` : SL_MOIS[mo - 1]));
  });
  return s('svg', { class: 'sl-aw-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Temps éveillé par nuit sur ${S.all ? 'tout l\'historique' : SLEEP_AWAKE_PERS.find(p => p[0] === per)?.[1] || `${per} jours`} : moyenne ${sleepHm(S.avg)}, ${S.out} nuit${S.out > 1 ? 's' : ''} au-dessus de ${S.limit} min` },
    s('rect', { class: 'sl-aw-band', x: X0, y: f(ys(S.limit)), width: PW, height: f(BOT - ys(S.limit)) }),
    s('path', { class: 'sl-aw-grid', d: yt.filter(g => g).map(g => `M${X0} ${f(ys(g))}H${X0 + PW}`).join('') }),
    s('path', { class: 'sl-aw-lim', d: `M${X0} ${f(ys(S.limit))}H${X0 + PW}` }),
    s('path', { class: 'sl-aw-bar', d: bars(false) }),
    s('path', { class: 'sl-aw-bar hi', d: bars(true) }),
    s('path', { class: 'sl-aw-ma', d: steps() }),
    s('path', { class: 'sl-aw-axis', d: `M${X0} ${BOT}H${X0 + PW}` }),
    s('g', { class: 'sl-aw-lbl' }, yt.map(g => s('text', { x: X0 - 5, y: f(ys(g) + 3.5), 'text-anchor': 'end' }, String(g))), xt));
}
// Carte complète. wide = dashboard (chiffres à droite), sinon iPhone (chiffres au-dessus, sélecteur dans la carte).
function sleepAwakeCard(nights, d0, per, onPer, wide) {
  const S = sleepAwakeSeries(nights, d0, per);
  if (S.n < 2) return h('div', { class: 'card sl-aw' }, wide ? null : sleepAwakePer(per, onPer), h('p', { class: 'sub' }, 'Pas encore assez de nuits sur cette période : la courbe apparaît dès 2 nuits reçues.'));
  const d = S.prevAvg == null ? null : Math.round(S.avg - S.prevAvg);
  const trend = S.all ? h('span', { class: 'sub' }, `depuis le ${sleepDay(S.first)}`) : d == null ? null : h('span', { class: d > 0 ? 'down' : d < 0 ? 'up' : 'sub' }, `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)} min vs ${sleepAwakePerLabel(per)} d'avant`);
  const outTxt = `${S.out} nuit${S.out > 1 ? 's' : ''} au-dessus de ${S.limit} min`;
  const legend = h('div', { class: 'sl-aw-key' },
    h('span', {}, h('i', { class: 'bar' }), `nuit sous ${S.limit} min`), h('span', {}, h('i', { class: 'bar hi' }), 'nuit au-dessus'),
    h('span', {}, h('i', { class: 'ma' }), 'moyenne de la semaine (lundi → dimanche)'),
    h('span', {}, h('i', { class: 'lim' }), `limite habituelle chez l'adulte (${S.limit} min)`));
  const foot = h('p', { class: 'sub small sl-aw-foot' }, 'Temps éveillé entre l\'endormissement et le dernier réveil, en minutes (le temps pour s\'endormir et après le réveil n\'est pas compté).');
  if (!wide) return h('div', { class: 'card sl-aw' }, sleepAwakePer(per, onPer),
    h('div', { class: 'sl-big' }, h('b', {}, sleepHm(S.avg)), trend),
    h('div', { class: 'sub' }, `en moyenne par nuit · ${outTxt}`),
    sleepAwakeChart(S, 330, 170, false), legend, foot);
  const wd = S.worst.d;
  return h('div', { class: 'card sl-aw wide' },
    h('div', { class: 'sl-aw-main' }, sleepAwakeChart(S, 900, 300, true), legend, foot),
    h('div', { class: 'sl-aw-stats' },
      h('div', {}, h('small', {}, 'Moyenne par nuit'), h('b', { class: 'big' }, sleepHm(S.avg)), trend),
      h('div', {}, h('small', {}, `Nuits au-dessus de ${S.limit} min`), h('b', {}, `${S.out} sur ${S.n}`)),
      h('div', {}, h('small', {}, 'Nuit la plus agitée'), h('b', {}, sleepHm(S.worst.v)), h('small', {}, `nuit du ${sleepDay(sleepAddDays(wd, -1))} au ${sleepDay(wd)}`)),
      h('div', {}, h('small', {}, 'Nuits reçues'), h('b', {}, `${S.n} sur ${S.days.length}`))));
}
if (typeof module !== 'undefined') module.exports = { sleepPhase, sleepWhen, parseSleepCsv, sleepNights, sleepYmd, SLEEP_GOAL_DEF, SLEEP_PH, SLEEP_TAGS, sleepM, sleepHm, sleepClock, sleepAddDays, sleepBedMin, sleepRange, sleepCycles, sleepHypNote, sleepPhaseStats, sleepRegularity, sleepCorrelations, sleepAwakeSeries, SLEEP_AWAKE_PERS, sleepAwakePerOk };
