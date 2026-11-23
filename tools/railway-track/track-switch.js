/* =========================================================================
   Armamento ferroviario (Railway Track) — deviatoi sui binari (tool 21, F5)
   Autore: Alessandro Perugini — BIM Coordinator. Licenza AGPL-3.0.

   Niente DOM: si prova in Node (test/test_track_switch.js). Unità: metri.
   Geometria dei tipi in track-turnouts.js; qui il deviatoio sta su un binario.

   Un deviatoio posato: { id, key, side, main, u, dir, branch, auto }
   - main: id del binario del corretto; u: progressiva del motore (0…L) del
     G.E. sul corretto;
   - dir: +1 se dal G.E. verso il cuore si va nel verso delle progressive del
     corretto, −1 al contrario;
   - side: "DX" / "SX" guardando dal G.E. verso il cuore;
   - branch: id del binario deviato, se c'è; auto: trovato dal riconoscimento.

   Posa rigida: il deviatoio è dritto e il suo riferimento parte dal G.E. con
   la direzione del corretto lì. Se il corretto non è in rettifilo per tutta
   la lunghezza del deviatoio, lo scarto si legge in «main» del layout.

   Armamento (tappa 3): sotto il deviatoio i traversoni del piano di posa RFI
   al posto delle traverse dei binari (bearerZone, sleeperSkip), le rotaie del
   deviato dalla punta reale degli aghi (branchRailClip), i solidi dei
   traversoni e il ballast fra i traversoni (turnoutSolids).
   Aghi (tappa 5): l'ago dritto sul corretto e l'ago curvo sul deviato, dalla
   punta al tallone, tagliati contro il contrago; le rotaie dei due binari
   lasciano il posto agli aghi (turnoutCuts, bladeSolids).
   Export (tappa 4, 0.6.4): turnoutExport dà all'IFC e al DXF il deviatoio
   pezzo per pezzo (traversoni uno per uno, traverse «F», ballast fra i
   traversoni, aghi, controrotaie) coi valori per i Pset.
   Comunicazioni (0.6.3): due deviatoi, ognuno con la sua metà del piano di
   posa (le varianti «… COM …» del catalogo). Il riconoscimento le accoppia
   (pairCrossovers); per un deviatoio posato a mano si trova dove va l'altro
   (comMatePose, findMateTrack) e se c'è già (isMate).
   ========================================================================= */
import * as C from "../railway-ocs/ocs-core.js?v=0.24.0";
import * as K from "./track-catalog.js?v=0.6.4";
import * as TC from "./track-core.js?v=0.6.4";
import * as TO from "./track-turnouts.js?v=0.6.4";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/* riferimento del deviatoio: G.E. sul corretto, x verso il cuore, y a sinistra */
export function turnoutFrame(T, to) {
  const f = C.trackFrame(T, clamp(to.u, 0, T.H.length));
  if (!f) return null;
  const th = f.th + (to.dir < 0 ? Math.PI : 0);
  return { x: f.x, y: f.y, th, c: Math.cos(th), s: Math.sin(th), z: f.z };
}
export const toWorld = (F, x, y) => [F.x + x * F.c - y * F.s, F.y + x * F.s + y * F.c];
export const toLocal = (F, E, N) => { const dx = E - F.x, dy = N - F.y; return [dx * F.c + dy * F.s, -dx * F.s + dy * F.c]; };
/* progressiva del corretto alla distanza x dal G.E. (lungo il deviatoio) */
export const mainU = (to, x) => to.u + to.dir * x;

/* il deviatoio sul binario: punti notevoli in coordinate e progressive del corretto, deviato RFI come polilinea,
   scarto del corretto vero dalla retta del deviatoio. → null se il tipo non c'è */
export function turnoutLayout(T, to, step = 0.5) {
  const g = TO.turnoutGeom(to.key, to.side), F = g && turnoutFrame(T, to);
  if (!g || !F) return null;
  const W = (p) => toWorld(F, p[0], p[1]);
  const devLen = g.arcLen + g.tail, dev = [];
  for (let s = 0; s < devLen; s += step) { const p = TO.turnoutDevAt(g, s); dev.push(W([p.x, p.y])); }
  const e = TO.turnoutDevAt(g, devLen); dev.push(W([e.x, e.y]));
  // il corretto vero contro la retta del deviatoio
  let mainOff = 0, mainAt = 0;
  const L = T.H.length, inside = mainU(to, 0) >= -1e-6 && mainU(to, 0) <= L + 1e-6 && mainU(to, g.len) >= -1e-6 && mainU(to, g.len) <= L + 1e-6;
  for (let x = 0; x <= g.len + 1e-9; x += step) {
    const f = C.trackFrame(T, clamp(mainU(to, x), 0, L)), q = toLocal(F, f.x, f.y);
    if (Math.abs(q[1]) > Math.abs(mainOff)) { mainOff = q[1]; mainAt = x; }
  }
  return {
    g, F, dev, inside, mainOff, mainAt,
    ge: [F.x, F.y], cg: W(g.cg), pmc: W([g.pmc, g.sg * TO.GAUGE / 2]), guS: W(g.guS), guD: W(g.guD),
    u: { ge: to.u, cg: mainU(to, g.a), pmc: mainU(to, g.pmc), gu: mainU(to, g.len) },
  };
}

/* traversoni in coordinate (E, N) e z del piano del ferro del corretto al centro di ognuno */
export function bearersWorld(T, to) {
  const F = turnoutFrame(T, to);
  if (!F) return [];
  const L = T.H.length;
  return TO.turnoutBearers(to.key, to.side).map((b) => {
    const f = C.trackFrame(T, clamp(mainU(to, b.c[0]), 0, L));
    return { ...b, p1: toWorld(F, b.p1[0], b.p1[1]), p2: toWorld(F, b.p2[0], b.p2[1]), z: f.z, th: F.th + Math.atan2(b.p2[1] - b.p1[1], b.p2[0] - b.p1[0]) };
  });
}

/* quanto il binario deviato (ixB = C.trackIndex del deviato) si scosta dal deviato RFI del deviatoio:
   → { max (m), at (distanza dal G.E. lungo il deviato) } */
export function branchDeviation(T, to, ixB, step = 0.5) {
  const lay = turnoutLayout(T, to, step);
  if (!lay) return null;
  let max = 0, at = 0;
  lay.dev.forEach(([E, N], i) => { const p = C.projectOn(ixB, E, N); const d = Math.abs(p.along) > 1e-6 ? p.d : Math.abs(p.lat); if (d > max) { max = d; at = Math.min(i * step, lay.g.arcLen + lay.g.tail); } });
  return { max, at };
}

/* elementi del binario dal capo «at» verso l'interno (dalla fine: rovesciati, curvature di segno opposto) */
export function segsFrom(H, at) {
  if (at === "start") return H.segs;
  return H.segs.slice().reverse().map((e) => ({ ...e, k0: -(e.k1 || 0), k1: -(e.k0 || 0) }));
}

/* Riconoscimento: i binari che cominciano o finiscono su un altro (entro tol.d, tangenti entro tol.th gradi, non ai
   capi dell'altro) col deviato di un tipo del catalogo. tracks = [{ id, T, ix }] (ix = C.trackIndex(T)).
   → proposte [{ key, side, main, u, dir, branch, at, kink (°), dCG, dAlpha, variants }] */
export function findTurnouts(tracks, tol = {}) {
  const tD = tol.d ?? 0.05, tTh = ((tol.th ?? 0.2) * Math.PI) / 180, out = [];
  for (const t of tracks) for (const at of ["start", "end"]) {
    const L = t.T.H.length, f = C.trackFrame(t.T, at === "start" ? 0 : L);
    if (!f) continue;
    const th = f.th + (at === "start" ? 0 : Math.PI);
    for (const o of tracks) {
      if (o === t) continue;
      const r = C.projectOn(o.ix, f.x, f.y), Lo = o.T.H.length;
      if (!(r.d < tD && Math.abs(r.along) < 1e-6 && r.u > 0.5 && r.u < Lo - 0.5)) continue;
      const fo = C.trackFrame(o.T, r.u), d0 = wrap(th - fo.th), d1 = wrap(th - fo.th - Math.PI);
      const dir = Math.abs(d0) <= tTh ? 1 : Math.abs(d1) <= tTh ? -1 : 0;
      if (!dir) continue;
      const m = TO.matchTurnout(segsFrom(t.T.H, at));
      if (!m) continue;
      out.push({ key: m.key, side: m.side, main: o.id, u: r.u, dir, branch: t.id, at, kink: (Math.abs(dir > 0 ? d0 : d1) * 180) / Math.PI, dCG: m.dCG, dAlpha: m.dAlpha, variants: m.variants });
    }
  }
  return pairCrossovers(out.sort((a, b) => a.main - b.main || a.u - b.u), tracks, tol);
}

/* ---- comunicazioni (0.6.3) ------------------------------------------------------------------------------------- */
/* il G.E. di un deviatoio (F2 = turnoutFrame) sta dove la metà della comunicazione dell'altro (F1, c = turnoutGeom(…).com)
   lo vuole? Entro tol.along lungo (0,25 m: i LandXML approssimano i deviati, R 400 e tangente del nome, e il G.E. scorre),
   tol.lat di lato (3 cm: gli interassi 3,935 e 4,000 si distinguono) e tol.th di direzione (0,5°) */
const DEG = Math.PI / 180;
export function poseOff(F1, c, F2) {
  const [E, N] = toWorld(F1, c.at[0], c.at[1]), th = F1.th + c.th, dx = F2.x - E, dy = F2.y - N;
  return { along: dx * Math.cos(th) + dy * Math.sin(th), lat: -dx * Math.sin(th) + dy * Math.cos(th), th: wrap(F2.th - th) };
}
const poseOk = (o, tol = {}) => Math.abs(o.along) <= (tol.comAlong ?? 0.25) && Math.abs(o.lat) <= (tol.comLat ?? 0.03) && Math.abs(o.th) <= (tol.comTh ?? 0.5) * DEG;
/* Riconoscimento: due proposte sono le due metà di una comunicazione del catalogo se la seconda ha il tipo base e il lato
   che la metà della prima vuole e il G.E. dove lo vuole (poseOff). Prendono le chiavi delle due metà e pair = l'indice
   della compagna. tracks = [{ id, T }] */
export function pairCrossovers(props, tracks, tol = {}) {
  const Ts = new Map(tracks.map((t) => [t.id, t.T])), F = props.map((p) => (Ts.has(p.main) ? turnoutFrame(Ts.get(p.main), p) : null)), used = new Set();
  for (let a = 0; a < props.length; a++) for (let b = 0; b < props.length; b++) {
    if (a === b || used.has(a) || used.has(b) || !F[a] || !F[b]) continue;
    const p = props[a], q = props[b];
    for (const key of TO.TURNOUT_COMS) {
      if (TO.TURNOUTS[key].of !== p.key || TO.TURNOUTS[key].com.role !== 1) continue;
      const c = TO.turnoutGeom(key, p.side).com;
      if (TO.TURNOUTS[c.mate].of !== q.key || q.side !== c.side || !poseOk(poseOff(F[a], c, F[b]), tol)) continue;
      props[a] = { ...p, key, pair: b }; props[b] = { ...q, key: c.mate, pair: a };
      used.add(a); used.add(b);
      break;
    }
  }
  return props;
}
/* dove va l'altro deviatoio di una metà di comunicazione posata: { key, side, E, N, th, i } o null */
export function comMatePose(T, to) {
  const g = TO.turnoutGeom(to.key, to.side), F = g && g.com && turnoutFrame(T, to);
  if (!F) return null;
  const [E, N] = toWorld(F, g.com.at[0], g.com.at[1]);
  return { key: g.com.mate, side: g.com.side, E, N, th: F.th + g.com.th, i: g.com.i, kind: g.com.kind };
}
/* il binario dove posare l'altro deviatoio: quello il cui asse passa per il suo G.E. (entro lat, 5 cm) parallelo alla sua
   direzione (entro 0,2°, come il riconoscimento: così non vale la coda di una curva, come quella della comunicazione a
   1 m dal suo arrivo). → { ok: { main, u, dir, lat } | null, near: il binario parallelo più vicino entro 1 m (anche
   fuori tolleranza: per dire «c'è X a 3,70 m») | null }. tracks = [{ id, T, ix }] */
export function findMateTrack(tracks, pose, lat = 0.05) {
  let ok = null, near = null;
  for (const t of tracks) {
    const r = C.projectOn(t.ix, pose.E, pose.N);
    if (!r || Math.abs(r.along) > 1e-6 || Math.abs(r.lat) > 1) continue;
    const f = C.trackFrame(t.T, r.u), d0 = wrap(pose.th - f.th), d1 = wrap(pose.th - f.th - Math.PI);
    const dir = Math.abs(d0) <= 0.2 * DEG ? 1 : Math.abs(d1) <= 0.2 * DEG ? -1 : 0;
    if (!dir) continue;
    const c = { main: t.id, u: r.u, dir, lat: r.lat };
    if (!near || Math.abs(c.lat) < Math.abs(near.lat)) near = c;
    if (Math.abs(c.lat) <= lat && (!ok || Math.abs(c.lat) < Math.abs(ok.lat))) ok = c;
  }
  return { ok, near };
}
/* y (sul binario Ty) è l'altro deviatoio della metà x (sul binario Tx)? */
export function isMate(Tx, x, Ty, y, tol = {}) {
  const g = TO.turnoutGeom(x.key, x.side), F1 = g && g.com && turnoutFrame(Tx, x), F2 = F1 && turnoutFrame(Ty, y);
  return !!F2 && y.key === g.com.mate && y.side === g.com.side && poseOk(poseOff(F1, g.com, F2), tol);
}

/* due deviatoi sono lo stesso se stanno sullo stesso corretto con il G.E. entro 0,5 m e lo stesso verso */
export const sameTurnout = (a, b) => a.main === b.main && a.dir === b.dir && Math.abs(a.u - b.u) < 0.5;

/* ---- armamento del deviatoio (tappa 3) ------------------------------------------------------------------------- */
/* zona dei traversoni di un deviatoio posato: i traversoni (anche le «F») nel riferimento del deviatoio con l'asse
   (ux, uy) da p1 a p2, il riquadro nel mondo e la quota del piano del ferro del corretto lungo il deviatoio.
   → null se il tipo non c'è */
export function bearerZone(T, to) {
  const F = turnoutFrame(T, to), B = TO.turnoutBearers(to.key, to.side);
  if (!F || !B.length) return null;
  const L = T.H.length, box = [Infinity, Infinity, -Infinity, -Infinity];
  const rects = B.map((b) => {
    const ux = (b.p2[0] - b.p1[0]) / b.len, uy = (b.p2[1] - b.p1[1]) / b.len;
    for (const s of [-1, 1]) for (const p of [b.p1, b.p2]) {
      const [E, N] = toWorld(F, p[0] - (s * uy * b.w) / 2, p[1] + (s * ux * b.w) / 2);
      box[0] = Math.min(box[0], E); box[1] = Math.min(box[1], N); box[2] = Math.max(box[2], E); box[3] = Math.max(box[3], N);
    }
    return { ...b, ux, uy };
  });
  return { to, F, rects, box, zAt: (x) => C.trackFrame(T, clamp(mainU(to, x), 0, L)).z };
}

/* il punto (E, N, z), il centro di una traversa di un binario, sta sotto un traversone? Sì se cade sul traversone:
   fra i capi e a meno di w/2 + reach dal suo asse (reach = mezza base della traversa + 10 cm di intaso, così fra due
   traversoni non resta nessuna traversa e dopo l'ultimo la prima ne sta ad almeno 10 cm), entro 1 m di quota dal
   piano del ferro del deviatoio (un binario sopra o sotto non c'entra) */
export function underBearers(zones, E, N, z, reach = 0.25) {
  for (const Z of zones) {
    if (!Z || E < Z.box[0] - reach || E > Z.box[2] + reach || N < Z.box[1] - reach || N > Z.box[3] + reach) continue;
    const [x, y] = toLocal(Z.F, E, N);
    if (Math.abs(z - Z.zAt(x)) > 1) continue;
    for (const r of Z.rects) {
      const dx = x - r.p1[0], dy = y - r.p1[1], t = dx * r.ux + dy * r.uy, d = Math.abs(dy * r.ux - dx * r.uy);
      if (t >= -0.05 && t <= r.len + 0.05 && d <= r.w / 2 + reach) return true;
    }
  }
  return false;
}
/* traverse di un binario da togliere sotto i deviatoi: skip(u) per track-core sleeperStations, null se non ci sono zone */
export function sleeperSkip(T, zones, reach) {
  const zs = zones.filter(Boolean);
  if (!zs.length) return null;
  return (u) => { const f = C.trackFrame(T, u); return underBearers(zs, f.x, f.y, f.z, reach); };
}

/* rotaie del binario deviato dalla punta reale degli aghi (PRA, track-turnouts): prima della PRA le rotaie del
   corretto fanno da contrago e da ago (lo scarto dalle rotaie del deviato lì è di pochi mm), così le rotaie non si
   doppiano. Tb, ixB = il deviato (motore e C.trackIndex); items = [{ T (corretto), to }] dei deviatoi di cui è il
   deviato (un binario di comunicazione ne ha due, uno per capo). → { left, right }: [u0, u1] per track-core railSolids,
   o null se nessun deviatoio ha la PRA o il deviato non comincia (o finisce) nel G.E. */
export function branchRailClip(Tb, ixB, items) {
  const Lb = Tb.H.length;
  let out = null;
  for (const { T, to } of items) {
    const g = TO.turnoutGeom(to.key, to.side), F = g && g.pra && turnoutFrame(T, to);
    if (!F) continue;
    const r = C.projectOn(ixB, F.x, F.y);
    if (!(r.d < 0.05)) continue;
    const atStart = r.u < 0.5, atEnd = r.u > Lb - 0.5;
    if (!atStart && !atEnd) continue;
    // lato opposto al deviato: a sinistra nel DX (sg = −1), a destra nel SX; se il deviato finisce nel G.E. le sue
    // sinistra e destra sono quelle del deviatoio scambiate
    const oppLeft = (g.sg < 0) === atStart, cut = (p) => (atStart ? [r.u + p, Lb] : [0, r.u - p]);
    const c = oppLeft ? { left: cut(g.pra[0]), right: cut(g.pra[1]) } : { left: cut(g.pra[1]), right: cut(g.pra[0]) };
    out = out ? { left: [Math.max(out.left[0], c.left[0]), Math.min(out.left[1], c.left[1])], right: [Math.max(out.right[0], c.right[0]), Math.min(out.right[1], c.right[1])] } : c;
  }
  return out;
}

/* tratti del deviatoio sui due binari (0.6.2, per colorarne le rotaie): sul corretto dal G.E. ai giunti d'uscita, sul
   deviato dal G.E. al giunto d'uscita del deviato, se il deviato passa per tutti e due (entro 5 cm).
   → { main: [u0, u1], branch: [u0, u1] | null } con u0 < u1, o null se il tipo non c'è */
export function turnoutSpans(Tm, to, Tb = null, ixB = null) {
  const g = TO.turnoutGeom(to.key, to.side), F = g && turnoutFrame(Tm, to);
  if (!F) return null;
  const L = Tm.H.length, uM = (x) => clamp(mainU(to, x), 0, L), span = (a, b) => [Math.min(a, b), Math.max(a, b)];
  let branch = null;
  if (Tb && ixB) {
    const a = C.projectOn(ixB, F.x, F.y), b = C.projectOn(ixB, ...toWorld(F, g.guD[0], g.guD[1]));
    if (a.d < 0.05 && b.d < 0.05 && Math.abs(b.u - a.u) > 1) branch = span(a.u, b.u);
  }
  return { main: span(uM(0), uM(g.len)), branch };
}

/* ---- aghi (tappa 5) ------------------------------------------------------------------------------------------- */
const GH = TC.GAUGE_HALF;
/* il lato di un binario (sinistra / destra nel suo verso) che sta dal lato ys del deviatoio (+1 = a sinistra guardando
   dal G.E. verso il cuore); same = il binario va dal G.E. verso il cuore (corretto con dir > 0, deviato che comincia
   nel G.E.) */
const sideOf = (ys, same) => ((ys > 0) === same ? "left" : "right");

/* Gli aghi del deviatoio sui due binari. L'ago dritto sta sul corretto dal lato del deviato, l'ago curvo sul deviato dal
   lato opposto (track-turnouts turnoutBlades: punta e tallone dal G.E.). Le rotaie lasciano loro il posto:
   - corretto, lato del deviato: niente rotaia dal G.E. al tallone dell'ago dritto. Fino alla punta c'è solo il contrago
     curvo, cioè la rotaia del deviato dal G.E.; dalla punta al tallone l'ago dritto;
   - deviato, lato opposto: la rotaia comincia al tallone dell'ago curvo; fino lì c'è l'ago, e prima della punta il
     contrago dritto, cioè la rotaia del corretto.
   Le controrotaie stanno di fronte al cuore, contro le rotaie esterne: sul corretto quella dal lato opposto al deviato,
   sul deviato quella dal lato del deviato, da checks.main / checks.branch dalla PMC (sul deviato dal piede della PMC sul
   suo asse).
   Serve il deviato che comincia (o finisce) nel G.E. (ixB = C.trackIndex del deviato) → null altrimenti.
   → { bl, F, to, ixB, atStart, main: { side, gap }, branch: { side, gap } (buchi [u0, u1] delle rotaie), straight /
       curved: { T: "main" | "branch", side, u0 (punta), u1 (tallone), stock: lato del contrago nel binario dell'altro },
       checks: { main / branch: { T, side, u0, u1, L } } */
export function turnoutCuts(Tm, to, Tb, ixB) {
  const g = TO.turnoutGeom(to.key, to.side), bl = g && g.blades, F = bl && Tb && ixB && turnoutFrame(Tm, to);
  if (!F) return null;
  const r = C.projectOn(ixB, F.x, F.y), Lb = Tb.H.length, L = Tm.H.length;
  if (!(r.d < 0.05)) return null;
  const atStart = r.u < 0.5, atEnd = r.u > Lb - 0.5;
  if (!atStart && !atEnd) return null;
  const dirB = atStart ? 1 : -1, sideM = sideOf(g.sg, to.dir > 0), sideB = sideOf(-g.sg, atStart), sB = sideB === "left" ? 1 : -1;
  // x (riferimento del deviatoio) della faccia attiva dell'ago curvo alla progressiva u del deviato, e il contrario
  const xB = (u) => { const f = C.trackFrame(Tb, u); return toLocal(F, f.x + sB * GH * f.nx, f.y + sB * GH * f.ny)[0]; };
  const uB = (x) => { let u = clamp(r.u + dirB * x, 0, Lb); for (let k = 0; k < 8; k++) u = clamp(u + dirB * (x - xB(u)), 0, Lb); return u; };
  const uM = (x) => clamp(mainU(to, x), 0, L), span = (a, b) => [Math.min(a, b), Math.max(a, b)];
  const c1 = uB(bl.curved.ta), ck = g.checks, pB = ck && C.projectOn(ixB, ...toWorld(F, g.pmc, g.sg * GH));
  const checks = ck && {
    main: { T: "main", side: sideOf(-g.sg, to.dir > 0), u0: uM(g.pmc + ck.main[0]), u1: uM(g.pmc + ck.main[1]), L: ck.L },
    branch: { T: "branch", side: sideOf(g.sg, atStart), u0: clamp(pB.u + dirB * ck.branch[0], 0, Lb), u1: clamp(pB.u + dirB * ck.branch[1], 0, Lb), L: ck.L },
  };
  return {
    bl, F, to, ixB, atStart, checks,
    main: { side: sideM, gap: span(uM(0), uM(bl.straight.ta)) },
    branch: { side: sideB, gap: span(r.u, c1) },
    // il contrago dell'ago dritto è la rotaia del deviato dal lato del deviato, quello dell'ago curvo la rotaia del
    // corretto dal lato opposto
    straight: { T: "main", side: sideM, u0: uM(bl.straight.pra), u1: uM(bl.straight.ta), stock: sideOf(g.sg, atStart) },
    curved: { T: "branch", side: sideB, u0: uB(bl.curved.pra), u1: c1, stock: sideOf(-g.sg, to.dir > 0) },
  };
}

/* dove comincia la rotaia sinistra (contorno P nel riferimento del piano del ferro) dal lato del binario alla quota b:
   la a più piccola della sezione orizzontale (la rotaia è convessa in orizzontale: fungo, anima, suola) */
function gaugeSideAt(P, b) {
  let a = Infinity;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], q = P[(i + 1) % P.length];
    if (p[1] === b) a = Math.min(a, p[0]);
    else if ((p[1] - b) * (q[1] - b) < 0) a = Math.min(a, p[0] + ((b - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
  }
  return a;
}
/* la sezione dell'ago: U = il profilo della rotaia del lato side (in coordinate della sinistra) coi lati spezzati alle
   quote dei vertici del contrago, così tagliato segue il suo contorno vertice per vertice, senza corde che ci entrano;
   lim = per ogni vertice il limite verso il contrago quando la faccia attiva dell'ago sta sulla sua (d = 0): il contorno
   del contrago dal lato del binario alla stessa quota; sopra la quota dello scartamento la verticale della faccia attiva
   (lo spigolo arrotondato del contrago si allontana, e la corona dell'ago non deve salire sulla sua). Ago e contrago
   stanno sullo stesso piano del ferro, inclinati 1:20 tutti e due: il contrago è il profilo spostato in orizzontale */
const SEC_CACHE = new Map();
function bladeSection(rail, side, chord) {
  const key = rail + "|" + side + "|" + chord;
  if (!SEC_CACHE.has(key)) {
    const sh = TC.railShape(rail, chord), s = side === "left" ? 1 : -1, U0 = sh[side].map(([a, b]) => [s * a, b]), yg = -TC.GAUGE_DEPTH;
    const H = [...new Set(sh.left.map((p) => p[1]).filter((y) => y < yg))], U = [];
    U0.forEach((p, i) => {
      const q = U0[(i + 1) % U0.length], cut = H.filter((y) => (y - p[1]) * (y - q[1]) < 0).map((y) => (y - p[1]) / (q[1] - p[1])).sort((a, b) => a - b);
      U.push(p, ...cut.map((t) => [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]));
    });
    SEC_CACHE.set(key, { s, U, lim: U.map(([, y]) => (y > yg ? GH : gaugeSideAt(sh.left, y))) });
  }
  return SEC_CACHE.get(key);
}
/* la sezione dell'ago a distanza d (in orizzontale) dal contrago: i vertici che entrerebbero nel contrago spostato di d
   si fermano sul suo contorno. In punta l'ago è una lama larga d a ogni quota (fungo, anima, suola); è intero quando d
   supera la sua larghezza */
export const bladeProfile = (rail, side, d, chord = 0.002) => {
  const S = bladeSection(rail, side, chord), n = S.U.length;
  const Q = S.U.map(([x, y], i) => [Math.min(x, S.lim[i] + d), y]), cut = S.U.map(([x], i) => x > S.lim[i] + d);
  // 0.6.4: un tratto tagliato sta sul contorno del contrago spostato di d, un punto per quota: dall'ingresso all'uscita la
  // quota va in un verso solo. Il contorno dell'ago che sale sulla corona del fungo e ridiscende, schiacciato sulla
  // verticale, faceva una pinna di spessore nullo (volume giusto, ma ACIS la rifiuta: il DXF). I punti che tornerebbero
  // indietro restano sul precedente
  const k0 = cut.findIndex((c, i) => c && !cut[(i + n - 1) % n]);
  if (k0 >= 0) for (let s = 0; s < n;) {
    const i0 = (k0 + s) % n;
    if (!cut[i0] || cut[(i0 + n - 1) % n]) { s++; continue; }
    const run = [];
    for (let k = i0; cut[k] && run.length < n; k = (k + 1) % n) run.push(k);
    const down = Q[run[run.length - 1]][1] <= Q[run[0]][1];
    for (let j = 1; j < run.length; j++) { const p = Q[run[j - 1]], q = Q[run[j]]; if (down ? q[1] > p[1] : q[1] < p[1]) Q[run[j]] = p.slice(); }
    s += run.length;
  }
  return Q.map(([x, y]) => [S.s * x, y]);
};
/* distanza della faccia attiva dell'ago (il punto E, N) da quella del suo contrago, misurata sul binario del contrago
   (lato stock): l'ago curvo dal corretto, l'ago dritto dal deviato */
function stockGap(Tm, cuts, which, E, N) {
  const c = cuts[which], s = c.stock === "left" ? 1 : -1;
  if (which === "curved") {
    const x = toLocal(cuts.F, E, N)[0], f = C.trackFrame(Tm, clamp(mainU(cuts.to, x), 0, Tm.H.length));
    return GH - s * ((E - f.x) * f.nx + (N - f.y) * f.ny);
  }
  const p = C.projectOn(cuts.ixB, E, N);
  return GH - s * p.lat;
}
/* solidi degli aghi (coordinate del mondo), dalla punta al tallone: l'ago dritto lungo il corretto, quello curvo lungo il
   deviato, col profilo della rotaia del loro binario tagliato contro il contrago (bladeProfile). La distanza d dal
   contrago è quella vera fra le rotaie dei due binari (stockGap: col deviato dei LandXML è a meno di 1 mm da quella del
   tracciato RFI), così l'ago non entra nel contrago; al tallone l'ago è intero e combacia con la rotaia che segue.
   cuts = turnoutCuts; rails = { main, branch } (tipi di rotaia).
   → [{ which: "straight" | "curved", T, side, rail, u0, u1, pos, idx }] */
export function bladeSolids(Tm, Tb, cuts, rails, step = 0.25, chord = 0.002) {
  const out = [];
  for (const which of ["straight", "curved"]) {
    const c = cuts[which], T = c.T === "main" ? Tm : Tb, rail = rails[c.T], s = c.side === "left" ? 1 : -1;
    const n = Math.max(2, Math.ceil(Math.abs(c.u1 - c.u0) / step) + 1), rings = [];
    let cap0 = null, cap1 = null;
    for (let i = 0; i < n; i++) {
      const u = c.u0 + ((c.u1 - c.u0) * i) / (n - 1), R = TC.railFrame(T, u);
      const d = stockGap(Tm, cuts, which, R.f.x + s * GH * R.f.nx, R.f.y + s * GH * R.f.ny);
      const Q = bladeProfile(rail, c.side, Math.max(0, d), chord);
      rings.push(Q.map(([a, b]) => TC.rf3(R, a, b)));
      if (i === 0) cap0 = Q;
      cap1 = Q;
    }
    out.push({ which, T: c.T, side: c.side, rail, u0: c.u0, u1: c.u1, ...TC.sweepRings(rings, cap0, cap1) });
  }
  return out;
}

/* solidi delle controrotaie (coordinate del mondo): la sezione CHECK_PROFILE estrusa lungo la rotaia esterna del suo
   binario, alla gola checkGap (85 ai capi, 65 a 150 mm, 40 al centro) dalla faccia attiva; sezioni ai capi delle
   rastremazioni e ogni step metri. cuts = turnoutCuts → [{ which: "main" | "branch", T, side, u0, u1, pos, idx }] */
export function checkSolids(Tm, Tb, cuts, step = 0.25) {
  const out = [];
  if (!cuts || !cuts.checks) return out;
  for (const which of ["main", "branch"]) {
    const c = cuts.checks[which], T = which === "main" ? Tm : Tb, s = c.side === "left" ? 1 : -1, L = c.L, taper = (L - 0.95 - 0.3) / 2;
    const ts = new Set([0, 0.15, 0.15 + taper, L - 0.15 - taper, L - 0.15, L]);
    for (let t = step; t < L - 1e-9; t += step) ts.add(t);
    const rings = [];
    let cap0 = null, cap1 = null;
    for (const t of [...ts].sort((a, b) => a - b)) {
      const R = TC.railFrame(T, c.u0 + ((c.u1 - c.u0) * t) / L), gw = TO.checkGap(L, t);
      const Q = TO.CHECK_PROFILE.map(([a, b]) => [s * (GH - (a / 1000 + gw - 0.04)), b / 1000]);
      rings.push(Q.map(([a, b]) => TC.rf3(R, a, b)));
      if (!cap0) cap0 = Q;
      cap1 = Q;
    }
    out.push({ which, T: which, side: c.side, u0: c.u0, u1: c.u1, ...TC.sweepRings(rings, cap0, cap1) });
  }
  return out;
}

/* prisma da un poligono (riferimento del deviatoio, triangolato lì) portato nel mondo con F; zTop / zBot per vertice */
function prism(F, poly, zTop, zBot) {
  const n = poly.length, tri = TC.earClip(poly), pos = [], idx = [];
  let area = 0;
  for (let i = 0; i < n; i++) { const p = poly[i], q = poly[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; }
  for (const zs of [zBot, zTop]) poly.forEach((p, i) => { const [E, N] = toWorld(F, p[0], p[1]); pos.push(E, N, zs[i]); });
  for (let k = 0; k < tri.length; k += 3) {
    const [a, b, c] = area > 0 ? [tri[k], tri[k + 1], tri[k + 2]] : [tri[k], tri[k + 2], tri[k + 1]];
    idx.push(n + a, n + b, n + c, c, b, a);
  }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n, [p, q] = area > 0 ? [i, j] : [j, i]; idx.push(p, q, n + q, p, n + q, n + p); }
  return { pos: Float64Array.from(pos), idx: Uint32Array.from(idx) };
}

/* solidi del deviatoio, coordinate del mondo. cfg = regole dell'armamento del corretto al G.E. (rotaia e traversa:
   letto del ballast e piano fra le traverse).
   - bearers: i traversoni come un solo solido (parallelepipedi larghi w, alti BEARER.h, orizzontali, la faccia sopra
     BEARER.top sotto il piano del ferro del corretto al loro centro); boxes: gli stessi uno per uno (0.6.4, per
     l'export): { n, c: [E, N], ax: [x, y] (asse), len, w, z0, z1 (base e faccia di sopra), at (x del centro dal G.E.) };
   - plain: le traverse «F» del piano di posa (RFI 230, lunghe 2,30) come pose per le istanze della traversa (origine
     al centro della base, x lungo la traversa, z in alto), il numero n, at e len;
   - slab: il ballast fra i traversoni, dal letto delle traverse del corretto al piano fra le traverse. Il contorno
     passa per i capi dei traversoni: sopra quelli dal lato opposto al deviato dei traversoni che attraversano il
     corretto, sotto quelli dal lato del deviato dei traversoni che attraversano il deviato; mezzo traversone prima del
     primo e dopo gli ultimi.
   → { zone, bearers: { pos, idx }, boxes, plain, slab: { pos, idx }, nB (traversoni), cap: { poly (contorno del
       ballast nel riferimento del deviatoio), top (sua faccia dal piano del ferro del corretto) } } o null */
export function turnoutSolids(T, to, cfg, plainType = "RFI230") {
  const Z = bearerZone(T, to);
  if (!Z) return null;
  const F = Z.F, sl = TC.sleeperGeom(cfg.sleeper), bed = TC.sleeperBottom(cfg), crib = bed + sl.hMid;
  const fBot = TC.sleeperBottom({ ...cfg, sleeper: plainType });
  const pos = [], idx = [], plain = [], boxes = [];
  let nB = 0;
  for (const r of Z.rects) {
    const c = toWorld(F, r.c[0], r.c[1]), z = Z.zAt(r.c[0]), ax = r.ux * F.c - r.uy * F.s, ay = r.ux * F.s + r.uy * F.c;
    if (r.plain) { plain.push({ n: r.n, o: [c[0], c[1], z + fBot], x: [ax, ay, 0], y: [-ay, ax, 0], z: [0, 0, 1], at: r.c[0], len: r.len }); continue; }
    const z0 = z - TO.BEARER.top - TO.BEARER.h, z1 = z - TO.BEARER.top;
    TC.pushBox(pos, idx, c, ax, ay, r.len, r.w, z0, z1);
    boxes.push({ n: r.n, c, ax: [ax, ay], len: r.len, w: r.w, z0, z1, at: r.c[0] });
    nB++;
  }
  // contorno del ballast fra i traversoni. Delle traverse «F» contano solo quelle in coda, dopo l'ultimo traversone: nella
  // metà di una comunicazione (0.6.3) ci sono anche quelle dell'altro binario prima dei traversoni lunghi, e il contorno
  // andrebbe a zig-zag fra i loro capi e quelli dei traversoni (lì c'è il ballast dell'altro binario)
  const crossMain = (r) => r.p1[1] * r.p2[1] < 0, lastB = Math.max(...Z.rects.filter((r) => !r.plain).map((r) => Math.max(r.p1[0], r.p2[0])));
  const tail = (r) => Math.min(r.p1[0], r.p2[0]) > lastB;
  const up = Z.rects.filter((r) => !r.plain || (crossMain(r) && tail(r))).sort((a, b) => a.p1[0] - b.p1[0]);
  const dn = Z.rects.filter((r) => !r.plain || (!crossMain(r) && tail(r))).sort((a, b) => a.p2[0] - b.p2[0]);
  let slab = null, cap = null;
  if (up.length && dn.length) {
    const u0 = up[0], uN = up[up.length - 1], d0 = dn[0], dN = dn[dn.length - 1];
    const poly = [[d0.p2[0] - d0.w / 2, d0.p2[1]], [u0.p1[0] - u0.w / 2, u0.p1[1]], ...up.map((r) => r.p1), [uN.p1[0] + uN.w / 2, uN.p1[1]]];
    // le ultime «F» del corretto e del deviato: anche i loro capi verso l'altro binario (quella del deviato può stare
    // oltre quella del corretto, come nel 170/0,12)
    if (uN.plain) poly.push([uN.p2[0] + uN.w / 2, uN.p2[1]]);
    if (dN.plain) poly.push([dN.p1[0] + dN.w / 2, dN.p1[1]]);
    poly.push([dN.p2[0] + dN.w / 2, dN.p2[1]], ...dn.slice().reverse().map((r) => r.p2));
    const clean = poly.filter((p, i) => { const q = poly[(i + poly.length - 1) % poly.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
    const zs = clean.map((p) => Z.zAt(p[0]));
    slab = prism(F, clean, zs.map((z) => z + crib), zs.map((z) => z + bed - 0.02));
    cap = { poly: clean, top: crib };
  }
  return { zone: Z, bearers: { pos: Float64Array.from(pos), idx: Uint32Array.from(idx) }, boxes, plain, slab, nB, cap };
}

/* ---- export (tappa 4, 0.6.4) ------------------------------------------------------------------------------------- */
/* il deviatoio pezzo per pezzo per l'IFC e il DXF (coordinate del mondo). T = il corretto, so = turnoutSolids,
   parts = aghi e controrotaie (bladeSolids + checkSolids, [] se il deviato non parte dal G.E.), info = { name (del
   deviatoio, per i Pset), main, branch (nomi dei binari) }.
   → { vals (psetValues «turnout»), bearers: [{ …boxes, h, sta, vol, kg, o (centro della base) }], plain: [{ …plain,
       sta, vol, kg, type }], slab: { pos, idx, vol } | null, blades: [{ which: "straight" | "curved", T, side, rail,
       u0, u1, pos, idx, len }], checks: [{ which: "main" | "branch", T, side, u0, u1, pos, idx, len }] }; null se il tipo
       non c'è. sta = progressiva del corretto (quella del file) al centro; il calcestruzzo a CONCRETE_KG_M3, le «F»
       con la massa della loro scheda */
export function turnoutExport(T, to, so, parts = [], info = {}, plainType = "RFI230") {
  const g = TO.turnoutGeom(to.key, to.side), F = g && so && turnoutFrame(T, to);
  if (!F) return null;
  const s0 = T.s0 || 0, L = T.H.length, sta = (x) => s0 + clamp(mainU(to, x), 0, L), qF = TC.sleeperQty(plainType);
  const bearers = so.boxes.map((b) => { const h = b.z1 - b.z0, vol = b.len * b.w * h; return { ...b, h, sta: sta(b.at), vol, kg: vol * K.CONCRETE_KG_M3, o: [b.c[0], b.c[1], b.z0] }; });
  const plain = so.plain.map((p) => ({ ...p, sta: sta(p.at), vol: qF.vol, kg: qF.kg, type: plainType }));
  const slab = so.slab ? { ...so.slab, vol: TC.meshVolume(so.slab.pos, so.slab.idx) } : null;
  const len = (p) => Math.abs(p.u1 - p.u0);
  const blades = parts.filter((p) => p.which === "straight" || p.which === "curved").map((p) => ({ ...p, len: len(p) }));
  const checks = parts.filter((p) => p.which === "main" || p.which === "branch").map((p) => ({ ...p, len: len(p) }));
  const vals = {
    name: info.name || `${to.key} ${to.side}`, key: to.key, side: to.side, fs: g.fs, main: info.main ?? null, branch: info.branch ?? null,
    sta: sta(0), len: g.len, E: F.x, N: F.y, nB: bearers.length, nF: plain.length,
    volC: bearers.reduce((a, b) => a + b.vol, 0) + plain.length * qF.vol, vol: slab ? slab.vol : 0, com: g.com ? g.com.i : null,
  };
  return { vals, bearers, plain, slab, blades, checks };
}

/* tetto del ballast dei binari sotto i deviatoi (0.6.2): dentro il contorno del ballast fra i traversoni il ballast di
   ogni binario resta 1 mm sotto la sua faccia (il piano fra le traverse del corretto). Serve dove il deviato ha un
   profilo suo che sale sopra il corretto (Ponte San Pietro, B1 al cuore del deviatoio BA → B1: +16 mm) e dove la spalla
   del corretto passa sopra i traversoni lunghi (170/0,12 su B3): quel ballast copriva i traversoni, da vicino sì e da
   lontano no (prova dell'utente: «a seconda di come muovo la telecamera compaiono o scompaiono le traverse»).
   Vale anche a meno di margin dal contorno: i capi della sezione del ballast di un binario possono cadere appena fuori dai
   traversoni (B1 a 40 m dal G.E.: la traversa arriva a 1,20 m dall'asse, il traversone a 1,14) e, fra un capo abbassato
   e uno no, la faccia saliva in diagonale sopra i traversoni. Le spalle (la cresta sta 0,57 m oltre la testata) restano.
   sols = [turnoutSolids(...)] → capAt(E, N) per track-core ballastSolids: quota massima o null fuori dai deviatoi;
   null se non ci sono deviatoi */
export function ballastCap(sols, margin = 0.25) {
  const S = sols.filter((s) => s && s.cap);
  if (!S.length) return null;
  const inPoly = (P, x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const [xi, yi] = P[i], [xj, yj] = P[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
  const nearPoly = (P, x, y) => {
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const [ax, ay] = P[j], dx = P[i][0] - ax, dy = P[i][1] - ay, L2 = dx * dx + dy * dy, t = L2 > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / L2, 0, 1) : 0;
      if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < margin) return true;
    }
    return false;
  };
  return (E, N) => {
    for (const s of S) {
      const Z = s.zone;
      if (E < Z.box[0] - margin || E > Z.box[2] + margin || N < Z.box[1] - margin || N > Z.box[3] + margin) continue;
      const [x, y] = toLocal(Z.F, E, N);
      if (inPoly(s.cap.poly, x, y) || nearPoly(s.cap.poly, x, y)) return Z.zAt(x) + s.cap.top - 0.001;
    }
    return null;
  };
}
