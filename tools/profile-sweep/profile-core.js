/* =========================================================================
   Sviluppo profili (Profile Sweep) — motore puro, tool 17 di viewifc.com
   Autore: Alessandro Perugini — BIM Coordinator. Licenza AGPL-3.0.

   Niente DOM, niente three.js: si prova in Node (test/test_profile_core.js).

   Fase 1 — l'asse 3D:
   - polilinea della PIANTA (anche con archi: bulge) → asse con progressiva,
     punto e tangente in ogni s;
   - polilinea del PROFILO disegnata in un CAD → coppie (progressiva, quota)
     con la taratura del disegno: origine delle progressive, scala delle
     lunghezze, piano di confronto ed esagerazione verticale (10:1 nella
     prassi italiana, lunghezze 1:1000 e altezze 1:100). Più pezzi si
     uniscono in ordine di progressiva; un pezzo disegnato al contrario si
     gira; i salti verticali (due vertici alla stessa progressiva) restano;
   - ANCORAGGI fra le due progressive: coppie (p in pianta, q nel profilo),
     lineari fra una coppia e l'altra. La proposta automatica accoppia i
     vertici della pianta con quelli del profilo (sono quasi sempre gli
     stessi punti del rilievo): catena più lunga di coppie in cui le distanze
     fra coppie consecutive tornano, con i salti di progressiva dove i
     vertici non hanno corrispondenza. Sul T2 dell'utente ritrova le coppie
     del CSV di riferimento (test);
   - ASSE 3D: unione dei vertici della pianta (quota letta sul profilo) e di
     quelli del profilo (punto letto sulla pianta).
   ========================================================================= */

const EPS = 1e-9;

/* -------------------------------------------------------------------------
   Polilinee: { layer, pts: [{ x, y, b }], closed }
   b = bulge del lato che PARTE dal vertice: tan(θ/4), θ > 0 antiorario.
   ------------------------------------------------------------------------- */

/** Arco di un lato con bulge: centro, raggio, angolo iniziale, ampiezza (con segno), lunghezza. */
export function bulgeArc(x0, y0, x1, y1, b) {
  const dx = x1 - x0, dy = y1 - y0, c = Math.hypot(dx, dy);
  if (c < EPS || Math.abs(b) < EPS) return null;
  const sweep = 4 * Math.atan(b);
  const r = c * (1 + b * b) / (4 * Math.abs(b));
  const d = c * (1 - b * b) / (4 * b);              // dal punto medio al centro, sulla normale sinistra della corda
  const cx = (x0 + x1) / 2 - dy / c * d, cy = (y0 + y1) / 2 + dx / c * d;
  return { cx, cy, r, a0: Math.atan2(y0 - cy, x0 - cx), sweep, len: r * Math.abs(sweep) };
}

/** Passo angolare perché la freccia di un arco di raggio r resti entro tol. */
export function arcStep(r, tol) {
  const c = 1 - tol / Math.max(r, tol);
  return c <= -1 ? Math.PI : Math.max(2 * Math.acos(Math.max(-1, Math.min(1, c))), 1e-4);
}

/** Polilinea girata (vertici al contrario, bulge di segno opposto sul lato che ora parte dall'altro capo). */
export function reversePoly(poly) {
  const p = poly.pts, n = p.length, out = [];
  for (let i = n - 1; i >= 0; i--) {
    const q = { x: p[i].x, y: p[i].y, b: i > 0 ? -(p[i - 1].b || 0) : 0 };
    if (p[i].R > 0) q.R = p[i].R;                         // il raccordo resta sul suo vertice (0.12)
    out.push(q);
  }
  return { ...poly, pts: out };
}

/** Punti di una polilinea con gli archi spezzati (freccia ≤ tol): [{x, y, v}] con v = indice del vertice o -1. */
export function polyPoints(poly, tol = 0.01) {
  const p = poly.pts, out = [];
  for (let i = 0; i < p.length; i++) {
    out.push({ x: p[i].x, y: p[i].y, v: i });
    if (i === p.length - 1) break;
    const a = bulgeArc(p[i].x, p[i].y, p[i + 1].x, p[i + 1].y, p[i].b || 0);
    if (!a) continue;
    const n = Math.ceil(Math.abs(a.sweep) / arcStep(a.r, tol));
    for (let k = 1; k < n; k++) {
      const t = a.a0 + a.sweep * k / n;
      out.push({ x: a.cx + a.r * Math.cos(t), y: a.cy + a.r * Math.sin(t), v: -1 });
    }
  }
  return out;
}

/** Lunghezza vera di una polilinea (archi compresi). */
export function polyLength(poly) {
  const p = poly.pts;
  let L = 0;
  for (let i = 0; i + 1 < p.length; i++) {
    const a = bulgeArc(p[i].x, p[i].y, p[i + 1].x, p[i + 1].y, p[i].b || 0);
    L += a ? a.len : Math.hypot(p[i + 1].x - p[i].x, p[i + 1].y - p[i].y);
  }
  return L;
}

/* -------------------------------------------------------------------------
   Asse in pianta
   ------------------------------------------------------------------------- */

/**
 * Asse da una polilinea di pianta. I vertici doppi (lato < 1 mm) si tolgono.
 * Ritorna { segs, length, vtx: [{ s, x, y }], arcs }; ogni seg:
 *  - linea: { t: "L", s0, len, x0, y0, x1, y1, ux, uy }
 *  - arco:  { t: "A", s0, len, x0, y0, x1, y1, cx, cy, r, a0, sweep }
 */
export function planAxis(poly, { reverse = false } = {}) {
  let src = reverse ? reversePoly(poly) : poly;
  const pts = [];
  for (const q of src.pts) {
    const last = pts[pts.length - 1];
    if (last && Math.hypot(q.x - last.x, q.y - last.y) < 1e-3) { last.b = q.b || 0; continue; }
    pts.push({ x: q.x, y: q.y, b: q.b || 0 });
  }
  if (pts.length < 2) throw new Error("planAxis: servono almeno due vertici distinti");
  const segs = [], vtx = [{ s: 0, x: pts[0].x, y: pts[0].y }];
  let s = 0, arcs = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i], q = pts[i + 1];
    const a = bulgeArc(p.x, p.y, q.x, q.y, p.b);
    if (a) {
      segs.push({ t: "A", s0: s, len: a.len, x0: p.x, y0: p.y, x1: q.x, y1: q.y, cx: a.cx, cy: a.cy, r: a.r, a0: a.a0, sweep: a.sweep });
      s += a.len; arcs++;
    } else {
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      segs.push({ t: "L", s0: s, len, x0: p.x, y0: p.y, x1: q.x, y1: q.y, ux: (q.x - p.x) / len, uy: (q.y - p.y) / len });
      s += len;
    }
    vtx.push({ s, x: q.x, y: q.y });
  }
  return { segs, length: s, vtx, arcs };
}

function segIndex(axis, s) {
  const g = axis.segs;
  let lo = 0, hi = g.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (g[m].s0 <= s) lo = m; else hi = m - 1; }
  return lo;
}

/** Punto e tangente sull'asse alla progressiva s (oltre i capi prosegue in retta sulla tangente). */
export function planAt(axis, s) {
  const g = axis.segs[segIndex(axis, s)];
  const u = s - g.s0;
  if (g.t === "L") return { x: g.x0 + g.ux * u, y: g.y0 + g.uy * u, tx: g.ux, ty: g.uy };
  const dir = Math.sign(g.sweep);
  const uc = Math.max(0, Math.min(g.len, u)), t = g.a0 + dir * uc / g.r;
  let x = g.cx + g.r * Math.cos(t), y = g.cy + g.r * Math.sin(t);
  const tx = -Math.sin(t) * dir, ty = Math.cos(t) * dir;
  if (u !== uc) { x += tx * (u - uc); y += ty * (u - uc); }
  return { x, y, tx, ty };
}

/** Punti dell'asse con gli archi spezzati (freccia ≤ tol): [{ s, x, y, k }] — k "P" vertice, "A" punto d'arco. */
export function planPoints(axis, tol = 0.01) {
  const out = [{ s: 0, x: axis.vtx[0].x, y: axis.vtx[0].y, k: "P" }];
  for (const g of axis.segs) {
    if (g.t === "A") {
      const n = Math.ceil(Math.abs(g.sweep) / arcStep(g.r, tol));
      for (let k = 1; k < n; k++) { const s = g.s0 + g.len * k / n, p = planAt(axis, s); out.push({ s, x: p.x, y: p.y, k: "A" }); }
    }
    out.push({ s: g.s0 + g.len, x: g.x1, y: g.y1, k: "P" });
  }
  return out;
}

/* -------------------------------------------------------------------------
   Profilo
   ------------------------------------------------------------------------- */

/** Taratura del disegno del profilo: s = s0 + (X − x0)·sx ; z = z0 + (Y − y0)/k. */
export const DEFAULT_CAL = Object.freeze({ x0: 0, s0: 0, sx: 1, y0: 0, z0: 0, k: 1 });

/** Taratura da due punti noti del disegno: (X1,Y1)→(s1,z1), (X2,Y2)→(s2,z2). Servono progressive e quote diverse. */
export function calFromPoints(a, b) {
  const dX = b.X - a.X, dY = b.Y - a.Y, ds = b.s - a.s, dz = b.z - a.z;
  if (Math.abs(dX) < EPS || Math.abs(ds) < EPS || Math.abs(dY) < EPS || Math.abs(dz) < EPS) return null;
  return { x0: a.X, s0: a.s, sx: ds / dX, y0: a.Y, z0: a.z, k: dY / dz };
}

export const calS = (cal, X) => cal.s0 + (X - cal.x0) * cal.sx;
export const calZ = (cal, Y) => cal.z0 + (Y - cal.y0) / cal.k;

/**
 * Linea di profilo da uno o più pezzi di polilinea disegnati nel CAD.
 * Gli archi si spezzano nel disegno (prima della taratura: con l'esagerazione
 * un arco disegnato non è un arco vero). Ogni pezzo si orienta per progressiva
 * crescente; i pezzi si uniscono in ordine; i punti che tornano indietro si
 * scartano. Due vertici alla stessa progressiva (salto, pozzetto) restano.
 * Ritorna { pts: [{ s, z, v }], pieces, gaps: [{ s0, s1, dz }], dropped, s0, s1, zMin, zMax }
 *   v = true sui vertici veri (non sui punti d'arco).
 */
export function profileLine(polys, cal = DEFAULT_CAL, { tol = 0.005 } = {}) {
  const pieces = [];
  for (const poly of polys) {
    const raw = polyPoints(poly, tol).map((p) => ({ s: calS(cal, p.x), z: calZ(cal, p.y), v: p.v >= 0 }));
    if (raw.length < 2) continue;
    if (raw[raw.length - 1].s < raw[0].s) raw.reverse();
    pieces.push(raw);
  }
  if (!pieces.length) throw new Error("profileLine: nessuna polilinea utile");
  pieces.sort((a, b) => a[0].s - b[0].s);
  const pts = [], gaps = [];
  let dropped = 0;
  for (const pc of pieces) {
    for (let i = 0; i < pc.length; i++) {
      const p = pc[i], last = pts[pts.length - 1];
      if (last) {
        if (p.s < last.s - 1e-6) { dropped++; continue; }
        if (i === 0 && p.s > last.s + 1e-6) gaps.push({ s0: last.s, s1: p.s, dz: p.z - last.z });
        if (Math.abs(p.s - last.s) <= 1e-6 && Math.abs(p.z - last.z) <= 1e-6) continue;
        if (Math.abs(p.s - last.s) <= 1e-6) p.s = last.s;
      }
      pts.push({ s: p.s, z: p.z, v: p.v });
    }
  }
  let zMin = Infinity, zMax = -Infinity;
  for (const p of pts) { if (p.z < zMin) zMin = p.z; if (p.z > zMax) zMax = p.z; }
  return { pts, pieces: pieces.length, gaps, dropped, s0: pts[0].s, s1: pts[pts.length - 1].s, zMin, zMax };
}

/** Quota del profilo a progressiva q (lineare). Su un salto: side > 0 la quota a valle, altrimenti a monte. Fuori → NaN. */
export function zAt(prof, q, side = 1) {
  const p = prof.pts, n = p.length;
  if (q < p[0].s - 1e-6 || q > p[n - 1].s + 1e-6) return NaN;
  q = Math.min(Math.max(q, p[0].s), p[n - 1].s);     // il millesimo di mm degli arrotondamenti sui capi
  let lo = 0, hi = n - 1;                            // ultimo indice con s ≤ q
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p[m].s <= q + 1e-9) lo = m; else hi = m - 1; }
  if (Math.abs(p[lo].s - q) <= 1e-9) {               // su un vertice (o su un salto: più vertici alla stessa s)
    if (side > 0) return p[lo].z;
    while (lo > 0 && Math.abs(p[lo - 1].s - q) <= 1e-9) lo--;
    return p[lo].z;
  }
  const a = p[lo], b = p[lo + 1];
  return a.z + (b.z - a.z) * (q - a.s) / (b.s - a.s);
}

/** Progressive dei vertici veri del profilo, una sola per salto (per gli ancoraggi). */
export function profileVertexS(prof) {
  const out = [];
  for (const p of prof.pts) if (p.v && (!out.length || p.s - out[out.length - 1] > 1e-6)) out.push(p.s);
  return out;
}

/* -------------------------------------------------------------------------
   Linea di progetto modificata nel tool (0.11)
   Scelte dell'utente (2026-10-05): la linea modificata diventa dell'opera (il
   disegno resta com'è e «Torna al disegno» la ripristina); si modifica nella
   lastra del profilo trascinando i vertici e in una tabella (progressiva,
   quota, pendenza). Vertici [{ s, z }] in progressiva del PROFILO (q) e quota
   vera: gli ancoraggi restano validi e la taratura del disegno non la tocca
   più. s non decresce; più vertici alla stessa s sono un salto (canale,
   pozzetto) e in progressiva si spostano insieme.
   ------------------------------------------------------------------------- */

const SAME_S = 1e-6;
/* copia di un vertice del profilo: s, z e, se c'è, R del raccordo verticale (0.12) */
const cpV = (p) => (p.R > 0 ? { s: p.s, z: p.z, R: p.R } : { s: p.s, z: p.z });

/** Vertici modificabili di una linea di profilo (profileLine): tutti i punti, anche quelli degli archi spezzati. */
export const editPoints = (prof) => prof.pts.map((p) => ({ s: p.s, z: p.z }));

/** Linea di profilo (la forma di profileLine) dai vertici modificati; i doppi esatti si tolgono. */
export function profileFromPoints(pts) {
  if (!Array.isArray(pts)) throw new Error("profileFromPoints: vertici mancanti");
  const out = [];
  for (const p of pts) {
    if (!Number.isFinite(p.s) || !Number.isFinite(p.z)) throw new Error("profileFromPoints: vertice senza numeri");
    const last = out[out.length - 1];
    if (last && p.s < last.s - SAME_S) throw new Error("profileFromPoints: progressive che tornano indietro");
    const same = last && Math.abs(p.s - last.s) <= SAME_S;
    if (same && Math.abs(p.z - last.z) <= SAME_S) continue;
    out.push({ s: same ? last.s : p.s, z: p.z, v: p.v !== false });     // v: false = punto di un raccordo (0.12)
  }
  if (out.length < 2 || out[out.length - 1].s - out[0].s < SAME_S) throw new Error("profileFromPoints: servono due progressive diverse");
  let zMin = Infinity, zMax = -Infinity;
  for (const p of out) { if (p.z < zMin) zMin = p.z; if (p.z > zMax) zMax = p.z; }
  return { pts: out, pieces: 1, gaps: [], dropped: 0, s0: out[0].s, s1: out[out.length - 1].s, zMin, zMax, edited: true };
}

/** I vertici del salto di i (stessa s): [primo, ultimo] (i da solo se non sta su un salto). */
export function dropGroup(pts, i) {
  let a = i, b = i;
  while (a > 0 && Math.abs(pts[a - 1].s - pts[i].s) <= SAME_S) a--;
  while (b < pts.length - 1 && Math.abs(pts[b + 1].s - pts[i].s) <= SAME_S) b++;
  return [a, b];
}

/**
 * Sposta il vertice i: la quota solo lui, la progressiva tutto il suo salto,
 * fra i vertici vicini (almeno gap da ciascuno; gap 0 = può finire sulla
 * progressiva di un vicino e fare un salto). Ritorna { pts (copia), i, clamped }.
 */
export function editMove(pts, i, { s, z } = {}, { gap = 0.01 } = {}) {
  const out = pts.map(cpV);
  let clamped = false;
  if (Number.isFinite(s)) {
    const [a, b] = dropGroup(pts, i);
    const lo = a > 0 ? pts[a - 1].s + gap : -Infinity, hi = b < pts.length - 1 ? pts[b + 1].s - gap : Infinity;
    let v = s;
    if (lo > hi) v = pts[i].s;
    else if (v < lo) v = lo;
    else if (v > hi) v = hi;
    clamped = Math.abs(v - s) > 1e-9;
    for (let k = a; k <= b; k++) out[k].s = v;
  }
  if (Number.isFinite(z)) out[i].z = z;
  return { pts: out, i, clamped };
}

/**
 * Un vertice in più alla progressiva s. Dentro la linea sta sul lato che la
 * contiene (la geometria non cambia); prima o dopo i capi la allunga con la
 * pendenza del primo o dell'ultimo lato (in piano se quello è un salto). Sopra
 * un vertice che c'è già: null. Ritorna { pts (copia), i } (i = il nuovo).
 */
export function editInsert(pts, s) {
  const n = pts.length;
  if (!Number.isFinite(s) || n < 2 || pts.some((p) => Math.abs(p.s - s) <= SAME_S)) return null;
  const out = pts.map(cpV);
  const grade = (a, b) => (b.s - a.s > SAME_S ? (b.z - a.z) / (b.s - a.s) : 0);
  if (s < pts[0].s) { out.unshift({ s, z: pts[0].z + grade(pts[0], pts[1]) * (s - pts[0].s) }); return { pts: out, i: 0 }; }
  if (s > pts[n - 1].s) { out.push({ s, z: pts[n - 1].z + grade(pts[n - 2], pts[n - 1]) * (s - pts[n - 1].s) }); return { pts: out, i: n }; }
  let k = 1;
  while (pts[k].s < s) k++;
  const a = pts[k - 1], b = pts[k];
  out.splice(k, 0, { s, z: a.z + (b.z - a.z) * (s - a.s) / (b.s - a.s) });
  return { pts: out, i: k };
}

/** Toglie il vertice i (ne restano almeno due con progressive diverse): { pts (copia), i (il vertice scelto dopo) } o null. */
export function editRemove(pts, i) {
  if (pts.length <= 2 || i < 0 || i >= pts.length) return null;
  const out = pts.filter((_, k) => k !== i).map(cpV);
  if (out[out.length - 1].s - out[0].s < SAME_S) return null;
  return { pts: out, i: Math.min(i, out.length - 1) };
}

/**
 * Pendenze dei lati (dz / dp, p = progressiva in pianta con toP: lungo l'asse vero;
 * senza, in progressiva del profilo). Su un salto { drop: dz } invece del numero.
 */
export function editSlopes(pts, toP = (s) => s) {
  const out = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const dp = toP(pts[k + 1].s) - toP(pts[k].s), dz = pts[k + 1].z - pts[k].z;
    out.push(Math.abs(pts[k + 1].s - pts[k].s) <= SAME_S || !(Math.abs(dp) > SAME_S) ? { drop: dz } : dz / dp);
  }
  return out;
}

/** Pendenza g del lato k (dal vertice k al k + 1): si sposta la quota del k + 1, il k resta. Su un salto: null. */
export function editSetSlope(pts, k, g, toP = (s) => s) {
  if (k < 0 || k + 1 >= pts.length || !Number.isFinite(g)) return null;
  const dp = toP(pts[k + 1].s) - toP(pts[k].s);
  if (Math.abs(pts[k + 1].s - pts[k].s) <= SAME_S || !(Math.abs(dp) > SAME_S)) return null;
  return editMove(pts, k + 1, { z: pts[k].z + g * dp });
}

/** Valore tondo al passo dato (senza i decimali sporchi della virgola mobile). */
export const roundTo = (x, step) => (step > 0 ? Number((Math.round(x / step) * step).toFixed(Math.max(0, Math.ceil(-Math.log10(step)) + 2))) : x);

/* -------------------------------------------------------------------------
   Pianta modificata nel tool (0.11, seconda tappa)
   Scelte dell'utente (2026-10-06): vista 3D dall'alto + tabella; il profilo
   SEGUE i vertici (gli ancoraggi, le divisioni in tratti e le righe da/a
   stanno attaccati alla pianta: lato + frazione della sua lunghezza); gli
   archi restano (spostando i vertici l'arco tiene il suo angolo) e il raggio
   si scrive in tabella; asse da zero, DXF 2D, aggancio.
   Vertici [{ x, y, b }] nel verso dell'ASSE (b = bulge del lato che parte
   dal vertice, come nelle polilinee); la pagina li gira se la pianta è
   percorsa al contrario (reversePoly).
   ------------------------------------------------------------------------- */

/** Vertici dell'asse (planAxis) come polilinea nel suo verso: [{ x, y, b }], b dagli archi. */
/* copia di un vertice della pianta: x, y, b e, se c'è, R del raccordo al vertice (0.12) */
const cpP = (p) => (p.R > 0 ? { x: p.x, y: p.y, b: p.b || 0, R: p.R } : { x: p.x, y: p.y, b: p.b || 0 });
export function axisVertices(axis) {
  return axis.vtx.map((v, i) => {
    const g = axis.segs[i];
    return { x: v.x, y: v.y, b: g && g.t === "A" ? Math.tan(g.sweep / 4) : 0 };
  });
}

/** Sposta il vertice i (il lato che ne parte e quello che arriva tengono il loro bulge: gli archi il loro angolo). */
export function planMove(pts, i, { x, y }) {
  const out = pts.map(cpP);
  if (Number.isFinite(x)) out[i].x = x;
  if (Number.isFinite(y)) out[i].y = y;
  return out;
}

/**
 * Un vertice nuovo sul lato k (dal vertice k al k + 1) alla frazione t della
 * sua lunghezza: sulla retta, o sull'arco (che si divide in due archi dello
 * stesso cerchio). La geometria non cambia. Ritorna { pts, i } (i = il nuovo) o null.
 */
export function planInsert(pts, k, t) {
  if (k < 0 || k + 1 >= pts.length || !(t > 1e-9 && t < 1 - 1e-9)) return null;
  const out = pts.map(cpP);
  const a = out[k], c = out[k + 1], arc = bulgeArc(a.x, a.y, c.x, c.y, a.b);
  let q;
  if (!arc) q = { x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t, b: 0 };
  else {
    const ang = arc.a0 + arc.sweep * t;
    q = { x: arc.cx + arc.r * Math.cos(ang), y: arc.cy + arc.r * Math.sin(ang), b: Math.tan(arc.sweep * (1 - t) / 4) };
    a.b = Math.tan(arc.sweep * t / 4);
  }
  out.splice(k + 1, 0, q);
  return { pts: out, i: k + 1 };
}

/** Toglie il vertice i (ne restano almeno due): i due lati diventano una retta. Ritorna { pts, i } o null. */
export function planRemove(pts, i) {
  if (pts.length <= 2 || i < 0 || i >= pts.length) return null;
  const out = pts.filter((_, k) => k !== i).map(cpP);
  if (i > 0 && i < pts.length - 1) out[i - 1].b = 0;
  out[out.length - 1].b = 0;
  if (Math.hypot(out[1].x - out[0].x, out[1].y - out[0].y) < 1e-3 && out.length === 2) return null;
  return { pts: out, i: Math.min(i, out.length - 1) };
}

/** Raggio con segno del lato k (+ a sinistra, antiorario; − a destra); 0 = retta. */
export function planSideRadius(pts, k) {
  const a = pts[k], c = pts[k + 1];
  if (!a || !c) return 0;
  const arc = bulgeArc(a.x, a.y, c.x, c.y, a.b || 0);
  return arc ? arc.r * Math.sign(arc.sweep) : 0;
}

/**
 * Raggio del lato k (con segno: + a sinistra, − a destra; 0 = retta): l'arco
 * minore fra i due vertici. Troppo piccolo per la corda (|R| < corda / 2): null.
 */
export function planSetRadius(pts, k, R) {
  const a = pts[k], c = pts[k + 1];
  if (!a || !c || !Number.isFinite(R)) return null;
  const chord = Math.hypot(c.x - a.x, c.y - a.y);
  const out = pts.map(cpP);
  if (Math.abs(R) < 1e-9) { out[k].b = 0; return out; }
  if (Math.abs(R) < chord / 2 - 1e-9) return null;
  const th = 2 * Math.asin(Math.min(1, chord / (2 * Math.abs(R))));
  out[k].b = Math.sign(R) * Math.tan(th / 4);
  return out;
}

/** Deviazione al vertice i (radianti, + a sinistra): fra la tangente del lato che arriva e quella del lato che parte. 0 ai capi. */
export function vertexDeflection(axis, i) {
  if (i <= 0 || i >= axis.vtx.length - 1) return 0;
  const tan = (g, end) => {
    if (g.t === "L") return [g.ux, g.uy];
    const dir = Math.sign(g.sweep), t = g.a0 + (end ? g.sweep : 0);
    return [-Math.sin(t) * dir, Math.cos(t) * dir];
  };
  const [ax, ay] = tan(axis.segs[i - 1], true), [bx, by] = tan(axis.segs[i], false);
  return Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
}

/* Posizione «attaccata alla pianta»: u = k + t (lato k, frazione t della sua lunghezza). Spostando un
   vertice u non cambia; inserendo o togliendo un vertice cambia come la pianta (uAfterInsert/Remove). */
export function axisU(axis, p) {
  const n = axis.segs.length;
  if (!(p > 0)) return 0;
  if (p >= axis.length) return n;
  const k = segIndex(axis, p), g = axis.segs[k];
  return k + (g.len > 0 ? Math.min(1, (p - g.s0) / g.len) : 0);
}
export function axisPAtU(axis, u) {
  const n = axis.segs.length;
  if (!(u > 0)) return 0;
  if (u >= n) return axis.length;
  const k = Math.min(n - 1, Math.floor(u)), g = axis.segs[k];
  return g.s0 + (u - k) * g.len;
}
/** u dopo un vertice nuovo sul lato k alla frazione t0. */
export function uAfterInsert(u, k, t0) {
  if (u < k) return u;
  if (u >= k + 1) return u + 1;
  const t = u - k;
  return t < t0 ? k + t / t0 : k + 1 + (t - t0) / (1 - t0);
}
/** u dopo aver tolto il vertice i (lens = lunghezze dei lati PRIMA): i due lati attorno diventano uno, in proporzione. */
export function uAfterRemove(u, i, lens) {
  const n = lens.length;
  if (i === 0) return u < 1 ? 0 : u - 1;
  if (i === n) return u > n - 1 ? n - 1 : u;
  const a = i - 1;
  if (u < a) return u;
  if (u >= i + 1) return u - 1;
  const along = u < i ? (u - a) * lens[a] : lens[a] + (u - i) * lens[i], tot = lens[a] + lens[i];
  return a + (tot > 0 ? along / tot : 0);
}
/** Progressiva p sulla pianta di prima → sulla pianta nuova, con la trasformazione di u (fu). Prima dell'inizio
    e dopo la fine conta lo scarto dai capi (ancoraggi fuori dalla pianta). */
export function remapP(oldAxis, newAxis, p, fu = (u) => u) {
  if (p < 0) return p;
  if (p > oldAxis.length) return newAxis.length + (p - oldAxis.length);
  return axisPAtU(newAxis, fu(axisU(oldAxis, p)));
}

/** Punto dell'asse più vicino a (x, y) fra le progressive s0 e s1 (tutto l'asse se mancano): { s, d, x, y }. */
export function nearestS(axis, x, y, s0 = -Infinity, s1 = Infinity) {
  let best = null;
  for (const g of axis.segs) {
    if (g.s0 + g.len < s0 || g.s0 > s1) continue;
    let s;
    if (g.t === "L") s = g.s0 + Math.max(0, Math.min(g.len, (x - g.x0) * g.ux + (y - g.y0) * g.uy));
    else {
      const dir = Math.sign(g.sweep);
      let da = (Math.atan2(y - g.cy, x - g.cx) - g.a0) * dir;          // angolo percorso dall'inizio dell'arco
      da = ((da % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const sw = Math.abs(g.sweep);
      if (da > sw) da = da - sw < 2 * Math.PI - da ? sw : 0;              // fuori dall'arco: il capo più vicino
      s = g.s0 + da * g.r;
    }
    s = Math.max(s0, Math.min(s1, s));
    const q = planAt(axis, s), d = Math.hypot(q.x - x, q.y - y);
    if (!best || d < best.d - 1e-9) best = { s, d, x: q.x, y: q.y };
  }
  return best;
}
/* -------------------------------------------------------------------------
   Raccordi (0.12). Scelte dell'utente (2026-10-06): in pianta un arco
   TANGENTE ai due lati su un vertice, legato al vertice (spostandolo il
   raccordo si rifà), e un lato ad arco per tre punti (maniglia a metà del
   lato); in profilo un raccordo PARABOLICO su un vertice. I vertici di
   controllo (PI) portano R; la geometria si ricava ogni volta (planExpand,
   profileExpand). Le posizioni che seguono la pianta stanno fra due
   «stazioni» dei vertici di controllo (il vertice, o il centro del raccordo):
   senza raccordi sono i vertici e il conto è quello di remapP.
   ------------------------------------------------------------------------- */

/**
 * Pianta dai vertici di controllo [{ x, y, b, R? }] (verso dell'asse): ogni vertice
 * interno con R > 0 diventa due punti di tangenza e un arco tangente ai due lati.
 * Fra due lati DRITTI: T = R·tan(|Δ|/2), lati corti: le due tangenti di un lato non
 * lo superano (resta almeno 1 cm dritto) e R si riduce in proporzione. Accanto a un
 * lato ad ARCO (0.13, scelta dell'utente: «R racc. anche accanto a un arco»): il
 * centro sta a R da tutti e due i lati dalla parte della curva (retta parallela o
 * cerchio concentrico) e il lato ad arco si accorcia al punto di tangenza; se non ci
 * sta, R si riduce (bisezione). Allineato (già tangente), a tornante o ai capi:
 * niente raccordo (skipped).
 * Ritorna { pts (polilinea), idx: [[a, b]] per vertice di controllo (b > a = raccordo), R (efficaci), clamped, skipped }.
 */
export function planExpand(ctrl) {
  const n = ctrl.length, skipped = [], clamped = [];
  // i lati: retta { t: "L", ax, ay, ux, uy, len } o arco { t: "A", cx, cy, r, a0, sw, s, len }
  const sides = [];
  for (let k = 0; k + 1 < n; k++) {
    const a = ctrl[k], c = ctrl[k + 1], arc = bulgeArc(a.x, a.y, c.x, c.y, a.b || 0);
    if (arc) sides.push({ t: "A", cx: arc.cx, cy: arc.cy, r: arc.r, a0: arc.a0, sw: arc.sweep, s: Math.sign(arc.sweep), len: arc.len });
    else { const dx = c.x - a.x, dy = c.y - a.y, L = Math.hypot(dx, dy); sides.push({ t: "L", ax: a.x, ay: a.y, ux: L ? dx / L : 1, uy: L ? dy / L : 0, len: L }); }
  }
  const tanEnd = (e) => (e.t === "L" ? [e.ux, e.uy] : [-Math.sin(e.a0 + e.sw) * e.s, Math.cos(e.a0 + e.sw) * e.s]);
  const tanStart = (e) => (e.t === "L" ? [e.ux, e.uy] : [-Math.sin(e.a0) * e.s, Math.cos(e.a0) * e.s]);
  const cutS = new Array(Math.max(0, n - 1)).fill(0), cutE = new Array(Math.max(0, n - 1)).fill(0);   // lunghezze tolte ai capi dei lati
  const fil = new Array(n).fill(null), T = new Array(n).fill(0), Dv = new Array(n).fill(0), general = [];
  for (let i = 1; i < n - 1; i++) {
    if (!(ctrl[i].R > 0)) continue;
    const e1 = sides[i - 1], e2 = sides[i];
    if (!(e1.len > 1e-6) || !(e2.len > 1e-6)) { skipped.push(i); continue; }
    const [ax, ay] = tanEnd(e1), [bx, by] = tanStart(e2), d = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    if (Math.abs(d) < 1e-6 || Math.abs(d) > Math.PI - 1e-3) { skipped.push(i); continue; }
    Dv[i] = d;
    if (e1.t === "L" && e2.t === "L") T[i] = ctrl[i].R * Math.tan(Math.abs(d) / 2);
    else general.push(i);
  }
  // 1. fra due rette: la formula chiusa, ridotta in proporzione sui lati corti
  const f = new Array(n).fill(1);
  for (let k = 0; k + 1 < n; k++) {
    const need = T[k] + T[k + 1], avail = sides[k].len - 0.01;
    if (need > avail && need > 0) { const g = Math.max(0, avail) / need; f[k] = Math.min(f[k], g); f[k + 1] = Math.min(f[k + 1], g); }
  }
  for (let i = 1; i < n - 1; i++) {
    if (!(T[i] > 0)) continue;
    const t = T[i] * f[i], e1 = sides[i - 1], e2 = sides[i], p = ctrl[i];
    if (f[i] < 1 - 1e-9) clamped.push(i);
    if (!(t > 1e-6)) continue;
    fil[i] = { T1: { x: p.x - e1.ux * t, y: p.y - e1.uy * t }, T2: { x: p.x + e2.ux * t, y: p.y + e2.uy * t }, b: Math.tan(Dv[i] / 4), R: t / Math.tan(Math.abs(Dv[i]) / 2) };
    cutE[i - 1] = t; cutS[i] = t;
  }
  // 2. accanto a un arco: da sinistra a destra, ognuno nello spazio che resta sui suoi due lati
  for (const i of general) {
    const e1 = sides[i - 1], e2 = sides[i], R0 = ctrl[i].R;
    const a1 = e1.len - cutS[i - 1] - 0.01, a2 = e2.len - cutE[i] - 0.01;
    const fits = (q) => q && q.pos1 <= a1 && q.pos2 <= a2;
    let g = filletGeneral(e1, e2, ctrl[i], R0, Dv[i]), Rf = R0;
    if (!fits(g)) {
      let lo = 0, hi = R0, best = null;
      for (let it = 0; it < 48; it++) { const m = (lo + hi) / 2, q = filletGeneral(e1, e2, ctrl[i], m, Dv[i]); if (fits(q)) { lo = m; best = q; } else hi = m; }
      g = best; Rf = lo;
      if (!g || !(Rf > 1e-6)) { skipped.push(i); continue; }
      clamped.push(i);
    }
    fil[i] = { T1: g.T1, T2: g.T2, b: g.b, R: Rf };
    cutE[i - 1] = g.pos1; cutS[i] = g.pos2;
  }
  clamped.sort((a, b) => a - b); skipped.sort((a, b) => a - b);
  // il bulge del lato k fra i suoi capi accorciati (gli archi restano sullo stesso cerchio)
  const sideB = (k) => {
    const e = sides[k];
    if (e.t === "L") return 0;
    if (!cutS[k] && !cutE[k]) return ctrl[k].b || 0;
    return Math.tan(e.s * (Math.abs(e.sw) - (cutS[k] + cutE[k]) / e.r) / 4);
  };
  const out = [], idx = [], R = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const F = fil[i], b = i < n - 1 ? sideB(i) : 0;
    if (F) {
      R[i] = F.R;
      idx.push([out.length, out.length + 1]);
      out.push({ x: F.T1.x, y: F.T1.y, b: F.b });
      out.push({ x: F.T2.x, y: F.T2.y, b });
    } else {
      idx.push([out.length, out.length]);
      out.push({ x: ctrl[i].x, y: ctrl[i].y, b });
    }
  }
  return { pts: out, idx, R, clamped, skipped };
}
/* il raccordo di raggio R al vertice V fra il lato e1 (che arriva) e il lato e2 (che parte), almeno uno ad arco:
   centro all'incrocio delle due curve spostate di R verso l'interno della curva (d = deviazione al vertice),
   punti di tangenza ai piedi delle perpendicolari. Ritorna { T1, T2, b, pos1 (da T1 al vertice lungo e1), pos2 } o null */
function filletGeneral(e1, e2, V, R, d) {
  const del = Math.sign(d) * R;
  const off = (e) => (e.t === "L" ? { t: "L", px: e.ax - e.uy * del, py: e.ay + e.ux * del, ux: e.ux, uy: e.uy } : { t: "C", cx: e.cx, cy: e.cy, r: e.r - e.s * del });
  const o1 = off(e1), o2 = off(e2);
  if ((o1.t === "C" && !(o1.r > 1e-9)) || (o2.t === "C" && !(o2.r > 1e-9))) return null;
  const cands = curveCross(o1, o2);
  if (!cands.length) return null;
  let X = cands[0];
  for (const q of cands) if (Math.hypot(q.x - V.x, q.y - V.y) < Math.hypot(X.x - V.x, X.y - V.y)) X = q;
  const foot = (e) => {
    if (e.t === "L") { const l = (X.x - e.ax) * e.ux + (X.y - e.ay) * e.uy; return { x: e.ax + e.ux * l, y: e.ay + e.uy * l, l }; }
    const dx = X.x - e.cx, dy = X.y - e.cy, h = Math.hypot(dx, dy);
    if (!(h > 1e-12)) return null;
    const x = e.cx + dx / h * e.r, y = e.cy + dy / h * e.r;
    let phi = ((Math.atan2(y - e.cy, x - e.cx) - e.a0) * e.s) % (2 * Math.PI);
    if (phi < 0) phi += 2 * Math.PI;
    if (phi > 2 * Math.PI - 1e-9) phi = 0;
    return { x, y, l: phi * e.r };
  };
  const T1 = foot(e1), T2 = foot(e2);
  if (!T1 || !T2 || !(T1.l >= 0 && T1.l <= e1.len + 1e-9) || !(T2.l >= 0 && T2.l <= e2.len + 1e-9)) return null;
  const pos1 = e1.len - T1.l, pos2 = T2.l;
  if (!(pos1 > 1e-6) || !(pos2 > 1e-6)) return null;
  const sw = Math.atan2((T1.x - X.x) * (T2.y - X.y) - (T1.y - X.y) * (T2.x - X.x), (T1.x - X.x) * (T2.x - X.x) + (T1.y - X.y) * (T2.y - X.y));
  if (Math.sign(sw) !== Math.sign(d) || Math.abs(sw) < 1e-9) return null;
  return { T1: { x: T1.x, y: T1.y }, T2: { x: T2.x, y: T2.y }, b: Math.tan(sw / 4), pos1, pos2 };
}
/* incroci di due curve: retta { px, py, ux, uy } (versore) o cerchio { cx, cy, r } */
function curveCross(a, b) {
  if (a.t === "L" && b.t === "L") {
    const den = a.ux * b.uy - a.uy * b.ux;
    if (Math.abs(den) < 1e-12) return [];
    const t = ((b.px - a.px) * b.uy - (b.py - a.py) * b.ux) / den;
    return [{ x: a.px + a.ux * t, y: a.py + a.uy * t }];
  }
  if (a.t === "C" && b.t === "L") return curveCross(b, a);
  if (a.t === "L") {
    const fx = a.px - b.cx, fy = a.py - b.cy, B = fx * a.ux + fy * a.uy, Cc = fx * fx + fy * fy - b.r * b.r, disc = B * B - Cc;
    if (disc < 0) return [];
    const r = Math.sqrt(disc);
    return [-B - r, -B + r].map((t) => ({ x: a.px + a.ux * t, y: a.py + a.uy * t }));
  }
  const dx = b.cx - a.cx, dy = b.cy - a.cy, dd = Math.hypot(dx, dy);
  if (!(dd > 1e-12) || dd > a.r + b.r || dd < Math.abs(a.r - b.r)) return [];
  const l = (a.r * a.r - b.r * b.r + dd * dd) / (2 * dd), h = Math.sqrt(Math.max(0, a.r * a.r - l * l));
  const mx = a.cx + dx * l / dd, my = a.cy + dy * l / dd;
  return [{ x: mx - dy * h / dd, y: my + dx * h / dd }, { x: mx + dy * h / dd, y: my - dx * h / dd }];
}
/** Stazioni dei vertici di controllo sull'asse della pianta ricavata: il vertice, o il centro del suo raccordo. */
export const ctrlStations = (axis, idx) => idx.map(([a, b]) => (axis.vtx[a].s + axis.vtx[b].s) / 2);
/** Progressiva → u = k + frazione fra le stazioni k e k + 1 (st crescenti), e ritorno. */
export function stationU(st, p) {
  const n = st.length - 1;
  if (!(p > st[0])) return 0;
  if (p >= st[n]) return n;
  let lo = 0, hi = n;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (st[m] <= p) lo = m; else hi = m; }
  const d = st[lo + 1] - st[lo];
  return lo + (d > 0 ? (p - st[lo]) / d : 0);
}
export function stationP(st, u) {
  const n = st.length - 1;
  if (!(u > 0)) return st[0];
  if (u >= n) return st[n];
  const k = Math.floor(u);
  return st[k] + (u - k) * (st[k + 1] - st[k]);
}
/** Come remapP, fra le stazioni dei vertici di controllo di prima e di dopo (fu: come cambia u). */
export function remapStations(oldSt, newSt, p, fu = (u) => u) {
  const a = oldSt[oldSt.length - 1], b = newSt[newSt.length - 1];
  if (p < oldSt[0]) return newSt[0] + (p - oldSt[0]);
  if (p > a) return b + (p - a);
  return stationP(newSt, fu(stationU(oldSt, p)));
}
/**
 * Bulge del lato da a a b che passa per p (arco per tre punti; il lato «trascinato
 * per il mezzo»), al più un semicerchio (|b| ≤ maxB). p sulla corda: 0 (retta).
 */
export function bulgeThrough(a, b, p, maxB = 1) {
  const ux = b.x - a.x, uy = b.y - a.y, c = Math.hypot(ux, uy);
  if (c < 1e-9) return 0;
  const t = ((p.x - a.x) * ux + (p.y - a.y) * uy) / c, h = ((p.y - a.y) * ux - (p.x - a.x) * uy) / c;   // h > 0: p a sinistra della corda
  if (Math.abs(h) < 1e-6 * Math.max(1, c)) return 0;
  const k = ((t - c / 2) ** 2 + h * h - c * c / 4) / (2 * h), r = Math.hypot(c / 2, k);
  const bl = h > 0 ? -(k + r) * 2 / c : (r - k) * 2 / c;          // un arco antiorario (b > 0) sta a destra della corda
  return Math.max(-maxB, Math.min(maxB, bl));
}

/**
 * Profilo dai vertici di controllo [{ s, z, R? }]: ogni vertice interno con R > 0
 * (non su un salto) diventa una PARABOLA tangente alle due livellette, lunga
 * L = R·|Δi| e centrata sul vertice; lati corti: le due mezze lunghezze non lo
 * superano (resta 1 cm) e R si riduce. Punti della parabola ogni passo che la
 * tiene entro tol (1 mm), al più 10 m; i capi del raccordo sono vertici (v), i
 * punti in mezzo no.
 * Ritorna { pts: [{ s, z, v }], curves: [{ i, s, z, L, g1, g2, R }], clamped, skipped }.
 */
export function profileExpand(pts, { tol = 0.001 } = {}) {
  const n = pts.length, Lh = new Array(n).fill(0), g1 = [], g2 = [], skipped = [], clamped = [];
  const ds = (k) => pts[k + 1].s - pts[k].s;
  for (let i = 1; i < n - 1; i++) {
    if (!(pts[i].R > 0)) continue;
    const a = ds(i - 1), b = ds(i);
    if (!(a > SAME_S) || !(b > SAME_S)) { skipped.push(i); continue; }
    const ga = (pts[i].z - pts[i - 1].z) / a, gb = (pts[i + 1].z - pts[i].z) / b;
    if (Math.abs(gb - ga) < 1e-9) { skipped.push(i); continue; }
    g1[i] = ga; g2[i] = gb; Lh[i] = pts[i].R * Math.abs(gb - ga) / 2;
  }
  const f = new Array(n).fill(1);
  for (let k = 0; k + 1 < n; k++) {
    const need = Lh[k] + Lh[k + 1], avail = ds(k) - 0.01;
    if (need > avail && need > 0) { const g = Math.max(0, avail) / need; f[k] = Math.min(f[k], g); f[k + 1] = Math.min(f[k + 1], g); }
  }
  const out = [], curves = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], h = Lh[i] * f[i];
    if (Lh[i] > 0 && f[i] < 1 - 1e-9) clamped.push(i);
    if (!(h > 1e-6)) { out.push({ s: p.s, z: p.z, v: true }); continue; }
    const L = 2 * h, s0 = p.s - h, z0 = p.z - g1[i] * h, dg = g2[i] - g1[i];
    const step = Math.min(10, Math.sqrt(8 * tol * L / Math.abs(dg))), m = Math.max(2, Math.ceil(L / step));
    for (let k = 0; k <= m; k++) { const x = L * k / m; out.push({ s: s0 + x, z: z0 + g1[i] * x + dg * x * x / (2 * L), v: k === 0 || k === m }); }
    curves.push({ i, s: p.s, z: p.z, L, g1: g1[i], g2: g2[i], R: L / Math.abs(dg) });
  }
  return { pts: out, curves, clamped, skipped };
}

/** Progressiva p sulla pianta di prima → la stessa posizione proiettata sulla pianta nuova (cerca entro win dalla p di prima, in proporzione). */
export function projectP(oldAxis, newAxis, p, win = 50) {
  if (p < 0) return p;
  if (p > oldAxis.length) return newAxis.length + (p - oldAxis.length);
  const q = planAt(oldAxis, p), c = p * newAxis.length / Math.max(oldAxis.length, 1e-9);
  const w = win + Math.abs(newAxis.length - oldAxis.length);
  const hit = nearestS(newAxis, q.x, q.y, c - w, c + w) || nearestS(newAxis, q.x, q.y);
  return hit ? hit.s : c;
}

/* -------------------------------------------------------------------------
   Ancoraggi: { p (pianta), q (profilo), auto?, i?, j?, e? }
   ------------------------------------------------------------------------- */

/**
 * Proposta automatica: accoppia i vertici della pianta (planS) con quelli del
 * profilo (profS), entrambi crescenti. Programmazione dinamica sulle coppie
 * (i, j) entro una fascia di scarto |q − p| ≤ band; il passaggio da una coppia
 * alla successiva confronta le due distanze: se tornano entro tolAbs + tolRel·L
 * costa poco, altrimenti è un SALTO di progressiva (lo scarto cambia) e costa
 * jump + |e|/jumpPerM. Ogni coppia vale 1: vince la catena più lunga e coerente.
 * maxSkip vertici saltati per lato fra due coppie vicine; oltre, un salto lungo
 * dalla migliore catena finita più indietro (costa il doppio).
 * Ritorna [{ p, q, i, j, e, auto: true }] (e = scarto delle distanze col precedente).
 */
export function proposeAnchors(planS, profS, opts = {}) {
  const n = planS.length, m = profS.length;
  if (!n || !m) return [];
  const L = Math.max(planS[n - 1] - planS[0], profS[m - 1] - profS[0]);
  const band = opts.band ?? Math.max(50, 0.02 * L), off = opts.offset ?? 0;   // fascia attorno a q ≈ p + offset
  const tolAbs = opts.tolAbs ?? 0.3, tolRel = opts.tolRel ?? 0.01;
  const K = opts.maxSkip ?? 24, jump = opts.jump ?? 2, jumpPerM = opts.jumpPerM ?? 5;
  // per ogni i, l'intervallo di j nella fascia
  const jLo = new Int32Array(n), jHi = new Int32Array(n);
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    while (a < m && profS[a] < planS[i] + off - band) a++;
    if (b < a) b = a;
    while (b < m && profS[b] <= planS[i] + off + band) b++;
    jLo[i] = a; jHi[i] = b;                          // [a, b)
  }
  const score = [], from = [];
  for (let i = 0; i < n; i++) { const w = jHi[i] - jLo[i]; score.push(new Float64Array(w)); from.push(new Int32Array(w * 2).fill(-1)); }
  // migliore catena finita entro la riga r (per i salti lunghi): best[r] = { v, i, j }
  const rowBest = new Array(n);
  const prefBest = new Array(n);
  const trans = (i0, j0, i, j) => {
    const dp = planS[i] - planS[i0], dq = profS[j] - profS[j0], e = Math.abs(dq - dp);
    const tol = tolAbs + tolRel * Math.max(dp, 0);
    return e <= tol ? 0.3 * e / tol : jump + e / jumpPerM;
  };
  for (let i = 0; i < n; i++) {
    const lo = jLo[i], sc = score[i], fr = from[i];
    for (let j = lo; j < jHi[i]; j++) {
      let best = 1, bi = -1, bj = -1;
      for (let i0 = Math.max(0, i - K); i0 < i; i0++) {
        const lo0 = jLo[i0], hi0 = Math.min(jHi[i0], j), s0 = score[i0];
        for (let j0 = Math.max(lo0, j - K); j0 < hi0; j0++) {
          const v = s0[j0 - lo0] + 1 - trans(i0, j0, i, j);
          if (v > best) { best = v; bi = i0; bj = j0; }
        }
      }
      const far = i - K - 1 >= 0 ? prefBest[i - K - 1] : null;      // salto lungo
      if (far && far.j < j) {
        const v = far.v + 1 - 2 * trans(far.i, far.j, i, j);
        if (v > best) { best = v; bi = far.i; bj = far.j; }
      }
      sc[j - lo] = best; fr[2 * (j - lo)] = bi; fr[2 * (j - lo) + 1] = bj;
      if (!rowBest[i] || best > rowBest[i].v) rowBest[i] = { v: best, i, j };
    }
    const prev = i > 0 ? prefBest[i - 1] : null, cur = rowBest[i];
    prefBest[i] = !cur ? prev : !prev || cur.v > prev.v ? cur : prev;
  }
  // la catena migliore: dalla coppia col punteggio più alto, all'indietro
  let end = prefBest[n - 1];
  if (!end) return [];
  const chain = [];
  let ci = end.i, cj = end.j;
  while (ci >= 0) {
    chain.push([ci, cj]);
    const k = 2 * (cj - jLo[ci]), ni = from[ci][k], nj = from[ci][k + 1];
    ci = ni; cj = nj;
  }
  chain.reverse();
  const out = chain.map(([i, j], k) => {
    const e = k ? (profS[j] - profS[chain[k - 1][1]]) - (planS[i] - planS[chain[k - 1][0]]) : 0;
    return { p: planS[i], q: profS[j], i, j, e, auto: true };
  });
  out.score = end.v;
  return out;
}

/** Tolleranza sulle distanze fra due coppie consecutive (la stessa della proposta). */
export const ANCHOR_TOL = Object.freeze({ abs: 0.3, rel: 0.01 });
export const anchorTol = (dp, tol = ANCHOR_TOL) => tol.abs + tol.rel * Math.max(dp, 0);

/**
 * Proposta completa: prova la pianta nei due versi e lo scarto iniziale fra
 * le due progressive (0, oppure quello fra i primi o fra gli ultimi vertici,
 * per un profilo che non parte da 0), e tiene la catena col punteggio più
 * alto. opts.reversed (true/false) impone il verso. Ritorna { anchors, reversed, offset, score }.
 */
export function autoAnchors(poly, prof, opts = {}) {
  const profS = profileVertexS(prof);
  let best = null;
  for (const reversed of opts.reversed === undefined ? [false, true] : [!!opts.reversed]) {
    const axis = planAxis(poly, { reverse: reversed });
    const planS = axis.vtx.map((v) => v.s);
    const offs = [...new Set([0, profS[0] - planS[0], profS[profS.length - 1] - planS[planS.length - 1]].map((x) => Math.round(x * 1000) / 1000))];
    for (const offset of offs) {
      const anchors = proposeAnchors(planS, profS, { ...opts, offset });
      const score = anchors.score ?? 0;
      if (!best || score > best.score + 1e-9) best = { anchors, reversed, offset, score };
    }
  }
  if (best && opts.settle !== false) Object.assign(best, settleAnchors(best.anchors, opts.settleOpts));
  return best;
}

/**
 * Coppie confermate: una coppia lo è se torna entro `exact` con almeno una
 * delle due vicine (fra pianta e profilo nati dagli stessi punti di rilievo
 * le distanze tornano al millimetro: T1 mediana 0, T2 2,6 mm).
 * - «Spalmare» (scelta dell'utente, 2026-10-04): attorno a ogni salto si
 *   spengono le coppie NON confermate, dal salto verso fuori fino alla prima
 *   confermata; il salto si distribuisce così su tutto il tratto senza
 *   corrispondenze sicure. Sul T2 spegne le 4 coppie del tratto ripido 4965–5103
 *   e ritrova il CSV di riferimento; il salto di 1800 (coppie al mm) non cambia.
 * - Profilo con vertici SUOI (livellette, non i punti della pianta): se meno di
 *   `share` dei passaggi fra coppie torna entro `exact`, le coppie interne sono
 *   coincidenze → si tengono solo i capi (progressiva uniforme). Fosso VI02:
 *   504,367 ↔ 504,824 per caso, 1 cm di quota.
 * Le coppie spente restano (off, why: "jump" | "loose") e si riaccendono a clic.
 * Ritorna { anchors (copie), mode: "pairs" | "ends", spread: n spente attorno ai salti }.
 */
export const SETTLE = Object.freeze({ exact: 0.05, share: 0.5 });
export function settleAnchors(anchors, { exact = SETTLE.exact, share = SETTLE.share, tol = ANCHOR_TOL } = {}) {
  const A = anchors.map((a) => ({ ...a }));
  const n = A.length;
  if (n < 3) return { anchors: A, mode: "pairs", spread: 0 };
  const e = [NaN];                                   // e[k]: fra k−1 e k
  for (let k = 1; k < n; k++) e.push((A[k].q - A[k - 1].q) - (A[k].p - A[k - 1].p));
  const good = (k) => k >= 1 && k < n && Math.abs(e[k]) <= exact;
  const shared = e.slice(1).filter((x) => Math.abs(x) <= exact).length / (n - 1);
  if (shared < share) {
    for (let k = 1; k < n - 1; k++) { A[k].off = true; A[k].why = "loose"; }
    return { anchors: A, mode: "ends", spread: 0 };
  }
  const confirmed = (k) => good(k) || good(k + 1);
  let spread = 0;
  const off = (k) => { if (!A[k].off) { A[k].off = true; A[k].why = "jump"; spread++; } };
  for (let k = 1; k < n; k++) {
    if (Math.abs(e[k]) <= anchorTol(A[k].p - A[k - 1].p, tol)) continue;
    for (let j = k - 1; j > 0 && !confirmed(j); j--) off(j);
    for (let j = k; j < n - 1 && !confirmed(j); j++) off(j);
  }
  return { anchors: A, mode: "pairs", spread };
}

/**
 * Scala delle distanze del disegno del profilo (s = sx·X) dedotta dalle
 * lunghezze: l'estensione in X della linea di progetto contro la lunghezza
 * della pianta. Si accettano solo scale da disegno (lunghezze ridotte 1:2…1:100,
 * o X in cm/mm) entro il 2 %; altrimenti 1 (un profilo che copre solo un pezzo
 * della pianta non deve passare per una scala). Fosso VI02: 53,7185 contro
 * 537,185 m → 10 (distanze 1:1000, quote 1:100 nel disegno in metri).
 */
export const SCALES_X = Object.freeze([2, 2.5, 4, 5, 10, 20, 25, 50, 100, 0.01, 0.001]);
export function distanceScale(planLength, drawSpan, tol = 0.02) {
  if (!(planLength > 0) || !(drawSpan > 0)) return 1;
  const r = planLength / drawSpan;
  if (Math.abs(r - 1) <= tol) return 1;
  for (const c of SCALES_X) if (Math.abs(r / c - 1) <= tol) return c;
  return 1;
}

/** Ancoraggi in uso: senza quelli spenti dall'utente (off). */
export const activeAnchors = (anchors) => anchors.filter((a) => !a.off);

/**
 * Salti di progressiva: coppie consecutive (fra quelle in uso) le cui distanze
 * non tornano. Ognuno con lo scarto e — se il profile è dato — la pendenza
 * massima della linea di progetto nel tratto (± margin m): dove è ripido, la
 * posizione del salto sposta le quote e va controllata.
 * Ritorna [{ p0, p1, q0, q1, e, steep }].
 */
export function anchorJumps(anchors, prof = null, { tol = ANCHOR_TOL, margin = 30 } = {}) {
  const { list } = cleanAnchors(activeAnchors(anchors));
  const out = [];
  for (let k = 1; k < list.length; k++) {
    const a = list[k - 1], b = list[k], dp = b.p - a.p, e = (b.q - a.q) - dp;
    if (Math.abs(e) <= anchorTol(dp, tol)) continue;
    let steep = 0;
    if (prof) {
      const P = prof.pts;
      for (let i = 1; i < P.length; i++) {
        const s0 = P[i - 1].s, s1 = P[i].s;
        if (s1 < a.q - margin || s0 > b.q + margin || s1 - s0 < 1e-6) continue;
        steep = Math.max(steep, Math.abs(P[i].z - P[i - 1].z) / (s1 - s0));
      }
    }
    out.push({ p0: a.p, p1: b.p, q0: a.q, q1: b.q, e, steep });
  }
  return out;
}

/**
 * Ancoraggi validi e ordinati: per p crescente; quelli che farebbero tornare
 * indietro q (o due coppie alla stessa p) si scartano e si contano.
 * Ritorna { list, rejected }.
 */
export function cleanAnchors(anchors) {
  const a = anchors.filter((x) => !x.off && Number.isFinite(x.p) && Number.isFinite(x.q)).slice().sort((u, v) => u.p - v.p);
  const list = [];
  let rejected = 0;
  for (const x of a) {
    const last = list[list.length - 1];
    if (last && (x.p - last.p < 1e-6 || x.q - last.q < 1e-6)) { rejected++; continue; }
    list.push(x);
  }
  return { list, rejected };
}

/** Funzione p ↔ q lineare a tratti fra gli ancoraggi; oltre gli estremi pendenza 1. Senza ancoraggi q = p. */
export function anchorMap(anchors) {
  const { list } = cleanAnchors(anchors);
  const P = list.map((x) => x.p), Q = list.map((x) => x.q);
  const f = (X, Y, v) => {
    const n = X.length;
    if (!n) return v;
    if (v <= X[0]) return Y[0] + (v - X[0]);
    if (v >= X[n - 1]) return Y[n - 1] + (v - X[n - 1]);
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (X[m] <= v) lo = m; else hi = m; }
    return Y[lo] + (Y[hi] - Y[lo]) * (v - X[lo]) / (X[hi] - X[lo]);
  };
  return { toQ: (p) => f(P, Q, p), toP: (q) => f(Q, P, q), anchors: list };
}

/** Serie degli scarti per il diagramma: [{ p, d: q − p }] sui vertici della pianta e sugli ancoraggi. */
export function offsetSeries(axis, map) {
  const out = [];
  for (const v of axis.vtx) out.push({ p: v.s, d: map.toQ(v.s) - v.s });
  return out;
}

/* -------------------------------------------------------------------------
   Asse 3D
   ------------------------------------------------------------------------- */

/**
 * Asse 3D: vertici della pianta (con la quota letta sul profilo alla
 * progressiva corrispondente) + vertici del profilo (col punto letto sulla
 * pianta) + punti degli archi. Solo dove esistono entrambi: fuori dal
 * profilo (o oltre i capi della pianta) l'asse si taglia, coi capi
 * interpolati.
 * Ritorna { pts: [{ x, y, z, p, q, k }], length2d, length3d, zMin, zMax, cut: { start, end } }
 *   k: "B" vertice di pianta e di profilo insieme, "P" solo pianta, "V" solo profilo, "A" arco, "E" capo tagliato.
 */
export function buildAxis3D(axis, prof, anchors, { tol = 0.01 } = {}) {
  const map = anchorMap(anchors);
  const pLo = Math.max(0, map.toP(prof.s0)), pHi = Math.min(axis.length, map.toP(prof.s1));
  if (!(pHi > pLo)) return { pts: [], length2d: 0, length3d: 0, zMin: NaN, zMax: NaN, cut: { start: 0, end: 0 } };
  // punti della pianta (xy) e del profilo (quota), ordinati per progressiva in pianta
  const items = [];
  for (const pp of planPoints(axis, tol)) if (pp.s >= pLo - 1e-9 && pp.s <= pHi + 1e-9) items.push({ p: pp.s, plan: true, vtx: pp.k === "P", x: pp.x, y: pp.y, ord: -1 });
  prof.pts.forEach((pt, ord) => {
    const p = map.toP(pt.s);
    if (p >= pLo - 1e-9 && p <= pHi + 1e-9) items.push({ p, plan: false, vtx: pt.v, q: pt.s, z: pt.z, ord });
  });
  items.sort((u, v) => u.p - v.p || u.ord - v.ord);
  // a gruppi della stessa progressiva (entro 0,1 mm): la pianta dà il punto, il profilo le quote (più d'una su un salto)
  const pts = [];
  for (let g = 0; g < items.length;) {
    let h = g + 1;
    while (h < items.length && items[h].p - items[g].p < 1e-4) h++;
    const grp = items.slice(g, h), pl = grp.find((it) => it.plan), pr = grp.filter((it) => !it.plan);
    const xy = pl || planAt(axis, grp[0].p);
    if (pr.length) {
      for (const it of pr) pts.push({ x: xy.x, y: xy.y, z: it.z, p: pl ? pl.p : it.p, q: it.q, k: it.vtx ? (pl && pl.vtx ? "B" : "V") : (pl && pl.vtx ? "P" : "A") });
    } else {
      const q = map.toQ(pl.p), z = zAt(prof, q, 1);
      if (Number.isFinite(z)) pts.push({ x: pl.x, y: pl.y, z, p: pl.p, q, k: pl.vtx ? "P" : "A" });
    }
    g = h;
  }
  // capi: se il taglio cade a metà, un punto sul capo
  const cap = (p, first) => {
    const q = map.toQ(p), a = planAt(axis, p), z = zAt(prof, q, first ? -1 : 1);
    return { x: a.x, y: a.y, z, p, q, k: "E" };
  };
  if (pts.length && pts[0].p > pLo + 1e-4) pts.unshift(cap(pLo, true));
  if (pts.length && pts[pts.length - 1].p < pHi - 1e-4) pts.push(cap(pHi, false));
  let l2 = 0, l3 = 0, zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const z = pts[i].z;
    if (z < zMin) zMin = z; if (z > zMax) zMax = z;
    if (i) { const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); l2 += d; l3 += Math.hypot(d, z - pts[i - 1].z); }
  }
  return { pts, length2d: l2, length3d: l3, zMin, zMax, cut: { start: pLo, end: axis.length - pHi } };
}

/* =========================================================================
   Fosso (fasi 2–3): DTM, stazioni, sezione trapezia rivestita con banchina e
   scarpate fino al terreno, aree e volumi, mesh.
   Scelte dell'utente (2026-10-04, fosso di guardia VI02): fondo 0,50, altezza
   0,50, sponde 1:1 (bocca 1,50), rivestimento in cls 15 cm; banchina 0,50 dal
   bordo esterno del rivestimento, poi scarpate 3/2 in sterro e in riporto.
   La linea del profilo è lo SCORRIMENTO (fondo interno).
   Sezioni VERTICALI e ortogonali all'asse in pianta; sui vertici della
   pianta a bisettrice (offset × 1/cos della mezza deviazione, le pareti
   restano parallele). Volumi per sezioni ragguagliate: (A₁ + A₂)/2 · Δp.
   ========================================================================= */

/**
 * DTM come TIN con indice a griglia. points [x,y,z…], faces [a,b,c…] (anche
 * coordinate UTM: le differenze restano in doppia precisione). top: dove più
 * triangoli coprono il punto (la toposolid di Revit porta anche il fondo) vale
 * il più alto. Ritorna { z(x, y) → quota o NaN, bbox, zMin, zMax, triangles }.
 */
export function tinSampler(points, faces, { top = true, cell = 0 } = {}) {
  const nT = Math.floor(faces.length / 3);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i], y = points[i + 1], z = points[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < zMin) zMin = z; if (z > zMax) zMax = z;
  }
  if (!nT || !(x1 >= x0)) return { z: () => NaN, bbox: null, zMin: NaN, zMax: NaN, triangles: 0 };
  if (!cell) cell = Math.max(0.25, 2 * Math.sqrt(Math.max(1e-6, (x1 - x0) * (y1 - y0)) / nT));
  while (((x1 - x0) / cell + 1) * ((y1 - y0) / cell + 1) > 4e6) cell *= 2;
  const W = Math.floor((x1 - x0) / cell) + 1, H = Math.floor((y1 - y0) / cell) + 1;
  const start = new Uint32Array(W * H + 1);
  const cellsOf = (t, fn) => {
    const a = 3 * faces[3 * t], b = 3 * faces[3 * t + 1], c = 3 * faces[3 * t + 2];
    const i0 = Math.floor((Math.min(points[a], points[b], points[c]) - x0) / cell), i1 = Math.floor((Math.max(points[a], points[b], points[c]) - x0) / cell);
    const j0 = Math.floor((Math.min(points[a + 1], points[b + 1], points[c + 1]) - y0) / cell), j1 = Math.floor((Math.max(points[a + 1], points[b + 1], points[c + 1]) - y0) / cell);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(j * W + i);
  };
  for (let t = 0; t < nT; t++) cellsOf(t, (c) => start[c + 1]++);
  for (let c = 0; c < W * H; c++) start[c + 1] += start[c];
  const list = new Uint32Array(start[W * H]), fill = start.slice(0, W * H);
  for (let t = 0; t < nT; t++) cellsOf(t, (c) => { list[fill[c]++] = t; });
  const z = (x, y) => {
    const i = Math.floor((x - x0) / cell), j = Math.floor((y - y0) / cell);
    if (i < 0 || j < 0 || i >= W || j >= H) return NaN;
    const c = j * W + i;
    let best = NaN;
    for (let k = start[c]; k < start[c + 1]; k++) {
      const t = list[k], a = 3 * faces[3 * t], b = 3 * faces[3 * t + 1], q = 3 * faces[3 * t + 2];
      const ax = points[a], ay = points[a + 1], bx = points[b], by = points[b + 1], cx = points[q], cy = points[q + 1];
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(d) < 1e-12) continue;                                      // triangolo verticale o degenere
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d, l3 = 1 - l1 - l2;
      if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
      const zz = l1 * points[a + 2] + l2 * points[b + 2] + l3 * points[q + 2];
      if (!top) return zz;
      if (!(zz <= best)) best = zz;
    }
    return best;
  };
  return { z, bbox: { x0, y0, x1, y1 }, zMin, zMax, triangles: nT, cell };
}

/**
 * Più DTM in uno (la topografia esistente del progetto può arrivare in più
 * file): punti in coda, facce rinumerate. Dove due file si sovrappongono
 * tinSampler prende il più alto, come per il fondo della toposolid.
 */
export function tinMerge(list) {
  let nP = 0, nF = 0;
  for (const t of list) { nP += t.points.length; nF += t.faces.length; }
  const points = new Float64Array(nP), faces = new Uint32Array(nF);
  let p = 0, f = 0;
  for (const t of list) {
    points.set(t.points, p);
    const off = p / 3;
    for (let i = 0; i < t.faces.length; i++) faces[f + i] = t.faces[i] + off;
    p += t.points.length; f += t.faces.length;
  }
  return { points, faces };
}

/** Solo i triangoli che toccano il rettangolo (il corridoio dell'asse): punti rinumerati. */
export function tinCrop(points, faces, { x0, y0, x1, y1 }) {
  const map = new Int32Array(points.length / 3).fill(-1), P = [], F = [];
  for (let t = 0; t + 2 < faces.length; t += 3) {
    const v = [faces[t], faces[t + 1], faces[t + 2]];
    const xs = v.map((k) => points[3 * k]), ys = v.map((k) => points[3 * k + 1]);
    if (Math.max(...xs) < x0 || Math.min(...xs) > x1 || Math.max(...ys) < y0 || Math.min(...ys) > y1) continue;
    for (const k of v) {
      if (map[k] < 0) { map[k] = P.length / 3; P.push(points[3 * k], points[3 * k + 1], points[3 * k + 2]); }
      F.push(map[k]);
    }
  }
  return { points: Float64Array.from(P), faces: Uint32Array.from(F) };
}

/**
 * Stazioni lungo l'asse: i punti dell'asse 3D (vertici di pianta e profilo,
 * punti d'arco, salti) + una ogni `step` m + le progressive in `extra` (i capi
 * dei tratti). Ognuna: { p, x, y, z, nx, ny, k } — n = normale a DESTRA
 * (guardando avanti), k = 1/cos della mezza deviazione sui vertici.
 */
export function sweepStations(axis, prof, anchors, { step = 1, extra = [], p0 = -Infinity, p1 = Infinity } = {}) {
  const ax3 = buildAxis3D(axis, prof, anchors);
  if (ax3.pts.length < 2) return [];
  const map = anchorMap(anchors);
  const lo = Math.max(p0, ax3.pts[0].p), hi = Math.min(p1, ax3.pts[ax3.pts.length - 1].p);
  if (!(hi > lo)) return [];
  const st = ax3.pts.filter((q) => q.p >= lo - 1e-9 && q.p <= hi + 1e-9).map((q) => ({ p: q.p, x: q.x, y: q.y, z: q.z }));
  const at = (p) => { const w = planAt(axis, p); return { p, x: w.x, y: w.y, z: zAt(prof, map.toQ(p), 1) }; };
  const have = st.map((q) => q.p);
  const near = (p, d) => have.some((h) => Math.abs(h - p) < d);
  for (const p of [lo, hi, ...extra]) if (p >= lo - 1e-9 && p <= hi + 1e-9 && !near(p, 1e-4)) { st.push(at(Math.min(hi, Math.max(lo, p)))); have.push(p); }
  if (step > 0) for (let p = Math.ceil(lo / step) * step; p < hi; p += step) if (!near(p, step * 0.25)) st.push(at(p));
  st.sort((a, b) => a.p - b.p);
  const out = st.filter((q) => Number.isFinite(q.z));
  for (const q of out) {
    const a = planAt(axis, Math.max(0, q.p - 1e-6)), b = planAt(axis, Math.min(axis.length, q.p + 1e-6));
    const ni = [a.ty, -a.tx], no = [b.ty, -b.tx];
    let nx = ni[0] + no[0], ny = ni[1] + no[1];
    const L = Math.hypot(nx, ny);
    if (L < 1e-9) { nx = no[0]; ny = no[1]; } else { nx /= L; ny /= L; }
    q.nx = nx; q.ny = ny;
    q.k = Math.min(4, 1 / Math.max(0.25, nx * no[0] + ny * no[1]));
  }
  // 0.23: vicino a uno spigolo della pianta la sezione ⟂ sul lato interno scavalca il piano della bisettrice
  // (dove sta la sezione del vertice) e la mesh si ripiega (inalveazione PR3: 33,5° con un trapezio largo
  // 10 m = 1,56 m di sovrapposizione). q.cl = gli spigoli vicini: un punto della sezione oltre la bisettrice
  // scivola lungo il suo lato fino al piano della bisettrice, cioè sul punto con la stessa u della sezione
  // del vertice (stessa topologia, i triangoli fra punti uguali spariscono). Le sezioni del computo restano intere
  // solo i due vertici che chiudono il lato della stazione: la bisettrice di uno spigolo lontano non c'entra
  const VX = axis.vtx.map((v, i) => {
    if (i === 0 || i === axis.vtx.length - 1) return null;
    const a = planAt(axis, Math.max(0, v.s - 1e-6)), b = planAt(axis, Math.min(axis.length, v.s + 1e-6));
    const cr = a.tx * b.ty - a.ty * b.tx, t = Math.tan(Math.atan2(Math.abs(cr), a.tx * b.tx + a.ty * b.ty) / 2);
    const mx = a.tx + b.tx, my = a.ty + b.ty, ml = Math.hypot(mx, my);
    return t > 1e-4 && ml > 1e-6 ? { s: v.s, x: v.x, y: v.y, mx: mx / ml, my: my / ml } : null;
  });
  let i = 0;
  for (const q of out) {
    while (i + 2 < axis.vtx.length && axis.vtx[i + 1].s <= q.p + 1e-6) i++;
    if (axis.vtx.some((v) => Math.abs(q.p - v.s) < 1e-6)) continue;     // la sezione del vertice sta già sulla bisettrice
    const w = planAt(axis, q.p);
    for (const [v, sg] of [[VX[i], -1], [VX[i + 1], 1]]) if (v) (q.cl ||= []).push({ x: v.x, y: v.y, mx: v.mx, my: v.my, sg, tx: w.tx, ty: w.ty });
  }
  return out;
}
/** Punto (x, y) di una sezione oltre la bisettrice di uno spigolo vicino (q.cl di sweepStations): lungo il lato fino al piano. */
function toBisector(s, x, y) {
  for (const c of s.cl) {
    const e = (x - c.x) * c.mx + (y - c.y) * c.my, tm = c.tx * c.mx + c.ty * c.my;
    if (e * c.sg > 0 && Math.abs(tm) > 1e-9) { const l = -e / tm; x += l * c.tx; y += l * c.ty; }
  }
  return [x, y];
}

/** Fosso trapezio: valori dell'utente (VI02). hw (0.23): spessore del muretto di chiusura ai salti (0 = niente). */
/** mat (0.25): il materiale del rivestimento, «cls» (calcestruzzo) o «mcs» (misto cemento-sassi); stessa forma, cambiano nome,
 *  colore, materiale IFC, computo e classe in Revit (scelta dell'utente del 2026-12-16, «devo poter usare il misto cemento-sassi»). */
export const DITCH = Object.freeze({ b: 0.5, h: 0.5, m: 1, t: 0.15, berm: 0.5, cut: 1.5, fill: 1.5, hw: 0.3, mat: "cls" });
export const LINING_MATS = Object.freeze(["cls", "mcs"]);
/** Il tratto ha il rivestimento del fosso in misto cemento-sassi? (nel computo e nel tabulato la classe «lining_mcs») */
export const isMcs = (t) => !!t && (t.stype || "ditch") === "ditch" && !!t.P && t.P.mat === "mcs";

const shoelace = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };

/**
 * Sezione del fosso in coordinate (u orizzontale dall'asse, a destra +; v
 * verticale dallo scorrimento). b fondo, h altezza, m sponde (orizz./vert.),
 * t spessore del rivestimento (perpendicolare alle pareti), berm banchina
 * dal bordo esterno del rivestimento, cut/fill scarpe (orizz./vert.); tf
 * spessore del fondo (assente = t: serve al raccordo col canale a U, 0.9).
 *   ui ciglio interno, uo bordo esterno del rivestimento in sommità,
 *   ub spigolo esterno del fondo, ue fine della banchina.
 */
export function ditchShape(d = DITCH) {
  const L = Math.hypot(1, d.m), hb = d.b / 2, tf = d.tf != null ? d.tf : d.t;
  const ui = hb + d.m * d.h, uo = ui + d.t * L, ub = Math.max(0, hb - d.m * tf + d.t * L), ue = uo + d.berm;
  const inner = [[-ui, d.h], [-hb, 0], [hb, 0], [ui, d.h]];
  const outer = [[-uo, d.h], [-ub, -tf], [ub, -tf], [uo, d.h]];
  const ring = [...inner, ...outer.slice().reverse()];
  return { d: { ...d }, hb, ui, uo, ub, ue, h: d.h, t: d.t, tf, inner, outer, ring, liningArea: Math.abs(shoelace(ring)), waterArea: (hb + ui) * d.h, top: 2 * ui };
}

/** Linea spezzata v(u) (u crescente), costante fuori dai capi. */
function polyV(P, u) {
  if (u <= P[0][0]) return P[0][1];
  for (let i = 1; i < P.length; i++) if (u <= P[i][0]) { const a = P[i - 1], b = P[i]; return b[0] - a[0] < 1e-12 ? b[1] : a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0]); }
  return P[P.length - 1][1];
}

/**
 * Una scarpata dal punto (sgn·u0, v0) verso fuori fino al terreno T(u): sale
 * di 1/up dove il terreno sta sopra (sterro), scende di 1/down dove sta sotto
 * (riporto; down = 0: non scende e si ferma lì). Il punto d'incontro si cerca
 * a passi di du e si affina per bisezione; oltre reach o fuori dal DTM ok = false.
 * Ritorna { u, v, kind: "cut"|"fill"|null, ok }.
 */
function meet(T, sgn, u0, v0, up, down, du, reach) {
  const T0 = T(sgn * u0);
  if (!Number.isFinite(T0)) return { u: sgn * u0, v: v0, kind: null, ok: false };
  if (Math.abs(T0 - v0) < 1e-9) return { u: sgn * u0, v: v0, kind: "cut", ok: true };
  const cut = T0 > v0;
  if (!cut && !down) return { u: sgn * u0, v: v0, kind: null, ok: true };
  const s = cut ? up : down, dir = cut ? 1 : -1;
  const vS = (w) => v0 + dir * (w - u0) / s;
  const f = (w) => { const t = T(sgn * w); return Number.isFinite(t) ? (t - vS(w)) * dir : NaN; };
  let a = u0;
  for (let w = u0 + du; w <= u0 + reach + 1e-9; w += du) {
    const fw = f(w);
    if (!Number.isFinite(fw)) return { u: sgn * a, v: vS(a), kind: cut ? "cut" : "fill", ok: false };
    if (fw <= 0) {
      let lo = a, hi = w;
      for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2, fm = f(m); if (fm > 0) lo = m; else hi = m; }
      const u = (lo + hi) / 2;
      return { u: sgn * u, v: vS(u), kind: cut ? "cut" : "fill", ok: true };
    }
    a = w;
  }
  return { u: sgn * a, v: vS(a), kind: cut ? "cut" : "fill", ok: false, far: true };
}

/**
 * Sezione trasversale a una stazione. T(u) = quota del terreno MENO quella
 * dello scorrimento (NaN fuori dal DTM). Dalla fine della banchina una
 * scarpata sale (sterro, terreno sopra il ciglio) o scende (riporto) fino al
 * terreno; il punto d'incontro si cerca a passi di du e si affina per
 * bisezione. D = fondo scavo / piano di posa: scarpata, banchina, esterno del
 * rivestimento. Aree fra terreno e D: sterro dove il terreno sta sopra,
 * riporto dove sta sotto.
 * dz > 0 (0.23): la sezione sta sul muretto di chiusura di un salto alto dz → fra
 * le facce esterne del rivestimento D scende di dz (il muretto arriva al fondo del
 * rivestimento basso): due vertici di D a ±uo, prima e dopo lo scalino.
 * Ritorna { L, R: { u, v, kind: "cut"|"fill"|null, ok }, D, cut, fill, ok }.
 */
export function ditchCross(sh, T, { du = 0.1, reach = 50, dz = 0 } = {}) {
  const { d, ue, uo, ub, h } = sh;
  const L = meet(T, -1, ue, h, d.cut, d.fill, du, reach), R = meet(T, 1, ue, h, d.cut, d.fill, du, reach);
  const D = dz > 0
    ? [[L.u, L.v], [-ue, h], [-uo, h], [-uo, h - dz], [-ub, -sh.tf - dz], [ub, -sh.tf - dz], [uo, h - dz], [uo, h], [ue, h], [R.u, R.v]]
    : [[L.u, L.v], [-ue, h], [-uo, h], [-ub, -sh.tf], [ub, -sh.tf], [uo, h], [ue, h], [R.u, R.v]];
  // aree: campioni ogni du più i vertici di D, (T − D) lineare fra due campioni; allo scalino un campione per lato
  const us = D.map((q) => q[0]);
  if (dz > 0) us.push(-uo - 1e-7, -uo + 1e-7, uo - 1e-7, uo + 1e-7);
  for (let u = Math.ceil(L.u / du) * du; u < R.u; u += du) us.push(u);
  us.sort((a, b) => a - b);
  let cut = 0, fill = 0, g0 = NaN, u0 = NaN;
  for (const u of us) {
    const t = T(u), g = Number.isFinite(t) ? t - polyV(D, u) : NaN;
    if (Number.isFinite(g) && Number.isFinite(g0) && u > u0) {
      const w = u - u0;
      if (g0 >= 0 && g >= 0) cut += (g0 + g) / 2 * w;
      else if (g0 <= 0 && g <= 0) fill -= (g0 + g) / 2 * w;
      else { const r = g0 / (g0 - g) * w; if (g0 > 0) { cut += g0 * r / 2; fill -= g * (w - r) / 2; } else { fill -= g0 * r / 2; cut += g * (w - r) / 2; } }
    }
    g0 = g; u0 = u;
  }
  return { L, R, D, cut, fill, ok: L.ok && R.ok };
}

/* ---------- mesh: anelli a topologia fissa fra le stazioni ---------- */

/** Dove g cambia segno fra due campioni, il campione libero più vicino va sull'incrocio (bisezione). */
function snapCross(us, fixed, g) {
  for (let j = 0; j + 1 < us.length; j++) {
    const ga = g(us[j]), gb = g(us[j + 1]);
    if (!(ga * gb < 0)) continue;
    let lo = us[j], hi = us[j + 1];
    for (let it = 0; it < 40; it++) { const mid = (lo + hi) / 2; if (g(mid) * ga > 0) lo = mid; else hi = mid; }
    const x = (lo + hi) / 2;
    const k = !fixed[j + 1] && (fixed[j] || us[j + 1] - x < x - us[j]) ? j + 1 : !fixed[j] ? j : -1;
    if (k >= 0) us[k] = x;
  }
}
/** Il campione libero accanto a x (campioni crescenti) va su x: lo spigolo di una scarpata. */
function snapAt(us, fixed, x) {
  let j = 0;
  while (j + 1 < us.length && us[j + 1] < x) j++;
  if (j + 1 >= us.length || Math.abs(us[j] - x) < 1e-9 || Math.abs(us[j + 1] - x) < 1e-9) return;
  const k = !fixed[j + 1] && (fixed[j] || us[j + 1] - x < x - us[j]) ? j + 1 : !fixed[j] ? j : -1;
  if (k >= 0) us[k] = x;
}

/**
 * u lungo D a passi fissi per tratto (stessa topologia a ogni stazione): scarpata nS, banchina nB, parete nL, fondo nM.
 * A ±uo due campioni alla stessa u (0.23): lo scalino di D sul muretto di un salto (fuori dal muretto coincidono).
 */
function ringU(c, sh, { nS = 10, nB = 2, nL = 3, nM = 2 } = {}) {
  const out = [], fixed = [];
  const seg = (a, b, n) => { for (let i = 0; i < n; i++) { out.push(a + (b - a) * i / n); fixed.push(i === 0); } };
  seg(c.L.u, -sh.ue, nS); seg(-sh.ue, -sh.uo, nB); out.push(-sh.uo); fixed.push(true); seg(-sh.uo, -sh.ub, nL); seg(-sh.ub, sh.ub, nM);
  seg(sh.ub, sh.uo, nL); out.push(sh.uo); fixed.push(true); seg(sh.uo, sh.ue, nB); seg(sh.ue, c.R.u, nS); out.push(c.R.u); fixed.push(true);
  return { us: out, fixed };
}
/**
 * D ai campioni: dei due campioni alla stessa u il primo prende il primo vertice di D lì, il secondo l'ultimo
 * (lo scalino del muretto); senza scalino sono lo stesso punto e i loro triangoli nulli si tolgono.
 */
const dAtSamples = (D, us) => us.map((u, j) => {
  const first = j + 1 < us.length && us[j + 1] === u, last = j > 0 && us[j - 1] === u, at = first || last ? D.filter((q) => q[0] === u) : [];
  return at.length ? at[first ? 0 : at.length - 1][1] : polyV(D, u);
});

/**
 * Loft di anelli (stessa lunghezza) con i tappi: ogni anello è un poligono
 * [basso₀…basso_N, alto_N…alto₀]; i tappi a strisce fra basso e alto.
 * flip = null: facce girate se il volume viene negativo (normali verso
 * fuori); per un solido quasi tutto a spessore zero (il riporto dove non c'è)
 * il segno del volume è rumore → il verso si passa (flip true/false).
 */
function loftBand(rings, flip = null, zero = null) {
  const n = rings.length, m = rings[0].length, half = m / 2;
  const P = new Float64Array(n * m * 3), I = [];
  rings.forEach((r, i) => r.forEach((p, j) => { P.set(p, 3 * (i * m + j)); }));
  // zero[i][j]: spessore nullo nel campione j della stazione i → sopra e sotto coincidono: le due facce si tolgono insieme
  const empty = (i, j) => zero && zero[i][j] && zero[i][j + 1] && zero[i + 1][j] && zero[i + 1][j + 1];
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j < m; j++) {
    if (j < half - 1 && empty(i, j)) continue;                                      // basso j → j+1
    if (j >= half && j < m - 1 && empty(i, m - 2 - j)) continue;                    // alto (stesso tratto, al contrario)
    const a = i * m + j, b = i * m + (j + 1) % m, c = (i + 1) * m + (j + 1) % m, e = (i + 1) * m + j;
    I.push(a, b, c, a, c, e);
  }
  for (const [i, flip] of [[0, true], [n - 1, false]]) for (let j = 0; j + 1 < half; j++) {
    const b0 = i * m + j, b1 = i * m + j + 1, t1 = i * m + (m - 2 - j), t0 = i * m + (m - 1 - j);
    if (flip) I.push(b0, t1, b1, b0, t0, t1); else I.push(b0, b1, t1, b0, t1, t0);
  }
  const mesh = { positions: P, index: Uint32Array.from(I) };
  mesh.flipped = flip === null ? meshVolume(mesh) < 0 : flip;
  if (mesh.flipped) for (let k = 0; k < mesh.index.length; k += 3) { const t = mesh.index[k + 1]; mesh.index[k + 1] = mesh.index[k + 2]; mesh.index[k + 2] = t; }
  return mesh;
}

/**
 * Via i triangoli di area nulla (scavo o riporto che non c'è) e i vertici rimasti senza triangoli.
 * Restano quelli a tre vertici distinti e ALLINEATI (area nulla, nessuno spigolo nullo): ricuciono le
 * giunzioni a T dove due campioni stanno sulla stessa u (±hw dentro/fuori, le due sezioni sulla soglia
 * delle pareti) — senza, la mesh chiude per posizione ma non per topologia (Rhino: isClosed falso).
 */
export function compactMesh({ positions: P, index: I }, eps = 1e-6) {
  const keep = [], used = new Int32Array(P.length / 3).fill(-1), Q = [];
  const same = (a, b) => Math.abs(P[a] - P[b]) <= 1e-9 && Math.abs(P[a + 1] - P[b + 1]) <= 1e-9 && Math.abs(P[a + 2] - P[b + 2]) <= 1e-9;
  for (let k = 0; k < I.length; k += 3) {
    const a = 3 * I[k], b = 3 * I[k + 1], c = 3 * I[k + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
    if (Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) <= eps && (same(a, b) || same(b, c) || same(a, c))) continue;
    for (const v of [I[k], I[k + 1], I[k + 2]]) { if (used[v] < 0) { used[v] = Q.length / 3; Q.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); } keep.push(used[v]); }
  }
  return { positions: Float64Array.from(Q), index: Uint32Array.from(keep) };
}

/** Volume con segno di una mesh chiusa (teorema della divergenza). */
export function meshVolume({ positions: P, index: I }) {
  let v = 0;
  for (let k = 0; k < I.length; k += 3) {
    const a = 3 * I[k], b = 3 * I[k + 1], c = 3 * I[k + 2];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}

/** Superficie aperta fra anelli (strisce). */
function loftOpen(rings) {
  const n = rings.length, m = rings[0].length, P = new Float64Array(n * m * 3), I = [];
  rings.forEach((r, i) => r.forEach((p, j) => { P.set(p, 3 * (i * m + j)); }));
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < m; j++) { const a = i * m + j, b = a + 1, c = a + m + 1, e = a + m; I.push(a, b, c, a, c, e); }
  return { positions: P, index: Uint32Array.from(I) };
}

/**
 * Il fosso lungo le stazioni: sezioni, volumi per sezioni ragguagliate e
 * mesh nelle coordinate locali (x − O.x, y − O.y, z). zAt3(x, y) = quota del
 * DTM (NaN fuori). Stazioni senza terreno o con la scarpata che non lo trova
 * entro `reach` si contano in `miss` (lì la scarpata si ferma).
 * shapeAt(p) (facoltativo, 0.9): la sezione a ogni progressiva — nei raccordi
 * le misure variano lungo il tratto (stessa topologia degli anelli).
 * st.dz > 0 (0.23): la stazione sta sul muretto di chiusura di un salto alto dz (sulla faccia del
 * muretto due stazioni alla stessa progressiva, una per lato): il muretto va nel rivestimento.
 * Ritorna { sections, length, vol: { lining, cut, fill }, mesh: { lining, cut, fill, surface }, miss }.
 */
export function ditchSweep(stations, sh, zAt3, { O = { x: 0, y: 0 }, du = 0.1, reach = 50, ring = {}, shapeAt = null } = {}) {
  const sections = stations.map((st) => {
    const S = shapeAt ? shapeAt(st.p) : sh, dz = st.dz > 0 ? st.dz : 0;
    const T = (u) => zAt3(st.x + st.nx * u * st.k, st.y + st.ny * u * st.k) - st.z;
    const c = ditchCross(S, T, { du, reach, dz });
    const { us, fixed } = ringU(c, S, ring);
    // dove terreno e fondo scavo si incrociano fra due campioni, il campione libero più vicino va
    // sull'incrocio: la mesh ritrova il volume delle sezioni anche al passaggio sterro/riporto
    snapCross(us, fixed, (u) => T(u) - polyV(c.D, u));
    const Tu = us.map((u) => T(u)), Du = dAtSamples(c.D, us);
    // il muretto: fra la faccia esterna del rivestimento e la stessa abbassata di dz, largo fino a ±uo
    const wall = dz > 0 ? 2 * S.uo * dz : 0;
    return { p: st.p, x: st.x, y: st.y, z: st.z, nx: st.nx, ny: st.ny, k: st.k, cl: st.cl, sh: S, dz, wall, L: c.L, R: c.R, cut: c.cut, fill: c.fill, ok: c.ok, us, Tu, Du };
  });
  const vol = { lining: 0, cut: 0, fill: 0 };
  let length = 0;
  for (let i = 1; i < sections.length; i++) {
    const a = sections[i - 1], b = sections[i], dp = b.p - a.p;
    length += dp;
    vol.cut += (a.cut + b.cut) / 2 * dp; vol.fill += (a.fill + b.fill) / 2 * dp;
    vol.lining += (a.sh.liningArea + a.wall + b.sh.liningArea + b.wall) / 2 * dp;
  }
  const P3 = (s, u, v) => { let x = s.x + s.nx * u * s.k, y = s.y + s.ny * u * s.k; if (s.cl) [x, y] = toBisector(s, x, y); return [x - O.x, y - O.y, s.z + v]; };   // mai oltre la bisettrice degli spigoli
  let mesh = null, bands = null;
  // le stazioni doppie (faccia del muretto) servono allo scalino di scavo e riporto, non al rivestimento
  const uniq = sections.filter((s, j) => !j || s.p - sections[j - 1].p > 1e-9);
  if (uniq.length >= 2) {
    // il rivestimento è un solido vero: il suo verso si decide dal volume; il suo anello gira al
    // contrario di quelli di scavo e riporto (interno sopra, esterno sotto) → verso opposto.
    // Le sue sezioni anche a parte (0.21, «Porta in Revit»: Revit lo rifà raccordandole, come il canale)
    const liningRings = uniq.map((s) => [...s.sh.inner.map(([u, v]) => P3(s, u, v)), ...s.sh.outer.slice().reverse().map(([u, v]) => P3(s, u, v))]);
    const lining0 = loftBand(liningRings);
    bands = { lining: [liningRings] };
    // muretti (0.23): solidi a sé dentro il rivestimento, fra la faccia esterna abbassata (sotto) e quella vera (sopra)
    const walls = runsOf(sections, (s) => s.dz > 0).filter((r) => r.length >= 2).map((r) => {
      const rings = r.map((s) => [...s.sh.outer.map(([u, v]) => P3(s, u, v - s.dz)), ...s.sh.outer.slice().reverse().map(([u, v]) => P3(s, u, v))]);
      bands.lining.push(rings);
      return loftBand(rings);
    });
    const lining = walls.length ? Object.assign(mergeMeshes([lining0, ...walls]), { flipped: lining0.flipped }) : lining0;
    const band = (pick) => {
      const zero = [];
      const rings = sections.map((s) => {
        const lo = [], hi = [], z = [];
        s.us.forEach((u, j) => { const [a, b] = pick(s.Du[j], Number.isFinite(s.Tu[j]) ? s.Tu[j] : s.Du[j]); lo.push(P3(s, u, a)); hi.push(P3(s, u, b)); z.push(b - a < 1e-9); });
        zero.push(z);
        return lo.concat(hi.reverse());
      });
      return compactMesh(loftBand(rings, !lining.flipped, zero));
    };
    mesh = {
      lining,
      cut: band((D, T) => [D, Math.max(D, T)]),
      fill: band((D, T) => [Math.min(D, T), D]),
      surface: loftOpen(uniq.map((s) => {
        const S = s.sh, F = [[s.L.u, s.L.v], [-S.ue, S.h], [-S.uo, S.h], ...S.inner, [S.uo, S.h], [S.ue, S.h], [s.R.u, s.R.v]];
        return F.map(([u, v]) => P3(s, u, v));
      })),
    };
  }
  return { sections, length, vol, mesh, bands, miss: sections.filter((s) => !s.ok).length };
}

/**
 * Il fosso in tratti fra p0 e p1 (le divisioni dell'utente in cuts), come gli
 * altri tipi: { parts: [{ k (da k0 + 1), p0, p1, length, vol, mesh, miss, n, drops }], drops }.
 * SALTI (0.23, chiesto dall'utente: «almeno il muretto di chiusura, non un foglio»; com'era nel suo
 * modello Grasshopper dell'inalveazione PR3): i tratti finiscono sui salti come nel canale; sul lato
 * alto, sotto gli ultimi hw metri del rivestimento, un muretto largo fino ai bordi esterni del
 * rivestimento (±uo) che scende di dz, fino al fondo del rivestimento basso. Niente dente né magrone.
 * Il muretto sta nel cls del tratto alto; lo scavo scende sotto di lui.
 */
export function ditchPartsSweep(axis, prof, anchors, sh, zAt3, { O = { x: 0, y: 0 }, step = 1, cuts = [], p0 = -Infinity, p1 = Infinity, k0 = 0, shapeAt = null, extra = [], du = 0.1, reach = 50 } = {}) {
  const ax3 = buildAxis3D(axis, prof, anchors), res = { parts: [], drops: [] };
  if (ax3.pts.length < 2) return res;
  const shOf = shapeAt || (() => sh), map = anchorMap(anchors);
  const lo = Math.max(p0, ax3.pts[0].p), hi = Math.min(p1, ax3.pts[ax3.pts.length - 1].p);
  if (!(hi > lo)) return res;
  const ends = [];                                       // salti sui capi del pezzo: solo per il muretto
  for (const d of profileDrops(prof)) {
    const p = map.toP(d.q);
    if (p < lo - 1e-6 || p > hi + 1e-6 || p <= ax3.pts[0].p + 1e-6 || p >= ax3.pts[ax3.pts.length - 1].p - 1e-6) continue;
    const dr = { p, q: d.q, dir: d.zA < d.zB ? 1 : -1, dz: Math.abs(d.zB - d.zA) };
    if (p > lo + 1e-6 && p < hi - 1e-6) res.drops.push(dr); else ends.push(dr);
  }
  const B = [lo, hi, ...res.drops.map((d) => d.p)];
  for (const x of cuts) if (x > lo + 0.5 && x < hi - 0.5 && !res.drops.some((d) => Math.abs(d.p - x) < 0.5)) B.push(x);
  B.sort((a, b) => a - b);
  const bounds = B.filter((x, i) => !i || x - B[i - 1] > 1e-6);
  for (let i = 0; i + 1 < bounds.length; i++) {
    const a = bounds[i], b = bounds[i + 1];
    // muretti: salto alla fine col lato alto prima (sgn +1) o all'inizio col lato alto dopo (sgn −1)
    const walls = [];
    for (const d of [...res.drops, ...ends]) {
      const sgn = Math.abs(d.p - b) < 1e-6 && d.dir > 0 ? 1 : Math.abs(d.p - a) < 1e-6 && d.dir < 0 ? -1 : 0;
      const hw = shOf(d.p).d.hw;
      if (!sgn || !(hw > 0)) continue;
      const face = sgn > 0 ? Math.max(a, b - hw) : Math.min(b, a + hw);
      walls.push({ d, sgn, a: sgn > 0 ? face : a, b: sgn > 0 ? b : face, face });
    }
    // sul capo che cade su un salto, la stazione di questo tratto (la prima a monte, l'ultima a valle)
    const raw = sweepStations(axis, prof, anchors, { step, p0: a, p1: b, extra: [...extra, ...walls.map((w) => w.face)] });
    const st0 = raw.filter((s, k) => !(Math.abs(s.p - a) < 1e-9 && k + 1 < raw.length && Math.abs(raw[k + 1].p - a) < 1e-9)
      && !(Math.abs(s.p - b) < 1e-9 && k > 0 && Math.abs(raw[k - 1].p - b) < 1e-9));
    if (st0.length < 2) continue;
    // sulla faccia del muretto due stazioni: senza muretto dalla parte del tratto, col muretto dalla parte del salto
    const st = [];
    for (const s of st0) {
      const w = walls.find((x) => s.p >= x.a - 1e-9 && s.p <= x.b + 1e-9);
      if (!w) { st.push(s); continue; }
      const on = { ...s, dz: w.d.dz };
      if (Math.abs(s.p - w.face) < 1e-9 && w.b - w.a > 1e-6) st.push(...(w.sgn > 0 ? [s, on] : [on, s]));
      else st.push(on);
    }
    const sw = ditchSweep(st, sh, zAt3, { O, du, reach, shapeAt });
    res.parts.push({ k: k0 + res.parts.length + 1, p0: a, p1: b, length: sw.length, vol: sw.vol, mesh: sw.mesh, bands: sw.bands, miss: sw.miss, n: st0.length,
      drops: walls.map((w) => ({ p: w.d.p, dz: w.d.dz, face: w.face })) });
  }
  res.drops.push(...ends);
  res.drops.sort((x, y) => x.p - y.p);
  return res;
}

/* =========================================================================
   Canale a U — inalveazione in calcestruzzo (0.4).
   Scelte dell'utente (2026-10-04, disegni «inalveazione PR 3 PE idraulica
   400X250»):
   - sezione tipo: interno B × H, pareti tw, soletta di fondo ts; magrone tm
     largo come l'esterno più om per lato. La linea del profilo è lo
     SCORRIMENTO (fondo interno); a scelta il cielo (cima dei muri) o il piano
     di posa (fondo del magrone);
   - scavo: fondo largo come il magrone più se per lato, scarpe cut fino al DTM;
   - rinterro in materiale da rilevato fino in cima ai muri, poi banchina berm
     e scarpa fill fino al DTM, in salita o in discesa («reinterri a pendenza
     3/2, la stessa dello scavo»);
   - SALTI (due quote alla stessa progressiva; un lato più ripido del 100 % si
     rende verticale): sotto la fine della soletta alta un muro di testa hw
     che scende key sotto la soletta bassa (dente), col magrone sotto; dalla
     faccia del muro verso il lato alto un cuneo in misto cementato fra il
     magrone e la scarpa wedge che sale dal piede del dente. Muro e dente
     fanno parte del tratto alto, il cuneo è un oggetto a sé. Magrone nel
     longitudinale: uno strato tm sotto il fondo dell'opera, senza i raccordi
     del dettaglio (l'utente: complicazione inutile).
   Sezioni verticali come il fosso: area × lunghezza in pianta = volume vero
   di un solido sweepato in verticale.

   0.9 — SCATOLARE e famiglia del canale (scelte dell'utente 2026-10-05: lo
   scatolare è «un canale», i tombini veri non si fanno qui):
   - m scarpa delle pareti (0 = verticali; serve anche al raccordo col fosso
     trapezio), ch smussi interni agli angoli (cateti ch, 0 = spigolo vivo);
   - scatolare = U + soletta superiore tt (smussi anche in alto), platea = ts;
     scavo come il canale; rinterro fino al terreno se sta sopra, se no fino
     all'estradosso della soletta + ricoprimento minimo cover, poi banchina e
     scarpa fill solo in discesa (rilevato). Salti come il canale.
   ========================================================================= */

export const CHANNEL = Object.freeze({ B: 4, H: 2.5, tw: 0.3, ts: 0.3, tm: 0.1, om: 0.1, se: 0.5, cut: 1.5, berm: 0.5, fill: 1.5, hw: 0.4, key: 0.5, wedge: 1.5, ref: "invert", m: 0, ch: 0 });
/** Scatolare (box culvert): i default proposti all'utente (4,00 × 2,50, pareti, platea e soletta 0,30, smussi 0,20). */
export const BOX = Object.freeze({ ...CHANNEL, tt: 0.3, ch: 0.2, cover: 0 });
/** Salti: un lato più ripido di steep (100 %) e lungo al massimo len diventa verticale. */
export const DROP = Object.freeze({ steep: 1, len: 1, eps: 0.001 });

/**
 * Profilo coi salti ripidi resi verticali: il lato (a, b) più ripido di steep
 * e più corto di len diventa un salto a metà, le livellette accanto si
 * allungano fin lì (inalveazione: 0,84 m in 12 cm a 0+267,8, dentro lo
 * spessore del muro di testa). Ritorna { ...prof, pts, squared: quanti }.
 */
export function squareDrops(prof, { steep = DROP.steep, len = DROP.len } = {}) {
  const P = prof.pts.map((p) => ({ ...p }));
  const slope = (i) => {
    if (i < 0 || i + 1 >= P.length) return NaN;
    const ds = P[i + 1].s - P[i].s;
    return ds > 1e-6 ? (P[i + 1].z - P[i].z) / ds : NaN;
  };
  let n = 0;
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1], ds = b.s - a.s;
    if (!(ds > 1e-6) || ds > len || Math.abs(b.z - a.z) / ds <= steep) continue;
    const m = (a.s + b.s) / 2, gb = slope(i - 1), ga = slope(i + 1);
    a.z += (Number.isFinite(gb) ? gb : 0) * (m - a.s); a.s = m;
    b.z -= (Number.isFinite(ga) ? ga : 0) * (b.s - m); b.s = m;
    n++;
  }
  return { ...prof, pts: P, squared: n };
}

/** Salti della linea: punti consecutivi alla stessa progressiva con quote diverse → [{ q, zB (prima), zA (dopo) }]. */
export function profileDrops(prof, eps = DROP.eps) {
  const P = prof.pts, out = [];
  for (let i = 0; i < P.length;) {
    let j = i;
    while (j + 1 < P.length && Math.abs(P[j + 1].s - P[i].s) <= 1e-6) j++;
    if (j > i && Math.abs(P[j].z - P[i].z) > eps) out.push({ q: P[i].s, zB: P[i].z, zA: P[j].z });
    i = j + 1;
  }
  return out;
}

/**
 * Sezione del canale in coordinate (u orizzontale dall'asse, a destra +; v
 * verticale dal fondo interno). uo faccia esterna dei muri al fondo della
 * soletta (uoT in cima: le pareti a scarpa m si allargano salendo), um bordo
 * del magrone, ue spigolo del fondo scavo, ub fine della banchina; vs fondo
 * della soletta, vm fondo del magrone, vC cima dell'opera (dei muri, o
 * estradosso della soletta superiore), vTop cima della superficie finita.
 * lift = fondo interno − linea del profilo. std = la zona corrente (fuori dai
 * salti). roof: scatolare (soletta tt e smussi anche in alto; ricoprimento cover).
 * ring = la U (6 + 6 punti: smussi sempre presenti, anche nulli → la stessa
 * topologia in un raccordo); roofRing = la soletta con gli smussi alti (8 + 8).
 */
export function channelShape(c = CHANNEL, { roof = false } = {}) {
  const m = Math.max(0, c.m || 0), hb = c.B / 2, H = c.H, off = c.tw * Math.hypot(1, m);
  const ch = Math.max(0, Math.min(c.ch || 0, 0.45 * c.B, 0.45 * H));
  const tt = roof ? Math.max(0, c.tt || 0) : 0, cover = roof ? Math.max(0, c.cover || 0) : 0;
  const wo = (v) => hb + m * v + off;                    // faccia esterna del muro alla quota v
  const hbT = hb + m * H, vs = -c.ts, vm = -c.ts - c.tm;
  const uo = wo(vs), uoT = wo(H), um = uo + c.om, ue = um + c.se, ub = uoT + c.berm;
  const vC = H + tt, vTop = vC + cover;
  const inner = [[-hbT, H], [-(hb + m * ch), ch], [-hb + ch, 0], [hb - ch, 0], [hb + m * ch, ch], [hbT, H]];
  const outer = [[-uoT, H], [-wo(ch), ch], [-uo, vs], [uo, vs], [wo(ch), ch], [uoT, H]];
  const ring = [...inner, ...outer.slice().reverse()];
  let roofRing = null, areaRoof = 0;
  if (roof && tt > 0) {
    const hc = hb + m * (H - ch);
    const lo = [[-uoT, H], [-hbT, H], [-hc, H - ch], [-hbT + ch, H], [hbT - ch, H], [hc, H - ch], [hbT, H], [uoT, H]];
    const hi = [[-uoT, vC], [-hbT, vC], [-hbT, vC], [-hbT + ch, vC], [hbT - ch, vC], [hbT, vC], [hbT, vC], [uoT, vC]];
    roofRing = [...lo, ...hi.reverse()];
    areaRoof = Math.abs(shoelace(roofRing));
  }
  const lift = c.ref === "top" ? -vC : c.ref === "base" ? c.ts + c.tm : 0;
  const areaU = Math.abs(shoelace(ring)), areaLean = 2 * um * c.tm;
  return { c: { ...c }, roof: !!roofRing, m, ch, tt, cover, hb, hbT, uo, uoT, um, ue, ub, H, vs, vm, vC, vTop, inner, outer, ring, roofRing, lift,
    areaU, areaRoof, areaC: areaU + areaRoof, areaLean, gross: (uo + uoT) * (H - vs) + 2 * uoT * tt,
    waterArea: Math.abs(shoelace(inner)) - (roofRing ? ch * ch : 0), top: 2 * uoT,
    std: { kind: "std", vE: vm, ledge: vs, aBelow: areaLean, wall: 0, mix: 0 } };
}
/** Lo scatolare: il canale chiuso dalla soletta superiore. */
export const boxShape = (c = BOX) => channelShape(c, { roof: true });

/** ∫ max(0, g) sui campioni us (crescenti), g lineare fra due campioni; NaN salta l'intervallo. */
function posArea(us, g) {
  let A = 0, g0 = NaN, u0 = NaN;
  for (const u of us) {
    const gu = g(u);
    if (Number.isFinite(gu) && Number.isFinite(g0) && u > u0) {
      const w = u - u0;
      if (g0 >= 0 && gu >= 0) A += (g0 + gu) / 2 * w;
      else if (g0 > 0 || gu > 0) { const r = g0 / (g0 - gu) * w; A += g0 > 0 ? g0 * r / 2 : gu * (w - r) / 2; }
    }
    g0 = gu; u0 = u;
  }
  return A;
}

/**
 * Sezione del canale a una stazione. T(u) = terreno − fondo interno (NaN
 * fuori dal DTM). zone = sh.std o una zona di salto: { vE fondo dello scavo,
 * ledge piano del magrone fra il muro e il bordo, aBelow area dell'opera
 * sotto la soletta (magrone, dente, cuneo) }.
 * - scavo E: fondo vE largo 2·ue, scarpe 1/cut fino al terreno (solo in salita);
 * - superficie finita F: cima dei muri e banchina a H fino a ub, poi scarpa
 *   1/fill su o giù fino al terreno; oltre, il terreno;
 * - scavo = ∫ (T − E)⁺; rinterro = ∫ (F − min(T, E))⁺ − area lorda
 *   dell'opera (U piena, magrone, dente o cuneo): l'opera sta tutta fra il
 *   fondo dello scavo e la cima dei muri.
 * Senza terreno sotto l'opera (fuori dal DTM) la sezione è «asciutta»: niente
 * scavo né rinterro. Ritorna { L, R (piede della scarpa finita), EL, ER
 * (ciglio dello scavo), cut, fill, band, ok, dry, F, E, Lo (funzioni di u) }.
 * Scatolare (sh.roof): F = max(T, Fe), Fe piana a vTop (estradosso della
 * soletta + ricoprimento) fino a ub, poi in scarpa 1/fill solo in discesa:
 * dove il terreno sta sopra si rinterra fino al terreno.
 */
export function channelCross(sh, T, zone = null, { du = 0.1, reach = 50 } = {}) {
  const z = zone || sh.std, c = sh.c, { ub, ue, H } = sh, vE = z.vE;
  const dry = [-ue, 0, ue].some((u) => !Number.isFinite(T(u)));
  let L, R, F, Fe = null;
  if (sh.roof) {
    const vT = sh.vTop;
    const toe = (sgn) => { const t = T(sgn * ub); return t < vT ? meet(T, sgn, ub, vT, c.fill, c.fill, du, reach) : { u: sgn * ub, v: t, kind: null, ok: Number.isFinite(t) }; };
    L = toe(-1); R = toe(1);
    Fe = (u) => { const a = Math.abs(u); return a <= ub ? vT : vT - (a - ub) / c.fill; };
    F = (u) => { const t = T(u); return Number.isFinite(t) ? Math.max(t, Fe(u)) : NaN; };
  } else {
    L = meet(T, -1, ub, H, c.fill, c.fill, du, reach); R = meet(T, 1, ub, H, c.fill, c.fill, du, reach);
    F = (u) => { const a = Math.abs(u), f = u < 0 ? L : R, w = Math.abs(f.u); return a <= ub ? H : a >= w ? T(u) : H + (f.v - H) * (a - ub) / Math.max(1e-12, w - ub); };
  }
  const EL = meet(T, -1, ue, vE, c.cut, 0, du, reach), ER = meet(T, 1, ue, vE, c.cut, 0, du, reach);
  const E = (u) => { const a = Math.abs(u), e = u < 0 ? EL : ER; return a <= ue ? vE : a >= Math.abs(e.u) ? T(u) : vE + (a - ue) / c.cut; };
  const Lo = (u) => Math.min(T(u), E(u));
  const out = { L, R, EL, ER, cut: 0, fill: 0, band: 0, ok: !dry && L.ok && R.ok && EL.ok && ER.ok, dry, F, Fe, E, Lo, zone: z };
  if (dry) return out;
  const u0 = Math.min(L.u, EL.u), u1 = Math.max(R.u, ER.u);
  const us = [u0, u1, L.u, R.u, EL.u, ER.u];
  for (const k of [sh.uo, sh.uoT, sh.um, ub, ue]) us.push(-k, k);
  for (let u = Math.ceil(u0 / du) * du; u < u1; u += du) us.push(u);
  const xs = [...new Set(us.filter((u) => u >= u0 && u <= u1))].sort((a, b) => a - b);
  out.cut = posArea(xs, (u) => T(u) - E(u));
  out.band = posArea(xs, (u) => F(u) - Lo(u));
  out.fill = Math.max(0, out.band - sh.gross - z.aBelow);
  return out;
}

/**
 * Anelli a topologia fissa di una sezione del canale, per le mesh: ognuno è
 * [[u, basso, alto]…] con u crescente (il poligono è basso → , alto ←).
 * - cut: scarpata, fondo, scarpata dello scavo; basso = scavo, alto = terreno;
 * - right/left: rinterro di un lato, dal muro (sopra il magrone, o sopra il
 *   dente) fino al più lontano fra il piede della scarpa finita e il ciglio
 *   dello scavo; lo scalino del bordo del magrone ha due campioni alla stessa u;
 * - bottom: rinterro sotto l'opera, dove il terreno sta sotto lo scavo;
 * - top (scatolare): rinterro sopra la soletta, da una faccia all'altra.
 * Dove il terreno incrocia lo scavo, e sugli spigoli delle scarpate, va il
 * campione libero più vicino: la mesh ritrova l'area della sezione.
 * Pareti a scarpa: fra uo e uoT il rinterro sta sotto la faccia esterna del
 * muro (tre campioni fissi: piede del muro, cima del muro, cima dell'opera;
 * a pareti verticali tutti sulla stessa u).
 */
export function channelRings(sh, cr, T, { nS = 10 } = {}) {
  const { uo, uoT, um, ue, ub, H, vs } = sh, zn = cr.zone;
  const us = [], fixed = [];
  const seg = (a, b, n) => { for (let j = 0; j < n; j++) { us.push(a + (b - a) * j / n); fixed.push(j === 0); } };
  seg(cr.EL.u, -ue, nS); seg(-ue, ue, 6); seg(ue, cr.ER.u, nS); us.push(cr.ER.u); fixed.push(true);
  snapCross(us, fixed, (u) => T(u) - cr.E(u));
  const cut = us.map((u) => {
    const e = cr.E(u), t = T(u), l = Number.isFinite(e) ? e : zn.vE;
    return [u, l, cr.dry || !Number.isFinite(t) ? l : Math.max(l, t)];
  });
  const side = (sgn) => {
    const F = sgn > 0 ? cr.R : cr.L, E = sgn > 0 ? cr.ER : cr.EL;
    const fx = [[uo, "w"], [uoT, "t0"], [uoT, "t"], [um, "l"], [um, "s"], [ub, ""], [ue, ""]].sort((a, b) => a[0] - b[0]);
    const out = Math.max(Math.abs(F.u), Math.abs(E.u), fx[fx.length - 1][0]);
    const xs = [], kind = [], fix = [];
    fx.forEach(([u, k], j) => {
      xs.push(u); kind.push(k); fix.push(true);
      const next = j + 1 < fx.length ? fx[j + 1][0] : out, n = k === "w" || k === "t0" || k === "l" ? 0 : j + 1 < fx.length ? 3 : nS;
      for (let q = 1; q < n; q++) { xs.push(u + (next - u) * q / n); kind.push(""); fix.push(false); }
    });
    xs.push(out); kind.push(""); fix.push(true);
    snapCross(xs, fix, (u) => T(sgn * u) - cr.E(sgn * u));
    if (cr.Fe && !cr.dry) snapCross(xs, fix, (u) => T(sgn * u) - cr.Fe(sgn * u));    // scatolare: dove il terreno passa la cima del rilevato
    for (const x of [Math.abs(F.u), Math.abs(E.u)]) snapAt(xs, fix, x);
    const wall = (u) => (uoT - uo < 1e-9 ? H : vs + (u - uo) * (H - vs) / (uoT - uo));   // faccia esterna del muro (a scarpa)
    const r = xs.map((u, j) => {
      const U = sgn * u, k = kind[j], ledge = k === "l" || u < um - 1e-9;
      let l = ledge ? zn.ledge : cr.Lo(U), h = cr.F(U);
      if (!Number.isFinite(l)) l = zn.vE;
      if (cr.dry || !Number.isFinite(h)) h = l;
      else if (k === "w") h = Math.min(h, vs);
      else if (k === "t0") h = Math.min(h, H);
      else if (k !== "t" && u < uoT - 1e-9) h = Math.min(h, wall(u));
      return [U, l, Math.max(l, h)];
    });
    return sgn > 0 ? r : r.reverse();
  };
  const bu = [], bf = [];
  for (let j = 0; j <= 6; j++) { bu.push(-um + 2 * um * j / 6); bf.push(j === 0 || j === 6); }
  snapCross(bu, bf, (u) => T(u) - zn.vE);
  const bottom = bu.map((u) => { const t = T(u), v = zn.vE; return [u, cr.dry || !Number.isFinite(t) ? v : Math.min(t, v), v]; });
  let top = null;
  if (sh.roof) {
    const tu = [], tf = [];
    for (let j = 0; j <= 8; j++) { tu.push(-uoT + 2 * uoT * j / 8); tf.push(j === 0 || j === 8); }
    if (!cr.dry) snapCross(tu, tf, (u) => T(u) - cr.Fe(u));
    top = tu.map((u) => { const f = cr.F(u); return [u, sh.vC, cr.dry || !Number.isFinite(f) ? sh.vC : Math.max(sh.vC, f)]; });
  }
  return { cut, right: side(1), left: side(-1), bottom, top };
}

/**
 * La superficie finita di una sezione del canale (il velo, 0.22): [[u, v]…] da sinistra a destra, a topologia fissa per la mesh.
 * Canale aperto: piede (o ciglio) della scarpa finita, banchina e cima dei muri a H, le pareti e il fondo interni (sh.inner, smussi
 * compresi), poi lo stesso a destra; fra la banchina e il piede F è una retta: bastano i capi. Scatolare: F = max(terreno, rilevato)
 * da piede a piede, nS campioni per scarpa e 8 sopra la soletta, col campione libero dove il terreno passa la cima del rilevato.
 * Sezione asciutta (senza terreno sotto): solo l'opera, cima dei muri e interno o estradosso della soletta; i punti delle scarpe
 * restano sui bordi (doppi: i triangoli nulli si tolgono).
 */
function channelFinish(sh, cr, T, { nS = 10 } = {}) {
  const { uoT, ub, H } = sh;
  if (!sh.roof) {
    if (cr.dry) return [[-uoT, H], [-uoT, H], [-uoT, H], ...sh.inner, [uoT, H], [uoT, H], [uoT, H]];
    return [[cr.L.u, cr.L.v], [-ub, H], [-uoT, H], ...sh.inner, [uoT, H], [ub, H], [cr.R.u, cr.R.v]];
  }
  const us = [], fx = [];
  const seg = (a, b, n) => { for (let j = 0; j < n; j++) { us.push(a + (b - a) * j / n); fx.push(j === 0); } };
  if (cr.dry) { seg(-uoT, -uoT, nS); seg(-uoT, uoT, 8); seg(uoT, uoT, nS); us.push(uoT); return us.map((u) => [u, sh.vC]); }
  const L = Math.min(cr.L.u, -ub), R = Math.max(cr.R.u, ub);
  seg(L, -ub, nS); seg(-ub, ub, 8); seg(ub, R, nS); us.push(R); fx.push(true);
  snapCross(us, fx, (u) => T(u) - cr.Fe(u));
  return us.map((u) => { const f = cr.F(u); return [u, Number.isFinite(f) ? f : cr.Fe(u)]; });
}

/** Area del poligono di un anello [[u, basso, alto]…]. */
export const ringArea = (r) => Math.abs(shoelace([...r.map(([u, l]) => [u, l]), ...r.slice().reverse().map(([u, , h]) => [u, h])]));

/** Più mesh in una (punti in coda, indici spostati); le vuote si saltano. */
export function mergeMeshes(list) {
  const ms = list.filter((m) => m && m.index.length);
  let nP = 0, nI = 0;
  for (const m of ms) { nP += m.positions.length; nI += m.index.length; }
  const positions = new Float64Array(nP), index = new Uint32Array(nI);
  let p = 0, k = 0;
  for (const m of ms) {
    positions.set(m.positions, p);
    for (let i = 0; i < m.index.length; i++) index[k + i] = m.index[i] + p / 3;
    p += m.positions.length; k += m.index.length;
  }
  return { positions, index };
}

/** Tratti consecutivi di elementi che soddisfano pred. */
function runsOf(arr, pred) {
  const out = [];
  let cur = null;
  for (const x of arr) { if (pred(x)) { if (!cur) out.push(cur = []); cur.push(x); } else cur = null; }
  return out;
}

/**
 * Il canale lungo l'asse. Tratti fra i salti (e le divisioni dell'utente);
 * per ogni tratto le stazioni (vertici, passo, facce dei muri, inizio dei
 * cunei) con la loro zona — sulla faccia del muro due sezioni alla stessa
 * progressiva, una per lato —, le sezioni, i volumi per sezioni ragguagliate
 * e le mesh nelle coordinate locali (x − O.x, y − O.y, z). zAt3(x, y) = DTM.
 * 0.9: p0/p1 = solo quel pezzo dell'asse (un tratto della «sezione» di
 * un'opera; i salti sui capi danno ancora il muro di testa al tratto alto),
 * k0 = numerazione dei tratti, shapeAt(p) = la sezione a ogni progressiva
 * (raccordi); sh.roof = scatolare (la soletta va nel cls).
 * Ritorna { parts: [{ k, p0, p1, length, vol, mesh, miss, n, drops }], drops, miss, length, vol };
 *   vol e mesh: lining (U + soletta + muri di testa), lean (magrone), mix (cunei in misto cementato), cut (scavo), fill (rinterro);
 *   solo mesh: surface (la superficie finita, aperta: il velo, 0.22).
 */
export function channelSweep(axis, prof, anchors, sh, zAt3, { O = { x: 0, y: 0 }, step = 1, cuts = [], du = 0.1, reach = 50, nS = 10, p0: r0 = -Infinity, p1: r1 = Infinity, k0 = 0, shapeAt = null, extra: more = [] } = {}) {
  const KEYS = ["lining", "lean", "mix", "cut", "fill"];
  const res = { parts: [], drops: [], miss: 0, length: 0, vol: { lining: 0, lean: 0, mix: 0, cut: 0, fill: 0 } };
  const ax3 = buildAxis3D(axis, prof, anchors);
  if (ax3.pts.length < 2) return res;
  const shOf = shapeAt || (() => sh), map = anchorMap(anchors);
  const lo = Math.max(r0, ax3.pts[0].p), hi = Math.min(r1, ax3.pts[ax3.pts.length - 1].p);
  if (!(hi > lo)) return res;
  const ends = [];                                       // salti sui capi del pezzo: solo per il muro di testa
  for (const d of profileDrops(prof)) {
    const p = map.toP(d.q);
    if (p < lo - 1e-6 || p > hi + 1e-6 || p <= ax3.pts[0].p + 1e-6 || p >= ax3.pts[ax3.pts.length - 1].p - 1e-6) continue;
    const S = shOf(p), c = S.c;
    const zHi = Math.max(d.zB, d.zA) + S.lift, zLo = Math.min(d.zB, d.zA) + S.lift;
    const dr = { p, q: d.q, dir: d.zA < d.zB ? 1 : -1, dz: zHi - zLo, zHi, zLo, zD: zLo - c.ts - c.key };
    if (p > lo + 1e-6 && p < hi - 1e-6) res.drops.push(dr); else ends.push(dr);
  }
  const B = [lo, hi, ...res.drops.map((d) => d.p)];
  for (const x of cuts) if (x > lo + 0.5 && x < hi - 0.5 && !res.drops.some((d) => Math.abs(d.p - x) < 0.5)) B.push(x);
  B.sort((a, b) => a - b);
  const bounds = B.filter((x, i) => !i || x - B[i - 1] > 1e-6);
  const P3 = (s, u, v) => { let x = s.x + s.nx * u * s.k, y = s.y + s.ny * u * s.k; if (s.cl) [x, y] = toBisector(s, x, y); return [x - O.x, y - O.y, s.z + v]; };   // mai oltre la bisettrice degli spigoli
  for (let i = 0; i + 1 < bounds.length; i++) {
    const p0 = bounds[i], p1 = bounds[i + 1];
    const zIn = (p) => zAt(prof, map.toQ(p), p >= p1 - 1e-9 ? -1 : 1) + shOf(p).lift;   // sui capi che cadono su un salto, la quota di questo tratto
    // muri di testa: salto alla fine col lato alto prima (sgn +1) o all'inizio col lato alto dopo (sgn −1)
    const walls = [];
    for (const d of [...res.drops, ...ends]) {
      const sgn = Math.abs(d.p - p1) < 1e-6 && d.dir > 0 ? 1 : Math.abs(d.p - p0) < 1e-6 && d.dir < 0 ? -1 : 0;
      const c = shOf(d.p).c;
      if (!sgn || !(c.hw > 0)) continue;
      const face = sgn > 0 ? Math.max(p0, p1 - c.hw) : Math.min(p1, p0 + c.hw);
      const w = { d, sgn, a: sgn > 0 ? face : p0, b: sgn > 0 ? p1 : face, face, zPit: d.zD - c.tm, wedge: c.wedge, wa: null, wb: null };
      // cuneo: dalla faccia del muro verso il lato alto, finché la scarpa dal piede del dente incontra il fondo dello scavo
      if (c.wedge > 0) {
        const far = sgn > 0 ? p0 : p1, f = (p) => zIn(p) + shOf(p).vm - (w.zPit + Math.abs(p - face) / c.wedge);
        let s = far;
        if (f(far) < 0) { let a = face, b = far; for (let it = 0; it < 50; it++) { const m = (a + b) / 2; if (f(m) > 0) a = m; else b = m; } s = (a + b) / 2; }
        if (Math.abs(s - face) > 1e-4) { w.wa = Math.min(s, face); w.wb = Math.max(s, face); }
      }
      walls.push(w);
    }
    const extra = [...more];
    for (const w of walls) { extra.push(w.face); if (w.wa != null) extra.push(w.wa, w.wb); }
    const raw = sweepStations(axis, prof, anchors, { step, extra, p0, p1 });
    const st = raw.filter((s, k) => !(Math.abs(s.p - p0) < 1e-9 && k + 1 < raw.length && Math.abs(raw[k + 1].p - p0) < 1e-9)
      && !(Math.abs(s.p - p1) < 1e-9 && k > 0 && Math.abs(raw[k - 1].p - p1) < 1e-9));
    if (st.length < 2) continue;
    // zona di ogni stazione: sulla faccia del muro due sezioni (cuneo e muro) alla stessa progressiva
    const zonesAt = (s, zf, S) => {
      const c = S.c;
      for (const w of walls) {
        const inWall = s.p >= w.a - 1e-9 && s.p <= w.b + 1e-9, inWedge = w.wa != null && s.p >= w.wa - 1e-9 && s.p <= w.wb + 1e-9;
        if (!inWall && !inWedge) continue;
        const vD = w.d.zD - zf, wallZ = { kind: "wall", vD, vE: vD - c.tm, ledge: vD, wall: 2 * S.uo * (S.vs - vD), mix: 0 };
        wallZ.aBelow = wallZ.wall + S.areaLean;
        const vE = Math.min(S.vm, w.zPit + Math.abs(s.p - w.face) / w.wedge - zf);
        const wedgeZ = { kind: "wedge", vE, ledge: S.vs, wall: 0, mix: 2 * S.um * (S.vm - vE), aBelow: 2 * S.um * (S.vs - vE) };
        if (inWall && inWedge) return w.sgn > 0 ? [wedgeZ, wallZ] : [wallZ, wedgeZ];
        return [inWall ? wallZ : wedgeZ];
      }
      return [S.std];
    };
    const secs = [];
    for (const s of st) {
      const S = shOf(s.p), zf = s.z + S.lift;
      const T = (u) => zAt3(s.x + s.nx * u * s.k, s.y + s.ny * u * s.k) - zf;
      for (const zone of zonesAt(s, zf, S)) {
        const cr = channelCross(S, T, zone, { du, reach });
        secs.push({ p: s.p, x: s.x, y: s.y, z: zf, nx: s.nx, ny: s.ny, k: s.k, cl: s.cl, sh: S, zone, cr, T,
          a: { lining: S.areaC + zone.wall, lean: S.areaLean, mix: zone.mix, cut: cr.cut, fill: cr.fill } });
      }
    }
    const vol = { lining: 0, lean: 0, mix: 0, cut: 0, fill: 0 };
    let length = 0;
    for (let j = 1; j < secs.length; j++) {
      const a = secs[j - 1], b = secs[j], dp = b.p - a.p;
      length += dp;
      for (const key of KEYS) vol[key] += (a.a[key] + b.a[key]) / 2 * dp;
    }
    // --- mesh. La U è un solido vero: il verso si decide dal volume; gli anelli
    //     [basso…, alto al contrario] girano al contrario della U → verso opposto.
    //     Gli smussi nulli lasciano punti doppi negli anelli: compactMesh toglie i triangoli che ne vengono
    const uniq = secs.filter((s, j) => !j || s.p - secs[j - 1].p > 1e-9);
    // sezioni dei solidi civili (0.21, «Porta in Revit»): per ogni solido i gruppi di anelli consecutivi coi punti
    // nello stesso ordine; Revit li rifà raccordando una sezione con la successiva (spigoli veri, niente triangoli
    // lunghi e sottili). Le mesh restano quelle di sempre; i tagli e i ponti tolgono le sezioni dove cambiano le mesh
    const bands = { lining: [], lean: [], mix: [] };
    const uRings = uniq.map((s) => s.sh.ring.map(([u, v]) => P3(s, u, v)));
    const U0 = loftBand(uRings), fl = !U0.flipped;
    bands.lining.push(uRings);
    const roofed = uniq.every((s) => s.sh.roofRing);
    const roofRings = roofed ? uniq.map((s) => s.sh.roofRing.map(([u, v]) => P3(s, u, v))) : null;
    const roof = roofRings ? compactMesh(loftBand(roofRings)) : null;
    if (roofRings) bands.lining.push(roofRings);
    const band = (list, ringOf) => {
      if (list.length < 2) return null;
      const zero = [], rings = list.map((s) => {
        const r = ringOf(s);
        zero.push(r.map(([, l, h]) => h - l < 1e-9));
        return [...r.map(([u, l]) => P3(s, u, l)), ...r.slice().reverse().map(([u, , h]) => P3(s, u, h))];
      });
      return compactMesh(loftBand(rings, fl, zero));
    };
    const box = (list, w, lo, hi, cls) => {
      const ringOf = (s) => [[-w(s), lo(s), hi(s)], [w(s), lo(s), hi(s)]];
      // solo scatole con lo spessore in ogni stazione: il cuneo che finisce a zero (una sezione senza area) resta ai triangoli
      if (cls && list.length >= 2 && list.every((s) => hi(s) - lo(s) > 1e-6))
        bands[cls].push(list.map((s) => { const [a, b] = ringOf(s); return [P3(s, a[0], a[1]), P3(s, b[0], b[1]), P3(s, b[0], b[2]), P3(s, a[0], a[2])]; }));
      return band(list, ringOf);
    };
    const wallRuns = runsOf(secs, (s) => s.zone.kind === "wall");
    const rg = new Map(secs.map((s) => [s, channelRings(s.sh, s.cr, s.T, { nS })]));
    const mesh = {
      lining: mergeMeshes([compactMesh(U0), roof, ...wallRuns.map((r) => box(r, (s) => s.sh.uo, (s) => s.zone.vD, (s) => s.sh.vs, "lining"))]),
      lean: mergeMeshes([...runsOf(secs, (s) => s.zone.kind !== "wall").map((r) => box(r, (s) => s.sh.um, (s) => s.sh.vm, (s) => s.sh.vs, "lean")),
        ...wallRuns.map((r) => box(r, (s) => s.sh.um, (s) => s.zone.vD - s.sh.c.tm, (s) => s.zone.vD, "lean"))]),
      mix: mergeMeshes(runsOf(secs, (s) => s.zone.kind === "wedge").map((r) => box(r, (s) => s.sh.um, (s) => s.zone.vE, (s) => s.sh.vm, "mix"))),
      cut: mergeMeshes([band(uniq, (s) => rg.get(s).cut)]),
      fill: mergeMeshes([band(secs, (s) => rg.get(s).right), band(secs, (s) => rg.get(s).left), band(secs, (s) => rg.get(s).bottom),
        roofed ? band(uniq, (s) => rg.get(s).top) : null]),
      // la superficie finita (0.22, il velo; aperta, come quella del fosso): la zona delle stazioni doppie tocca solo lo scavo
      surface: compactMesh(loftOpen(uniq.map((s) => channelFinish(s.sh, s.cr, s.T, { nS }).map(([u, v]) => P3(s, u, v))))),
    };
    const miss = uniq.filter((s) => !s.cr.ok).length;
    res.parts.push({ k: k0 + res.parts.length + 1, p0, p1, length, vol, mesh, bands, miss, n: uniq.length,
      drops: walls.map((w) => ({ p: w.d.p, dz: w.d.dz, face: w.face, wedge: w.wa != null ? w.wb - w.wa : 0 })),
      sections: secs.map((s) => ({ p: s.p, z: s.z, kind: s.zone.kind, zone: s.zone, a: s.a, ok: s.cr.ok, dry: s.cr.dry })) });
    res.miss += miss; res.length += length;
    for (const key of KEYS) res.vol[key] += vol[key];
  }
  res.drops.push(...ends);
  res.drops.sort((a, b) => a.p - b.p);
  return res;
}

/* =========================================================================
   DTM da punti (0.6): Delaunay (Delaunator iniettato, quello del Terrain
   Sculptor) a coordinate centrate, poi si «sbuccia» il bordo: Delaunay copre
   l'inviluppo convesso, e dove il rilievo rientra (strisce, corridoi, buchi
   aperti verso l'esterno) lo riempirebbe di triangoli lunghi su un terreno
   inventato. Dal contorno verso l'interno si tolgono i triangoli il cui lato
   esposto supera maxEdge; quelli interni, anche grandi, restano (lì i punti
   ci sono tutto attorno). maxEdge di default = 8 × la mediana dei lati
   (griglia di 1 m → ~10 m). Triangoli in senso antiorario visti dall'alto.
   ========================================================================= */
export function tinFromPoints(points, Delaunator, { maxEdge = null, k = 8 } = {}) {
  const n = points.length / 3;
  if (n < 3) throw new Error("servono almeno 3 punti");
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx += points[3 * i]; cy += points[3 * i + 1]; }
  cx /= n; cy /= n;
  const xy = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) { xy[2 * i] = points[3 * i] - cx; xy[2 * i + 1] = points[3 * i + 1] - cy; }
  const d = new Delaunator(xy), T = d.triangles, H = d.halfedges, nt = T.length / 3;
  if (!nt) throw new Error("i punti sono allineati: niente superficie");
  const len = (e) => { const a = T[e], b = T[e % 3 === 2 ? e - 2 : e + 1]; return Math.hypot(xy[2 * a] - xy[2 * b], xy[2 * a + 1] - xy[2 * b + 1]); };
  let median = 0;
  if (maxEdge == null) {
    const step = Math.max(1, Math.floor(T.length / 200000)), s = [];
    for (let e = 0; e < T.length; e += step) s.push(len(e));
    s.sort((a, b) => a - b);
    median = s[s.length >> 1];
    maxEdge = k * median;
  }
  const gone = new Uint8Array(nt), queue = [];
  for (let e = 0; e < T.length; e++) if (H[e] < 0) queue.push(e);
  let dropped = 0;
  while (queue.length) {
    const e = queue.pop(), t = (e / 3) | 0;
    if (gone[t] || len(e) <= maxEdge) continue;
    gone[t] = 1; dropped++;
    for (let j = 0; j < 3; j++) { const o = H[3 * t + j]; if (o >= 0 && !gone[(o / 3) | 0]) queue.push(o); }
  }
  // antiorario visto dall'alto (asse y verso nord)
  const F = new Uint32Array(3 * (nt - dropped));
  let m = 0;
  for (let t = 0; t < nt; t++) {
    if (gone[t]) continue;
    const a = T[3 * t], b = T[3 * t + 1], c = T[3 * t + 2];
    const area = (xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) - (xy[2 * b + 1] - xy[2 * a + 1]) * (xy[2 * c] - xy[2 * a]);
    if (area >= 0) { F[m++] = a; F[m++] = b; F[m++] = c; } else { F[m++] = a; F[m++] = c; F[m++] = b; }
  }
  if (!m) throw new Error("nessun triangolo dopo la pulizia del bordo");
  return { points, faces: F, dropped, maxEdge, median };
}

/* =========================================================================
   Tubo in trincea (0.7) — scelte dell'utente (2026-10-04 e 2026-10-05):
   - tubo da catalogo (materiale + DN → De e spessore) o a mano; la linea del
     profilo è lo SCORRIMENTO, a scelta l'asse, la generatrice inferiore
     esterna o il fondo dello scavo;
   - trincea a strati, valori di default della UNI EN 1610: letto di posa
     10 cm + DN/10, rinfianco fino all'estradosso, ricoprimento 30 cm sopra
     l'estradosso, reinterro fino al terreno, ripristino (strato superficiale)
     facoltativo; larghezza minima dalla norma (De + 0,40…1,00 m secondo il
     DN e le pareti, e un minimo per la profondità), costante per tratto;
   - pareti: fino a 1,50 m di profondità verticali, oltre a scarpa (D.Lgs.
     81/08: oltre 1,50 m armatura o scarpa); soglia, scarpa e modo per tratto
     modificabili. Le pareti verticali oltre la soglia (forzate) si contano
     come superficie da blindare.
   Sezioni verticali come il fosso e il canale (su pendenze di pochi punti
   per cento la sezione del tubo perpendicolare all'asse cambia di nulla).
   Il tubo nelle mesh è un poligono di 48 lati con il raggio ritoccato per
   avere la stessa area del cerchio: i volumi delle mesh tornano coi conti.
   ========================================================================= */

/** Catalogo: [DN, De, spessore] in mm. Valori nominali o tipici: da controllare col tubo scelto. */
export const PIPE_CATALOG = Object.freeze({
  pvc: { norm: "UNI EN 1401 SN8 (SDR 34)", dn: "OD", rows: [[110, 110, 3.2], [125, 125, 3.7], [160, 160, 4.7], [200, 200, 5.9], [250, 250, 7.3], [315, 315, 9.2], [400, 400, 11.7], [500, 500, 14.6], [630, 630, 18.4]] },
  pe: { norm: "UNI EN 13476-3 SN8", dn: "OD", rows: [[160, 160, 10.5], [200, 200, 14], [250, 250, 17], [315, 315, 22], [400, 400, 28.5], [500, 500, 36.5], [630, 630, 47.5], [800, 800, 61], [1000, 1000, 74], [1200, 1200, 85]] },
  cls: { norm: "UNI EN 1916", dn: "ID", rows: [[300, 400, 50], [400, 520, 60], [500, 640, 70], [600, 760, 80], [800, 1000, 100], [1000, 1240, 120], [1200, 1480, 140], [1500, 1840, 170], [1800, 2200, 200], [2000, 2440, 220]] },
  // acciaio saldato UNI EN 10224, DE della serie UNI EN 10220: fino al DN 500 gli spessori dei listini italiani
  // (Metalcondotte, Centrotubi: concordi), DN 600–1200 spessori tipici di magazzino (SSAB e listini); oltre, il tubo a mano
  acciaio: { norm: "UNI EN 10224", dn: "ID", rows: [[80, 88.9, 2.9], [100, 114.3, 3.2], [125, 139.7, 3.6], [150, 168.3, 4], [200, 219.1, 5], [250, 273, 5.6], [300, 323.9, 5.9], [350, 355.6, 6.3], [400, 406.4, 6.3], [450, 457.2, 6.3], [500, 508, 6.3], [600, 610, 6.3], [700, 711, 7.1], [800, 813, 8], [900, 914, 8.8], [1000, 1016, 10], [1200, 1219, 10]] },
  ghisa: { norm: "UNI EN 598", dn: "ID", rows: [[100, 118, 6], [150, 170, 6], [200, 222, 6.3], [250, 274, 6.8], [300, 326, 7.2], [350, 378, 7.7], [400, 429, 8.1], [450, 480, 8.6], [500, 532, 9], [600, 635, 9.9], [700, 738, 10.8], [800, 842, 11.7], [900, 945, 12.6], [1000, 1048, 13.5], [1200, 1255, 15.3], [1400, 1462, 17.1], [1600, 1668, 18.9], [1800, 1875, 20.7], [2000, 2082, 22.5]] },
});
/** Il tubo di un materiale e DN dal catalogo → { dn, De, s } in metri (null se non c'è). */
export function pipeFromCatalog(mat, dn) {
  const c = PIPE_CATALOG[mat], r = c && c.rows.find((x) => x[0] === dn);
  return r ? { dn: r[0], De: r[1] / 1000, s: r[2] / 1000 } : null;
}

/**
 * Tubo e trincea: PVC DN 315 di default; bed null = 10 cm + DN/10, width null = UNI EN 1610.
 * emb: rilevato di protezione dove il terreno sta sotto estradosso + ricoprimento (0.7.1),
 * banchina berm e scarpa bank (orizz./vert.); covMin: avviso sul ricoprimento dal terreno.
 */
export const PIPE = Object.freeze({ mat: "pvc", dn: 315, De: 0.315, s: 0.0092, ref: "invert", bed: null, cover: 0.3, restore: 0, width: null, walls: "auto", deep: 1.5, slope: 1,
  emb: true, berm: 0.5, bank: 1.5, covMin: 1 });
export const PIPE_N = 48;

/**
 * Larghezza minima della trincea (UNI EN 1610, prospetti 1 e 2): De + 0,40…1,00
 * secondo il DN se le pareti sono ripide (verticali o β > 60°), De + 0,40 se a
 * scarpa più dolce; e almeno 0,80 / 0,90 / 1,00 m oltre 1,00 / 1,75 / 4,00 m di
 * profondità.
 */
export function en1610Width(dn, De, depth, steep = true) {
  const a = !steep || dn <= 225 ? 0.4 : dn <= 350 ? 0.5 : dn <= 700 ? 0.7 : dn <= 1200 ? 0.85 : 1;
  const b = !(depth >= 1) ? 0 : depth <= 1.75 ? 0.8 : depth <= 4 ? 0.9 : 1;
  return Math.max(De + a, b);
}

/**
 * Sezione del tubo (u orizzontale dall'asse, v verticale dallo SCORRIMENTO):
 * vc asse, vb generatrice inferiore esterna, vt estradosso, vF fondo dello
 * scavo (sotto il letto). lift = scorrimento − linea del profilo.
 * Poligoni a 48 lati con raggio di ugual area: outer, inner ([u, v]).
 */
export function pipeShape(p = PIPE) {
  const De = p.De, s = Math.min(p.s, De / 2 - 1e-4), Di = De - 2 * s, R = De / 2, r = Di / 2;
  const bed = p.bed != null ? p.bed : 0.1 + p.dn / 10000;
  const vc = r, vb = -s, vt = r + R, vF = vb - bed;
  const lift = p.ref === "axis" ? -r : p.ref === "bottom" ? s : p.ref === "trench" ? s + bed : 0;
  const N = PIPE_N, kA = Math.sqrt(2 * Math.PI / (N * Math.sin(2 * Math.PI / N)));
  const circ = (rad) => Array.from({ length: N }, (_, j) => { const t = Math.PI + 2 * Math.PI * j / N; return [rad * kA * Math.cos(t), vc + rad * kA * Math.sin(t)]; });
  return { p: { ...p }, De, s, Di, R, r, Re: R * kA, bed, vc, vb, vt, vF, lift, cover: p.cover, restore: Math.max(0, p.restore || 0),
    emb: p.emb !== false, berm: Math.max(0, p.berm != null ? p.berm : PIPE.berm), bank: Math.max(0.01, p.bank || PIPE.bank),
    outer: circ(R), inner: circ(r), areaPipe: Math.PI * (R * R - r * r), areaDisk: Math.PI * R * R };
}

/**
 * Sezione della trincea a una stazione. T(u) = terreno − scorrimento (NaN
 * fuori dal DTM); W larghezza al fondo, m scarpa delle pareti (0 = verticali).
 * Pareti dal fondo fino al terreno (a scarpa: dove la scarpa lo incontra).
 * Strati, ognuno fra due quote e dentro la trincea sotto il terreno:
 *   bed [vF, vb] · surround [vb, vt] meno il tubo · cover [vt, vt + cover] ·
 *   fill [vt + cover, T − restore] · restore [T − restore, T];
 * cut = tutta la trincea sotto il terreno (= strati + tubo).
 * shore = altezza delle pareti verticali (le due), cov = terreno − estradosso
 * sull'asse. Senza terreno sotto la trincea la sezione è «asciutta».
 *
 * Rilevato di protezione (sh.emb, 0.7.1): dove il terreno sta sotto
 * estradosso + ricoprimento (vTop) la superficie finita S = max(T, Fe), con Fe
 * piana a vTop fino a ub (le pareti prolungate a vTop, uW, più la banchina) e
 * poi in scarpa 1/bank giù fino al terreno. Gli strati stanno fra il fondo e
 * le pareti della trincea (prolungate sopra il terreno) e S; emb = il resto
 * fra T e S, fuori dalla trincea (banchina, scarpe, e sotto il fondo se il
 * terreno sta più giù). covF = S − estradosso sull'asse. Senza rilevato S = T.
 * Ritorna anche S, Fe, SL/SR (le pareti incontrano S), toeL/toeR (piedi del
 * rilevato), uW, ub, vTop.
 */
export function pipeCross(sh, T, W, m, { du = 0.1, reach = 50 } = {}) {
  const hw = W / 2, vF = sh.vF, vTop = sh.vt + sh.cover;
  const dry = [-hw, 0, hw].some((u) => !Number.isFinite(T(u)));
  const uW = hw + m * (vTop - vF), ub = uW + sh.berm;
  const Fe = sh.emb ? (u) => { const a = Math.abs(u); return a <= ub ? vTop : vTop - (a - ub) / sh.bank; } : () => -Infinity;
  const S = (u) => { const t = T(u); return Number.isFinite(t) ? Math.max(t, Fe(u)) : NaN; };
  const edge = (G, sgn) => (m > 0 ? meet(G, sgn, hw, vF, m, 0, du, reach) : { u: sgn * hw, v: G(sgn * hw), kind: "cut", ok: Number.isFinite(G(sgn * hw)) });
  const EL = edge(T, -1), ER = edge(T, 1), SL = edge(S, -1), SR = edge(S, 1);
  const toe = (sgn) => {
    const t = T(sgn * ub);
    if (!sh.emb) return { u: sgn * hw, v: T(sgn * hw), ok: true };
    if (!(t < vTop)) return { u: sgn * ub, v: vTop, ok: Number.isFinite(t) };
    return meet(T, sgn, ub, vTop, sh.bank, sh.bank, du, reach);
  };
  const toeL = toe(-1), toeR = toe(1);
  const E = (u) => { const a = Math.abs(u); return a <= hw ? vF : vF + (a - hw) / m; };
  const out = { EL, ER, SL, SR, toeL, toeR, E, S, Fe, W, m, uW, ub, vTop, dry, ok: !dry && EL.ok && ER.ok && SL.ok && SR.ok && toeL.ok && toeR.ok,
    a: { bed: 0, surround: 0, cover: 0, fill: 0, restore: 0, cut: 0, emb: 0 }, shore: 0, cov: NaN, covF: NaN };
  if (dry) return out;
  out.cov = T(0) - sh.vt; out.covF = S(0) - sh.vt;
  if (!m) out.shore = Math.max(0, T(-hw) - vF) + Math.max(0, T(hw) - vF);
  const u0 = Math.min(EL.u, SL.u, toeL.u), u1 = Math.max(ER.u, SR.u, toeR.u), n = Math.max(80, Math.ceil((u1 - u0) / Math.min(du, 0.01)));
  const xs = [u0, u1, -hw, hw, -sh.R, sh.R, 0, EL.u, ER.u, SL.u, SR.u, toeL.u, toeR.u];
  if (sh.emb) xs.push(-uW, uW, -ub, ub);
  if (m > 0) {                                                 // dove le pareti tagliano i livelli (e il fondo del ripristino)
    for (const L of [sh.vb, sh.vt, vTop]) { const x = hw + m * (L - vF); xs.push(-x, x); }
    if (sh.restore > 0) xs.push(Math.min(-hw, SL.u + m * sh.restore), Math.max(hw, SR.u - m * sh.restore));
  }
  for (let i = 1; i < n; i++) xs.push(u0 + (u1 - u0) * i / n);
  for (let i = 1; i < 96; i++) xs.push(sh.R * Math.cos(Math.PI * i / 96));      // fitti sul bordo del tubo (in coseno)
  const us = [...new Set(xs.filter((u) => u >= u0 && u <= u1))].sort((a, b) => a - b);
  const { vb, vt, vc, R, cover, restore } = sh;
  const len = (e, u, s, a, b, hole) => {
    const lo = Math.max(a, e), hi = Math.min(b, s);
    if (!(hi > lo)) return 0;
    let L = hi - lo;
    if (hole && Math.abs(u) < R) { const h = Math.sqrt(R * R - u * u); L -= Math.max(0, Math.min(hi, vc + h) - Math.max(lo, vc - h)); }
    return Math.max(0, L);
  };
  // out: a pareti verticali il fondo E salta su ±hw (vF dentro, ∞ fuori) → due campioni lì, dentro e fuori
  const f = (u, outside = false) => {
    const t = T(u);
    if (!Number.isFinite(t)) return null;
    const s = Math.max(t, Fe(u)), e = outside ? Infinity : E(u), top = s - restore;
    return { bed: len(e, u, s, vF, vb), surround: len(e, u, s, vb, vt, true), cover: len(e, u, s, vt, vt + cover), fill: len(e, u, s, vt + cover, top),
      restore: restore > 0 ? len(e, u, s, Math.max(top, vt + cover), s) : 0, cut: Math.max(0, t - e), emb: Math.max(0, Math.min(s, e) - t) };
  };
  const smp = [];
  for (const u of us) {
    if (!m && Math.abs(Math.abs(u) - hw) < 1e-12) { if (u < 0) smp.push([u, true], [u, false]); else smp.push([u, false], [u, true]); }
    else smp.push([u, false]);
  }
  let prev = null, up = NaN;
  for (const [u, o] of smp) {
    const g = f(u, o);
    if (g && prev && u > up) for (const k in out.a) out.a[k] += (prev[k] + g[k]) / 2 * (u - up);
    prev = g; up = u;
  }
  return out;
}

/**
 * Anelli a topologia fissa di una sezione della trincea ([[u, basso, alto]…],
 * u crescente): campioni sulle due pareti (nS), sul fondo fuori dal tubo e
 * sotto il tubo nelle u dei vertici del suo poligono — il rinfianco abbraccia
 * il tubo vertice per vertice. Il rinfianco è in due: sotto e sopra l'asse.
 * Gli strati arrivano fin dove le pareti incontrano la superficie finita S
 * (SL, SR); lo scavo ha campioni suoi fino al ciglio (EL, ER); il rilevato
 * (emb) va da piede a piede, con due campioni su ±hw (dentro e fuori dalla
 * trincea: a pareti verticali il fondo E salta lì).
 */
export function pipeRings(sh, cr, T, { nS = 8, nB = 3, nE = 6 } = {}) {
  const hw = cr.W / 2, Re = sh.Re, us = [], fx = [];
  const { vF, vb, vt, vc, cover, restore } = sh, vTop = vt + cover;
  const seg = (a, b, n) => { for (let j = 0; j < n; j++) { us.push(a + (b - a) * j / n); fx.push(j === 0); } };
  const tAt = (u) => { const v = T(u); return cr.dry || !Number.isFinite(v) ? vF : v; };
  const sAt = (u) => { const v = cr.S(u); return cr.dry || !Number.isFinite(v) ? vF : v; };
  // sulle pareti a scarpa un campione dove tagliano i livelli degli strati (fondo del rinfianco,
  // estradosso, cima del ricoprimento), poi nS fino a S; verticali: tutti su ±hw
  const side = (sgn, e) => {
    const E = Math.abs(e), x = [hw, ...[vb, vt, vTop].map((L) => Math.min(E, hw + cr.m * (L - vF)))];
    x.push(Math.min(E, Math.max(x[3], E - cr.m * restore)), E);                // fondo del ripristino sulla parete
    return x.map((v) => sgn * v);
  };
  const L = side(-1, cr.SL.u).reverse(), R = side(1, cr.SR.u);
  seg(L[0], L[1], 2); seg(L[1], L[2], nS); seg(L[2], L[3], 1); seg(L[3], L[4], 1); seg(L[4], L[5], 1); seg(-hw, -Re, nB);
  const circ = new Set();                                 // i campioni dentro il tubo servono solo al rinfianco
  for (let j = 0; j < PIPE_N / 2; j++) { if (j) circ.add(us.length); us.push(Re * Math.cos(Math.PI + 2 * Math.PI * j / PIPE_N)); fx.push(true); }
  seg(Re, hw, nB); seg(R[0], R[1], 1); seg(R[1], R[2], 1); seg(R[2], R[3], 1); seg(R[3], R[4], nS); seg(R[4], R[5], 2); us.push(R[5]); fx.push(true);
  // la cima del reinterro piega dove il terreno passa la cima del rilevato: lì un campione libero
  if (sh.emb && !cr.dry) snapCross(us, fx, (u) => T(u) - vTop);
  const t = us.map(sAt);
  const e = us.map((u) => cr.E(u));
  const h = us.map((u) => (Math.abs(u) < Re ? Math.sqrt(Math.max(0, Re * Re - u * u)) : 0));
  const all = us.map((_, j) => j), base = all.filter((j) => !circ.has(j));
  const band = (lo, hi, idx = base) => idx.map((j) => { const l = Math.min(Math.max(lo(j), e[j]), t[j]), x = Math.max(l, Math.min(hi(j), t[j])); return [us[j], l, x]; });
  // scavo: dal ciglio sinistro al destro, fra il fondo (o le pareti) e il terreno dove sta sopra
  const cu = [], cf = [];
  const cseg = (a, b, n) => { for (let j = 0; j < n; j++) { cu.push(a + (b - a) * j / n); cf.push(j === 0); } };
  cseg(cr.EL.u, -hw, nS); cseg(-hw, hw, 6); cseg(hw, cr.ER.u, nS); cu.push(cr.ER.u); cf.push(true);
  if (!cr.dry) snapCross(cu, cf, (u) => T(u) - cr.E(u));
  const cut = cu.map((u) => { const x = tAt(u), y = cr.E(u); return [u, Math.min(x, y), x]; });
  // rilevato: da piede a piede, fra il terreno e il più basso fra S e il fondo/le pareti della trincea
  const eu = [], ef = [], eo = [];
  const eseg = (a, b, n, o = false) => { for (let j = 0; j < n; j++) { eu.push(a + (b - a) * j / n); ef.push(j === 0); eo.push(o); } };
  // fuori dalla trincea, per lato: ciglio, pareti su S, cima delle pareti, fine della banchina, piede (in ordine)
  const outPts = (sgn) => (sgn < 0 ? [cr.EL.u, cr.SL.u, cr.uW, cr.ub, cr.toeL.u] : [cr.ER.u, cr.SR.u, cr.uW, cr.ub, cr.toeR.u])
    .map((x) => Math.max(hw, Math.abs(x))).sort((a, b) => a - b);
  const oL = outPts(-1), oR = outPts(1), lastL = oL[4], lastR = oR[4];
  eseg(-lastL, -oL[3], nE, true);
  for (let k = 3; k > 0; k--) eseg(-oL[k], -oL[k - 1], 2, true);
  eseg(-oL[0], -hw, 1, true);                                                     // fuori dalla trincea fino alla parete
  eseg(-hw, hw, 6); eu.push(hw); ef.push(true); eo.push(false);                   // sotto la trincea (dentro)
  eseg(hw, oR[0], 1, true); for (let k = 0; k < 3; k++) eseg(oR[k], oR[k + 1], 2, true);
  eseg(oR[3], lastR, nE, true); eu.push(lastR); ef.push(true); eo.push(true);
  const C = (u, o) => Math.min(sAt(u), o && !cr.m ? Infinity : cr.E(u));
  if (sh.emb && !cr.dry) snapCross(eu, ef, (u) => C(u, Math.abs(u) > hw) - T(u));   // dove il rilevato si assottiglia a zero, un campione libero
  const emb = eu.map((u, j) => { const x = tAt(u); return [u, x, Math.max(x, C(u, eo[j]))]; });
  return {
    cut,
    bed: band(() => vF, () => vb),
    surroundLow: band(() => vb, (j) => vc - h[j], all),
    surroundUp: band((j) => vc + h[j], () => vt, all),
    cover: band(() => vt, () => vTop),
    fill: band(() => vTop, (j) => t[j] - restore),
    restore: restore > 0 ? band((j) => Math.max(t[j] - restore, vTop), (j) => t[j]) : null,
    emb,
  };
}

/**
 * La superficie finita sopra la trincea (il velo, 0.22): S = max(terreno, rilevato) dal bordo più esterno a sinistra (ciglio dello
 * scavo, parete su S o piede del rilevato) a quello a destra, nS campioni per lato e 6 sopra la trincea; col rilevato i campioni
 * liberi vanno sulla fine della banchina e dove il terreno passa la cima del rilevato. Senza rilevato è il terreno ripristinato.
 * Sezione asciutta: niente (tutti i punti sull'asse, triangoli nulli).
 */
function pipeFinish(sh, cr, T, { nS = 8 } = {}) {
  const hw = cr.W / 2, us = [], fx = [];
  const seg = (a, b, n) => { for (let j = 0; j < n; j++) { us.push(a + (b - a) * j / n); fx.push(j === 0); } };
  if (cr.dry) return Array.from({ length: 2 * nS + 7 }, () => [0, sh.vt]);
  const x0 = Math.min(cr.EL.u, cr.SL.u, cr.toeL.u, -hw), x1 = Math.max(cr.ER.u, cr.SR.u, cr.toeR.u, hw);
  seg(x0, -hw, nS); seg(-hw, hw, 6); seg(hw, x1, nS); us.push(x1); fx.push(true);
  if (sh.emb) { for (const x of [-cr.ub, cr.ub]) if (x > x0 && x < x1) snapAt(us, fx, x); snapCross(us, fx, (u) => T(u) - cr.Fe(u)); }
  return us.map((u) => { const s = cr.S(u); return [u, Number.isFinite(s) ? s : cr.vTop]; });
}

/** Tubo cavo fra anelli (esterno, interno: N punti ciascuno): pareti e corone ai capi; verso dal volume. */
function loftTube(outer, inner) {
  const n = outer.length, N = outer[0].length, P = new Float64Array(n * 2 * N * 3), I = [];
  const o = (i, j) => i * 2 * N + (j % N), q = (i, j) => i * 2 * N + N + (j % N);
  for (let i = 0; i < n; i++) for (let j = 0; j < N; j++) { P.set(outer[i][j], 3 * o(i, j)); P.set(inner[i][j], 3 * q(i, j)); }
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j < N; j++) {
    I.push(o(i, j), o(i + 1, j), o(i + 1, j + 1), o(i, j), o(i + 1, j + 1), o(i, j + 1));
    I.push(q(i, j), q(i, j + 1), q(i + 1, j + 1), q(i, j), q(i + 1, j + 1), q(i + 1, j));
  }
  for (let j = 0; j < N; j++) {
    I.push(o(0, j), o(0, j + 1), q(0, j + 1), o(0, j), q(0, j + 1), q(0, j));
    I.push(o(n - 1, j), q(n - 1, j + 1), o(n - 1, j + 1), o(n - 1, j), q(n - 1, j), q(n - 1, j + 1));
  }
  const mesh = { positions: P, index: Uint32Array.from(I) };
  if (meshVolume(mesh) < 0) for (let k = 0; k < mesh.index.length; k += 3) { const x = mesh.index[k + 1]; mesh.index[k + 1] = mesh.index[k + 2]; mesh.index[k + 2] = x; }
  return mesh;
}

/**
 * Il tubo lungo l'asse. Tratti fra i salti della linea (pozzetti di salto) e
 * le divisioni dell'utente; per ogni tratto pareti (auto: verticali fino a
 * deep, a scarpa oltre; «v» o «s» per tratto in partWalls) e larghezza (UNI
 * EN 1610 sul tratto, o quella data), sezioni, volumi per sezioni ragguagliate,
 * superficie da blindare e mesh nelle coordinate locali (x − O.x, y − O.y, z).
 * Ritorna { parts: [{ k, p0, p1, length, vol, shore, width, walls, minCov, minCovF, low, bank, mesh, miss, n, sections }], drops, miss, length, vol, shore }.
 *   vol e mesh: pipe (tubo), bed (letto), surround (rinfianco), cover (ricoprimento), fill (reinterro), restore (ripristino), cut (scavo), emb (rilevato);
 *   solo mesh: surface (la superficie finita sopra la trincea, aperta: il velo, 0.22).
 *   minCov / minCovF: ricoprimento minimo dal terreno / dalla superficie finita { v, p }; low: tratti col
 *   ricoprimento dal terreno sotto p.covMin, bank: tratti in rilevato — [{ p0, p1, v }] (v: il minimo, l'altezza massima).
 * 0.9: p0/p1 = solo quel pezzo dell'asse, k0 = numerazione dei tratti, shapeAt(p) = il tubo a ogni
 * progressiva (raccordo fra due tubi: tronco di cono); blendW = [{ a, b, c, W }]: nel raccordo [a, b]
 * (c = la progressiva del cambio) la larghezza va da quella del tratto alla media con W (l'altro lato) in c;
 * la larghezza UNI EN 1610 del tratto si cerca fuori dai raccordi. widthsOnly: solo le larghezze dei tratti.
 */
export function pipeSweep(axis, prof, anchors, sh, zAt3, { O = { x: 0, y: 0 }, step = 1, cuts = [], partWalls = {}, du = 0.1, reach = 50,
  p0: r0 = -Infinity, p1: r1 = Infinity, k0 = 0, shapeAt = null, extra: more = [], blendW = [], widthsOnly = false } = {}) {
  const KEYS = ["pipe", "bed", "surround", "cover", "fill", "restore", "cut", "emb"];
  const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
  const res = { parts: [], drops: [], miss: 0, length: 0, vol: zero(), shore: 0 };
  const ax3 = buildAxis3D(axis, prof, anchors);
  if (ax3.pts.length < 2) return res;
  const p = sh.p, map = anchorMap(anchors), shOf = shapeAt || (() => sh);
  const lo = Math.max(r0, ax3.pts[0].p), hi = Math.min(r1, ax3.pts[ax3.pts.length - 1].p);
  if (!(hi > lo)) return res;
  const inBlend = (x) => blendW.find((b) => x >= b.a - 1e-9 && x <= b.b + 1e-9);
  for (const d of profileDrops(prof)) {
    const x = map.toP(d.q);
    if (x > lo + 1e-6 && x < hi - 1e-6) res.drops.push({ p: x, q: d.q, dz: Math.abs(d.zA - d.zB) });
  }
  const B = [lo, hi, ...res.drops.map((d) => d.p)];
  for (const x of cuts) if (x > lo + 0.5 && x < hi - 0.5 && !res.drops.some((d) => Math.abs(d.p - x) < 0.5)) B.push(x);
  B.sort((a, b) => a - b);
  const bounds = B.filter((x, i) => !i || x - B[i - 1] > 1e-6);
  const P3 = (s, u, v) => { let x = s.x + s.nx * u * s.k, y = s.y + s.ny * u * s.k; if (s.cl) [x, y] = toBisector(s, x, y); return [x - O.x, y - O.y, s.z + v]; };   // mai oltre la bisettrice degli spigoli
  for (let i = 0; i + 1 < bounds.length; i++) {
    const p0 = bounds[i], p1 = bounds[i + 1], k = k0 + res.parts.length + 1;
    const mode = partWalls[k] || p.walls, mS = Math.max(0.01, p.slope);
    const stationsOf = (extra) => {
      const raw = sweepStations(axis, prof, anchors, { step, p0, p1, extra: [...more, ...extra] });
      const st = raw.filter((s, j) => !(Math.abs(s.p - p0) < 1e-9 && j + 1 < raw.length && Math.abs(raw[j + 1].p - p0) < 1e-9)
        && !(Math.abs(s.p - p1) < 1e-9 && j > 0 && Math.abs(raw[j - 1].p - p1) < 1e-9));
      // sui capi che cadono su un salto, la quota di questo tratto
      for (const s of st) { const z = zAt(prof, map.toQ(s.p), s.p >= p1 - 1e-9 ? -1 : 1); if (Number.isFinite(z)) s.z = z; }
      return st.map((s) => {
        const S = shOf(s.p), zf = s.z + S.lift;
        const T = (u) => zAt3(s.x + s.nx * u * s.k, s.y + s.ny * u * s.k) - zf;
        const depth = T(0) - S.vF;
        const vert = mode === "v" || (mode !== "s" && !(depth > p.deep));
        return { p: s.p, x: s.x, y: s.y, z: zf, nx: s.nx, ny: s.ny, k: s.k, cl: s.cl, sh: S, T, depth, m: vert ? 0 : mS };
      });
    };
    let secs = stationsOf([]);
    if (secs.length < 2) continue;
    // dove la profondità passa la soglia (pareti «auto») due sezioni alla stessa progressiva, una per
    // tipo di parete: la trincea fa lo scalino lì, e mesh e computo restano d'accordo
    const sw = [];
    for (let j = 1; j < secs.length; j++) {
      const a = secs[j - 1], b = secs[j];
      if (a.m !== b.m && Number.isFinite(a.depth) && Number.isFinite(b.depth) && Math.abs(b.depth - a.depth) > 1e-12) {
        const x = a.p + (p.deep - a.depth) / (b.depth - a.depth) * (b.p - a.p);
        if (x > a.p + 1e-6 && x < b.p - 1e-6) sw.push(x);
      }
    }
    if (sw.length) {
      secs = stationsOf(sw);
      const out = [];
      for (const s of secs) {
        if (sw.some((x) => Math.abs(x - s.p) < 1e-9)) {
          const prev = out[out.length - 1], mB = prev ? prev.m : s.m, mA = mB ? 0 : mS;
          out.push({ ...s, m: mB }, { ...s, m: mA });
        } else out.push(s);
      }
      secs = out;
    }
    let W = p.width;
    if (!(W > 0)) {
      W = 0;
      const pure = secs.filter((s) => !inBlend(s.p));                             // fuori dai raccordi (se ce n'è)
      for (const s of pure.length ? pure : secs) W = Math.max(W, en1610Width(s.sh.p.dn, s.sh.De, Number.isFinite(s.depth) ? s.depth : 0, s.m < 0.577));
      W = Math.ceil(W * 20 - 1e-9) / 20;                  // ai 5 cm
    }
    W = Math.max(W, sh.De + 0.1);
    if (widthsOnly) { res.parts.push({ k, p0, p1, width: W }); continue; }
    // nei raccordi la larghezza va verso la media dei due lati sulla progressiva del cambio
    const Wat = (s) => { const b = inBlend(s.p); const t = b ? 0.5 * (1 - Math.abs(s.p - b.c) / Math.max(1e-9, b.b - b.a)) : 0; return Math.max(s.sh.De + 0.1, W + (b ? b.W - W : 0) * t); };
    for (const s of secs) { s.W = Wat(s); s.cr = pipeCross(s.sh, s.T, s.W, s.m, { du, reach }); }
    const vol = zero();
    let length = 0, shore = 0;
    for (let j = 1; j < secs.length; j++) {
      const a = secs[j - 1], b = secs[j], dp = b.p - a.p;
      length += dp;
      for (const key of KEYS) if (key !== "pipe") vol[key] += (a.cr.a[key] + b.cr.a[key]) / 2 * dp;
      vol.pipe += (a.sh.areaPipe + b.sh.areaPipe) / 2 * dp;
      const sa = a.depth > p.deep ? a.cr.shore : 0, sb = b.depth > p.deep ? b.cr.shore : 0;
      shore += (sa + sb) / 2 * dp;
    }
    // --- mesh: il tubo, poi gli strati (anelli basso →, alto ←: tutti lo stesso verso, deciso sullo scavo)
    const uniq = secs.filter((s, j) => !j || s.p - secs[j - 1].p > 1e-9);           // il tubo non ha scalini
    const pipe = loftTube(uniq.map((s) => s.sh.outer.map(([u, v]) => P3(s, u, v))), uniq.map((s) => s.sh.inner.map(([u, v]) => P3(s, u, v))));
    const rg = secs.map((s) => pipeRings(s.sh, s.cr, s.T));
    const ringsOf = (key) => {
      const zeros = [];
      const rings = secs.map((s, j) => {
        const r = rg[j][key];
        zeros.push(r.map(([, l, x]) => x - l < 1e-9));
        return [...r.map(([u, l]) => P3(s, u, l)), ...r.slice().reverse().map(([u, , x]) => P3(s, u, x))];
      });
      return { rings, zeros };
    };
    // il verso da una scatola sulle stesse stazioni: lo scavo può mancare del tutto (tubo in rilevato) e un volume ~0 non orienta
    const fl = uniq.length > 1 ? loftBand(uniq.map((s) => [P3(s, -1, 0), P3(s, 1, 0), P3(s, 1, 1), P3(s, -1, 1)])).flipped : false;
    const band = (key) => { if (!rg[0][key]) return null; const r = ringsOf(key); return compactMesh(loftBand(r.rings, fl, r.zeros)); };
    const mesh = { pipe, cut: band("cut"), bed: band("bed"), surround: mergeMeshes([band("surroundLow"), band("surroundUp")]), cover: band("cover"), fill: band("fill"), restore: band("restore"), emb: band("emb"),
      surface: compactMesh(loftOpen(uniq.map((s) => pipeFinish(s.sh, s.cr, s.T).map(([u, v]) => P3(s, u, v))))) };      // il velo (0.22), solo mesh
    for (const key of KEYS) if (!mesh[key]) mesh[key] = { positions: new Float64Array(0), index: new Uint32Array(0) };
    const vertLen = secs.reduce((a, s, j) => a + (j && !s.m && !secs[j - 1].m ? s.p - secs[j - 1].p : 0), 0);
    let minCov = null, minCovF = null;
    for (const s of secs) {
      if (Number.isFinite(s.cr.cov) && (!minCov || s.cr.cov < minCov.v)) minCov = { v: s.cr.cov, p: s.p };
      if (Number.isFinite(s.cr.covF) && (!minCovF || s.cr.covF < minCovF.v)) minCovF = { v: s.cr.covF, p: s.p };
    }
    // tratti dove g > 0, coi capi interpolati fra due sezioni; v = la peggiore (min o max di val)
    const spans = (g, val, worst) => {
      const out = [];
      let cur = null;
      for (let j = 0; j < secs.length; j++) {
        const s = secs[j], x = g(s);
        if (!Number.isFinite(x)) { cur = null; continue; }
        const prev = j ? secs[j - 1] : null, xp = prev ? g(prev) : NaN;
        if (x > 0) {
          if (!cur) out.push(cur = { p0: Number.isFinite(xp) && xp <= 0 && x - xp > 0 ? prev.p + (0 - xp) / (x - xp) * (s.p - prev.p) : s.p, p1: s.p, v: val(s) });
          cur.p1 = s.p; cur.v = worst(cur.v, val(s));
        } else if (cur) { if (Number.isFinite(xp) && xp > 0 && xp - x > 0) cur.p1 = prev.p + xp / (xp - x) * (s.p - prev.p); cur = null; }
      }
      return out;
    };
    const low = Number.isFinite(p.covMin) && p.covMin > 0 ? spans((s) => p.covMin - s.cr.cov, (s) => s.cr.cov, Math.min) : [];
    const bank = spans((s) => s.cr.a.emb - 1e-3, (s) => Math.max(0, s.cr.covF - s.cr.cov), Math.max);
    const miss = secs.filter((s) => !s.cr.ok).length;
    res.parts.push({ k, p0, p1, length, vol, shore, width: W, mode, walls: { vertical: vertLen, slope: Math.max(0, length - vertLen) }, minCov, minCovF, low, bank, mesh, miss, n: secs.length,
      sections: secs.map((s) => ({ p: s.p, z: s.z, depth: s.depth, m: s.m, a: { ...s.cr.a, pipe: s.sh.areaPipe }, W: s.W, shore: s.cr.shore, cov: s.cr.cov, covF: s.cr.covF, ok: s.cr.ok, dry: s.cr.dry })) });
    res.miss += miss; res.length += length; res.shore += shore;
    for (const key of KEYS) res.vol[key] += vol[key];
  }
  return res;
}

/* =========================================================================
   Sezioni diverse lungo la stessa opera (0.9). Scelte dell'utente
   (2026-10-05):
   - tratti «da/a» con un tipo e misure propri; dove non c'è una riga vale
     la sezione dell'opera;
   - al cambio di sezione, fra sezioni COMPATIBILI un raccordo lungo a scelta
     col baricentro sulla progressiva del cambio (metà per lato), oppure il
     cambio netto; fra le altre sempre netto. Compatibili: lo stesso tipo con
     misure diverse, U ↔ scatolare (la soletta comincia e finisce di netto sul
     cambio), fosso ↔ U (le sponde si raddrizzano: il canale ha le pareti a
     scarpa), tubo ↔ tubo (tronco di cono, e la trincea si allarga);
   - il raccordo si divide fra i due tratti sulla progressiva del cambio: in
     ognuno variano le misure del suo tipo, fino alla media dei due lati sul
     cambio; scavo, magrone e rinterro seguono il tipo di ciascun lato.
   ========================================================================= */
export const SECTION_TYPES = Object.freeze(["ditch", "channel", "box", "pipe"]);
/** Raccordo: lunghezza proposta; sotto min un tratto non si fa (e un buco più corto si chiude). */
export const BLEND = Object.freeze({ len: 5, min: 0.5 });
const isNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Due sezioni si possono raccordare? */
export function sectionsCompatible(a, b) {
  if (a === b) return true;
  const k = [a, b].sort().join("|");
  return k === "channel|ditch" || k === "box|channel";
}
/** I parametri di un tipo completati coi default (il fosso col fondo tf, il tubo col letto esplicito). */
export function sectionParams(type, P = {}) {
  if (type === "channel") return { ...CHANNEL, ...P };
  if (type === "box") return { ...BOX, ...P };
  if (type === "pipe") { const q = { ...PIPE, ...P }; return { ...q, bed: q.bed != null ? q.bed : 0.1 + q.dn / 10000 }; }
  const q = { ...DITCH, ...P };
  return { ...q, tf: q.tf != null ? q.tf : q.t, mat: LINING_MATS.includes(q.mat) ? q.mat : DITCH.mat };
}
/** La sezione di un tipo coi suoi parametri. */
export function sectionShape(type, P) {
  return type === "channel" ? channelShape(P) : type === "box" ? boxShape(P) : type === "pipe" ? pipeShape(P) : ditchShape(P);
}
/**
 * P (sezione di tipo «from») espressa nel tipo «to»: le misure che si
 * corrispondono; il resto resta quello di own (la sezione di questo lato).
 * Fosso ↔ canale: fondo b ↔ B, altezza, scarpa delle sponde ↔ delle pareti,
 * rivestimento t ↔ pareti tw, fondo tf ↔ soletta ts, banchina e scarpe.
 */
export function sectionAs(from, P, to, own) {
  if (from === "ditch" && to !== "ditch") return { ...own, B: P.b, H: P.h, m: P.m, tw: P.t, ts: P.tf != null ? P.tf : P.t, berm: P.berm, cut: P.cut, fill: P.fill };
  if (to === "ditch" && from !== "ditch") return { ...own, b: P.B, h: P.H, m: P.m || 0, t: P.tw, tf: P.ts, berm: P.berm, cut: P.cut, fill: P.fill };
  const out = { ...own };
  for (const k in own) if (isNum(own[k]) && isNum(P[k])) out[k] = P[k];
  return out;
}
/** Le misure a metà strada (t ∈ [0, 1]): solo i numeri, il resto (riferimento, materiale…) resta quello di A. */
export function sectionLerp(A, B, t) {
  const out = { ...A };
  for (const k in A) if (isNum(A[k]) && isNum(B[k])) out[k] = A[k] + (B[k] - A[k]) * t;
  return out;
}

/**
 * I tratti di sezione fra lo e hi: base = { stype, P } (la sezione
 * dell'opera), rows = [{ id, p0, p1, stype, P, j0?, j1? }] (le righe da/a;
 * j0/j1 = { mode: "blend"|"cut", len } sul capo iniziale/finale). Righe
 * sovrapposte: vale la prima, la seguente parte dopo; buchi e resti più
 * corti di BLEND.min si chiudono. Il cambio fra una riga e la sezione
 * dell'opera lo decide la riga, fra due righe quella prima.
 * Ritorna { runs: [{ p0, p1, stype, P, row }], joins: [{ p, comp, blend, len, h, owner: { row, side } | null }] }
 *   (joins[i] fra runs[i] e runs[i + 1]; h = metà raccordo per lato, ridotta a metà dei due tratti).
 */
export function sectionRuns(base, rows, lo, hi) {
  const R = (rows || []).filter((r) => r && isNum(r.p0) && isNum(r.p1) && SECTION_TYPES.includes(r.stype))
    .map((r) => ({ r, a: Math.max(lo, Math.min(r.p0, r.p1)), b: Math.min(hi, Math.max(r.p0, r.p1)) }))
    .sort((x, y) => x.a - y.a);
  const runs = [];
  let cur = lo;
  for (const { r, a: a0, b } of R) {
    let a = Math.max(a0, cur);
    if (b - a < BLEND.min) continue;
    if (a - cur < BLEND.min) { if (runs.length || a - lo < BLEND.min) a = cur; }   // un buco corto si chiude
    if (a > cur + 1e-9) runs.push({ p0: cur, p1: a, stype: base.stype, P: base.P, row: null });
    runs.push({ p0: a, p1: b, stype: r.stype, P: r.P, row: r });
    cur = b;
  }
  if (hi - cur > 1e-9) {
    if (runs.length && hi - cur < BLEND.min) runs[runs.length - 1].p1 = hi;
    else runs.push({ p0: cur, p1: hi, stype: base.stype, P: base.P, row: null });
  }
  const joins = [];
  for (let i = 0; i + 1 < runs.length; i++) {
    const X = runs[i], Y = runs[i + 1];
    const owner = X.row ? { row: X.row.id, side: 1, j: X.row.j1 } : Y.row ? { row: Y.row.id, side: 0, j: Y.row.j0 } : null;
    const j = (owner && owner.j) || {}, comp = sectionsCompatible(X.stype, Y.stype);
    const len = isNum(j.len) && j.len > 0 ? j.len : BLEND.len;
    const h = comp && j.mode !== "cut" ? Math.min(len / 2, (X.p1 - X.p0) / 2, (Y.p1 - Y.p0) / 2) : 0;
    joins.push({ p: X.p1, comp, blend: h > 1e-3, len, h, owner: owner && { row: owner.row, side: owner.side } });
  }
  return { runs, joins };
}

/**
 * Un'opera con più sezioni: i tratti di sezione (sectionRuns), ognuno col suo
 * sweep (fosso, canale, scatolare, tubo) sul suo pezzo d'asse, con le
 * divisioni dell'utente e i salti; i raccordi con shapeAt; tratti numerati di
 * seguito. spec = { stype, P, rows }. Il tubo nei raccordi tubo ↔ tubo: prima
 * le larghezze della trincea di tutti e due i lati, poi lo sweep vero.
 * bridges (0.15): tratti a ponte [{ id, p0, p1 }] — i loro capi dividono i tratti e nei tratti dentro
 * un ponte resta solo la struttura (bridgePart) più lo spazio riservato sotto (bridgeVoid).
 * Ritorna { parts (ognuno con stype, P, run, blends: [{ p0, p1, to }], bridge?), drops, runs, joins, miss,
 * bridges: [{ id, p0, p1, length, parts: [k], void }], specAt(p) }.
 * minStep (0.20, modalità fast della pagina): passo minimo delle sezioni, al posto di quello di ogni tratto
 * se è più grande; 0 = il passo di ogni sezione.
 */
export function workSweep(axis, prof, anchors, spec, zAt3, { O = { x: 0, y: 0 }, cuts: cuts0 = [], partWalls = {}, du = 0.1, reach = 50, bridges: br0 = [], trims = [], tri = null, minStep = 0 } = {}) {
  const stepOf = (P) => Math.max((P && P.step) || 1, minStep);
  const res = { parts: [], drops: [], runs: [], joins: [], miss: 0, bridges: [], specAt: () => null, trims: { at: [], zones: [] }, excluded: () => false };
  const ax3 = buildAxis3D(axis, prof, anchors);
  if (ax3.pts.length < 2) return res;
  const lo = ax3.pts[0].p, hi = ax3.pts[ax3.pts.length - 1].p;
  const bridges = br0.filter((b) => b && isNum(b.p0) && isNum(b.p1)).map((b) => ({ id: b.id, p0: Math.max(lo, Math.min(b.p0, b.p1)), p1: Math.min(hi, Math.max(b.p0, b.p1)) }))
    .filter((b) => b.p1 - b.p0 >= BLEND.min).sort((a, b) => a.p0 - b.p0);
  const cuts = [...cuts0, ...bridges.flatMap((b) => [b.p0, b.p1])];
  const base = { stype: SECTION_TYPES.includes(spec.stype) ? spec.stype : "ditch", P: sectionParams(spec.stype, spec.P) };
  const rows = (spec.rows || []).map((r) => ({ ...r, P: sectionParams(r.stype, r.P) }));
  const { runs, joins } = sectionRuns(base, rows, lo, hi);
  runs.forEach((r, i) => {
    const jA = i ? joins[i - 1] : null, jB = joins[i] || null;
    const eqA = jA && jA.blend ? sectionAs(runs[i - 1].stype, runs[i - 1].P, r.stype, r.P) : null;
    const eqB = jB && jB.blend ? sectionAs(runs[i + 1].stype, runs[i + 1].P, r.stype, r.P) : null;
    const pure = sectionShape(r.stype, r.P), memo = new Map();
    r.sh = pure;
    r.blends = [];
    if (eqA) r.blends.push({ a: r.p0, b: r.p0 + jA.h, c: r.p0, to: runs[i - 1].stype });
    if (eqB) r.blends.push({ a: r.p1 - jB.h, b: r.p1, c: r.p1, to: runs[i + 1].stype });
    r.shapeAt = (p) => {
      let P = null;
      if (eqB && p > r.p1 - jB.h) P = sectionLerp(r.P, eqB, Math.min(0.5, 0.5 * (p - (r.p1 - jB.h)) / jB.h));
      else if (eqA && p < r.p0 + jA.h) P = sectionLerp(r.P, eqA, Math.min(0.5, 0.5 * (r.p0 + jA.h - p) / jA.h));
      if (!P) return pure;
      if (!memo.has(p)) memo.set(p, sectionShape(r.stype, P));
      return memo.get(p);
    };
  });
  const sweep = (r, k0, extra = {}) => {
    const o = { O, step: stepOf(r.P), cuts, du, reach, p0: r.p0, p1: r.p1, k0, shapeAt: r.blends.length ? r.shapeAt : null, extra: r.blends.flatMap((b) => [b.a, b.b]), ...extra };
    if (r.stype === "pipe") return pipeSweep(axis, prof, anchors, r.sh, zAt3, { ...o, partWalls });
    if (r.stype === "channel" || r.stype === "box") return channelSweep(axis, prof, anchors, r.sh, zAt3, o);
    return ditchPartsSweep(axis, prof, anchors, r.sh, zAt3, o);
  };
  const pipeBlend = (i) => runs[i].stype === "pipe" && runs[i].blends.some((b) => b.to === "pipe");
  // primo giro: i tratti (e le sole larghezze dei tubi coi raccordi tubo ↔ tubo)
  const out = runs.map(() => null), k0s = [];
  let k = 0;
  runs.forEach((r, i) => {
    k0s[i] = k;
    out[i] = pipeBlend(i) ? sweep(r, k, { widthsOnly: true, blendW: r.blends.map((b) => ({ ...b, W: NaN })) }) : sweep(r, k);
    k += out[i].parts.length;
  });
  runs.forEach((r, i) => {
    if (!pipeBlend(i)) return;
    const Wof = (j, last) => { const ps = out[j] && out[j].parts; return ps && ps.length ? ps[last ? ps.length - 1 : 0].width : NaN; };
    const blendW = r.blends.filter((b) => b.to === "pipe").map((b) => ({ ...b, W: b.c === r.p0 ? Wof(i - 1, true) : Wof(i + 1, false) })).filter((b) => isNum(b.W));
    r.wPure = out[i].parts.map((t) => t.width);
    out[i] = sweep(r, k0s[i], { blendW });
  });
  const seen = new Set();
  runs.forEach((r, i) => {
    for (const t of out[i].parts) {
      t.stype = r.stype; t.P = r.P; t.run = i;
      t.blends = r.blends.filter((b) => b.b > t.p0 + 1e-6 && b.a < t.p1 - 1e-6).map((b) => ({ p0: Math.max(b.a, t.p0), p1: Math.min(b.b, t.p1), to: b.to, c: b.c }));
      res.parts.push(t);
    }
    for (const d of out[i].drops || []) { const key = Math.round(d.p * 1e6); if (!seen.has(key)) { seen.add(key); res.drops.push(d); } }
    res.miss += out[i].miss || 0;
  });
  res.drops.sort((a, b) => a.p - b.p);
  res.runs = runs.map((r) => ({ p0: r.p0, p1: r.p1, stype: r.stype, P: r.P, row: r.row ? r.row.id : null, blends: r.blends }));
  res.joins = joins;
  res.specAt = (p) => {
    let i = runs.findIndex((r) => p < r.p1);
    if (i < 0) i = runs.length - 1;
    const r = runs[i];
    return r ? { stype: r.stype, P: r.P, sh: r.shapeAt(Math.max(r.p0, Math.min(r.p1, p))), run: i } : null;
  };
  // ponti (0.15): i tratti col centro dentro un ponte perdono le terre e prendono lo spazio riservato
  for (const b of bridges) {
    const B = { ...b, length: b.p1 - b.p0, parts: [], void: 0 };
    for (const t of res.parts) {
      const mid = (t.p0 + t.p1) / 2;
      if (mid <= b.p0 || mid >= b.p1 || t.bridge != null) continue;
      bridgePart(t, b.id);
      const v = bridgeVoid(axis, prof, anchors, res.specAt, zAt3, { p0: t.p0, p1: t.p1, step: stepOf(t.P), O });
      if (v.mesh) { t.mesh = { ...(t.mesh || {}), void: v.mesh }; t.vol.void = v.volume; B.void += v.volume; }
      B.parts.push(t.k);
    }
    res.bridges.push(B);
  }
  // tagli (0.18): le zone escluse ritagliano mesh e volumi dei tratti; il tracciato resta intero
  if (trims.length) {
    res.trims = trimZones(axis, trims, { lo, hi });
    const Z = res.trims.zones;
    res.excluded = (p) => Z.some((z) => (z.kind === "local" ? false : z.kind === "before" ? p < z.p1 - 1e-9 : z.kind === "after" ? p > z.p0 + 1e-9 : p > z.p0 + 1e-9 && p < z.p1 - 1e-9));
    if (tri) Object.assign(res.trims, trimParts(res.parts, axis, Z, { O, tri }));
    for (const z of Z) if (!isNum(z.w0) && z.w0 !== -Infinity) {
      const mg = z.kind === "local" ? TRIM.pad : 30 / Math.max(TRIM.minSin, z.sin) + TRIM.pad;
      z.w0 = z.kind === "before" ? -Infinity : z.p0 - mg; z.w1 = z.kind === "after" ? Infinity : z.p1 + mg;
    }
  }
  res.O = O;
  return res;
}

/* =========================================================================
   Tratti fuori terra e ponti (0.15). Scelte dell'utente (2026-10-06):
   «tracciato sopra il terreno = ponte» non vale sempre (rilevati bassi,
   avvallamenti brevi, DTM sbagliato, attraversamenti a quota bassa) → il tool
   PROPONE i tratti dove il fondo dell'opera sta sopra il terreno di almeno h
   per almeno l (a scelta), e l'utente conferma rilevato (com'è oggi) o ponte.
   Nel ponte niente terre: scavo, rinterri, riporto, rilevato, magrone, cuneo
   e strati della trincea; restano la struttura (rivestimento del fosso,
   canale o scatolare coi muri di testa, tubo) e un SEGNAPOSTO: lo spazio sotto
   l'opera fino al terreno, largo quanto la sezione. Il ponte vero si progetta
   altrove, come i tombini; nell'IFC un IfcBridge con lo spazio riservato.
   ========================================================================= */
export const BRIDGE = Object.freeze({ h: 2, l: 5, gap: 2 });
const BRIDGE_KEEP = new Set(["lining", "pipe"]);

/** Ingombro della struttura nella sezione: semilarghezza w e fondo rispetto alla linea del profilo (sollevamento compreso). */
export function structureBox(sh) {
  let w = 0, v = Infinity;
  for (const [u, vv] of sh.outer) { w = Math.max(w, Math.abs(u)); v = Math.min(v, vv); }
  return { w, bottom: v + (sh.lift || 0) };
}

/** Un tratto diventa «a ponte»: via volumi e mesh delle terre e i loro avvisi (ricoprimento, pareti, rilevato). */
export function bridgePart(t, id) {
  t.bridge = id;
  for (const k of Object.keys(t.vol || {})) if (!BRIDGE_KEEP.has(k)) t.vol[k] = 0;
  if (t.mesh) for (const k of Object.keys(t.mesh)) if (!BRIDGE_KEEP.has(k)) delete t.mesh[k];
  if (t.bands) for (const k of Object.keys(t.bands)) if (!BRIDGE_KEEP.has(k)) delete t.bands[k];
  t.miss = 0;
  if ("shore" in t) t.shore = 0;
  if ("bank" in t) t.bank = [];
  if ("low" in t) t.low = [];
  if ("minCov" in t) t.minCov = null;
  if ("minCovF" in t) t.minCovF = null;
  if (t.walls) t.walls = { vertical: 0, slope: 0 };
  return t;
}

/**
 * Altezza dell'opera sul terreno lungo l'asse: per stazione (sweepStations, passo step) il fondo della
 * struttura (linea del profilo + structureBox della sezione a quella progressiva, specAt) meno il terreno
 * sull'asse (zAt3; NaN fuori dal DTM). Ritorna [{ p, h }].
 */
export function clearance(axis, prof, anchors, specAt, zAt3, { step = 1 } = {}) {
  return sweepStations(axis, prof, anchors, { step }).map((st) => {
    const sp = specAt(st.p), b = sp && sp.sh ? structureBox(sp.sh).bottom : 0;
    return { p: st.p, h: st.z + b - zAt3(st.x, st.y) };
  });
}

/**
 * Tratti fuori terra (i candidati ponte): h ≥ hMin di fila per almeno lMin; i buchi più corti di gap
 * (h sotto la soglia o senza DTM) si chiudono. samples = [{ p, h }] crescenti (clearance).
 * Ritorna [{ p0, p1, length, hMax, pMax }].
 */
export function aboveGround(samples, { h: hMin = BRIDGE.h, l: lMin = BRIDGE.l, gap = BRIDGE.gap } = {}) {
  const runs = [];
  let cur = null, hole = false;                          // hole: un campione sotto la soglia (o senza DTM) dopo l'ultimo sopra
  for (const s of samples) {
    const up = Number.isFinite(s.h) && s.h >= hMin;
    if (!up) { hole = true; continue; }
    if (cur && (!hole || s.p - cur.last <= gap + 1e-9)) { cur.last = s.p; if (s.h > cur.hMax) { cur.hMax = s.h; cur.pMax = s.p; } }
    else { if (cur) runs.push(cur); cur = { first: s.p, last: s.p, hMax: s.h, pMax: s.p }; }
    hole = false;
  }
  if (cur) runs.push(cur);
  // i capi: a metà fra l'ultimo campione sotto e il primo sopra la soglia (dove h la attraversa, se lo si sa)
  const at = (p, dir) => {
    const i = samples.findIndex((s) => s.p >= p - 1e-9), j = i + dir;
    if (i < 0 || j < 0 || j >= samples.length) return p;
    const a = samples[i], b = samples[j];
    if (Number.isFinite(a.h) && Number.isFinite(b.h) && a.h !== b.h) return a.p + (b.p - a.p) * (a.h - hMin) / (a.h - b.h);
    return (a.p + b.p) / 2;
  };
  return runs.map((r) => {
    const p0 = at(r.first, -1), p1 = at(r.last, 1);
    return { p0, p1, length: p1 - p0, hMax: r.hMax, pMax: r.pMax };
  }).filter((r) => r.length >= lMin);
}

/**
 * Lo spazio riservato al ponte su [p0, p1] (il segnaposto): sotto la struttura fino al terreno, largo
 * quanto il suo ingombro — per stazione un rettangolo col fondo dell'opera sopra e il terreno ai due
 * spigoli sotto; dove il terreno sta sopra (o manca), spessore nullo. Mesh chiusa nelle coordinate locali
 * (x − O.x, y − O.y, z), volume e altezza massima. Ritorna { mesh, volume, hMax } (mesh null se vuoto).
 */
export function bridgeVoid(axis, prof, anchors, specAt, zAt3, { p0, p1, step = 1, O = { x: 0, y: 0 } } = {}) {
  const st = sweepStations(axis, prof, anchors, { step, p0, p1 });
  if (st.length < 2) return { mesh: null, volume: 0, hMax: 0 };
  let hMax = 0;
  const zero = [];
  const rings = st.map((s) => {
    const sp = specAt(s.p), bx = sp && sp.sh ? structureBox(sp.sh) : { w: 0.5, bottom: 0 }, top = s.z + bx.bottom;
    const P = (u, z) => [s.x + s.nx * u * s.k - O.x, s.y + s.ny * u * s.k - O.y, z];
    const t = (u) => { const z = zAt3(s.x + s.nx * u * s.k, s.y + s.ny * u * s.k); return Number.isFinite(z) ? Math.min(z, top) : top; };
    const tL = t(-bx.w), tR = t(bx.w);
    hMax = Math.max(hMax, top - Math.max(tL, tR));
    zero.push([top - tL < 1e-9, top - tR < 1e-9, false]);
    return [P(-bx.w, tL), P(bx.w, tR), P(bx.w, top), P(-bx.w, top)];
  });
  if (!(hMax > 1e-6)) return { mesh: null, volume: 0, hMax: 0 };
  const mesh = compactMesh(loftBand(rings, null, zero));
  return { mesh, volume: Math.abs(meshVolume(mesh)), hMax };
}

/* -------------------------------------------------------------------------
   Taglio della vista 3D (0.10): sezione ⟂ all'asse a una progressiva e taglio
   lungo l'asse (metà modello). Solo vista: i file non cambiano. La pagina
   scarta i frammenti dal lato nascosto e chiude il taglio coi «tappi»: le
   fette delle mesh chiuse delle opere, che sul piano di una stazione
   coincidono con gli anelli delle sezioni (aree esatte).
   ------------------------------------------------------------------------- */

/**
 * Campo laterale dell'asse in pianta, per il taglio lungo l'asse. pts = [{ s, x, y }] (planPoints:
 * archi spezzati; coordinate qualsiasi, anche spostate). at(x, y) → u, distanza con segno dall'asse,
 * positiva a DESTRA guardando avanti come la u delle sezioni; in f.s la progressiva del piede (sulle
 * corde degli archi in proporzione). L'asse prosegue oltre i capi sulle tangenti. Ai vertici lo
 * spigolo è vivo come i giunti delle sezioni (bisettrice, fattore k): nel ventaglio del lato esterno
 * vale la distanza più grande dalle due rette, così il punto di un anello a u dalla stazione di
 * vertice ha campo u. Lineare a tratti: dentro i triangoli delle mesh l'interpolazione è esatta
 * lontano dai vertici. Segmento più vicino a blocchi (riquadro come limite inferiore), cominciando dal
 * blocco della risposta precedente: i vertici di una mesh vengono in ordine. fill(P, ox, oy, U, Sv)
 * riempie U (e Sv) per le posizioni P (x, y, z di seguito) spostate di (ox, oy).
 */
export function axisField(pts, { chunk = 8 } = {}) {
  const Q = [];
  for (const q of pts) { const l = Q[Q.length - 1]; if (!l || Math.hypot(q.x - l.x, q.y - l.y) > 1e-9) Q.push(q); }
  const n = Q.length - 1;
  if (n < 1) throw new Error("axisField: servono due punti distinti");
  const ax = new Float64Array(n), ay = new Float64Array(n), dx = new Float64Array(n), dy = new Float64Array(n), len = new Float64Array(n), s0 = new Float64Array(n), ds = new Float64Array(n);
  let cum = 0;
  for (let i = 0; i < n; i++) {
    const a = Q[i], b = Q[i + 1], L = Math.hypot(b.x - a.x, b.y - a.y);
    const sa = isNum(a.s) ? a.s : cum, sb = isNum(b.s) ? b.s : cum + L;
    ax[i] = a.x; ay[i] = a.y; dx[i] = (b.x - a.x) / L; dy[i] = (b.y - a.y) / L; len[i] = L; s0[i] = sa; ds[i] = (sb - sa) / L;
    cum = sb;
  }
  // blocchi: i due segmenti dei capi (semirette) da soli e sempre guardati, gli altri a gruppi col
  // riquadro, e i blocchi a gruppi di 16 col riquadro (due livelli: assi di migliaia di lati)
  const blocks = [], groups = [];
  const bbox = (o, i0, i1) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = i0; i < i1; i++) for (const [x, y] of [[ax[i], ay[i]], [ax[i] + dx[i] * len[i], ay[i] + dy[i] * len[i]]]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return Object.assign(o, { x0, y0, x1, y1 });
  };
  blocks.push({ i0: 0, i1: 1, inf: true });
  for (let i = 1; i < n - 1; i += chunk) blocks.push(bbox({ i0: i, i1: Math.min(n - 1, i + chunk), inf: false }, i, Math.min(n - 1, i + chunk)));
  if (n > 1) blocks.push({ i0: n - 1, i1: n, inf: true });
  const fin = blocks.length - (n > 1 ? 1 : 0);
  for (let k = 1; k < fin; k += 16) { const k1 = Math.min(fin, k + 16); groups.push(bbox({ k0: k, k1 }, blocks[k].i0, blocks[k1 - 1].i1)); }
  const blockOf = new Int32Array(n);
  blocks.forEach((b, k) => { for (let i = b.i0; i < b.i1; i++) blockOf[i] = k; });
  const far = (b, x, y) => { const ex = Math.max(b.x0 - x, 0, x - b.x1), ey = Math.max(b.y0 - y, 0, y - b.y1); return ex * ex + ey * ey; };
  let bd = Infinity, bi = 0, bt = 0, bc = 0, last = 0;
  const seg = (i, x, y) => {
    let t = (x - ax[i]) * dx[i] + (y - ay[i]) * dy[i], cl = 0;
    if (t < 0 && i > 0) { t = 0; cl = -1; } else if (t > len[i] && i < n - 1) { t = len[i]; cl = 1; }
    const fx = ax[i] + dx[i] * t - x, fy = ay[i] + dy[i] * t - y, d = fx * fx + fy * fy;
    if (d < bd) { bd = d; bi = i; bt = t; bc = cl; }
  };
  const scan = (b, x, y) => { for (let i = b.i0; i < b.i1; i++) seg(i, x, y); };
  const f = {
    s: 0, n,
    at(x, y) {
      bd = Infinity;
      scan(blocks[last], x, y);
      if (last !== 0) scan(blocks[0], x, y);
      if (n > 1 && last !== blocks.length - 1) scan(blocks[blocks.length - 1], x, y);
      // punti in disordine: prima il blocco più vicino del gruppo più vicino (un buon limite per potare)
      let gb = null, gd = bd;
      for (const g of groups) { const d = far(g, x, y); if (d < gd) { gd = d; gb = g; } }
      if (gb) { let kb = -1, kd = bd; for (let k = gb.k0; k < gb.k1; k++) { const d = far(blocks[k], x, y); if (d < kd) { kd = d; kb = k; } } if (kb >= 0 && kb !== last) scan(blocks[kb], x, y); }
      for (const g of groups) {
        if (far(g, x, y) >= bd) continue;
        for (let k = g.k0; k < g.k1; k++) if (k !== last && far(blocks[k], x, y) < bd) scan(blocks[k], x, y);
      }
      const i = bi;
      last = blockOf[i];
      if (!bc) { f.s = s0[i] + bt * ds[i]; return (x - ax[i]) * dy[i] - (y - ay[i]) * dx[i]; }
      // sul vertice fra i e j: la distanza più grande dalle due rette (spigolo vivo, come gli anelli)
      const j = i + bc, vx = bc < 0 ? ax[i] : ax[i] + dx[i] * len[i], vy = bc < 0 ? ay[i] : ay[i] + dy[i] * len[i];
      const ui = (x - vx) * dy[i] - (y - vy) * dx[i], uj = (x - vx) * dy[j] - (y - vy) * dx[j];
      f.s = bc < 0 ? s0[i] : s0[i] + len[i] * ds[i];
      return Math.abs(ui) >= Math.abs(uj) ? ui : uj;
    },
    fill(P, ox, oy, U, Sv = null) {
      for (let k = 0, m = P.length / 3; k < m; k++) { U[k] = f.at(P[3 * k] + ox, P[3 * k + 1] + oy); if (Sv) Sv[k] = f.s; }
      return U;
    },
  };
  return f;
}

/* punti sugli spigoli che passano il livello 0 di F (F = 0 conta come positivo): un punto per spigolo,
   lo stesso per i due triangoli che lo condividono; per ogni triangolo tagliato il segmento fra i due.
   Le mesh del motore sono chiuse per POSIZIONE (anelli con vertici propri che si toccano): con `weld`
   gli spigoli si riconoscono dai vertici uniti per posizione (al micron) */
function sliceEdges(P, I, F, G, weld = false) {
  const nv = P.length / 3, ids = new Map(), X = [], Gs = [], A = [], B = [];
  let W = null;
  if (weld) {
    const seen = new Map();
    W = new Int32Array(nv);
    for (let v = 0; v < nv; v++) {
      const k = Math.round(P[3 * v] * 1e6) + "," + Math.round(P[3 * v + 1] * 1e6) + "," + Math.round(P[3 * v + 2] * 1e6);
      const w = seen.get(k);
      if (w === undefined) { seen.set(k, v); W[v] = v; } else W[v] = w;
    }
  }
  const at = (a, b) => {
    if (W) { a = W[a]; b = W[b]; }
    const i = Math.min(a, b), j = Math.max(a, b), key = i * nv + j;
    let id = ids.get(key);
    if (id === undefined) {
      const t = F[i] / (F[i] - F[j]);
      X.push(P[3 * i] + t * (P[3 * j] - P[3 * i]), P[3 * i + 1] + t * (P[3 * j + 1] - P[3 * i + 1]), P[3 * i + 2] + t * (P[3 * j + 2] - P[3 * i + 2]));
      Gs.push(G ? G[i] + t * (G[j] - G[i]) : 0);
      id = Gs.length - 1; ids.set(key, id);
    }
    return id;
  };
  for (let k = 0; k < I.length; k += 3) {
    const a = I[k], b = I[k + 1], c = I[k + 2], sa = F[a] >= 0, sb = F[b] >= 0, sc = F[c] >= 0;
    if (sa === sb && sb === sc) continue;
    const e = [];
    if (sa !== sb) e.push(at(a, b));
    if (sb !== sc) e.push(at(b, c));
    if (sc !== sa) e.push(at(c, a));
    if (e[0] === e[1]) continue;                               // triangolo degenere (due vertici nello stesso punto)
    A.push(e[0]); B.push(e[1]);
  }
  return { X, G: Gs, A, B };
}

/**
 * Fetta di una mesh CHIUSA col livello 0 del campo per vertice F (distanza con segno da un piano, o
 * u − scostamento): anelli chiusi di punti sugli spigoli, ognuno coi punti [x, y, z] di seguito e il
 * parametro G interpolato (l'ascissa lungo il taglio; facoltativo). Le catene che non si chiudono
 * (mesh non a tenuta) si scartano e si contano in `open`. I vertici si uniscono per posizione.
 * Ritorna { loops: [{ xyz: number[], g: number[] }], open }.
 */
export function sliceLoops({ positions: P, index: I }, F, G = null) {
  const { X, G: Gs, A, B } = sliceEdges(P, I, F, G, true);
  const adj = new Map(), add = (p, s) => { const l = adj.get(p); if (l) l.push(s); else adj.set(p, [s]); };
  A.forEach((p, s) => { add(p, s); add(B[s], s); });
  const used = new Uint8Array(A.length), loops = [];
  let open = 0;
  for (let s0 = 0; s0 < A.length; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const start = A[s0], chain = [start];
    let cur = B[s0], closed = false;
    for (;;) {
      if (cur === start) { closed = true; break; }
      chain.push(cur);
      let nx = -1;
      for (const s of adj.get(cur)) if (!used[s]) { nx = s; break; }
      if (nx < 0) break;
      used[nx] = 1;
      cur = A[nx] === cur ? B[nx] : A[nx];
    }
    if (!closed || chain.length < 3) { open++; continue; }
    const xyz = [], g = [];
    for (const id of chain) { xyz.push(X[3 * id], X[3 * id + 1], X[3 * id + 2]); g.push(Gs[id]); }
    loops.push({ xyz, g });
  }
  return { loops, open };
}

/** Fetta di una superficie (il DTM): i segmenti, [x, y, z, x, y, z] di seguito, per disegnarli come linee. */
export function sliceSegments({ positions: P, index: I }, F) {
  const { X, A, B } = sliceEdges(P, I, F, null), out = new Float64Array(A.length * 6);
  A.forEach((a, s) => { const b = B[s]; out.set([X[3 * a], X[3 * a + 1], X[3 * a + 2], X[3 * b], X[3 * b + 1], X[3 * b + 2]], 6 * s); });
  return out;
}

/**
 * Anelli piani (in 2D: [[x, y], …]) → regioni da riempire: ogni anello esterno coi suoi fori, per
 * profondità di annidamento (pari = esterno, dispari = foro dell'anello più piccolo che lo contiene);
 * il verso degli anelli non conta. Ritorna [{ outer, holes: […], area }] (indici negli anelli, area
 * netta = esterno − fori).
 */
export function nestLoops(L) {
  const area = L.map((r) => Math.abs(shoelace(r)));
  const inside = ([x, y], r) => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i], [xj, yj] = r[j];
      if ((yi > y) !== (yj > y) && x < xi + (y - yi) * (xj - xi) / (yj - yi)) c = !c;
    }
    return c;
  };
  // un punto dell'anello un poco dentro: il medio di un lato spostato verso l'interno (gli anelli che si toccano non sbagliano)
  const probe = (r) => {
    const s = Math.sign(shoelace(r)) || 1;
    let best = 0, bl = -1;
    for (let i = 0; i < r.length; i++) { const q = r[(i + 1) % r.length], l = Math.hypot(q[0] - r[i][0], q[1] - r[i][1]); if (l > bl) { bl = l; best = i; } }
    const p = r[best], q = r[(best + 1) % r.length], e = 1e-6 * Math.max(1, bl);
    return [(p[0] + q[0]) / 2 - s * (q[1] - p[1]) / bl * e, (p[1] + q[1]) / 2 + s * (q[0] - p[0]) / bl * e];
  };
  const parent = L.map(() => -1), depth = L.map(() => 0);
  L.forEach((r, k) => {
    if (!(area[k] > 0)) return;
    const pt = probe(r);
    L.forEach((o, j) => {
      if (j === k || !(area[j] > area[k]) || !inside(pt, o)) return;
      depth[k]++;
      if (parent[k] < 0 || area[j] < area[parent[k]]) parent[k] = j;
    });
  });
  const out = [];
  L.forEach((r, k) => { if (area[k] > 0 && depth[k] % 2 === 0) out.push({ outer: k, holes: [], area: area[k] }); });
  L.forEach((r, k) => {
    if (!(area[k] > 0) || depth[k] % 2 === 0) return;
    const o = out.find((x) => x.outer === parent[k]);
    if (o) { o.holes.push(k); o.area -= area[k]; }
  });
  return out;
}

/* =========================================================================
   IFC di contesto (0.14): modelli esistenti (strade, reti, edifici, opere
   vicine) caricati come riferimento, mai esportati. Il Worker della pagina
   legge l'IFC con web-ifc e consegna le mesh per classe nelle coordinate del
   SITO del modello, in doppia precisione; qui vanno in coordinate di mappa,
   si tengono solo gli elementi nel corridoio delle opere e si compattano
   attorno a un'origine (Float32 piccoli, come le mesh delle opere). Per il
   taglio della vista si affettano solo gli elementi attraversati.
   ========================================================================= */

/**
 * raw: [{ cls, glass, P: Float64Array (x, y, z del sito), C: Uint8Array (r, g, b per vertice),
 *         I: Uint32Array (indici nella parte), E: Uint32Array (per elemento: v0, v1, i0, i1, id) }]
 * frame: { E, N, H, c, s, k } sito → mappa (ifcFrames del Terrain Sculptor) o null = le coordinate del file.
 * box: { x0, y0, x1, y1 } in mappa (il corridoio) o null = tutto. Un elemento resta se il suo riquadro
 * in pianta tocca il box.
 * Ritorna { ox, oy, parts: [{ cls, glass, P: Float32Array (x − ox, y − oy, quota), C, I, E }],
 * elements, triangles, dropped, bbox: { x0, y0, z0, x1, y1, z1 } | null } — parti vuote tolte.
 */
export function ctxAssemble(raw, frame = null, box = null) {
  const F = frame, tx = F ? (x, y) => F.E + F.k * (F.c * x - F.s * y) : (x) => x, ty = F ? (x, y) => F.N + F.k * (F.s * x + F.c * y) : (x, y) => y;
  const tz = F ? (z) => F.H + F.k * z : (z) => z;
  const bb = { x0: Infinity, y0: Infinity, z0: Infinity, x1: -Infinity, y1: -Infinity, z1: -Infinity };
  const ids = new Set(), dropIds = new Set();
  // 1) in mappa (doppia precisione) e quali elementi restano
  const tmp = raw.map((p) => {
    const n = p.P.length / 3, M = new Float64Array(p.P.length);
    for (let v = 0; v < n; v++) {
      const x = p.P[3 * v], y = p.P[3 * v + 1];
      M[3 * v] = tx(x, y); M[3 * v + 1] = ty(x, y); M[3 * v + 2] = tz(p.P[3 * v + 2]);
    }
    const keep = [];
    for (let e = 0; e + 4 < p.E.length; e += 5) {
      const v0 = p.E[e], v1 = p.E[e + 1];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let v = v0; v < v1; v++) { const x = M[3 * v], y = M[3 * v + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (!(x1 >= x0) || (box && (x1 < box.x0 || x0 > box.x1 || y1 < box.y0 || y0 > box.y1))) { dropIds.add(p.E[e + 4]); continue; }
      keep.push(e);
      ids.add(p.E[e + 4]);
      for (let v = v0; v < v1; v++) {
        const x = M[3 * v], y = M[3 * v + 1], z = M[3 * v + 2];
        if (x < bb.x0) bb.x0 = x; if (x > bb.x1) bb.x1 = x; if (y < bb.y0) bb.y0 = y; if (y > bb.y1) bb.y1 = y; if (z < bb.z0) bb.z0 = z; if (z > bb.z1) bb.z1 = z;
      }
    }
    return { p, M, keep };
  });
  const has = bb.x1 >= bb.x0, ox = has ? Math.round((bb.x0 + bb.x1) / 2) : 0, oy = has ? Math.round((bb.y0 + bb.y1) / 2) : 0;
  // 2) solo gli elementi rimasti, attorno all'origine
  const parts = [];
  let triangles = 0;
  for (const { p, M, keep } of tmp) {
    if (!keep.length) continue;
    let nv = 0, ni = 0;
    for (const e of keep) { nv += p.E[e + 1] - p.E[e]; ni += p.E[e + 3] - p.E[e + 2]; }
    const P = new Float32Array(nv * 3), C = new Uint8Array(nv * 3), I = new Uint32Array(ni), E = new Uint32Array(keep.length * 5);
    let ov = 0, oi = 0, k = 0;
    for (const e of keep) {
      const v0 = p.E[e], v1 = p.E[e + 1], i0 = p.E[e + 2], i1 = p.E[e + 3];
      for (let v = v0; v < v1; v++) {
        const w = ov + v - v0;
        P[3 * w] = M[3 * v] - ox; P[3 * w + 1] = M[3 * v + 1] - oy; P[3 * w + 2] = M[3 * v + 2];
        C[3 * w] = p.C[3 * v]; C[3 * w + 1] = p.C[3 * v + 1]; C[3 * w + 2] = p.C[3 * v + 2];
      }
      for (let i = i0; i < i1; i++) I[oi + i - i0] = p.I[i] - v0 + ov;
      E.set([ov, ov + v1 - v0, oi, oi + i1 - i0, p.E[e + 4]], 5 * k++);
      ov += v1 - v0; oi += i1 - i0;
    }
    triangles += ni / 3;
    parts.push({ cls: p.cls, glass: !!p.glass, P, C, I, E });
  }
  for (const id of ids) dropIds.delete(id);                  // un elemento con una parte dentro e una fuori conta dentro
  return { ox, oy, parts, elements: ids.size, triangles, dropped: dropIds.size, bbox: has ? bb : null };
}

/**
 * Fette per il taglio della vista di una parte di contesto (ctxAssemble): F è il campo per vertice
 * (distanza con segno dal piano, o u − scostamento), G l'ascissa lungo il taglio (facoltativa). Si
 * affettano solo gli elementi con F di segno diverso, e di questi solo i triangoli attraversati (un
 * tubo o una strada sono spesso UN elemento lungo centinaia di metri: saldare tutti i suoi vertici a
 * ogni passo del taglio costava 130 ms): anelli chiusi (sliceLoops) per i tappi, con l'indice
 * dell'elemento (el, per il colore), e i segmenti (sliceSegments) degli elementi che non sono a
 * tenuta, per disegnarli come linee. Ritorna { loops: [{ xyz, g, el }], segs: number[], cut }.
 */
export function ctxSlice(part, F, G = null) {
  const { P, I, E } = part, loops = [], segs = [], at = new Map();
  let cut = 0;
  for (let e = 0; e + 4 < E.length; e += 5) {
    const v0 = E[e], v1 = E[e + 1], i0 = E[e + 2], i1 = E[e + 3];
    let pos = false, neg = false;
    for (let v = v0; v < v1 && !(pos && neg); v++) if (F[v] >= 0) pos = true; else neg = true;
    if (!pos || !neg) continue;
    // i soli triangoli attraversati, coi loro vertici rinumerati
    at.clear();
    const idx = [], xyz = [], fs = [], gs = [];
    for (let i = i0; i + 2 < i1; i += 3) {
      const a = I[i], b = I[i + 1], c = I[i + 2], sa = F[a] >= 0;
      if (sa === F[b] >= 0 && sa === F[c] >= 0) continue;
      for (const v of [a, b, c]) {
        let k = at.get(v);
        if (k === undefined) { k = fs.length; at.set(v, k); xyz.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); fs.push(F[v]); if (G) gs.push(G[v]); }
        idx.push(k);
      }
    }
    if (!idx.length) continue;
    cut++;
    const sub = { positions: xyz, index: idx }, Fs = fs;
    const r = sliceLoops(sub, Fs, G ? gs : null);
    for (const l of r.loops) loops.push({ ...l, el: e / 5 });
    if (r.open) { const sg = sliceSegments(sub, Fs); for (let k = 0; k < sg.length; k++) segs.push(sg[k]); }
  }
  return { loops, segs, cut };
}

/* =========================================================================
   Tavole (0.16): profilo longitudinale con la chitarra. Scelte dell'utente
   (2026-10-06, riferimento «As_built_CTR»): DXF R2000 nello spazio modello
   (l'impaginazione la fa lui), scale 1:1000 / 1:100; terreno SEMPRE dal DTM
   (la linea del terreno del DWG del profilo non vale più quando si modifica
   il tracciato); una colonna per ogni punto di dettaglio del terreno e per
   ogni vertice di progetto; le righe si scelgono all'esportazione.
   ========================================================================= */

/**
 * Quote di una sezione rispetto alla linea del profilo: scorrimento = z + lift (fondo interno del fosso
 * e del canale, del tubo), fondo dello scavo = scorrimento + bottom (fosso: sotto il rivestimento del
 * fondo; canale e scatolare: sotto il magrone della zona corrente; tubo: sotto il letto). L'ingombro
 * dell'opera (0.23.1) dallo scorrimento: top = cima (estradosso del tubo, cima dei muri o della soletta
 * superiore, ciglio del rivestimento del fosso), base = fondo (generatrice inferiore esterna del tubo,
 * fondo della soletta, fondo del rivestimento; il magrone e il letto no: sono già nel fondo scavo).
 */
export function sectionLevels(stype, sh) {
  const lift = sh.lift || 0, pipe = stype === "pipe", u = stype === "channel" || stype === "box";
  const bottom = pipe ? sh.vF : u ? sh.std.vE : -sh.tf;
  return { lift, bottom, top: pipe ? sh.vt : u ? sh.vC : sh.h, base: pipe ? sh.vb : u ? sh.vs : -sh.tf };
}

/**
 * Punti di dettaglio di una linea campionata [[p, z]] (z NaN = buco, fuori dal DTM): Douglas-Peucker
 * sullo scarto VERTICALE dalla corda entro tol; ogni pezzo continuo tiene i suoi capi. Ritorna
 * [{ p, z, w, r }] crescenti, w = lo scarto che il punto toglie (Infinity ai capi): il peso per scegliere
 * quali tenere quando sono troppo fitti; r = il pezzo continuo (0, 1… da un buco all'altro).
 */
export function simplifyLine(samples, tol = 0.05) {
  const out = [];
  let run = [], r = 0;
  const flush = () => {
    const n = run.length;
    if (!n) return;
    const w = new Float64Array(n).fill(-1);
    w[0] = Infinity; w[n - 1] = Infinity;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      if (b - a < 2) continue;
      const [pa, za] = run[a], [pb, zb] = run[b];
      let best = -1, k = -1;
      for (let i = a + 1; i < b; i++) {
        const [p, z] = run[i];
        const d = Math.abs(z - (pb - pa > EPS ? za + (zb - za) * (p - pa) / (pb - pa) : za));
        if (d > best) { best = d; k = i; }
      }
      if (best > tol) { w[k] = best; stack.push([a, k], [k, b]); }
    }
    run.forEach(([p, z], i) => { if (w[i] >= 0) out.push({ p, z, w: w[i], r }); });
    run = []; r++;
  };
  for (const [p, z] of samples) { if (Number.isFinite(z)) run.push([p, z]); else flush(); }
  flush();
  return out;
}
/** I pezzi continui di simplifyLine come linee [[ [p, z]… ]…] (un pezzo di un punto solo non è una linea). */
export const linePieces = (pts) => {
  const out = [];
  for (const q of pts) { const l = out[out.length - 1]; if (l && l.r === q.r) l.pts.push([q.p, q.z]); else out.push({ r: q.r, pts: [[q.p, q.z]] }); }
  return out.map((l) => l.pts).filter((l) => l.length > 1);
};

/**
 * Lunghezza inclinata del terreno fra pa e pb lungo i campioni [[p, z]] (crescenti): somma dei tratti,
 * coi capi interpolati. NaN se un tratto non ha il terreno.
 */
export function slopeLength(samples, pa, pb) {
  const zAtS = (p) => {
    let lo = 0, hi = samples.length - 1;
    if (hi < 0 || p < samples[0][0] - 1e-9 || p > samples[hi][0] + 1e-9) return NaN;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (samples[m][0] <= p) lo = m; else hi = m; }
    const [p0, z0] = samples[lo], [p1, z1] = samples[hi];
    return p1 - p0 > EPS ? z0 + (z1 - z0) * (p - p0) / (p1 - p0) : z0;
  };
  const pts = [[pa, zAtS(pa)], ...samples.filter(([p]) => p > pa + 1e-9 && p < pb - 1e-9), [pb, zAtS(pb)]];
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

/**
 * Colonne della chitarra fra lo e hi: prima i punti obbligati (capi dell'opera, vertici di progetto
 * coi salti, capi dei tratti di sezione e dei ponti: `design`, `edges`), poi i punti di dettaglio del
 * terreno (`ground`, simplifyLine) dal più pesante, ognuno solo se dista almeno gap da quelli già
 * presi (i testi verticali non si accavallano). Le colonne in `wide` (salti, cambi di sezione) hanno
 * due valori, prima a sinistra e dopo a DESTRA della linea: lì a destra il terreno sta ad almeno
 * wideGap. Ritorna [{ p, kind: "edge"|"design"|"ground" }] crescenti.
 */
export function guitarColumns({ lo, hi, design = [], edges = [], ground = [], gap = 2, wide = [], wideGap = gap }) {
  const cols = [];
  const add = (p, kind, d) => {
    if (!(p >= lo - 1e-6 && p <= hi + 1e-6) || cols.some((c) => Math.abs(c.p - p) < d)) return;
    if (kind === "ground" && wide.some((w) => p > w && p - w < wideGap)) return;
    cols.push({ p: Math.min(hi, Math.max(lo, p)), kind });
  };
  add(lo, "edge", 1e-3); add(hi, "edge", 1e-3);
  for (const p of design) add(p, "design", 1e-3);
  for (const p of edges) add(p, "edge", 1e-3);
  for (const g of [...ground].sort((a, b) => b.w - a.w)) add(g.p, "ground", gap);
  return cols.sort((a, b) => a.p - b.p);
}

/**
 * I valori della chitarra per colonna. ground(p) = quota del terreno (DTM, NaN fuori); samples =
 * terreno campionato [[p, z]] per le distanze inclinate; at(p, side) = { zS, zF } scorrimento e fondo
 * scavo prima (side −1) e dopo (+1) la colonna — diversi ai salti e ai cambi di sezione; zF NaN dove
 * non si scava (ponte). Per colonna: { p, n, zT, zS: [prima, dopo], zF: [...], hF: [...] (terreno −
 * fondo scavo), dp, dip (parziali orizzontale e inclinata dalla colonna prima, NaN alla prima), ip
 * (inclinata progressiva dal primo punto) }; un valore solo dove prima e dopo coincidono (al mm).
 */
export function guitarTable(cols, { ground, samples = [], at }) {
  let ip = 0;
  return cols.map((c, i) => {
    const zT = ground(c.p);
    const A = at(c.p, -1), B = at(c.p, 1);
    const two = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) > 5e-4 ? [a, b] : [Number.isFinite(b) ? b : a]);
    const zS = two(A.zS, B.zS), zF = two(A.zF, B.zF);
    const hF = zF.map((z) => zT - z);
    let dp = NaN, dip = NaN;
    if (i) {
      dp = c.p - cols[i - 1].p;
      dip = samples.length ? slopeLength(samples, cols[i - 1].p, c.p) : NaN;
      ip += Number.isFinite(dip) ? dip : dp;
    }
    return { p: c.p, kind: c.kind, n: i + 1, zT, zS, zF, hF, dp, dip, ip };
  });
}

/**
 * Livellette fra i vertici di progetto [{ p, z }] (crescenti; due vertici alla stessa p = salto, non è
 * una livelletta): [{ p0, p1, z0, z1, L, g }] con g = pendenza (Δz / Δp, positiva in salita).
 */
export function gradeRuns(pts) {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = b.p - a.p;
    if (L > 1e-6) out.push({ p0: a.p, p1: b.p, z0: a.z, z1: b.z, L, g: (b.z - a.z) / L });
  }
  return out;
}

/**
 * Una linea di quote lungo le progressive ps (crescenti) da f(p, side): dove prima e dopo differiscono
 * (salti, cambi di sezione) due punti alla stessa p; NaN spezza la linea. Ritorna [[ [p, z]… ]…] (pezzi).
 */
export function levelLine(ps, f) {
  const out = [];
  let cur = [];
  const push = (p, z) => { if (Number.isFinite(z)) cur.push([p, z]); else if (cur.length) { out.push(cur); cur = []; } };
  for (const p of ps) {
    const a = f(p, -1), b = f(p, 1);
    push(p, a);
    if (!(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6)) push(p, b);
  }
  if (cur.length) out.push(cur);
  return out.filter((l) => l.length > 1);
}

/**
 * I dati della tavola di un'opera fra lo e hi (progressive di pianta), senza disegno: { lo, hi, cols
 * (guitarTable), terrain, design, bottom (pezzi [[p, z]…]: terreno, scorrimento, fondo scavo), envelope
 * ({ top, base }: l'ingombro dell'opera, pezzi come sopra; anche nei ponti, non nei tratti tolti dai tagli), grades }.
 * axis = pianta, prof = linea di progetto vera (coi raccordi e i salti), map = anchorMap, ctl = vertici
 * di progetto [{ s, z }] in progressiva del profilo (i PVI se ci sono raccordi), square = lati quasi
 * verticali come salti (canale e scatolare, come squareDrops nella pagina), sweep = workSweep (runs,
 * drops, bridges, specAt), zAt3 = DTM (NaN fuori). tol = scarto dei punti del terreno, gap = distanza
 * minima fra le colonne, wide = quanto in più a destra di una colonna con due valori (salto, cambio
 * di sezione: il valore «dopo» sta a destra della linea; 2,5 m = un testo di 2 mm a 1:1000), step = passo
 * dei campioni del terreno.
 */
export function profileSheet({ axis, prof, map, ctl, sweep, zAt3, lo, hi, square = false, tol = 0.05, gap = 2.5, wide = 2.5, step = 0.25 }) {
  const n = Math.max(2, Math.min(40000, Math.ceil((hi - lo) / step)));
  const ground = (p) => { const w = planAt(axis, Math.min(axis.length, Math.max(0, p))); return zAt3(w.x, w.y); };
  const samples = [];
  for (let i = 0; i <= n; i++) { const p = lo + (hi - lo) * i / n; samples.push([p, ground(p)]); }
  const bridges = sweep.bridges || [], runs = sweep.runs || [];
  const ends = trimEnds(sweep, axis, lo, hi), out = (p) => (sweep.excluded ? sweep.excluded(p) : false);
  // scorrimento e fondo scavo da una parte (side −1 prima, +1 dopo): la sezione del tratto di quella parte; nei tratti esclusi dai
  // tagli (0.18) la linea di progetto resta (il tracciato), il fondo scavo no; l'ingombro dell'opera (zO cima, zB fondo) c'è
  // anche nei ponti, non dove l'opera è tolta
  const at = (p, side) => {
    const z = zAt(prof, map.toQ(p), side), pp = p + side * 1e-6;
    const sp = sweep.specAt ? sweep.specAt(pp) : null;
    if (!sp || !Number.isFinite(z)) return { zS: z, zF: NaN, zO: NaN, zB: NaN };
    const lv = sectionLevels(sp.stype, sp.sh), zS = z + lv.lift, gone = out(pp);
    return { zS, zF: bridges.some((b) => pp > b.p0 && pp < b.p1) || gone ? NaN : zS + lv.bottom, zO: gone ? NaN : zS + lv.top, zB: gone ? NaN : zS + lv.base };
  };
  let cp = profileFromPoints(ctl);
  if (square) cp = squareDrops(cp);
  const dv = cp.pts.map((q) => ({ p: map.toP(q.s), z: q.z })).filter((q) => q.p >= lo - 1e-6 && q.p <= hi + 1e-6);
  const edges = [...runs.flatMap((r) => [r.p0, r.p1]), ...bridges.flatMap((b) => [b.p0, b.p1]), ...ends.map((e) => e.p)];
  const design = [...dv.map((q) => q.p), ...(sweep.drops || []).map((d) => d.p)];
  const two = (p) => { const a = at(p, -1), b = at(p, 1); return Math.abs(a.zS - b.zS) > 5e-4 || Math.abs(a.zF - b.zF) > 5e-4; };   // NaN: falso
  const cols = guitarColumns({ lo, hi, design, edges, ground: simplifyLine(samples, tol), gap, wide: [...design, ...edges].filter(two), wideGap: gap + wide });
  // le linee: dove la quota cambia pendenza (vertici del profilo, ancoraggi, capi dei tratti e dei raccordi)
  const ps = [lo, hi, ...prof.pts.map((q) => map.toP(q.s)), ...(map.anchors || []).map((a) => a.p), ...edges,
    ...runs.flatMap((r) => (r.blends || []).flatMap((b) => [b.a, b.b]))].filter((p) => p >= lo - 1e-9 && p <= hi + 1e-9)
    .sort((a, b) => a - b).filter((p, i, a) => !i || p - a[i - 1] > 1e-6);
  return {
    lo, hi, cols: guitarTable(cols, { ground, samples, at }), terrain: linePieces(simplifyLine(samples, 0.01)),
    design: levelLine(ps, (p, s) => at(p, s).zS), bottom: levelLine(ps, (p, s) => at(p, s).zF), grades: gradeRuns(dv),
    envelope: { top: levelLine(ps, (p, s) => at(p, s).zO), base: levelLine(ps, (p, s) => at(p, s).zB) },
    // i tagli: una linea verticale dal fondo scavo del lato che resta fin su al terreno o alla cima dell'opera, se più alta
    trims: ends.map((e) => { const a = at(e.p, -e.dir), g = ground(e.p); return { p: e.p, z0: a.zF, z1: Math.max(a.zS, Number.isFinite(a.zO) ? a.zO : -Infinity, Number.isFinite(g) ? g : -Infinity) }; })
      .filter((t) => Number.isFinite(t.z0) && Number.isFinite(t.z1)),
  };
}

/* =========================================================================
   Sezioni correnti (0.16, secondo passo). Scelte dell'utente (2026-10-06):
   nello STESSO DXF del profilo; una sezione ogni N metri (25 proposti) più i
   punti notevoli (vertici di progetto, salti a monte e a valle, cambi di
   sezione, capi dei ponti); in ogni sezione le sagome (terreno dal DTM,
   opera, scavo, superficie finita, strati del tubo), la chitarrina (quote
   terreno, quote progetto, distanze parziali e dall'asse), le quote sul
   disegno (scorrimento, fondo scavo, cigli, piedi) e le aree; 1:100 non
   deformata, in griglia sotto il profilo della stessa opera.
   ========================================================================= */
export const CROSS = Object.freeze({ step: 25, off: 1, near: 2, margin: 2 });

/**
 * Dove si tagliano le sezioni fra lo e hi: i punti notevoli (salti: off a monte e a valle; cambi di
 * sezione: off prima e dopo, o i capi del raccordo; ponti: off fuori dai capi; vertici di progetto
 * lontani da un salto) e uno ogni step dall'inizio, se non sta a meno di near da un punto notevole;
 * sempre la fine. joins = [{ p, blend, h }] (workSweep). Ritorna [{ p, kind }] crescenti, kind: "up"|
 * "down" (salto) | "before"|"after" (cambio di sezione) | "bridge0"|"bridge1" | "vertex" | "step".
 */
export function crossCuts({ lo, hi, step = CROSS.step, design = [], drops = [], joins = [], bridges = [], off = CROSS.off, near = CROSS.near, gaps = [], trims = [] }) {
  const out = [];
  // tagli (0.18): una sezione su ogni taglio (kind "trim"); niente sezioni nei tratti esclusi (gaps, aperti) né a meno di near / 2 da un taglio
  for (const p of trims) if (p >= lo - 1e-6 && p <= hi + 1e-6) out.push({ p, kind: "trim" });
  const gone = (p) => gaps.some(([a, b]) => p > a + 1e-6 && p < b - 1e-6) || trims.some((t) => Math.abs(t - p) < near / 2);
  const add = (p, kind, d = 1e-3) => {
    if (!(p >= lo - 1e-6 && p <= hi + 1e-6) || gone(p) || out.some((c) => Math.abs(c.p - p) < d)) return;
    out.push({ p: Math.min(hi, Math.max(lo, p)), kind });
  };
  for (const p of drops) { add(p - off, "up"); add(p + off, "down"); }
  for (const j of joins) { const h = j.blend && j.h > off ? j.h : off; add(j.p - h, "before"); add(j.p + h, "after"); }
  for (const b of bridges) { add(b.p0 - off, "bridge0"); add(b.p1 + off, "bridge1"); }
  for (const p of design) if (!drops.some((d) => Math.abs(d - p) < off + 1e-6)) add(p, "vertex", near / 2);
  add(lo, "step");                                                   // inizio e fine sempre, anche accanto a un punto notevole: il
  if (step > 0) for (let k = 1; lo + k * step < hi - near + 1e-6; k++) add(lo + k * step, "step", near);   // tabulato va da capo a capo
  add(hi, "step");
  return out.sort((a, b) => a.p - b.p);
}

const ringPoly = (r) => [...r.map(([u, l]) => [u, l]), ...r.slice().reverse().map(([u, , h]) => [u, h])];

/**
 * Una sezione corrente alla progressiva p (piano ⟂ all'asse, u a DESTRA guardando avanti), in QUOTE
 * VERE: { p, stype, bridge, zP (linea del profilo), zS (scorrimento), zF (fondo scavo), u0, u1,
 * terrain [[u, z]] (campioni ogni du, NaN fuori dal DTM), structure: { polys, circles: [{ u, z, r }] },
 * strata [{ key, poly }] (tubo), cut [[u, z]] (linea dello scavo / piano di posa), surface [[[u, z]…]…]
 * (superficie finita, se diversa, a pezzi: nel canale aperto due, a sinistra e a destra fino alla cima dei
 * muri, senza attraversare l'acqua; vuoto se non c'è), design [[u, z]] (i vertici di progetto da sinistra a destra;
 * due di fila alla stessa u = parete verticale), marks [{ key: "inv"|"exc"|"crest"|"toe", u, z }],
 * areas [{ key, a }] (m²), shore (tubo: altezza delle pareti da blindare, le due, m; 0 senza), ext [u sinistra, u destra] (i punti
 * più esterni: cigli, piedi, bordo dell'opera), slopes [{ side: -1 sinistra | 1 destra, kind: "cut"|"fill", a: [u, z] (dove la scarpa
 * finita parte dall'opera), b: [u, z] (dove incontra il terreno) }] (0.26: le scarpe della superficie finita per le barbette in pianta;
 * cut = sale verso il terreno, fill = scende; non le pareti dello scavo che si rinterra) }.
 * Nei tratti a ponte resta la sola opera (niente scavo né terre). lite: senza i campioni del terreno
 * (per l'ingombro in pianta, che vuole solo ext e slopes).
 */
export function crossSection({ axis, prof, map, sweep, zAt3, p, margin = CROSS.margin, du = 0.1, reach = 50, lite = false }) {
  const w = planAt(axis, Math.min(axis.length, Math.max(0, p)));
  const z = zAt(prof, map.toQ(p), 1);
  const sp = sweep.specAt ? sweep.specAt(p) : null;
  if (!sp || !Number.isFinite(z)) return null;
  const { stype, sh } = sp;
  const part = (sweep.parts || []).find((t) => p >= t.p0 - 1e-6 && p <= t.p1 + 1e-6) || null;
  const bridge = !!(part && part.bridge != null);
  const zb = z + (sh.lift || 0);
  const G = (u) => zAt3(w.x + w.ty * u, w.y - w.tx * u);
  const T = (u) => G(u) - zb;
  const A = (pts) => pts.map(([u, v]) => [u, zb + v]);
  const out = { p, stype, bridge, zP: z, zS: zb, zF: NaN, structure: { polys: [], circles: [] }, strata: [], cut: null, surface: [], design: [], marks: [], areas: [], shore: 0, slopes: [] };
  const mark = (key, u, v) => { if (Number.isFinite(v)) out.marks.push({ key, u, z: zb + v }); };
  // la scarpa finita di un lato (0.26): da (sgn·u0, v0) al punto sul terreno pt (meet); senza scarpa (kind null) o fuori dal DTM niente
  const slope = (sgn, u0, v0, pt) => { if (pt.ok && pt.kind && Number.isFinite(pt.v)) out.slopes.push({ side: sgn, kind: pt.kind, a: [sgn * u0, zb + v0], b: [pt.u, zb + pt.v] }); };
  let ext = [0, 0];
  if (stype === "channel" || stype === "box") {
    let zone = sh.std;
    if (part && part.sections) {
      const S = part.sections;
      let best = null; for (const s of S) if (!best || Math.abs(s.p - p) < Math.abs(best.p - p)) best = s;
      if (best && best.zone && best.kind !== "std" && Math.abs(best.p - p) < 0.5) zone = best.zone;
      // fra due stazioni del computo della stessa zona (cuneo, muro) la zona interpolata: il fondo del cuneo scende lineare dalla
      // faccia del muro, e con la zona della stazione più vicina sezione e area stavano alla profondità di quella (misto -19 %)
      let a = null, b = null;
      for (const s of S) { if (s.p <= p + 1e-9) a = s; if (!b && s.p >= p - 1e-9) b = s; }
      if (a && b && a.zone && b.zone && a.kind === b.kind && a.kind !== "std" && b.p - a.p > 1e-6) {
        const t = (p - a.p) / (b.p - a.p);
        zone = { ...a.zone };
        for (const k of Object.keys(a.zone)) if (typeof a.zone[k] === "number" && typeof b.zone[k] === "number") zone[k] = a.zone[k] + (b.zone[k] - a.zone[k]) * t;
      }
    }
    const { uo, uoT, um, ue, ub, H, vs, vm, hb, hbT } = sh;
    out.structure.polys.push(A(sh.ring));
    if (sh.roofRing) out.structure.polys.push(A(sh.roofRing));
    if (zone.kind === "wall") out.structure.polys.push(A([[-um, zone.vD - sh.c.tm], [um, zone.vD - sh.c.tm], [um, zone.vD], [-um, zone.vD]]), A([[-uo, zone.vD], [uo, zone.vD], [uo, vs], [-uo, vs]]));
    else out.structure.polys.push(A([[-um, vm], [um, vm], [um, vs], [-um, vs]]));
    if (zone.kind === "wedge") out.structure.polys.push(A([[-um, zone.vE], [um, zone.vE], [um, vm], [-um, vm]]));
    out.zF = zb + zone.vE;
    out.areas.push({ key: "lining", a: sh.areaC + (zone.wall || 0) }, { key: "lean", a: sh.areaLean });
    if (zone.mix) out.areas.push({ key: "mix", a: zone.mix });
    const inner = sh.roof ? [] : [[-hbT, H], [-hb, 0], [hb, 0], [hbT, H]];
    ext = [-Math.max(ub, ue), Math.max(ub, ue)];
    if (bridge) {
      out.design = A(sh.roof ? [[-uoT, sh.vC], [uoT, sh.vC]] : [[-uoT, H], ...inner, [uoT, H]]);
    } else {
      const cr = channelCross(sh, T, zone, { du, reach });
      if (!cr.dry) {
        out.cut = A([[cr.EL.u, cr.EL.v], [-ue, zone.vE], [ue, zone.vE], [cr.ER.u, cr.ER.v]]);
        if (sh.roof) {
          const us = [cr.L.u, -ub, ub, cr.R.u];
          for (let u = Math.ceil(cr.L.u / 0.25) * 0.25; u < cr.R.u; u += 0.25) us.push(u);
          out.surface = [A([...new Set(us)].sort((a, b) => a - b).map((u) => [u, u <= cr.L.u ? cr.L.v : u >= cr.R.u ? cr.R.v : cr.F(u)]))];
          out.design = A([[cr.L.u, cr.L.v], [-ub, cr.F(-ub)], [ub, cr.F(ub)], [cr.R.u, cr.R.v]]);
        } else {
          // canale aperto: la superficie finita si ferma alla cima dei muri (come la sezione del pannello)
          out.surface = [A([[cr.L.u, cr.L.v], [-ub, H], [-uoT, H]]), A([[uoT, H], [ub, H], [cr.R.u, cr.R.v]])];
          out.design = A([[cr.L.u, cr.L.v], [-ub, H], [-uoT, H], ...inner, [uoT, H], [ub, H], [cr.R.u, cr.R.v]]);
        }
        for (const pt of [cr.EL, cr.ER]) if (pt.kind === "cut" && pt.ok) mark("crest", pt.u, pt.v);
        for (const pt of [cr.L, cr.R]) if (pt.kind === "fill" && pt.ok) mark("toe", pt.u, pt.v);
        slope(-1, ub, sh.roof ? sh.vTop : H, cr.L); slope(1, ub, sh.roof ? sh.vTop : H, cr.R);
        out.areas.unshift({ key: "cut", a: cr.cut }, { key: "backfill", a: cr.fill });
        ext = [Math.min(ext[0], cr.L.u, cr.EL.u), Math.max(ext[1], cr.R.u, cr.ER.u)];
      } else out.design = A([[-uoT, H], ...inner, [uoT, H]]);
    }
    mark("inv", 0, 0);
    if (!bridge) mark("exc", 0, zone.vE);
  } else if (stype === "pipe") {
    let Wd = part ? part.width : 0, m = 0;
    if (part && part.sections) { let best = null; for (const s of part.sections) if (!best || Math.abs(s.p - p) < Math.abs(best.p - p)) best = s; if (best) { m = best.m || 0; if (best.W) Wd = best.W; } }
    if (!Wd) { const depth = T(0) - sh.vF; Wd = sh.p.width || Math.ceil(en1610Width(sh.p.dn, sh.De, depth, true) * 20 - 1e-9) / 20; }
    out.structure.circles.push({ u: 0, z: zb + sh.vc, r: sh.R }, { u: 0, z: zb + sh.vc, r: sh.r });
    out.areas.push({ key: "pipe", a: sh.areaPipe });
    out.zF = zb + sh.vF;
    ext = [-Wd / 2, Wd / 2];
    if (!bridge) {
      const cr = pipeCross(sh, T, Wd, m, { du, reach });
      if (!cr.dry) {
        const rg = pipeRings(sh, cr, T);
        for (const key of ["bed", "surroundLow", "surroundUp", "cover", "fill", "restore", "emb"]) if (rg[key] && ringArea(rg[key]) > 1e-4) out.strata.push({ key, poly: A(ringPoly(rg[key])) });
        const hw = Wd / 2;
        out.cut = A([[cr.SL.u, cr.SL.v], [-hw, sh.vF], [hw, sh.vF], [cr.SR.u, cr.SR.v]]);
        const emb = cr.a.emb > 1e-4;
        if (emb) {
          const us = [cr.toeL.u, -cr.ub, -cr.uW, cr.uW, cr.ub, cr.toeR.u];
          for (let u = Math.ceil(cr.toeL.u / 0.25) * 0.25; u < cr.toeR.u; u += 0.25) us.push(u);
          out.surface = [A([...new Set(us)].sort((a, b) => a - b).map((u) => [u, cr.S(u)]))];
          mark("toe", cr.toeL.u, T(cr.toeL.u)); mark("toe", cr.toeR.u, T(cr.toeR.u));
          slope(-1, cr.ub, cr.vTop, cr.toeL); slope(1, cr.ub, cr.vTop, cr.toeR);
          out.design = A([[cr.toeL.u, T(cr.toeL.u)], [-cr.ub, cr.S(-cr.ub)], [cr.SL.u, cr.SL.v], [-hw, sh.vF], [hw, sh.vF], [cr.SR.u, cr.SR.v], [cr.ub, cr.S(cr.ub)], [cr.toeR.u, T(cr.toeR.u)]]
            .sort((a, b) => a[0] - b[0]));
        } else out.design = A([[cr.SL.u, cr.SL.v], [-hw, sh.vF], [hw, sh.vF], [cr.SR.u, cr.SR.v]]);
        for (const pt of [cr.EL, cr.ER]) if (pt.ok) mark("crest", pt.u, pt.v);
        const a = cr.a;
        out.areas.unshift({ key: "cut", a: a.cut }, { key: "bed", a: a.bed }, { key: "surround", a: a.surround }, { key: "cover", a: a.cover }, { key: "backfill", a: a.fill });
        if (a.restore > 1e-4) out.areas.push({ key: "restore", a: a.restore });
        if (a.emb > 1e-4) out.areas.push({ key: "emb", a: a.emb });
        if (T(0) - sh.vF > sh.p.deep) out.shore = cr.shore;                          // pareti da blindare (le due), come il computo: verticali e oltre la soglia
        ext = [Math.min(ext[0], cr.EL.u, cr.SL.u, emb ? cr.toeL.u : 0), Math.max(ext[1], cr.ER.u, cr.SR.u, emb ? cr.toeR.u : 0)];
      }
    }
    mark("inv", 0, 0);
    if (!bridge) mark("exc", 0, sh.vF);
  } else {
    const { ue, uo, ui, hb, h } = sh;
    out.structure.polys.push(A(sh.ring));
    out.areas.push({ key: sh.d && sh.d.mat === "mcs" ? "lining_mcs" : "lining", a: sh.liningArea });   // misto cemento-sassi (0.25): la sua riga
    out.zF = zb - sh.tf;
    const inner = [[-ui, h], [-hb, 0], [hb, 0], [ui, h]];
    ext = [-ue, ue];
    if (bridge) out.design = A([[-uo, h], ...inner, [uo, h]]);
    else {
      const c = ditchCross(sh, T, { du, reach });
      out.cut = A(c.D);
      out.design = A([[c.L.u, c.L.v], [-ue, h], ...inner, [ue, h], [c.R.u, c.R.v]]);   // lo spigolo esterno del rivestimento (±uo) no: a 2 mm dal ciglio interno
      for (const pt of [c.L, c.R]) if (pt.ok && pt.kind) mark(pt.kind === "cut" ? "crest" : "toe", pt.u, pt.v);
      slope(-1, ue, h, c.L); slope(1, ue, h, c.R);
      out.areas.unshift({ key: "cut", a: c.cut }, { key: "fill", a: c.fill });
      ext = [Math.min(ext[0], c.L.u), Math.max(ext[1], c.R.u)];
    }
    mark("inv", 0, 0);
    if (!bridge) mark("exc", 0, -sh.tf);
  }
  out.areas = out.areas.filter((x) => x.a > 5e-4);                                   // le aree nulle non si scrivono
  out.ext = ext;
  out.u0 = Math.floor((ext[0] - margin) * 10) / 10;
  out.u1 = Math.ceil((ext[1] + margin) * 10) / 10;
  out.terrain = [];
  if (lite) return out;
  const n = Math.max(2, Math.round((out.u1 - out.u0) / du));
  for (let i = 0; i <= n; i++) { const u = out.u0 + (out.u1 - out.u0) * i / n; out.terrain.push([u, G(u)]); }
  return out;
}

/**
 * La chitarrina di una sezione: colonne sui vertici di progetto (due quote dove la parete è verticale),
 * sull'asse (la quota di progetto è lo scorrimento) e sui punti del terreno che cambiano pendenza oltre
 * tol, distanti almeno gap (e gap + wide a destra di una colonna con due quote). Per colonna { u, zT,
 * zP: [quote di progetto] (vuoto se è solo del terreno), dp (dalla colonna prima), da (distanza
 * dall'asse) }.
 */
export function crossTable(cs, { tol = 0.05, gap = 0.25, wide = 0.25 } = {}) {
  const lo = cs.u0, hi = cs.u1, D = cs.design;
  const byU = [];
  for (const [u, z] of D) {
    if (Math.abs(u) > 1e-6 && Math.abs(u) < 0.5 && Math.abs(z - cs.zS) < 1e-3) continue;      // spigoli del fondo accanto all'asse: la stessa quota dello scorrimento
    const l = byU[byU.length - 1]; if (l && Math.abs(l.u - u) < 1e-6) l.z.push(z); else byU.push({ u, z: [z] });
  }
  const axis = byU.find((c) => Math.abs(c.u) < 1e-6);
  if (axis) axis.z = [cs.zS]; else byU.push({ u: 0, z: [cs.zS] });
  const two = byU.filter((c) => c.z.length > 1 && Math.abs(c.z[0] - c.z[c.z.length - 1]) > 5e-4).map((c) => c.u);
  const cols = guitarColumns({ lo, hi, design: byU.map((c) => c.u), ground: simplifyLine(cs.terrain, tol), gap, wide: two, wideGap: gap + wide });
  const ground = (u) => {
    const T = cs.terrain;
    if (u < T[0][0] - 1e-9 || u > T[T.length - 1][0] + 1e-9) return NaN;
    let i = 1; while (i < T.length - 1 && T[i][0] < u) i++;
    const [a, za] = T[i - 1], [b, zb] = T[i];
    return b - a > 1e-12 ? za + (zb - za) * (u - a) / (b - a) : za;
  };
  return cols.map((c, i) => {
    const d = byU.find((x) => Math.abs(x.u - c.p) < 1e-6);
    const zP = d ? (d.z.length > 1 && Math.abs(d.z[0] - d.z[d.z.length - 1]) > 5e-4 ? [d.z[0], d.z[d.z.length - 1]] : [d.z[0]]) : [];
    return { u: c.p, zT: ground(c.p), zP, dp: i ? c.p - cols[i - 1].p : NaN, da: Math.abs(c.p) };
  });
}

/**
 * Le sezioni correnti di un'opera: tagli (crossCuts) e per ognuna la sezione e la chitarrina.
 * Gli stessi argomenti di profileSheet + step (passo, m). Ritorna [{ n, p, kind, cs, table }].
 */
export function crossSheets({ axis, prof, map, ctl, sweep, zAt3, lo, hi, square = false, step = CROSS.step }) {
  let cp = profileFromPoints(ctl);
  if (square) cp = squareDrops(cp);
  const design = cp.pts.map((q) => map.toP(q.s)).filter((p) => p > lo + 1e-6 && p < hi - 1e-6);
  const args = { axis, prof, map, sweep, zAt3 }, ends = trimEnds(sweep, axis, lo, hi);
  const cuts = crossCuts({ lo, hi, step, design, drops: (sweep.drops || []).map((d) => d.p), joins: sweep.joins || [], bridges: sweep.bridges || [],
    gaps: trimGaps(sweep, axis, lo, hi, args), trims: ends.map((e) => e.p) });
  const out = [];
  for (const c of cuts) {
    let cs;
    if (c.kind === "trim") {                                   // sul taglio: la sezione appena prima del piano, ritagliata dove la traccia la incontra
      const e = ends.find((x) => Math.abs(x.p - c.p) < 1e-6), q = c.p - e.dir * 0.01;
      cs = crossSection({ ...args, p: q });
      if (cs) { clipCross(cs, axis, e.plane); cs.areas = sliceAreas(sweep, axis, q); }
    } else cs = crossSection({ ...args, p: c.p });
    if (cs) out.push({ n: out.length + 1, p: c.p, kind: c.kind, cs, table: crossTable(cs) });
  }
  return out;
}

/* =========================================================================
   Tabulato dei movimenti terra (0.17). Scelte dell'utente (2026-10-07): nel
   DXF delle tavole, una tabella per opera accanto alle sue sezioni; colonne =
   le classi che l'opera ha (aree, volumi parziali e progressivi), le pareti da
   blindare del tubo come superficie; volumi a SEZIONI RAGGUAGLIATE fra le
   sezioni correnti ((A1 + A2) / 2 · d: si rifà a mano dalle righe) con in
   fondo il computo del tool (passo 1 m, quello di CSV, IFC e .3dm) e lo
   scarto; un riepilogo con i totali di tutte le opere.
   ========================================================================= */
/** Le classi del tabulato nell'ordine delle colonne: prima le terre, poi i materiali dell'opera, le blindature in fondo. */
export const EARTH_KEYS = Object.freeze(["cut", "fill", "backfill", "emb", "restore", "lining", "lining_mcs", "lean", "mix", "pipe", "bed", "surround", "cover", "shore"]);

/**
 * Il tabulato dalle righe [{ n, p, kind, a: { classe: area } }] crescenti in p: colonne = le classi di EARTH_KEYS con un'area (o un
 * volume del computo) non nullo;
 * per riga la distanza parziale dp (NaN sulla prima), il volume dalla riga prima v (sezioni ragguagliate) e il progressivo c.
 * tool = { classe: volume } (earthTool): il computo del tool per classe e lo scarto del tabulato in % (NaN dove il computo è nullo).
 * Ritorna { keys, rows: [{ n, p, kind, dp, a, v, c }], total, tool, diff }.
 */
export function earthTable(rows, { tool = null } = {}) {
  // anche le classi che il computo ha e le sezioni no (un riporto piccolo fra due sezioni): a zero, con lo scarto in vista
  const keys = EARTH_KEYS.filter((k) => rows.some((r) => (r.a[k] || 0) > 5e-4) || (tool && tool[k] > 1e-3));
  const total = Object.fromEntries(keys.map((k) => [k, 0]));
  const out = rows.map((r, i) => {
    const dp = i ? r.p - rows[i - 1].p : NaN, a = {}, v = {}, c = {};
    for (const k of keys) {
      a[k] = r.a[k] || 0;
      if (i) { v[k] = (a[k] + (rows[i - 1].a[k] || 0)) / 2 * dp; total[k] += v[k]; }
      c[k] = total[k];
    }
    return { n: r.n, p: r.p, kind: r.kind, dp, a, v, c };
  });
  const T = tool ? Object.fromEntries(keys.map((k) => [k, tool[k] || 0])) : null;
  const diff = T ? Object.fromEntries(keys.map((k) => [k, T[k] > 1e-3 ? (total[k] - T[k]) / T[k] * 100 : NaN])) : null;
  return { keys, rows: out, total, tool: T, diff };
}

/**
 * Il computo del tool per le classi del tabulato, dai tratti di workSweep: il riporto del fosso è «fill», il rinterro di canale,
 * scatolare e tubo «backfill» (nel computo stanno tutti e due in vol.fill); le pareti da blindare del tubo (m²) «shore».
 */
export function earthTool(parts) {
  const t = {};
  const add = (k, v) => { if (v > 0) t[k] = (t[k] || 0) + v; };
  for (const p of parts) {
    for (const [k, v] of Object.entries(p.vol || {})) if (k !== "void") add(k === "fill" && p.stype !== "ditch" ? "backfill" : k === "lining" && isMcs(p) ? "lining_mcs" : k, v);
    add("shore", p.shore || 0);
  }
  return t;
}

/** Le aree di una sezione corrente per classe (le blindature: l'altezza delle pareti). */
function earthAreas(cs) {
  const a = {};
  for (const x of cs.areas) a[x.key] = (a[x.key] || 0) + x.a;
  if (cs.shore > 0) a.shore = cs.shore;
  return a;
}

/**
 * Il tabulato di un'opera dalle sue sezioni correnti (crossSheets): una riga per sezione, più le righe senza disegno (n = null) dove
 * le aree cambiano di colpo, così il conto si rifà a mano e torna col computo (scelta dell'utente):
 * - capi dei ponti e cambi di sezione netti: due righe alla stessa progressiva (side 0 prima, 1 dopo), kind "brStart"/"brEnd"/"join";
 *   fra i capi di un ponte le terre restano a zero;
 * - salti del canale e dello scatolare: le stazioni del computo ai capi delle zone del cuneo (kind "zWedge") e del muro di testa
 *   (sulla faccia "zFace", sul salto "zDrop", con la prima stazione del tratto dopo), con le loro aree: muro, dente e cuneo sono lunghi
 *   1-2 m e la media fra sezioni lontane li spalmava (inalveazione: misto +101 %).
 * Gli argomenti di crossSection, secs, e tool (earthTool).
 */
export function earthSheet({ axis, prof, map, sweep, zAt3, secs, lo, hi, tool = null }) {
  const rows = secs.map((s) => ({ n: s.n, p: s.p, kind: s.kind, a: earthAreas(s.cs), o: 0 }));
  const at = (p) => crossSection({ axis, prof, map, sweep, zAt3, p, lite: true });
  const pair = (p, kind) => {
    if (!(p > lo + 1e-6 && p < hi - 1e-6)) return;
    [at(p - 1e-3), at(p + 1e-3)].forEach((cs, side) => { if (cs) rows.push({ n: null, p, kind, side, a: earthAreas(cs), o: 1 + side }); });
  };
  for (const b of sweep.bridges || []) { pair(b.p0, "brStart"); pair(b.p1, "brEnd"); }
  for (const j of sweep.joins || []) if (!j.blend) pair(j.p, "join");
  // salti: le stazioni del computo (sections dei tratti di canale e scatolare) al primo e all'ultimo posto di ogni zona, più quella
  // del tratto accanto alla stessa progressiva quando la zona tocca il capo del tratto (il salto: di là il fondo è più basso)
  const parts = sweep.parts || [], seen = new Set();
  const station = (ti, j, drops = parts[ti].drops) => {
    const t = parts[ti], s = t.sections[j], key = ti + ":" + j;
    if (seen.has(key)) return;
    seen.add(key);
    const d = (drops || []).find((x) => Math.abs(x.face - s.p) < 1e-6 || Math.abs(x.p - s.p) < 1e-6);
    const kind = s.kind === "wedge" && !(d && Math.abs(d.face - s.p) < 1e-6) ? "zWedge" : d && Math.abs(d.p - s.p) < 1e-6 && Math.abs(d.face - s.p) > 1e-6 && s.p > lo + 1e-6 && s.p < hi - 1e-6 ? "zDrop" : "zFace";
    rows.push({ n: null, p: s.p, kind, a: { lining: s.a.lining, lean: s.a.lean, mix: s.a.mix, cut: s.a.cut, backfill: s.a.fill }, o: 10 + ti * 1e4 + j });
  };
  parts.forEach((t, ti) => {
    const S = t.sections || [];
    if (t.bridge != null || !(t.stype === "channel" || t.stype === "box") || !S.some((s) => s.kind && s.kind !== "std")) return;
    S.forEach((s, j) => {
      if (s.kind === "std") return;
      if (j === 0 || S[j - 1].kind !== s.kind) station(ti, j);
      if (j === S.length - 1 || S[j + 1].kind !== s.kind) station(ti, j);
    });
    const A = parts[ti - 1], B = parts[ti + 1];
    if (S[0].kind !== "std" && A && A.sections && A.sections.length && Math.abs(A.sections[A.sections.length - 1].p - S[0].p) < 1e-6) station(ti - 1, A.sections.length - 1, t.drops);
    if (S[S.length - 1].kind !== "std" && B && B.sections && B.sections.length && Math.abs(B.sections[0].p - S[S.length - 1].p) < 1e-6) station(ti + 1, 0, t.drops);
  });
  // tagli (0.18): niente righe nei tratti esclusi; su ogni taglio la sezione ritagliata (crossSheets), prima la riga piena dove il
  // piano comincia a toccare l'opera (kind "trimIn"), dopo la riga a zero dove la lascia ("trimOut"); con un piano ⟂ la sezione e lo
  // zero alla stessa progressiva, come ai capi dei ponti
  const targs = { axis, prof, map, sweep, zAt3 }, gaps = trimGaps(sweep, axis, lo, hi, targs);
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].kind !== "trim" && gaps.some(([a, b]) => rows[i].p > a + 1e-6 && rows[i].p < b - 1e-6)) rows.splice(i, 1);
  for (const e of trimEnds(sweep, axis, lo, hi)) {
    const m = trimBand(e, targs);
    if (m >= 0.01) {
      const pin = Math.min(hi, Math.max(lo, e.p - e.dir * m)), cs = crossSection({ ...targs, p: pin });
      if (cs) rows.push({ n: null, p: pin, kind: "trimIn", a: earthAreas(cs), o: 0 });
      rows.push({ n: null, p: Math.min(hi, Math.max(lo, e.p + e.dir * m)), kind: "trimOut", a: {}, o: 0 });
    } else rows.push({ n: null, p: e.p, kind: "trimOut", a: {}, o: 0.5 * e.dir });
  }
  // tagli locali (0.27): nel tratto d'asse del poligono le aree dalle mesh ritagliate (sliceAreas, come la sezione sul taglio), una
  // riga ogni passo (al più 20 parti, non meno di 0,5 m: kind "trimL"); anche le righe che ci cadono dentro prendono quelle aree, così
  // il tabulato torna col computo (le sezioni disegnate restano intere)
  for (const z of (sweep.trims && sweep.trims.zones) || []) {
    if (z.kind !== "local" || z.p1 < lo || z.p0 > hi) continue;
    const a0 = Math.max(lo, z.p0), a1 = Math.min(hi, z.p1), n = Math.max(1, Math.ceil((a1 - a0) / Math.max(0.5, (a1 - a0) / 20)));
    const meshA = (p) => { const a = {}, cs = at(p); for (const x of sliceAreas(sweep, axis, p)) a[x.key] = x.a; if (cs && cs.shore > 0) a.shore = cs.shore; return a; };
    for (const r of rows) if (r.p > a0 - 1e-6 && r.p < a1 + 1e-6) r.a = meshA(r.p);
    for (let i = 0; i <= n; i++) { const p = a0 + (a1 - a0) * i / n; rows.push({ n: null, p, kind: "trimL", a: meshA(p), o: 0.25 }); }
  }
  rows.sort((x, y) => x.p - y.p || x.o - y.o);
  const tb = earthTable(rows, { tool });
  tb.rows.forEach((r, i) => { if (rows[i].side != null) r.side = rows[i].side; });
  return tb;
}

/** Il riepilogo di più opere: list = [{ name, table (earthTable) }] → { keys, rows: [{ name, total, tool }], total, tool, diff }. */
export function earthSummary(list) {
  const keys = EARTH_KEYS.filter((k) => list.some((w) => w.table.keys.includes(k)));
  const sum = (f) => Object.fromEntries(keys.map((k) => [k, list.reduce((s, w) => s + (f(w)[k] || 0), 0)]));
  const total = sum((w) => w.table.total), hasTool = list.every((w) => w.table.tool), tool = hasTool ? sum((w) => w.table.tool) : null;
  const diff = tool ? Object.fromEntries(keys.map((k) => [k, tool[k] > 1e-3 ? (total[k] - tool[k]) / tool[k] * 100 : NaN])) : null;
  return { keys, rows: list.map((w) => ({ name: w.name, total: w.table.total, tool: w.table.tool })), total, tool, diff };
}

/** Le stazioni delle linee in pianta: ogni step metri fra lo e hi, più un centimetro prima e dopo salti, capi dei tratti e dei ponti. */
function planStations(sweep, lo, hi, step) {
  const ps = [];
  for (let p = lo; p < hi - 1e-6; p += step) ps.push(p);
  ps.push(hi);
  const ev = [...(sweep.drops || []).map((d) => d.p), ...(sweep.runs || []).flatMap((r) => [r.p0, r.p1, ...(r.blends || []).flatMap((b) => [b.a, b.b])]),
    ...(sweep.bridges || []).flatMap((b) => [b.p0, b.p1])];
  for (const e of ev) for (const d of [-0.01, 0.01]) if (e + d > lo && e + d < hi) ps.push(e + d);
  return ps.sort((a, b) => a - b);
}

/** Gli spigoli della pianta fra lo e hi (vertici dove la tangente gira più di mezzo grado): punto, normale a destra sulla bisettrice, 1/cos e tan di metà angolo. */
function planCorners(axis, lo, hi) {
  const out = [];
  for (const v of axis.vtx.slice(1, -1)) {
    if (v.s <= lo + 1e-6 || v.s >= hi - 1e-6) continue;
    const a = planAt(axis, v.s - 1e-6), b = planAt(axis, v.s + 1e-6), c = a.tx * b.tx + a.ty * b.ty;
    const nx = a.ty + b.ty, ny = -a.tx - b.tx, l = Math.hypot(nx, ny);
    if (c > Math.cos(Math.PI / 360) || l < 1e-9) continue;
    const half = Math.acos(Math.max(-1, Math.min(1, c))) / 2;
    out.push({ s: v.s, x: v.x, y: v.y, nx: nx / l, ny: ny / l, k: 1 / Math.cos(half), t: Math.tan(half) });
  }
  return out;
}

/**
 * Un filo a distanza u (a destra, uAt(s) allo spigolo) dai punti [{ p, x, y }] campionati ⟂ ai lati: a ogni spigolo i punti entro
 * |u|·tan(metà angolo) lasciano il posto al punto sulla bisettrice (giunto a quartabuono, come la mesh del 3D). Senza, sul lato interno
 * i punti dei due lati si scavalcavano e il filo faceva un ricciolo. Ritorna [[x, y]…].
 */
function cornerFix(pts, corners, uAt) {
  let q = pts;
  for (const c of corners) {
    if (q.length < 2 || c.s <= q[0].p || c.s >= q[q.length - 1].p) continue;
    const u = uAt(c.s);
    if (!Number.isFinite(u)) continue;
    const d = Math.abs(u) * c.t, n = q.length;
    q = q.filter((r, i) => i === 0 || i === n - 1 || Math.abs(r.p - c.s) >= d);
    const i = q.findIndex((r) => r.p > c.s);
    q.splice(i < 0 ? q.length : i, 0, { p: c.s, x: c.x + c.nx * u * c.k, y: c.y + c.ny * u * c.k });
  }
  return q.map((r) => [r.x, r.y]);
}

/** Douglas-Peucker in pianta: i punti [[x, y]] che restano entro tol dalla linea (i capi sempre). */
export function simplify2D(pts, tol = 0.02) {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [xa, ya] = pts[a], dx = pts[b][0] - xa, dy = pts[b][1] - ya, l = Math.hypot(dx, dy);
    let best = -1, k = -1;
    for (let i = a + 1; i < b; i++) {
      const d = l > EPS ? Math.abs((pts[i][0] - xa) * dy - (pts[i][1] - ya) * dx) / l : Math.hypot(pts[i][0] - xa, pts[i][1] - ya);
      if (d > best) { best = d; k = i; }
    }
    if (best > tol) { keep[k] = 1; stack.push([a, k], [k, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * L'ingombro dell'opera in pianta (0.16, tavole; scelta dell'utente): a ogni stazione il punto più esterno
 * a sinistra e a destra (cigli dello scavo, piedi del riporto o del rilevato, bordo dell'opera dove non c'è
 * terra: nei ponti, fuori dal DTM) dalle stesse sezioni delle tavole (crossSection.ext), ogni step metri
 * più un centimetro prima e dopo i salti, i capi dei tratti e dei ponti. Gli stessi argomenti di
 * crossSheets. Ritorna i pezzi dove la sezione esiste come anelli chiusi [[x, y]…] in E/N (sinistra in
 * avanti, destra all'indietro), semplificati entro tol.
 */
export function planFootprint({ axis, prof, map, sweep, zAt3, lo, hi, step = 1, tol = 0.02 }) {
  const out = [], corners = planCorners(axis, lo, hi);
  const ext = (s) => { const cs = crossSection({ axis, prof, map, sweep, zAt3, p: s, lite: true }); return cs ? cs.ext : [NaN, NaN]; };
  let Ls = [], Rs = [];
  const zones = ((sweep.trims && sweep.trims.zones) || []).filter((z) => z.kind !== "local");   // l'ingombro resta intero sui tagli locali (0.27)
  // sul taglio a spezzata (0.24) l'anello si chiude lungo la traccia, coi suoi spigoli, non in linea retta
  const bridge = (a, b) => wallPath(polyWallOf(zones, a, b), a, b);
  const ring = (L, R) => {
    const l = simplify2D(cornerFix(L, corners, (s) => ext(s)[0]), tol), r = simplify2D(cornerFix(R, corners, (s) => ext(s)[1]), tol).reverse();
    if (!l.length || !r.length) return [...l, ...r];
    return [...l, ...bridge(l[l.length - 1], r[0]), ...r, ...bridge(r[r.length - 1], l[0])];
  };
  const flush = () => {
    if (Ls.length > 1) {
      // tagli (0.18): i due bordi spezzati dove entrano in una zona esclusa; i pezzi in ordine si chiudono sul piano
      const LP = zoneSplit(Ls, zones), RP = zoneSplit(Rs, zones);
      if (LP.length === RP.length) LP.forEach((L, i) => out.push(ring(L, RP[i]))); else out.push(ring(Ls, Rs));
    }
    Ls = []; Rs = [];
  };
  for (const p of planStations(sweep, lo, hi, step)) {
    const cs = crossSection({ axis, prof, map, sweep, zAt3, p, lite: true });
    if (!cs || !cs.ext.every(Number.isFinite)) { flush(); continue; }
    const w = planAt(axis, p);                                                       // u a DESTRA: (x + ty·u, y − tx·u)
    Ls.push({ p, x: w.x + w.ty * cs.ext[0], y: w.y - w.tx * cs.ext[0] });
    Rs.push({ p, x: w.x + w.ty * cs.ext[1], y: w.y - w.tx * cs.ext[1] });
  }
  flush();
  return out;
}

/** I fili dell'opera visti dall'alto, come distanze dall'asse: in (filo interno in cima), out (filo esterno), bot (piede delle sponde). */
function planEdges({ stype, sh }) {
  if (stype === "pipe") return { out: sh.R };                                        // il diametro esterno
  if (stype === "channel" || stype === "box") {
    if (sh.roof) return { out: sh.uoT };                                             // scatolare: il filo esterno
    return Math.abs(sh.hb - sh.hbT) > 0.01 ? { in: sh.hbT, out: sh.uoT, bot: sh.hb } : { in: sh.hbT, out: sh.uoT };   // muri verticali: il fondo coincide
  }
  return { in: sh.ui, out: sh.uo, bot: sh.hb };                                      // fosso: cigli del rivestimento e fondo
}

/**
 * L'opera vista dall'alto (0.16, tavole; scelte dell'utente, tutte continue): i cigli (fosso: i due del rivestimento; canale a U: filo
 * interno ed esterno dei muri; scatolare: il filo esterno; tubo: il diametro esterno) e il fondo dove non coincide coi cigli (fosso;
 * canale coi muri a scarpa), dalla forma di ogni tratto (specAt, raccordi compresi) alle stazioni di planStations; un cambio di tratto
 * spezza le linee. Linee trasversali: ai salti fra i fili interni (il gradino), ai cambi di sezione (o ai capi del raccordo) e ai
 * capi dell'opera fra i fili esterni. Ritorna { lines: [[[x, y]…]…], cross: [[[x, y], [x, y]]…] } in E/N.
 */
export function planWork({ axis, sweep, lo, hi, step = 1, tol = 0.01 }) {
  const lines = [], cross = [], open = {};
  if (!sweep.specAt) return { lines, cross };
  const pt = (w, u) => [w.x + w.ty * u, w.y - w.tx * u];                             // u a DESTRA
  const corners = planCorners(axis, lo, hi), zones = (sweep.trims && sweep.trims.zones) || [], hits = [];
  const close = (id) => {
    const side = id[0] === "L" ? -1 : 1, key = id.slice(1);
    const uAt = (s) => { const sp = sweep.specAt(s); const E = sp && sp.sh ? planEdges(sp) : {}; return side * E[key]; };
    // tagli (0.18): i fili spezzati dove entrano in una zona esclusa; dove esce il filo esterno, il punto sul piano
    const ends = key === "out" ? [] : null;
    if (open[id] && open[id].length > 1) for (const l of zoneSplit(open[id], zones, ends)) if (l.length > 1) lines.push(simplify2D(cornerFix(l, corners, uAt), tol));
    if (ends) for (const e of ends) if (e.zone.kind !== "local") hits.push({ ...e, side });   // niente testata su un taglio locale (0.27)
    delete open[id];
  };
  let run = null;
  for (const p of planStations(sweep, lo, hi, step)) {
    const sp = sweep.specAt(p), E = sp && sp.sh ? planEdges(sp) : {};
    if (!sp || sp.run !== run) for (const id of Object.keys(open)) close(id);
    run = sp ? sp.run : null;
    for (const id of Object.keys(open)) if (!(id.slice(1) in E)) close(id);
    const w = planAt(axis, p);
    for (const [key, u] of Object.entries(E)) for (const s of [-1, 1]) { const [x, y] = pt(w, s * u); (open[(s < 0 ? "L" : "R") + key] ||= []).push({ p, x, y }); }
  }
  for (const id of Object.keys(open)) close(id);
  const across = (p, half) => { if (!(half > 0) || p < lo - 1e-6 || p > hi + 1e-6 || (sweep.excluded && sweep.excluded(p))) return; const w = planAt(axis, p); cross.push([pt(w, -half), pt(w, half)]); };
  // sul taglio la testata dell'opera: fra i due punti del filo esterno sullo stesso piano (i più vicini, se l'asse ripassa)
  for (const a of hits.filter((h) => h.side < 0)) {
    let best = null, bd = Infinity;
    for (const b of hits) if (b.side > 0 && b.plane === a.plane) { const d = Math.hypot(b.x - a.x, b.y - a.y); if (d < bd) { bd = d; best = b; } }
    if (!best) continue;
    const path = [[a.x, a.y], ...wallPath(a.plane, [a.x, a.y], [best.x, best.y]), [best.x, best.y]];   // sulla spezzata (0.24) coi suoi spigoli
    for (let i = 1; i < path.length; i++) cross.push([path[i - 1], path[i]]);
  }
  const edgesAt = (p) => { const sp = sweep.specAt(Math.min(hi, Math.max(lo, p))); return sp && sp.sh ? planEdges(sp) : {}; };
  for (const d of sweep.drops || []) { const E = edgesAt(d.p + 1e-6); across(d.p, E.in || E.out); }
  for (const j of sweep.joins || []) for (const p of j.blend && j.h > 0 ? [j.p - j.h, j.p + j.h] : [j.p]) across(p, Math.max(edgesAt(p - 1e-6).out || 0, edgesAt(p + 1e-6).out || 0));
  across(lo, edgesAt(lo).out); across(hi, edgesAt(hi).out);
  return { lines, cross };
}

/**
 * Le scarpate finite in pianta con le barbette (0.26, tavole; richiesta dell'utente 2026-12-16: «nella planimetria devo vedere anche
 * i segni convenzionali delle barbette per scavi e reinterri»). Per lato, dove la superficie finita va in scarpa fino al terreno
 * (crossSection.slopes: fosso dal bordo della banchina, canale aperto dalla banchina in cima ai muri, scatolare e tubo col rilevato
 * dal bordo del piano sopra l'opera), il ciglio (lo spigolo alto) e il piede (il basso), a tratti di scavo (la scarpa sale: ciglio
 * sul terreno, piede sull'opera) e di rilevato (scende: ciglio sull'opera, piede sul terreno); dove si passa dall'uno all'altro la
 * scarpa si annulla e i due tratti si toccano. Le barbette: trattini dal ciglio verso il piede sul piano della sezione, ogni gap metri
 * lungo il ciglio (il primo a mezzo passo dal capo), alternati lunghi (fino al piede) e corti (short della scarpa), tolti quelli più
 * corti di min. Le pareti dello scavo che si rinterra (canale, tubo) no: a lavoro finito non si vedono (restano nell'ingombro). Le
 * stazioni dell'ingombro; niente scarpe nei ponti né fuori dal DTM; un cambio di tratto spezza; agli spigoli della pianta il
 * quartabuono (linee sulla bisettrice, trattini tagliati lì); sui tagli linee e trattini si fermano sul piano. Gli stessi argomenti
 * di planFootprint più gap, short, min (m). Ritorna { cut: { lines, ticks }, fill: { lines, ticks } } in E/N: lines = cigli e piedi
 * [[[x, y]…]…], ticks = [[[x, y], [x, y]]…] (dal ciglio).
 */
export function planSlopes({ axis, prof, map, sweep, zAt3, lo, hi, step = 1, gap = 2, short = 0.5, min = 0.05, tol = 0.02 }) {
  const out = { cut: { lines: [], ticks: [] }, fill: { lines: [], ticks: [] } };
  if (!sweep.specAt || !(gap > 0)) return out;
  const corners = planCorners(axis, lo, hi), zones = (sweep.trims && sweep.trims.zones) || [];
  const zg = (z, x, y) => Math.min(...z.planes.map((q) => wallSide(q, x, y)));
  const inZ = (p, x, y) => zones.find((z) => p >= z.w0 && p <= z.w1 && zg(z, x, y) > 0) || null;
  const pt = (w, u) => [w.x + w.ty * u, w.y - w.tx * u];                             // u a DESTRA
  const lerp = (a, b, t) => a + (b - a) * t;
  // un trattino alla progressiva p da u0 (ciglio) a u1: tagliato sulla bisettrice degli spigoli accanto (sul lato interno i trattini
  // dei due lati si incrocerebbero) e dove entra in una zona esclusa da un taglio; null se non ne resta niente
  const tick = (p, u0, u1) => {
    const w = planAt(axis, p);
    let A = pt(w, u0), B = pt(w, u1);
    const before = corners.filter((c) => c.s < p).pop(), after = corners.find((c) => c.s > p);
    for (const c of [before, after]) {
      if (!c || Math.abs(p - c.s) > Math.max(Math.abs(u0), Math.abs(u1)) * c.t + 1e-9) continue;
      const g = (q) => (q[0] - c.x) * c.ny - (q[1] - c.y) * c.nx, sg = Math.sign(g([w.x, w.y]));
      if (!sg) continue;
      const ga = g(A) * sg, gb = g(B) * sg;
      if (ga < 0 && gb < 0) return null;
      if (ga < 0) A = [lerp(A[0], B[0], ga / (ga - gb)), lerp(A[1], B[1], ga / (ga - gb))];
      else if (gb < 0) B = [lerp(A[0], B[0], ga / (ga - gb)), lerp(A[1], B[1], ga / (ga - gb))];
    }
    const za = inZ(p, A[0], A[1]), zb = inZ(p, B[0], B[1]);
    if (za && zb) return null;
    if (za || zb) {
      const z = za || zb, at = (t) => [lerp(A[0], B[0], t), lerp(A[1], B[1], t)];
      let t0 = 0, t1 = 1;
      for (let it = 0; it < 50; it++) { const t = (t0 + t1) / 2, q = at(t); if ((zg(z, q[0], q[1]) > 0) === !!za) t0 = t; else t1 = t; }
      const q = at((t0 + t1) / 2);
      if (za) A = q; else B = q;
    }
    return Math.hypot(B[0] - A[0], B[1] - A[1]) >= min ? [A, B] : null;
  };
  // un tratto di scarpa dello stesso tipo: stazioni { p, ua (u dove parte dall'opera), ub (u sul terreno), w }
  const emit = (kind, R) => {
    if (R.length < 2) return;
    const O = out[kind], top = kind === "cut" ? "ub" : "ua", toe = kind === "cut" ? "ua" : "ub";
    for (const key of [top, toe]) {
      const pts = R.map((r) => { const [x, y] = pt(planAt(axis, r.p), r[key]); return { p: r.p, x, y }; });
      const uAt = (s) => { let i = 1; while (i < R.length - 1 && R[i].p < s) i++; const a = R[i - 1], b = R[i]; return b.p - a.p > 1e-12 ? lerp(a[key], b[key], (s - a.p) / (b.p - a.p)) : a[key]; };
      for (const l of zoneSplit(pts, zones)) O.lines.push(simplify2D(cornerFix(l, corners, uAt), tol));
    }
    // le barbette a passo costante lungo il ciglio, alternate lunghe e corte
    const P = R.map((r) => pt(planAt(axis, r.p), r[top]));
    let acc = 0, next = gap / 2, n = 0;
    for (let j = 1; j < R.length; j++) {
      const d = Math.hypot(P[j][0] - P[j - 1][0], P[j][1] - P[j - 1][1]), a = R[j - 1], b = R[j];
      for (; next <= acc + d + 1e-12; next += gap, n++) {
        const t = d > 1e-12 ? (next - acc) / d : 0, u0 = lerp(a[top], b[top], t), u1 = lerp(a[toe], b[toe], t);
        const T = tick(lerp(a.p, b.p, t), u0, u0 + (u1 - u0) * (n % 2 ? short : 1));
        if (T) O.ticks.push(T);
      }
      acc += d;
    }
  };
  const cur = new Map();                                                             // lato → { kind, run, pts }
  const close = (s) => { const c = cur.get(s); if (c) emit(c.kind, c.pts); cur.delete(s); };
  for (const p of planStations(sweep, lo, hi, step)) {
    const sp = sweep.specAt(p), cs = sp && sp.sh ? crossSection({ axis, prof, map, sweep, zAt3, p, lite: true }) : null;
    for (const s of [-1, 1]) {
      const sl = cs && !cs.bridge ? cs.slopes.find((q) => q.side === s) : null;
      let c = cur.get(s);
      if (c && (!sl || sp.run !== c.run)) { close(s); c = null; }
      if (!sl) continue;
      const r = { p, ua: sl.a[0], ub: sl.b[0], w: (sl.kind === "cut" ? 1 : -1) * Math.abs(sl.b[0] - sl.a[0]) };
      if (c && c.kind !== sl.kind) {
        // da scavo a rilevato (o viceversa): la scarpa si annulla fra le due stazioni, dove la larghezza con segno passa per zero
        const q = c.pts[c.pts.length - 1], den = q.w - r.w, t = Math.abs(den) > 1e-12 ? q.w / den : 0.5, ua = lerp(q.ua, r.ua, t);
        const z = { p: lerp(q.p, p, t), ua, ub: ua, w: 0 };
        c.pts.push(z); close(s);
        c = { kind: sl.kind, run: sp.run, pts: [z] }; cur.set(s, c);
      }
      if (!c) { c = { kind: sl.kind, run: sp.run, pts: [] }; cur.set(s, c); }
      c.pts.push(r);
    }
  }
  close(-1); close(1);
  return out;
}

/* =========================================================================
   Tagli (0.18). Scelte dell'utente (2026-10-08): opera e scavo si tagliano
   sulle opere del contesto (tombini, manufatti, ponti) e alle estremità, con
   un piano SEMPRE VERTICALE (dalla faccia cliccata o da una riga in pianta,
   anche obliquo all'asse); fra due tagli un tratto escluso, con un taglio solo
   il pezzo verso il capo; sul piano si chiude TUTTO (opera, magrone, scavo,
   rinterri, riporto, rilevato) a parete verticale; il tracciato resta intero.
   I tagli vivono nell'opera a numeri (due punti E/N della traccia).
   ========================================================================= */

/**
 * Ritaglio di una mesh CHIUSA (per posizione, come quelle del motore) col livello 0 del campo per vertice F: keep = la parte con
 * F ≤ 0, cut = quella con F > 0, tutte e due chiuse da tappi sul taglio. Il taglio deve stare su piani VERTICALI (distanze con segno
 * da tracce in pianta, anche più d'una come min di più piani): ogni anello del taglio si proietta sulla sua traccia orizzontale
 * (ascissa lungo la traccia, quota) e gli anelli sulla stessa traccia diventano regioni coi loro fori (nestLoops), triangolate da
 * tri(contorno, fori) → [[i, j, k]…] (indici del contorno seguiti da quelli dei fori, come THREE.ShapeUtils.triangulateShape coi
 * punti [x, y]). Le regioni più sottili di 1 mm restano senza tappo (thin: earcut ci mette secondi), come gli anelli che non si
 * chiudono o non stanno su una traccia (open). Ritorna { keep, cut, open, thin }.
 */
export function trimMesh({ positions: P, index: I }, F, { tri } = {}) {
  const n = P.length / 3, wid = new Int32Array(n), rep = [], keyOf = new Map();
  for (let v = 0; v < n; v++) {
    const k = Math.round(P[3 * v] * 1e6) + "," + Math.round(P[3 * v + 1] * 1e6) + "," + Math.round(P[3 * v + 2] * 1e6);
    let w = keyOf.get(k);
    if (w === undefined) { w = rep.length; keyOf.set(k, w); rep.push(v); }
    wid[v] = w;
  }
  // un piano che passa SUI vertici (un taglio sulla progressiva di una stazione, la generatrice di un tubo) lascerebbe triangolini
  // degeneri e lati doppi: si sposta verso il pezzo tolto, di un millimetro o poco più, finché nessun vertice gli sta a meno di 0,1 mm.
  // Con 1e-5 m due punti di taglio sui lati di uno stesso vertice nascevano a un decimo di micron: chi unisce per posizione li fondeva
  let dF = 0;
  for (const d of [0, 1e-3, 1.7e-3, 2.9e-3, 4.3e-3, 6.1e-3]) {
    dF = d;
    let hit = false;
    for (const r of rep) if (Math.abs(F[r] - d) < (d ? 1e-4 : 1e-7)) { hit = true; break; }
    if (!hit) break;
  }
  const f = (v) => { const x = F[rep[wid[v]]] - dF; return Math.abs(x) < 1e-9 ? -1e-9 : x; };
  const side = (v) => f(v) > 0;
  // punti sui lati tagliati: uno per lato (coppia di vertici uniti), calcolato sempre nello stesso verso (stessi numeri dai due triangoli)
  const EP = [], epOf = new Map();
  const ep = (a, b) => {
    let wa = wid[a], wb = wid[b];
    if (wa > wb) [wa, wb] = [wb, wa];
    const k = wa + "|" + wb;
    let id = epOf.get(k);
    if (id === undefined) {
      const ra = rep[wa], rb = rep[wb], fa = f(ra), fb = f(rb), t = fa / (fa - fb);
      id = EP.length / 3; epOf.set(k, id);
      EP.push(P[3 * ra] + (P[3 * rb] - P[3 * ra]) * t, P[3 * ra + 1] + (P[3 * rb + 1] - P[3 * ra + 1]) * t, P[3 * ra + 2] + (P[3 * rb + 2] - P[3 * ra + 2]) * t);
    }
    return id;
  };
  const piece = () => {
    const pos = [], idx = [], ov = new Map(), oe = new Map();
    const vx = (v) => { let i = ov.get(v); if (i === undefined) { i = pos.length / 3; ov.set(v, i); pos.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); } return i; };
    const ex = (e) => { let i = oe.get(e); if (i === undefined) { i = pos.length / 3; oe.set(e, i); pos.push(EP[3 * e], EP[3 * e + 1], EP[3 * e + 2]); } return i; };
    return { pos, idx, tri: (...q) => idx.push(...q.map((x) => (x.e !== undefined ? ex(x.e) : vx(x)))), ex };
  };
  const K = piece(), C = piece(), seg = [];                    // seg: lati del taglio nel verso dei triangoli di keep [e0, e1]
  for (let k = 0; k < I.length; k += 3) {
    const t = [I[k], I[k + 1], I[k + 2]], s = t.map(side), nc = s.filter(Boolean).length;
    if (nc === 0) { K.tri(...t); continue; }
    if (nc === 3) { C.tri(...t); continue; }
    const j = s[0] !== s[1] && s[0] !== s[2] ? 0 : s[1] !== s[0] && s[1] !== s[2] ? 1 : 2;
    const a = t[j], b = t[(j + 1) % 3], c = t[(j + 2) % 3], ab = { e: ep(a, b) }, ca = { e: ep(c, a) };
    const lone = s[j] ? C : K, rest = s[j] ? K : C;
    lone.tri(a, ab, ca);
    rest.tri(ab, b, c); rest.tri(ab, c, ca);
    seg.push(s[j] ? [ca.e, ab.e] : [ab.e, ca.e]);
  }
  // anelli del taglio: i lati di seguito (nel verso di keep)
  const from = new Map();
  seg.forEach(([a], i) => { const l = from.get(a); if (l) l.push(i); else from.set(a, [i]); });
  const used = new Uint8Array(seg.length), loops = [];
  let open = 0, thin = 0;
  for (let s0 = 0; s0 < seg.length; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const chain = [seg[s0][0]];
    let cur = seg[s0][1], closed = false;
    for (let guard = 0; guard <= seg.length; guard++) {
      if (cur === chain[0]) { closed = true; break; }
      chain.push(cur);
      const nx = (from.get(cur) || []).find((i) => !used[i]);
      if (nx === undefined) break;
      used[nx] = 1; cur = seg[nx][1];
    }
    if (closed && chain.length >= 3) loops.push(chain); else open++;
  }
  // tracce: anelli sulla stessa retta orizzontale (lo stesso piano verticale)
  const X = (e) => EP[3 * e], Y = (e) => EP[3 * e + 1], Z = (e) => EP[3 * e + 2];
  const groups = [];
  for (const L of loops) {
    let a = L[0], b = L[0], dm = -1;
    for (const e of L) { const d = Math.hypot(X(e) - X(a), Y(e) - Y(a)); if (d > dm) { dm = d; b = e; } }
    if (!(dm > 1e-6)) { open++; continue; }
    const dx = (X(b) - X(a)) / dm, dy = (Y(b) - Y(a)) / dm, off = (e) => (X(e) - X(a)) * dy - (Y(e) - Y(a)) * dx;
    if (L.some((e) => Math.abs(off(e)) > 1e-4)) { open++; continue; }     // non sta su un piano verticale (due piani che si incrociano dentro la mesh)
    let g = groups.find((q) => Math.abs(q.dx * dy - q.dy * dx) < 1e-6 && L.every((e) => Math.abs((X(e) - q.x) * q.dy - (Y(e) - q.y) * q.dx) < 1e-4));
    if (!g) { g = { x: X(a), y: Y(a), dx, dy, loops: [] }; groups.push(g); }
    g.loops.push(L);
  }
  for (const g of groups) {
    const L2 = g.loops.map((L) => L.map((e) => [(X(e) - g.x) * g.dx + (Y(e) - g.y) * g.dy, Z(e)]));
    for (const r of nestLoops(L2)) {
      const ids = [r.outer, ...r.holes], lo = L2[r.outer];
      let per = 0;
      for (let i = 0; i < lo.length; i++) { const q = lo[(i + 1) % lo.length]; per += Math.hypot(q[0] - lo[i][0], q[1] - lo[i][1]); }
      if (r.area < 5e-4 * per || !tri) { thin++; continue; }
      let faces;
      try { faces = tri(L2[r.outer], r.holes.map((h) => L2[h])); } catch (_) { open++; continue; }
      const all = ids.flatMap((h) => g.loops[h]);
      // verso: il tappo di keep percorre il bordo al contrario dei suoi triangoli → normale opposta all'area orientata dell'anello esterno
      const o = g.loops[r.outer];
      let ax = 0, ay = 0, az = 0;
      for (let i = 0; i < o.length; i++) {
        const p = o[i], q = o[(i + 1) % o.length];
        ax += Y(p) * Z(q) - Z(p) * Y(q); ay += Z(p) * X(q) - X(p) * Z(q); az += X(p) * Y(q) - Y(p) * X(q);
      }
      let nx = 0, ny = 0, nz = 0;
      for (const [i, j, k] of faces) {
        const p = all[i], q = all[j], s = all[k], ux = X(q) - X(p), uy = Y(q) - Y(p), uz = Z(q) - Z(p), wx = X(s) - X(p), wy = Y(s) - Y(p), wz = Z(s) - Z(p);
        nx += uy * wz - uz * wy; ny += uz * wx - ux * wz; nz += ux * wy - uy * wx;
      }
      const flip = nx * ax + ny * ay + nz * az > 0;
      for (const [i, j, k] of faces) {
        const [p, q, s] = flip ? [all[i], all[k], all[j]] : [all[i], all[j], all[k]];
        K.idx.push(K.ex(p), K.ex(q), K.ex(s));
        C.idx.push(C.ex(p), C.ex(s), C.ex(q));
      }
    }
  }
  const out = (Q) => ({ positions: Float64Array.from(Q.pos), index: Uint32Array.from(Q.idx) });
  return { keep: out(K), cut: out(C), open, thin };
}

/* ---- tagli a polilinea (0.24; richiesta dell'utente 2026-12-14: «in pianta devo poter disegnare una polilinea per fare il
   cut», per seguire il contorno di un manufatto): la traccia è una spezzata di più punti E/N, prolungata ai capi lungo il primo
   e l'ultimo lato; il taglio è il prisma verticale su di essa (un piano per lato, uniti sugli spigoli). Con due punti resta il
   piano della 0.18, coi suoi numeri. ---- */

/** I punti della traccia di un taglio [[x, y]…]: pts (polilinea, 0.24) se ci sono, altrimenti a e b; senza doppioni e senza
 *  vertici in linea retta (non fanno spigolo). */
export function trimTrace(t) {
  const src = Array.isArray(t.pts) && t.pts.length >= 2 ? t.pts : [t.a, t.b], out = [];
  for (const q of src) {
    if (!q || !isNum(q[0]) || !isNum(q[1])) continue;
    const l = out[out.length - 1];
    if (l && Math.hypot(q[0] - l[0], q[1] - l[1]) < 1e-6) continue;
    out.push([q[0], q[1]]);
  }
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1], b = out[i], c = out[i + 1], ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
    if (Math.abs(ux * vy - uy * vx) <= 1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy) && ux * vx + uy * vy > 0) out.splice(i, 1);
  }
  return out;
}

/** La spezzata di un taglio come lati [{ ax, ay, dx, dy, L, s0 }] (s0 = ascissa lungo la spezzata del primo punto del lato), in
 *  coordinate attorno a (ox, oy); il primo e l'ultimo lato proseguono all'infinito. Ritorna { pts, segs, len }.
 *  closed (0.27, taglio locale): il poligono chiuso fra l'ultimo punto e il primo, girato in senso antiorario (dentro = a
 *  sinistra), senza prolungamenti; un ultimo punto uguale al primo non conta. Ritorna { pts, segs, len, closed: true }. */
export function trimPoly(pts, { ox = 0, oy = 0, closed = false } = {}) {
  let P = pts.map(([x, y]) => [x - ox, y - oy]);
  const segs = [];
  if (closed) {
    if (P.length > 1 && Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 1e-9) P = P.slice(0, -1);
    // via anche i vertici in linea coi vicini attorno alla chiusura (non fanno spigolo: la mesh non si divide lì)
    for (let i = P.length - 1; i >= 0 && P.length > 3; i--) {
      const a = P[(i + P.length - 1) % P.length], b = P[i], c = P[(i + 1) % P.length], ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      if (Math.abs(ux * vy - uy * vx) <= 1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy) && ux * vx + uy * vy > 0) P.splice(i, 1);
    }
    if (shoelace(P) < 0) P = P.slice().reverse();
  }
  let s = 0;
  for (let i = 0; i + (closed ? 0 : 1) < P.length; i++) {
    const [ax, ay] = P[i], [bx, by] = P[(i + 1) % P.length], L = Math.hypot(bx - ax, by - ay);
    segs.push({ ax, ay, dx: (bx - ax) / L, dy: (by - ay) / L, L, s0: s });
    s += L;
  }
  return closed ? { pts: P, segs, len: s, closed: true } : { pts: P, segs, len: s };
}

/**
 * Il punto della spezzata W (trimPoly, coi prolungamenti) più vicino a (x, y): { i (lato), s (ascissa lungo la spezzata,
 * < 0 e > len sui prolungamenti), d (distanza con segno: > 0 a sinistra andando dal primo punto all'ultimo) }. Dove il più
 * vicino è uno spigolo il segno è quello della regione: dalla parte interna dello spigolo si è a sinistra solo se si è a sinistra
 * di tutti e due i lati, da quella esterna basta uno. d cambia segno solo attraversando la spezzata.
 * Poligono chiuso (W.closed, 0.27): niente prolungamenti, d > 0 dentro (il segno dal conteggio degli attraversamenti), s fra 0
 * e len (sul lato di chiusura verso len, che è di nuovo il primo punto).
 */
export function polyNear(W, x, y) {
  const S = W.segs, n = S.length;
  if (W.closed) {
    let bi = 0, bt = 0, bd = Infinity, inside = false;
    for (let i = 0; i < n; i++) {
      const g = S[i], ux = x - g.ax, uy = y - g.ay, t = Math.max(0, Math.min(g.L, ux * g.dx + uy * g.dy));
      const fx = ux - g.dx * t, fy = uy - g.dy * t, d2 = fx * fx + fy * fy;
      if (d2 < bd) { bd = d2; bi = i; bt = t; }
      const [xi, yi] = W.pts[i], [xj, yj] = W.pts[(i + 1) % n];
      if ((yi > y) !== (yj > y) && x < xi + (y - yi) * (xj - xi) / (yj - yi)) inside = !inside;
    }
    const dist = Math.sqrt(bd);
    return { i: bi, s: S[bi].s0 + bt, d: inside ? dist : -dist };
  }
  let bi = 0, bt = 0, bd = Infinity;
  for (let i = 0; i < n; i++) {
    const g = S[i], ux = x - g.ax, uy = y - g.ay, t = Math.max(i === 0 ? -Infinity : 0, Math.min(i === n - 1 ? Infinity : g.L, ux * g.dx + uy * g.dy));
    const fx = ux - g.dx * t, fy = uy - g.dy * t, d2 = fx * fx + fy * fy;
    if (d2 < bd) { bd = d2; bi = i; bt = t; }
  }
  const g = S[bi], dist = Math.sqrt(bd);
  const k = bt <= 0 && bi > 0 ? bi : bt >= g.L && bi < n - 1 ? bi + 1 : -1;          // lo spigolo k (fra il lato k − 1 e il lato k)
  let sg;
  if (k < 0) sg = g.dx * (y - g.ay) - g.dy * (x - g.ax);
  else {
    const p = S[k - 1], q = S[k], vx = x - q.ax, vy = y - q.ay, o1 = p.dx * vy - p.dy * vx, o2 = q.dx * vy - q.dy * vx;
    sg = p.dx * q.dy - p.dy * q.dx > 0 ? Math.min(o1, o2) : Math.max(o1, o2);
  }
  return { i: bi, s: g.s0 + bt, d: sg > 0 ? dist : sg < 0 ? -dist : 0 };
}

/** Quanto il punto (E/N veri) sta dentro la zona per una sua parete (> 0 dentro): un piano { x, y, nx, ny } o una spezzata
 *  { poly (trimPoly in E/N veri), sg } (0.24). */
export function wallSide(q, x, y) {
  return q.poly ? q.sg * polyNear(q.poly, x, y).d : (x - q.x) * q.nx + (y - q.y) * q.ny;
}

/**
 * Ritaglio di una mesh CHIUSA (coordinate attorno all'origine di W) col prisma verticale della spezzata W (trimPoly, coi
 * prolungamenti); sg = da che parte sta la zona (sg · polyNear.d > 0). keep = fuori, cut = dentro, chiusi da tappi sul prisma.
 * 1. la mesh si divide (senza separarla) con le rette di tutti i lati, una alla volta: un punto nuovo per lato tagliato, calcolato
 *    una volta e condiviso dai due triangoli; un vertice a meno di 0,1 mm dalla retta ci sta sopra (niente triangolini). Dopo, ogni
 *    triangolo sta in una cella delle rette, tutta da una parte della spezzata: il baricentro dice quale (esatto anche dove un
 *    triangolo grande passa uno spigolo: lo spigolo diventa un vertice);
 * 2. gli anelli del taglio (lati fra un triangolo di keep e uno di cut, nel verso di keep) si srotolano sul prisma (ascissa lungo
 *    la spezzata, quota) e diventano regioni coi fori (nestLoops) triangolate da tri; i triangoli che passano la verticale di uno
 *    spigolo si spezzano lì (punti nuovi sulla verticale, condivisi), così ogni pezzo del tappo sta nel piano del suo lato.
 * Niente da una delle due parti: la mesh torna com'era. Ritorna { keep, cut, open, thin } come trimMesh.
 */
export function trimMeshPoly({ positions: P0, index: I0 }, W, sg, { tri } = {}) {
  const none = { positions: new Float64Array(0), index: new Uint32Array(0) }, same = { positions: P0, index: I0 };
  const V = [], keyOf = new Map(), n0 = P0.length / 3, wid = new Int32Array(n0);
  for (let v = 0; v < n0; v++) {
    const k = Math.round(P0[3 * v] * 1e6) + "," + Math.round(P0[3 * v + 1] * 1e6) + "," + Math.round(P0[3 * v + 2] * 1e6);
    let w = keyOf.get(k);
    if (w === undefined) { w = V.length / 3; keyOf.set(k, w); V.push(P0[3 * v], P0[3 * v + 1], P0[3 * v + 2]); }
    wid[v] = w;
  }
  let T = [];
  for (let k = 0; k < I0.length; k += 3) { const a = wid[I0[k]], b = wid[I0[k + 1]], c = wid[I0[k + 2]]; if (a !== b && b !== c && c !== a) T.push(a, b, c); }
  const ek = (a, b) => (a < b ? a * 1e8 + b : b * 1e8 + a);
  // 1. divisione con le rette dei lati
  for (const g of W.segs) {
    const nv = V.length / 3, f = new Float64Array(nv), cache = new Map(), out = [];
    for (let v = 0; v < nv; v++) { const d = g.dx * (V[3 * v + 1] - g.ay) - g.dy * (V[3 * v] - g.ax); f[v] = Math.abs(d) < 1e-4 ? 0 : d; }
    const mid = (a, b) => {
      if (a > b) [a, b] = [b, a];
      const k = a * 1e8 + b;
      let w = cache.get(k);
      if (w === undefined) {
        const t = f[a] / (f[a] - f[b]);
        w = V.length / 3; cache.set(k, w);
        V.push(V[3 * a] + (V[3 * b] - V[3 * a]) * t, V[3 * a + 1] + (V[3 * b + 1] - V[3 * a + 1]) * t, V[3 * a + 2] + (V[3 * b + 2] - V[3 * a + 2]) * t);
      }
      return w;
    };
    for (let k = 0; k < T.length; k += 3) {
      const t = [T[k], T[k + 1], T[k + 2]], s = t.map((v) => Math.sign(f[v]));
      if (!(s.includes(1) && s.includes(-1))) { out.push(t[0], t[1], t[2]); continue; }
      const z = s.indexOf(0);
      if (z >= 0) { const a = t[z], b = t[(z + 1) % 3], c = t[(z + 2) % 3], m = mid(b, c); out.push(a, b, m, a, m, c); continue; }
      const j = s[0] !== s[1] && s[0] !== s[2] ? 0 : s[1] !== s[0] && s[1] !== s[2] ? 1 : 2;
      const a = t[j], b = t[(j + 1) % 3], c = t[(j + 2) % 3], ab = mid(a, b), ca = mid(c, a);
      out.push(a, ab, ca, ab, b, c, ab, c, ca);
    }
    T = out;
  }
  // da che parte sta ogni triangolo (1 keep, 2 cut)
  const nt = T.length / 3, cls = new Uint8Array(nt);
  let nCut = 0;
  for (let k = 0; k < nt; k++) {
    const a = T[3 * k], b = T[3 * k + 1], c = T[3 * k + 2];
    const inZ = sg * polyNear(W, (V[3 * a] + V[3 * b] + V[3 * c]) / 3, (V[3 * a + 1] + V[3 * b + 1] + V[3 * c + 1]) / 3).d > 0;
    cls[k] = inZ ? 2 : 1;
    if (inZ) nCut++;
  }
  if (!nCut) return { keep: same, cut: none, open: 0, thin: 0 };
  if (nCut === nt) return { keep: none, cut: same, open: 0, thin: 0 };
  // 2. anelli del taglio nel verso di keep
  const mask = new Map();
  for (let k = 0; k < nt; k++) for (let j = 0; j < 3; j++) { const e = ek(T[3 * k + j], T[3 * k + (j + 1) % 3]); mask.set(e, (mask.get(e) || 0) | cls[k]); }
  const seg = [];
  for (let k = 0; k < nt; k++) if (cls[k] === 1) for (let j = 0; j < 3; j++) { const a = T[3 * k + j], b = T[3 * k + (j + 1) % 3]; if (mask.get(ek(a, b)) === 3) seg.push([a, b]); }
  const from = new Map();
  seg.forEach(([a], i) => { const l = from.get(a); if (l) l.push(i); else from.set(a, [i]); });
  const used = new Uint8Array(seg.length), loops = [];
  let open = 0, thin = 0;
  for (let s0 = 0; s0 < seg.length; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const chain = [seg[s0][0]];
    let cur = seg[s0][1], closed = false;
    for (let guard = 0; guard <= seg.length; guard++) {
      if (cur === chain[0]) { closed = true; break; }
      chain.push(cur);
      const nx = (from.get(cur) || []).find((i) => !used[i]);
      if (nx === undefined) break;
      used[nx] = 1; cur = seg[nx][1];
    }
    if (closed && chain.length >= 3) loops.push(chain); else open++;
  }
  // srotolati sul prisma: ascissa lungo la spezzata (sulla verticale di uno spigolo se ci sta entro 1 mm) e quota. Ogni punto
  // degli anelli è una voce { v (vertice), s, z }: sul poligono chiuso (0.27) lo stesso vertice sta ai due capi di un giro
  const Z = (v) => V[3 * v + 2], len = W.len, isClosed = !!W.closed;
  const CO = isClosed ? W.segs.map((g, i) => ({ c: g.s0, x: g.ax, y: g.ay, id: i })) : W.segs.slice(1).map((g, i) => ({ c: g.s0, x: g.ax, y: g.ay, id: i + 1 }));
  const EN = [], ent = (v, s, z = Z(v)) => { EN.push({ v, s, z }); return EN.length - 1; };
  let corners = CO;
  const snap = (s) => { for (const c of corners) if (Math.abs(s - c.c) < 1e-3) return c.c; return s; };
  const raw = [];
  for (const L of loops) {
    const ss = [];
    let ok = true;
    for (const v of L) {
      const q = polyNear(W, V[3 * v], V[3 * v + 1]);
      if (Math.abs(q.d) > 1e-3) { ok = false; break; }
      ss.push(q.s);
    }
    if (ok) raw.push({ L, ss }); else open++;
  }
  const L2 = [], LE = [];
  const addRing = (e) => { LE.push(e); L2.push(e.map((k) => [EN[k].s, EN[k].z])); };
  if (!isClosed) for (const { L, ss } of raw) addRing(L.map((v, i) => ent(v, snap(ss[i]))));
  else if (raw.length) {
    // ascisse di seguito lungo l'anello (il salto da len a 0 tolto): un anello che fa il giro del prisma (lo scavo o il
    // rivestimento attorno al poligono, preso a cerchio) avanza di ±len; gli altri restano in un tratto
    const wrap = (d) => d - len * Math.round(d / len);
    const un = raw.map(({ L, ss }) => {
      const u = [ss[0]];
      for (let i = 1; i < ss.length; i++) u.push(u[i - 1] + wrap(ss[i] - ss[i - 1]));
      const tot = u[u.length - 1] + wrap(ss[0] - ss[ss.length - 1]) - u[0];
      return { L, ss, u, wind: Math.round(tot / len), lo: Math.min(...u), hi: Math.max(...u) };
    });
    const flat = un.filter((r) => r.wind === 0), round = un.filter((r) => r.wind !== 0);
    // la cucitura del giro: uno spigolo che nessun anello in un tratto attraversa (gli anelli che fanno il giro hanno lì un
    // vertice: la mesh è divisa con le rette dei lati); senza giri basta un punto libero qualunque
    const free = (c) => flat.every((r) => { const k = Math.floor((r.lo - c) / len); return [k, k + 1].every((j) => !(c + j * len > r.lo + 1e-6 && c + j * len < r.hi - 1e-6)); });
    const cand = [...CO.map((c) => c.c), ...(round.length ? [] : flat.map((r) => r.hi - len * Math.floor(r.hi / len)))];
    const s0 = cand.find(free);
    if (s0 === undefined || round.some((r) => Math.abs(r.wind) > 1)) open += un.length;
    else {
      corners = [];
      for (const k of [-1, 0, 1, 2]) for (const c of CO) { const v = c.c + k * len; if (v > s0 - 1e-6 && v < s0 + len + 1e-6) corners.push({ ...c, c: v }); }
      corners.sort((a, b) => a.c - b.c);
      for (const r of flat) {
        const sh = len * Math.floor((r.lo - s0 + 1e-6) / len);
        if (r.hi - sh > s0 + len + 1e-6) { open++; continue; }
        addRing(r.L.map((v, i) => ent(v, snap(r.u[i] - sh))));
      }
      // i giri: dal vertice sulla cucitura, in avanti da s0 a s0 + len (verso + 1) o indietro da s0 + len a s0 (− 1), col primo
      // vertice ripetuto al capo; dal basso: fra il primo e il secondo c'è l'opera, fra il secondo e il terzo no, …
      const R = [];
      for (const r of round) {
        const n = r.L.length, j = r.ss.findIndex((s) => Math.abs(wrap(s - s0)) < 1e-3);
        if (j < 0) { open++; continue; }
        const L = [...r.L.slice(j), ...r.L.slice(0, j)], ss = [...r.ss.slice(j), ...r.ss.slice(0, j)], b = r.wind > 0 ? s0 : s0 + len, e = [];
        let u = b;
        for (let i = 0; i < n; i++) { if (i) u += wrap(ss[i] - ss[i - 1]); e.push(ent(L[i], i ? snap(u) : b)); }
        e.push(ent(L[0], b + r.wind * len));
        R.push({ e, wind: r.wind, z: Z(L[0]) });
      }
      R.sort((a, b) => a.z - b.z);
      for (let i = 0; i < R.length; i += 2) {
        const A = R[i], B = R[i + 1];
        if (!B || A.wind === B.wind) { open += B ? 2 : 1; continue; }
        addRing(A.wind > 0 ? [...A.e, ...B.e] : [...B.e, ...A.e]);
      }
    }
  }
  const capK = [], capC = [];
  const xc = new Map();                                         // punti sulla verticale di uno spigolo: lato (a, b) × spigolo → vertice
  const S = (e) => EN[e].s, Ze = (e) => EN[e].z, vx = (e) => EN[e].v;
  const cross = (a, b, k) => {
    const co = corners[k], t = (co.c - S(a)) / (S(b) - S(a)), z = Ze(a) + (Ze(b) - Ze(a)) * t, key = ek(vx(a), vx(b)) + "|" + co.id;
    let w = xc.get(key);
    if (w === undefined) { w = V.length / 3; xc.set(key, w); V.push(co.x, co.y, z); }
    return ent(w, co.c, z);
  };
  const area3 = (a, b, c) => (S(b) - S(a)) * (Ze(c) - Ze(a)) - (Ze(b) - Ze(a)) * (S(c) - S(a));
  const put = (a, b, c) => { const p = vx(a), q = vx(b), r = vx(c); if (p !== q && q !== r && r !== p) { capK.push(p, q, r); capC.push(p, r, q); } };
  for (const r of nestLoops(L2)) {
    const lo = L2[r.outer];
    let per = 0;
    for (let i = 0; i < lo.length; i++) { const q = lo[(i + 1) % lo.length]; per += Math.hypot(q[0] - lo[i][0], q[1] - lo[i][1]); }
    if (r.area < 5e-4 * per || !tri) { thin++; continue; }
    const ids = [r.outer, ...r.holes], rings = ids.map((h) => L2[h]);
    // i punti in linea coi vicini (la cima di uno scavo tagliato di sbieco, una scarpata: anche per spigoli) via prima del
    // triangolatore, che ci farebbe triangoli piatti dal verso a caso; rimessi dopo (refill) a ventaglio sul lato che li copre
    const kept = rings.map((q) => q.map((_, i) => i).filter((i) => {
      const a = q[(i + q.length - 1) % q.length], p = q[i], b = q[(i + 1) % q.length], ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
      return Math.abs(ux * vy - uy * vx) > 1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy) || ux * vx + uy * vy <= 0;
    }));
    if (kept.some((k) => k.length < 3)) { thin++; continue; }
    let faces;
    try {
      const map = [];
      let base = 0;
      kept.forEach((k, n) => { for (const i of k) map.push(base + i); base += rings[n].length; });
      const f0 = tri(kept[0].map((i) => rings[0][i]), kept.slice(1).map((k, n) => k.map((i) => rings[n + 1][i])));
      faces = refill(f0.map((f) => f.map((i) => map[i])), rings.map((q) => q.length));
    } catch (_) { open++; continue; }
    const all = ids.flatMap((h) => LE[h]);
    // il tappo di keep percorre il bordo al contrario dei suoi triangoli: verso opposto a quello dell'anello esterno, deciso per
    // tutta la regione (come in trimMesh: il verso di un triangolo quasi piatto è rumore)
    let ao = 0, af = 0;
    for (let i = 0; i < lo.length; i++) { const q = lo[(i + 1) % lo.length]; ao += lo[i][0] * q[1] - q[0] * lo[i][1]; }
    for (const [i, j, k] of faces) af += area3(all[i], all[j], all[k]);
    const flip = Math.sign(af) === Math.sign(ao), sgn = -Math.sign(ao) || 1;
    for (const [i, j, k] of faces) {
      const t = flip ? [all[i], all[k], all[j]] : [all[i], all[j], all[k]];
      // i punti sulle verticali degli spigoli che il triangolo attraversa, nel giro del triangolo
      const ring = [];
      for (let e = 0; e < 3; e++) {
        const a = t[e], b = t[(e + 1) % 3], sa = S(a), sb = S(b);
        ring.push(a);
        const ks = [];
        corners.forEach((c, kk) => { if (Math.min(sa, sb) < c.c - 1e-9 && Math.max(sa, sb) > c.c + 1e-9) ks.push(kk); });
        if (sb < sa) ks.reverse();
        for (const kk of ks) ring.push(cross(a, b, kk));
      }
      if (ring.length === 3) { put(t[0], t[1], t[2]); continue; }
      // un pezzo per striscia fra due spigoli (convesso: i vertici del giro dentro la striscia, nell'ordine), tagliato a orecchie
      const bounds = [-Infinity, ...corners.map((c) => c.c), Infinity];
      for (let b = 0; b + 1 < bounds.length; b++) {
        const p = ring.filter((v) => S(v) >= bounds[b] - 1e-9 && S(v) <= bounds[b + 1] + 1e-9);
        for (let guard = 0; p.length >= 3 && guard < 64; guard++) {
          let hit = -1;
          for (let i = 0; i < p.length && hit < 0; i++) { const ar = area3(p[(i + p.length - 1) % p.length], p[i], p[(i + 1) % p.length]); if (Math.abs(ar) > 1e-12 && Math.sign(ar) === sgn) hit = i; }
          if (hit < 0) break;
          put(p[(hit + p.length - 1) % p.length], p[hit], p[(hit + 1) % p.length]);
          p.splice(hit, 1);
        }
        for (let i = 1; i + 1 < p.length; i++) put(p[0], p[i], p[i + 1]);   // resto piatto: i lati restano cuciti
      }
    }
  }
  const build = (list) => {
    const pos = [], idx = [], m = new Map();
    for (const v of list) { let i = m.get(v); if (i === undefined) { i = pos.length / 3; m.set(v, i); pos.push(V[3 * v], V[3 * v + 1], V[3 * v + 2]); } idx.push(i); }
    return { positions: Float64Array.from(pos), index: Uint32Array.from(idx) };
  };
  const KL = [], CL = [];
  for (let k = 0; k < nt; k++) (cls[k] === 1 ? KL : CL).push(T[3 * k], T[3 * k + 1], T[3 * k + 2]);
  return { keep: build(KL.concat(capK)), cut: build(CL.concat(capC)), open, thin };
}

/**
 * I punti dell'anello che il triangolatore ha tolto perché in linea esatta coi vicini (earcut: quote uguali lungo la cima di
 * uno scavo tagliato di sbieco) rimessi: il triangolo col lato fra i due punti rimasti si spezza a ventaglio su quelli tolti,
 * così il tappo ha tutti i vertici del bordo della mesh (senza, la mesh resta aperta lì). faces = [[i, j, k]…] negli indici
 * degli anelli di seguito, lens = le loro lunghezze.
 */
function refill(faces, lens) {
  const used = new Set(), out = faces.map((f) => [f[0], f[1], f[2]]);
  for (const f of out) for (const i of f) used.add(i);
  let off = 0;
  for (const n of lens) {
    const at = (k) => off + ((k % n) + n) % n;
    let k0 = -1;
    for (let k = 0; k < n && k0 < 0; k++) if (used.has(off + k)) k0 = k;
    for (let k = 0; k0 >= 0 && k < n; k++) {
      const u = at(k0 + k);
      if (!used.has(u)) continue;
      const run = [];
      let j = k + 1;
      while (j < n && !used.has(at(k0 + j))) run.push(at(k0 + j++));
      if (!run.length) continue;
      const w = at(k0 + j), fi = out.findIndex((f) => [0, 1, 2].some((e) => (f[e] === u && f[(e + 1) % 3] === w) || (f[e] === w && f[(e + 1) % 3] === u)));
      if (fi < 0) continue;
      const f = out[fi], e1 = [0, 1, 2].find((e) => f[e] === u && f[(e + 1) % 3] === w), e = e1 !== undefined ? e1 : [0, 1, 2].find((e) => f[e] === w && f[(e + 1) % 3] === u);
      const seq = e1 !== undefined ? [u, ...run, w] : [w, ...run.reverse(), u], x = f[(e + 2) % 3], add = [];
      for (let i = 0; i + 1 < seq.length; i++) add.push([seq[i], seq[i + 1], x]);
      out.splice(fi, 1, ...add);
    }
    off += n;
  }
  return out;
}

/** La parete (di una delle zone) su cui stanno due punti [x, y] (E/N veri, entro 1 mm), se è una spezzata; altrimenti null. */
function polyWallOf(zones, a, b) {
  for (const z of zones) for (const q of z.planes) if (q.poly && Math.abs(polyNear(q.poly, a[0], a[1]).d) < 1e-3 && Math.abs(polyNear(q.poly, b[0], b[1]).d) < 1e-3) return q;
  return null;
}
/** Gli spigoli della spezzata di una parete fra due suoi punti a e b ([x, y]), da a verso b: per chiudere ingombro e testata
 *  lungo la traccia invece che in linea retta. Nessuno se la parete è un piano. */
export function wallPath(q, a, b) {
  if (!q || !q.poly || q.poly.closed) return [];               // sul poligono di un taglio locale (0.27): in linea retta
  const sa = polyNear(q.poly, a[0], a[1]).s, sb = polyNear(q.poly, b[0], b[1]).s, out = [];
  for (const g of q.poly.segs.slice(1)) if (Math.min(sa, sb) < g.s0 - 1e-6 && Math.max(sa, sb) > g.s0 + 1e-6) out.push(g);
  out.sort((g, h) => (sb > sa ? g.s0 - h.s0 : h.s0 - g.s0));
  return out.map((g) => [g.ax, g.ay]);
}
/** Quanto la traccia di una parete a spezzata si allunga sull'asse attorno alla progressiva p: la distanza massima, lungo l'asse,
 *  dei suoi punti (lati e prolungamenti) che stanno entro W dall'asse. fld = axisField dell'asse. */
function polyReach(q, fld, W, p) {
  let out = 0;
  const far = W / TRIM.minSin + TRIM.pad;
  const look = (x, y) => { const u = fld.at(x, y); if (Math.abs(u) <= W) out = Math.max(out, Math.abs(fld.s - p)); };
  const S = q.poly.segs, n = S.length;
  S.forEach((g, i) => {
    const op = !q.poly.closed, t0 = op && i === 0 ? -far : 0, t1 = op && i === n - 1 ? g.L + far : g.L, m = Math.max(1, Math.ceil((t1 - t0) / 0.25));
    for (let j = 0; j <= m; j++) { const t = t0 + (t1 - t0) * j / m; look(g.ax + g.dx * t, g.ay + g.dy * t); }
  });
  return out;
}
const FIELDS = new WeakMap();
const fieldOf = (axis) => { let f = FIELDS.get(axis); if (!f) { f = axisField(planPoints(axis, 0.01)); FIELDS.set(axis, f); } return f; };

/**
 * Una zona esclusa = intersezione di semipiani verticali [{ x, y, nx, ny }] (punto e normale in E/N; dentro la zona dove
 * (p − punto)·normale > 0); mesh in coordinate attorno a O. Un piano alla volta (il minimo delle distanze interpolato lungo un
 * lato lungo non vede il taglio): quello che resta fuori da un piano si mette da parte, il resto passa al piano dopo. I pezzi messi
 * da parte non si toccano se i piani non si incrociano dentro la mesh. win(x, y) (E/N veri) = quanto il punto sta FUORI dalla
 * finestra di progressive della zona (> 0 fuori): alla fine il pezzo da togliere che esce dalla finestra torna a restare (un piano
 * infinito non deve toccare l'opera dove l'asse ripassa lontano). Va fatto alla fine: forzato prima, sul primo piano, faceva un
 * taglio finto al bordo della finestra e due tappi uno contro l'altro. Ritorna { keep, cut, open, thin }.
 */
export function trimZone(mesh, planes, { O = { x: 0, y: 0 }, tri, win = null } = {}) {
  const kept = [];
  let rest = mesh, open = 0, thin = 0;
  const field = (fn) => { const P = rest.positions, F = new Float64Array(P.length / 3); for (let v = 0; v < F.length; v++) F[v] = fn(P[3 * v] + O.x, P[3 * v + 1] + O.y); return F; };
  for (const q of planes) {
    if (!rest.index.length) break;
    // parete a spezzata (0.24): il prisma sulla traccia, nelle coordinate della mesh
    const t = q.poly ? trimMeshPoly(rest, trimPoly(q.poly.pts, { ox: O.x, oy: O.y, closed: !!q.poly.closed }), q.sg, { tri })
      : trimMesh(rest, field((x, y) => (x - q.x) * q.nx + (y - q.y) * q.ny), { tri });
    kept.push(t.keep); rest = t.cut; open += t.open; thin += t.thin;
  }
  if (win && rest.index.length) {
    const G = field(win);
    if (G.some((g) => g > 0)) { const t = trimMesh(rest, G, { tri }); kept.push(t.cut); rest = t.keep; open += t.open; thin += t.thin; }
  }
  return { keep: mergeMeshes(kept), cut: rest, open, thin };
}

/** Pezzi staccati lungo il taglio (0.27.1): entro d metri dalle pareti, sotto v m³ (solidi) o a m² (superfici aperte). */
export const SLIVER = Object.freeze({ d: 0.3, v: 0.05, a: 1 });

/**
 * I pezzi rimasti da soli lungo il taglio passano da keep a cut (0.27.1; prova dell'utente del 2026-12-18 sul fosso SVQ05, in Revit:
 * «un elemento completamente all'interno del taglio» — 4 litri di riporto larghi 19 cm fra il lato obliquo della polilinea e la fine
 * del riporto, staccati da tutto, sospesi nel taglio; accanto 1 litro di scavo e tre triangoli di superficie finita). Un pezzo
 * (componente connessa, vertici uniti a 1 µm) se ne va se tocca le pareti della zona (un vertice entro 1 mm), sta tutto entro
 * SLIVER.d da loro (quanto è fuori dalla parete più violata; un pezzo dentro le pareti ma fuori dalla finestra di progressive è
 * lontano e resta) ed è piccolo: volume sotto SLIVER.v, o area sotto SLIVER.a per una superficie aperta (open). Resta chi tocca un
 * capo del tratto (ends = [p0, p1], fld = axisField dell'asse): lì può continuare nel tratto accanto. Solo sulle mesh intere dei
 * tratti (trimParts): sui raccordi presi uno alla volta (bandSplit) un pezzo sembra solo anche quando continua. → { keep, cut, n }.
 */
function dropSlivers(keep, cut, planes, { O = { x: 0, y: 0 }, win = null, open = false, ends = null, fld = null } = {}) {
  const P = keep.positions, I = keep.index, nv = P.length / 3, far = new Float64Array(nv), par = new Int32Array(nv), at = new Map();
  const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
  for (let v = 0; v < nv; v++) {
    const x = P[3 * v] + O.x, y = P[3 * v + 1] + O.y;
    let d = -Infinity;
    for (const q of planes) d = Math.max(d, -wallSide(q, x, y));
    far[v] = win ? Math.max(d, win(x, y)) : d;
    par[v] = v;
    const k = Math.round(P[3 * v] * 1e6) + "," + Math.round(P[3 * v + 1] * 1e6) + "," + Math.round(P[3 * v + 2] * 1e6), w = at.get(k);
    if (w === undefined) at.set(k, v); else join(w, v);
  }
  for (let t = 0; t < I.length; t += 3) { join(I[t], I[t + 1]); join(I[t], I[t + 2]); }
  const comps = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const r = find(I[t]);
    let c = comps.get(r);
    if (!c) comps.set(r, (c = { tris: [], lo: Infinity, hi: -Infinity, v: 0, a: 0 }));
    c.tris.push(t);
    const a = 3 * I[t], b = 3 * I[t + 1], e = 3 * I[t + 2];
    for (const q of [a, b, e]) { const d = far[q / 3]; if (d < c.lo) c.lo = d; if (d > c.hi) c.hi = d; }
    c.v += (P[a] * (P[b + 1] * P[e + 2] - P[b + 2] * P[e + 1]) - P[a + 1] * (P[b] * P[e + 2] - P[b + 2] * P[e]) + P[a + 2] * (P[b] * P[e + 1] - P[b + 1] * P[e])) / 6;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[e] - P[a], wy = P[e + 1] - P[a + 1], wz = P[e + 2] - P[a + 2];
    c.a += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  const atEnd = (c) => ends && fld && c.tris.some((t) => [0, 1, 2].some((j) => {
    const v = I[t + j];
    fld.at(P[3 * v] + O.x, P[3 * v + 1] + O.y);
    return Math.min(Math.abs(fld.s - ends[0]), Math.abs(fld.s - ends[1])) < 0.01;
  }));
  const gone = [...comps.values()].filter((c) => c.lo < 1e-3 && c.hi <= SLIVER.d && (open ? c.a < SLIVER.a : Math.abs(c.v) < SLIVER.v) && !atEnd(c));
  if (!gone.length) return { keep, cut, n: 0 };
  const sub = (tris) => {
    const m = new Map(), pos = [], idx = [];
    for (const t of tris) for (let j = 0; j < 3; j++) {
      const v = I[t + j];
      let i = m.get(v);
      if (i === undefined) { i = pos.length / 3; m.set(v, i); pos.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); }
      idx.push(i);
    }
    return { positions: Float64Array.from(pos), index: Uint32Array.from(idx) };
  };
  const drop = new Set(gone);
  return { keep: sub([...comps.values()].filter((c) => !drop.has(c)).flatMap((c) => c.tris)), cut: mergeMeshes([cut, sub(gone.flatMap((c) => c.tris))]), n: gone.length };
}

/** Tagli: distanza entro cui due tagli vicini fanno un tratto escluso da soli (m), seno minimo dell'angolo con l'asse, margine (m). */
export const TRIM = Object.freeze({ near: 50, minSin: 0.1, pad: 2 });

/**
 * Le tracce dei tagli sull'asse e le zone escluse. trims = [{ id, a: [x, y], b: [x, y], pts?, ex }] in E/N veri (la traccia orizzontale
 * del piano verticale, retta infinita; pts = [[x, y]…] con tre o più punti: una spezzata, 0.24, vedi trimTrace); ex ="auto" | "before" (il pezzo verso l'inizio) | "after" (verso la fine) | "next" (il
 * tratto fino al taglio dopo). Per taglio la progressiva p dove la traccia incontra l'asse più vicino al suo punto medio e il seno
 * dell'angolo con l'asse; non vale (ok = false) se non lo incontra fra lo e hi o se è quasi parallela (sin < TRIM.minSin).
 * «auto» (proposta del tool): due tagli entro near = il tratto fra loro, un taglio solo = il pezzo verso il capo più vicino se dista
 * al più near (altrimenti niente, alone = true: aspetta l'altro taglio o la scelta dell'utente).
 * Zone [{ p0, p1, kind: "between"|"before"|"after", a, b (id dei tagli), planes: [{ x, y, nx, ny }], sin }]: dentro la zona dove
 * (punto − traccia)·normale > 0 per tutti i piani (orientati verso la zona).
 * Taglio locale (0.27): ex = "inside" («Solo dentro»), o una polilinea che non incontra l'asse nemmeno coi prolungamenti → la
 * polilinea chiusa fra l'ultimo punto e il primo (trimPoly closed) toglie solo quello che sta dentro: at { local: true, p0, p1, p
 * a metà }, zona kind "local" con la parete { poly (chiuso), sg: 1 }, p0…p1 il tratto d'asse dove cade; niente capi né tratto
 * escluso (trimEnds, trimGaps, excluded la saltano), lunghezze intere.
 * Ritorna { at: [{ id, ok, p, x, y, sin, ex }], zones }.
 */
export function trimZones(axis, trims, { lo = 0, hi = axis.length, near = TRIM.near } = {}) {
  const pts = planPoints(axis, 0.01);
  // traccia a spezzata (0.24): dove incontra l'asse (coi prolungamenti); se più d'una volta, quella sui lati veri e più vicina al
  // mezzo della spezzata; angolo e piano locale = quelli del lato incontrato
  const polyAt = (t, tr, ex) => {
    const Wp = trimPoly(tr), d = (q) => polyNear(Wp, q.x, q.y).d;
    let best = null;
    for (let i = 1; i < pts.length; i++) {
      const A = pts[i - 1], B = pts[i], da = d(A), db = d(B);
      if (da * db > 0 || da === db) continue;
      let s0 = A.s, s1 = B.s;
      const g = (s) => d(planAt(axis, s));
      for (let it = 0; it < 50 && s1 - s0 > 1e-9; it++) { const m = (s0 + s1) / 2; if ((g(m) > 0) === (g(s0) > 0)) s0 = m; else s1 = m; }
      const s = (s0 + s1) / 2, q = planAt(axis, s), nr = polyNear(Wp, q.x, q.y), sg = Wp.segs[nr.i];
      const score = Math.max(0, -nr.s, nr.s - Wp.len) * 1e6 + Math.abs(nr.s - Wp.len / 2);
      if (!best || score < best.score) best = { s, x: q.x, y: q.y, score, sin: Math.abs(q.tx * sg.dy - q.ty * sg.dx), g: sg };
    }
    if (!best || best.s < lo - 1e-6 || best.s > hi + 1e-6) return { id: t.id, ok: false, ex };
    // un capo che prosegue quasi parallelo all'asse vicino all'opera (la polilinea finita lungo un muro d'ala parallelo): il
    // prolungamento taglierebbe l'opera per lungo; si avvisa (rayPar), la traccia resta com'è
    const rayPar = [[Wp.segs[0], tr[0]], [Wp.segs[Wp.segs.length - 1], tr[tr.length - 1]]].some(([g, q]) => {
      const nq = nearestS(axis, q[0], q[1]);
      if (!nq || nq.d > TRIM.near) return false;
      const w = planAt(axis, nq.s);
      return Math.abs(w.tx * g.dy - w.ty * g.dx) < TRIM.minSin;
    });
    return { id: t.id, ok: best.sin >= TRIM.minSin, p: best.s, x: best.x, y: best.y, sin: best.sin, ex, ax: best.g.ax, ay: best.g.ay, nx: -best.g.dy, ny: best.g.dx, poly: Wp, rayPar };
  };
  // taglio locale (0.27; richiesta dell'utente 2026-12-18: «devo fare un taglio che porta via una parte di sponda, che non funziona
  // perché lui vorrebbe tagliare da una progressiva a un'altra»): la polilinea chiusa fra l'ultimo punto e il primo toglie solo
  // quello che sta dentro (il prisma verticale sul poligono); l'opera resta intera prima e dopo. p0…p1 = le progressive dove il
  // contorno si proietta sull'asse, p a metà, x/y il baricentro dei vertici
  const fld = fieldOf(axis);
  const localAt = (t, tr, ex) => {
    const Wc = tr.length >= 3 ? trimPoly(tr, { closed: true }) : null;
    if (!Wc || Wc.segs.length < 3 || Math.abs(shoelace(Wc.pts)) < 1e-4) return { id: t.id, ok: false, ex, local: true };
    let p0 = Infinity, p1 = -Infinity;
    for (const g of Wc.segs) {
      const m = Math.max(1, Math.ceil(g.L / 0.25));
      for (let j = 0; j <= m; j++) { fld.at(g.ax + g.dx * g.L * j / m, g.ay + g.dy * g.L * j / m); p0 = Math.min(p0, fld.s); p1 = Math.max(p1, fld.s); }
    }
    if (!(p1 >= lo - 1e-6 && p0 <= hi + 1e-6)) return { id: t.id, ok: false, ex, local: true };
    p0 = Math.max(lo, p0); p1 = Math.min(hi, p1);
    const x = Wc.pts.reduce((a, q) => a + q[0], 0) / Wc.pts.length, y = Wc.pts.reduce((a, q) => a + q[1], 0) / Wc.pts.length;
    return { id: t.id, ok: true, local: true, p: (p0 + p1) / 2, p0, p1, x, y, sin: 1, ex, poly: Wc };
  };
  const at = trims.map((t) => {
    const tr = trimTrace(t), ex = t.ex || "auto";
    if (tr.length < 2) return { id: t.id, ok: false, ex };
    // «Solo dentro» scelto, o una polilinea che non incontra l'asse nemmeno coi prolungamenti (prima il taglio non valeva)
    if (ex === "inside") return localAt(t, tr, ex);
    if (tr.length > 2) { const r = polyAt(t, tr, ex); return r.ok || Number.isFinite(r.p) ? r : localAt(t, tr, ex); }
    const [a, b] = tr, ax = a[0], ay = a[1], L = Math.hypot(b[0] - ax, b[1] - ay);
    if (!(L > 1e-6)) return { id: t.id, ok: false, ex };
    const dx = (b[0] - ax) / L, dy = (b[1] - ay) / L, nx = -dy, ny = dx, mx = (ax + b[0]) / 2, my = (ay + b[1]) / 2;
    const d = (q) => (q.x - ax) * nx + (q.y - ay) * ny;
    let best = null;
    for (let i = 1; i < pts.length; i++) {
      const A = pts[i - 1], B = pts[i], da = d(A), db = d(B);
      if (da * db > 0 || da === db) continue;
      let s0 = A.s, s1 = B.s;                                  // sull'asse vero (le corde degli archi sono solo la guida)
      const g = (s) => d(planAt(axis, s));
      for (let it = 0; it < 50 && s1 - s0 > 1e-9; it++) { const m = (s0 + s1) / 2; if ((g(m) > 0) === (g(s0) > 0)) s0 = m; else s1 = m; }
      const s = (s0 + s1) / 2, q = planAt(axis, s), dist = Math.hypot(q.x - mx, q.y - my);
      if (!best || dist < best.dist) best = { s, x: q.x, y: q.y, dist, sin: Math.abs(q.tx * dy - q.ty * dx) };
    }
    if (!best || best.s < lo - 1e-6 || best.s > hi + 1e-6) return { id: t.id, ok: false, ex };
    return { id: t.id, ok: best.sin >= TRIM.minSin, p: best.s, x: best.x, y: best.y, sin: best.sin, ex, ax, ay, nx, ny };
  });
  const plane = (t, dir) => {
    const q = planAt(axis, t.p + dir * 0.01), sg = (t.poly ? polyNear(t.poly, q.x, q.y).d : (q.x - t.ax) * t.nx + (q.y - t.ay) * t.ny) > 0 ? 1 : -1;
    // spezzata (0.24): la parete è la spezzata (sg = la parte della zona), x/y/nx/ny il piano del lato che incontra l'asse
    return t.poly ? { x: t.ax, y: t.ay, nx: sg * t.nx, ny: sg * t.ny, poly: t.poly, sg } : { x: t.ax, y: t.ay, nx: sg * t.nx, ny: sg * t.ny };
  };
  const ok = at.filter((t) => t.ok && !t.local).sort((a, b) => a.p - b.p), used = new Set(), zones = [];
  ok.forEach((t, i) => {
    if (used.has(t.id)) return;
    used.add(t.id);
    const nx = ok[i + 1];
    const pair = nx && !used.has(nx.id) && (t.ex === "next" || (t.ex === "auto" && (nx.ex === "auto" || nx.ex === "next") && nx.p - t.p <= near));
    if (pair) {
      used.add(nx.id);
      zones.push({ p0: t.p, p1: nx.p, kind: "between", a: t.id, b: nx.id, planes: [plane(t, 1), plane(nx, -1)], sin: Math.min(t.sin, nx.sin) });
      return;
    }
    // da solo, in proposta, solo se un capo sta entro near (le estremità): a metà opera è il primo muro di un tombino e aspetta
    // l'altro (prima toglieva tutto fino al capo più vicino, centinaia di metri)
    if (t.ex === "auto" && Math.min(t.p - lo, hi - t.p) > near) { t.alone = true; return; }
    const before = t.ex === "before" || (t.ex !== "after" && t.p - lo <= hi - t.p);
    zones.push(before ? { p0: lo, p1: t.p, kind: "before", a: t.id, b: null, planes: [plane(t, -1)], sin: t.sin }
      : { p0: t.p, p1: hi, kind: "after", a: t.id, b: null, planes: [plane(t, 1)], sin: t.sin });
  });
  // i tagli locali (0.27): una zona ciascuno, la parete è il poligono chiuso (sg = 1: dentro); niente capi, niente tratto escluso
  for (const t of at) if (t.ok && t.local) zones.push({ p0: t.p0, p1: t.p1, kind: "local", a: t.id, b: null, planes: [{ x: t.x, y: t.y, nx: 0, ny: 0, poly: t.poly, sg: 1 }], sin: 1 });
  return { at, zones };
}

/**
 * I tratti dentro le zone escluse (in place): ogni mesh ritagliata (trimZone) dove la finestra di progressive della zona li tocca
 * (dai capi la larghezza massima dell'opera / seno + TRIM.pad: oltre, un piano infinito non taglia), i volumi scalati come i volumi
 * delle mesh (quello che resta / tutto: la proporzione regge anche dove mesh e sezioni differiscono di poco), la lunghezza e le pareti
 * da blindare tolte per il pezzo d'asse dentro la zona (t.trim = metri esclusi). tri = il triangolatore dei tappi (trimMesh).
 * Ritorna { open, thin } (tappi mancanti, vedi trimMesh).
 */
export function trimParts(parts, axis, zones, { O = { x: 0, y: 0 }, tri } = {}) {
  const out = { open: 0, thin: 0 };
  if (!zones.length) return out;
  const fld = axisField(planPoints(axis, 0.01));
  let W = 0;                                                  // la larghezza massima dell'opera (dall'asse), dai vertici delle mesh
  for (const t of parts) for (const m of Object.values(t.mesh || {})) {
    const P = m && m.positions;
    if (!P) continue;
    for (let v = 0; v < P.length; v += 21) W = Math.max(W, Math.abs(fld.at(P[v] + O.x, P[v + 1] + O.y)));
  }
  for (const z of zones) {
    const mg = W / Math.max(TRIM.minSin, z.sin) + TRIM.pad;
    // parete a spezzata (0.24): la finestra copre anche quanto la sua traccia si allunga sull'asse dentro la larghezza dell'opera
    const reach = (q, p) => (q && q.poly ? Math.max(mg, polyReach(q, fld, W, p) + TRIM.pad) : mg);
    // locale (0.27): il poligono è chiuso, la finestra è solo il suo tratto d'asse col margine
    const loc = z.kind === "local";
    const w0 = loc ? z.p0 - TRIM.pad : z.kind === "before" ? -Infinity : z.p0 - reach(z.planes[0], z.p0);
    const w1 = loc ? z.p1 + TRIM.pad : z.kind === "after" ? Infinity : z.p1 + reach(z.planes[z.kind === "between" ? 1 : 0], z.p1);
    z.w0 = w0; z.w1 = w1;                                     // la finestra serve anche alle linee in pianta (zoneSplit)
    const win = (x, y) => { fld.at(x, y); return Math.max(w0 - fld.s, fld.s - w1); };
    for (const t of parts) {
      if (t.p1 < w0 || t.p0 > w1 || !t.mesh) continue;
      const len0 = t.p1 - t.p0, ov = Math.max(0, Math.min(t.p1, z.p1) - Math.max(t.p0, z.p0));
      for (const k of Object.keys(t.mesh)) {
        const m = t.mesh[k];
        if (!m || !m.index || !m.index.length) continue;
        const solid = k !== "surface";                         // la superficie del fosso è aperta (solo vista): niente tappi
        const r = trimZone(m, z.planes, { O, tri: solid ? tri : null, win });
        if (solid) { out.open += r.open; out.thin += r.thin; }
        // i pezzi rimasti da soli lungo il taglio (0.27.1) vanno col tolto
        if (r.cut.index.length && r.keep.index.length) {
          const s = dropSlivers(r.keep, r.cut, z.planes, { O, win, open: !solid, ends: [t.p0, t.p1], fld });
          if (s.n) { r.keep = s.keep; r.cut = s.cut; out.slivers = (out.slivers || 0) + s.n; }
        }
        const vk = Math.abs(meshVolume(r.keep)), vc = Math.abs(meshVolume(r.cut));
        if (!r.cut.index.length) continue;
        if (r.keep.index.length) t.mesh[k] = r.keep; else delete t.mesh[k];
        // mesh tagliata (0.25): le sezioni restano intere, col segno della zona che Revit toglie (bandCuts)
        if (t.bands && t.bands[k]) { if (r.keep.index.length) bandCuts(t, k, z, { O, fld, w0, w1, win }); else dropBands(t, k); }
        if (t.vol && isNum(t.vol[k])) t.vol[k] = r.keep.index.length && vk + vc > 1e-12 ? t.vol[k] * vk / (vk + vc) : 0;
      }
      // tutto dentro la zona: il tratto non c'è più (fuori da IFC, .3dm e computo; la pagina lo salta)
      if (!Object.entries(t.mesh).some(([k, m]) => k !== "surface" && m && m.index && m.index.length)) t.gone = true;
      if (ov > 0 && !loc) {                                     // un taglio locale non accorcia l'opera
        t.trim = (t.trim || 0) + ov;
        if (isNum(t.length)) t.length = Math.max(0, t.length - ov);
        if (isNum(t.shore) && len0 > 0) t.shore *= Math.max(0, 1 - ov / len0);
      }
    }
  }
  return out;
}

/**
 * Le sezioni di un solido ritagliato da una zona (0.25, «Porta in Revit»). Prima si buttavano e il tratto andava a Revit coi
 * triangoli: una maglia liscia, senza spigoli (prova dell'utente del 2026-12-16 sull'inalveazione, tratto 19 con due tagli a
 * metà, uno a spezzata: «sembra non avere spigoli, tutta smussata»). Ora restano intere e per ogni gruppo d'anelli si segna
 * la zona in t.bandCuts[k][gruppo] = [{ a, b, planes, win }]: gli anelli a…b (i raccordi fra loro passano per la finestra di
 * progressive [w0, w1] della zona), i piani e le pareti della zona (come trimZone) e la finestra. Le usa bandSplit, solo
 * per «Porta in Revit». Raccordare le sezioni con un anello sul taglio non si può: le stazioni a cavallo del piano (3-4 per
 * taglio nell'inalveazione, anche col passo di 10 m) e le pareti a spezzata non stanno su un piano.
 */
function bandCuts(t, k, z, { O, fld, w0, w1, win }) {
  const cuts = ((t.bandCuts ||= {})[k] ||= t.bands[k].map(() => []));
  t.bands[k].forEach((rings, g) => {
    // la progressiva di ogni anello (dal suo centro), poi i raccordi che toccano la finestra
    const s = rings.map((r) => {
      let x = 0, y = 0;
      for (const p of r) { x += p[0]; y += p[1]; }
      fld.at(x / r.length + O.x, y / r.length + O.y);
      return fld.s;
    });
    let a = -1, b = -1;
    for (let i = 0; i + 1 < rings.length; i++) {
      if (Math.max(s[i], s[i + 1]) < w0 || Math.min(s[i], s[i + 1]) > w1) continue;
      if (a < 0) a = i;
      b = i + 1;
    }
    if (a >= 0) cuts[g].push({ a, b, planes: z.planes, win });
  });
}

/**
 * Un gruppo d'anelli di un solido ritagliato (0.25, «Porta in Revit»): i raccordi che le zone non toccano restano sezioni
 * (gruppi di anelli consecutivi: Revit li raccorda, spigoli veri); quelli che toccano, di seguito, diventano un pezzo chiuso di
 * triangoli — il loft dei loro anelli coi tappi, ritagliato qui con le stesse zone della vista (trimZone: piani e pareti a
 * spezzata, coi tappi sul taglio): in Revit un solido dai triangoli, solo vicino al taglio. cuts = t.bandCuts[k][gruppo],
 * O = l'origine delle mesh, tri = il triangolatore dei tappi. → { groups: [[anello…]…], tails: [mesh], cut: [{ rings, zones,
 * mesh }] } (mesh attorno a O). I raccordi tutti dentro una zona non ci sono più (prima finivano nel pezzo ai tagli, vuoti);
 * cut = i pezzi ai tagli coi loro anelli e le zone che li toccano (0.25: con l'add-in che sa tagliare, «shapes.zones», Revit
 * raccorda gli anelli e toglie le zone lui — i triangoli tagliati qui avevano lati di 1 mm e buchi e in Revit restavano
 * lisci, prova dell'utente: «ci sono parti senza spigoli»; mesh resta di riserva). tails = le loro mesh, come prima.
 */
export function bandSplit(rings, cuts, { O = { x: 0, y: 0 }, tri } = {}) {
  const n = rings.length, ns = Math.max(0, n - 1), st = new Int8Array(ns), by = Array.from({ length: ns }, () => []);
  // per raccordo: 0 = le zone non lo toccano, 1 = tagliato (ne resta una parte), 2 = tutto dentro una zona
  for (const c of cuts) for (let i = Math.max(0, c.a); i < Math.min(ns, c.b); i++) {
    if (st[i] === 2) continue;
    const t = trimZone(loftBand([rings[i], rings[i + 1]]), c.planes, { O, tri, win: c.win });
    if (!t.cut.index.length) continue;
    by[i].push(c);
    st[i] = t.keep.index.length ? 1 : 2;
  }
  const groups = [], tails = [], cut = [];
  for (let i = 0; i < ns;) {
    let j = i;
    while (j < ns && st[j] === st[i]) j++;                      // i…j-1: raccordi con lo stesso stato, anelli i…j
    if (st[i] === 1) {
      // come la mesh della vista: prima via i triangoli nulli dei punti doppi (gli smussi nulli), poi il taglio coi tappi
      const zones = [...new Set(by.slice(i, j).flat())];
      let m = compactMesh(loftBand(rings.slice(i, j + 1)));
      for (const c of zones) if (m.index.length) m = trimZone(m, c.planes, { O, tri, win: c.win }).keep;
      if (m.index.length) { tails.push(m); cut.push({ rings: rings.slice(i, j + 1), zones, mesh: m }); }
    } else if (st[i] === 0) groups.push(rings.slice(i, j + 1));
    i = j;
  }
  return { groups, tails, cut };
}

/**
 * La parte di pianta dentro la zona per una parete a spezzata { poly (trimPoly in E/N veri), sg } (wallSide > 0), come
 * poligono antiorario [[x, y]…] attorno a O: la spezzata coi prolungamenti di reach metri ai due capi (come polyNear), chiusa
 * a reach metri dalla parte della zona (0.25, «Porta in Revit»: Revit toglie dai raccordi tagliati il prisma verticale su
 * questo poligono). null se la spezzata non ha due punti distinti.
 */
export function wallRegion(q, { O = { x: 0, y: 0 }, reach = 200 } = {}) {
  const P = [];
  for (const [x, y] of q.poly.pts) {
    const p = [x - O.x, y - O.y], l = P[P.length - 1];
    if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) > 1e-9) P.push(p);
  }
  if (q.poly.closed) return P.length >= 3 ? (shoelace(P) < 0 ? P.reverse() : P) : null;   // taglio locale (0.27): il poligono stesso
  if (P.length < 2) return null;
  const dir = (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; };
  const a = P[0], b = P[P.length - 1], d0 = dir(a, P[1]), dn = dir(P[P.length - 2], b), s = q.sg > 0 ? 1 : -1;   // s > 0: la zona a sinistra
  const A = [a[0] - d0[0] * reach, a[1] - d0[1] * reach], B = [b[0] + dn[0] * reach, b[1] + dn[1] * reach];
  const out = [A, ...P, B, [B[0] - s * dn[1] * reach, B[1] + s * dn[0] * reach], [A[0] - s * d0[1] * reach, A[1] + s * d0[0] * reach]];
  let area = 0;
  for (let i = 0; i < out.length; i++) { const [x1, y1] = out[i], [x2, y2] = out[(i + 1) % out.length]; area += x1 * y2 - x2 * y1; }
  return area < 0 ? out.reverse() : out;
}
/** Il loft chiuso (coi tappi, normali verso fuori) di un gruppo d'anelli: i triangoli di riserva per «Porta in Revit». */
export const bandMesh = (rings) => compactMesh(loftBand(rings));
/** Via le sezioni di un solido (e le sue zone): in Revit si fa coi triangoli. */
function dropBands(t, k) {
  if (t.bands) delete t.bands[k];
  if (t.bandCuts) delete t.bandCuts[k];
}

/* ---- tagli nelle tavole (0.18, scelte dell'utente): sezioni e finche dentro il tratto escluso tolte, una sezione su ogni
   taglio (dove il piano incontra l'asse, la parte oltre il piano tolta); profilo con la linea di progetto intera, fondo scavo
   interrotto e una linea verticale sul taglio; tabulato con le righe del taglio e zero dentro; in pianta ingombro e opera
   chiusi sul piano ---- */

/**
 * I capi delle zone escluse dentro (lo, hi), cioè i tagli che chiudono l'opera: [{ p, dir (+1: la zona sta dopo, −1: prima),
 * plane (normale verso la zona), sin (angolo fra traccia e asse lì), z }] crescenti.
 */
export function trimEnds(sweep, axis, lo, hi) {
  const out = [];
  const add = (p, dir, plane, z) => { const w = planAt(axis, p); out.push({ p, dir, plane, z, sin: Math.abs(w.tx * plane.nx + w.ty * plane.ny) }); };
  for (const z of (sweep.trims && sweep.trims.zones) || []) {
    if (z.kind === "local") continue;                          // un taglio locale (0.27) non chiude l'opera
    if (z.kind !== "before" && z.p0 > lo + 1e-6 && z.p0 < hi - 1e-6) add(z.p0, 1, z.planes[0], z);
    if (z.kind !== "after" && z.p1 > lo + 1e-6 && z.p1 < hi - 1e-6) add(z.p1, -1, z.planes[z.kind === "between" ? 1 : 0], z);
  }
  return out.sort((a, b) => a.p - b.p);
}

/**
 * Quanto un taglio obliquo si allunga sull'asse: dalla sezione appena prima del piano, la larghezza dell'opera (ext, cigli e piedi
 * compresi) per la cotangente dell'angolo. Fra p − m e p + m il piano taglia la sezione a metà. args = quelli di crossSection.
 */
export function trimBand(e, args) {
  const cs = crossSection({ ...args, p: e.p - e.dir * 0.01, lite: true });
  const W = cs ? Math.max(Math.abs(cs.ext[0]), Math.abs(cs.ext[1])) : 0, s = Math.max(TRIM.minSin, Math.min(1, e.sin));
  if (e.plane && e.plane.poly) return polyReach(e.plane, fieldOf(args.axis), W, e.p);    // spezzata (0.24): fin dove arriva la traccia
  return W * Math.sqrt(Math.max(0, 1 - s * s)) / s;
}

/** Gli intervalli di progressiva dove le sezioni non vanno (zone escluse allargate della banda dei loro tagli): [[a, b]…] aperti. */
export function trimGaps(sweep, axis, lo, hi, args) {
  const ends = trimEnds(sweep, axis, lo, hi);
  return ((sweep.trims && sweep.trims.zones) || []).filter((z) => z.kind !== "local").map((z) => {
    const e0 = ends.find((e) => e.z === z && e.dir > 0), e1 = ends.find((e) => e.z === z && e.dir < 0);
    return [z.kind === "before" ? -Infinity : z.p0 - (e0 ? trimBand(e0, args) : 0), z.kind === "after" ? Infinity : z.p1 + (e1 ? trimBand(e1, args) : 0)];
  });
}

/** Ritaglio 2D di un poligono chiuso [[u, z]…] dal lato keep(u) della retta verticale u = uc (Sutherland-Hodgman). */
function clipPolyU(poly, uc, keepLeft) {
  const inn = (q) => (keepLeft ? q[0] <= uc : q[0] >= uc), out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], ia = inn(a), ib = inn(b);
    if (ia) out.push(a);
    if (ia !== ib) { const t = (uc - a[0]) / (b[0] - a[0]); out.push([uc, a[1] + (b[1] - a[1]) * t]); }
  }
  return out.length >= 3 ? out : null;
}
/** Ritaglio 2D di una polilinea [[u, z]…]: i pezzi dal lato che resta. */
function clipLineU(line, uc, keepLeft) {
  const inn = (q) => (keepLeft ? q[0] <= uc : q[0] >= uc), out = [];
  let cur = [];
  for (let i = 0; i < line.length; i++) {
    const a = line[i];
    if (i) {
      const b = line[i - 1];
      if (inn(a) !== inn(b)) { const t = (uc - b[0]) / (a[0] - b[0]), q = [uc, b[1] + (a[1] - b[1]) * t]; if (inn(b)) { cur.push(q); out.push(cur); cur = []; } else cur.push(q); }
    }
    if (inn(a)) cur.push(a);
  }
  if (cur.length) out.push(cur);
  return out.filter((l) => l.length > 1);
}

/**
 * La sezione corrente sul taglio (crossSection appena prima del piano) ritagliata dove la traccia del piano incontra la linea della
 * sezione (u = uc): opera, strati, scavo, superficie finita, linea di progetto e quote solo dal lato che resta; il terreno resta
 * intero; i cerchi del tubo a cavallo diventano poligoni. Un piano ⟂ all'asse non taglia niente. cs.trim = { u, keepLeft } (la
 * traccia nella sezione, per disegnarla), o null.
 */
export function clipCross(cs, axis, plane) {
  const w = planAt(axis, cs.p);
  let bounds = [];
  if (plane.poly) {
    // spezzata (0.24): dove la linea della sezione (u a destra) incontra la traccia coi prolungamenti; resta il pezzo attorno
    // all'asse fra il primo incontro a sinistra e il primo a destra (una traccia che gira attorno all'opera la taglia dai due lati)
    const S = plane.poly.segs, n = S.length, rx = w.ty, ry = -w.tx, us = [];
    S.forEach((g, i) => {
      const det = g.dx * ry - g.dy * rx;
      if (Math.abs(det) < 1e-12) return;
      const ex = w.x - g.ax, ey = w.y - g.ay, t = (ex * ry - ey * rx) / det, u = (ex * g.dy - ey * g.dx) / det;
      if (((i > 0 || plane.poly.closed) && t < -1e-9) || ((i < n - 1 || plane.poly.closed) && t > g.L + 1e-9)) return;
      us.push(u);
    });
    const inZ = (u) => wallSide(plane, w.x + rx * u, w.y + ry * u) > 0;
    const uR = us.filter((u) => u > 1e-9 && inZ(u + 1e-4)).sort((a, b) => a - b)[0], uL = us.filter((u) => u < -1e-9 && inZ(u - 1e-4)).sort((a, b) => b - a)[0];
    if (uR !== undefined) bounds.push({ u: uR, keepLeft: true });
    if (uL !== undefined) bounds.push({ u: uL, keepLeft: false });
  } else {
    const k = w.ty * plane.nx - w.tx * plane.ny, d0 = (w.x - plane.x) * plane.nx + (w.y - plane.y) * plane.ny;
    if (Math.abs(k) >= 1e-6) bounds = [{ u: -d0 / k, keepLeft: k > 0 }];
  }
  if (!bounds.length) { cs.trim = null; cs.trims = []; return cs; }
  for (const b of bounds) clipCrossAt(cs, b.u, b.keepLeft);
  cs.trims = bounds; cs.trim = bounds.reduce((a, b) => (Math.abs(b.u) < Math.abs(a.u) ? b : a));
  return cs;
}
/** Il ritaglio di clipCross su una retta u = uc della sezione: resta il lato keepLeft (u ≤ uc) o l'altro. */
function clipCrossAt(cs, uc, keepLeft) {
  const inn = (u) => (keepLeft ? u <= uc + 1e-9 : u >= uc - 1e-9);
  const polys = [];
  for (const p of cs.structure.polys) { const c = clipPolyU(p, uc, keepLeft); if (c) polys.push(c); }
  const circles = [];
  for (const c of cs.structure.circles) {
    if (keepLeft ? c.u + c.r <= uc : c.u - c.r >= uc) circles.push(c);
    else if (keepLeft ? c.u - c.r < uc : c.u + c.r > uc) { const g = Array.from({ length: 72 }, (_, i) => [c.u + c.r * Math.cos(i * Math.PI / 36), c.z + c.r * Math.sin(i * Math.PI / 36)]), q = clipPolyU(g, uc, keepLeft); if (q) polys.push(q); }
  }
  cs.structure = { polys, circles };
  cs.strata = cs.strata.map((s) => ({ ...s, poly: clipPolyU(s.poly, uc, keepLeft) })).filter((s) => s.poly);
  if (cs.cut) { const c = clipLineU(cs.cut, uc, keepLeft); cs.cut = c.length ? c[0] : null; }
  cs.surface = cs.surface.flatMap((l) => clipLineU(l, uc, keepLeft));
  const d = clipLineU(cs.design, uc, keepLeft);
  cs.design = d.length ? d[0] : [];
  cs.marks = cs.marks.filter((m) => inn(m.u));
  cs.ext = keepLeft ? [Math.min(cs.ext[0], uc), Math.min(cs.ext[1], uc)] : [Math.max(cs.ext[0], uc), Math.max(cs.ext[1], uc)];
  return cs;
}

/**
 * Le aree della sezione alla progressiva p dalle mesh (ritagliate) dei tratti: fetta col piano ⟂ all'asse (sliceLoops), anelli
 * annidati (nestLoops), area netta per classe. Le chiavi come crossSection.areas (il riporto del fosso «fill», il rinterro degli
 * altri «backfill»). Solo gli anelli vicini all'asse (un asse che ripassa non conta). Ritorna [{ key, a }] con le aree non nulle.
 */
export function sliceAreas(sweep, axis, p, { reach = 80 } = {}) {
  const w = planAt(axis, p), O = sweep.O || { x: 0, y: 0 }, A = {};
  for (const t of sweep.parts || []) {
    if (p < t.p0 - 1 || p > t.p1 + 1 || !t.mesh) continue;
    for (const [k, m] of Object.entries(t.mesh)) {
      if (k === "surface" || k === "void" || !m || !m.index || !m.index.length) continue;
      const P = m.positions, n = P.length / 3, F = new Float64Array(n), G = new Float64Array(n);
      for (let v = 0; v < n; v++) { const x = P[3 * v] + O.x - w.x, y = P[3 * v + 1] + O.y - w.y; F[v] = x * w.tx + y * w.ty; G[v] = x * w.ty - y * w.tx; }
      const { loops } = sliceLoops(m, F, G);
      const L2 = loops.filter((l) => l.g.every((g) => Math.abs(g) < reach)).map((l) => l.g.map((g, i) => [g, l.xyz[3 * i + 2]]));
      let a = 0;
      for (const r of nestLoops(L2)) a += r.area;
      const key = k === "fill" && t.stype !== "ditch" ? "backfill" : k === "lining" && isMcs(t) ? "lining_mcs" : k;
      if (a > 0) A[key] = (A[key] || 0) + a;
    }
  }
  return EARTH_KEYS.filter((k) => A[k] > 5e-4).map((k) => ({ key: k, a: A[k] }));
}

/**
 * Una linea in pianta [{ p, x, y }…] (p = progressiva della stazione) spezzata dove entra in una zona esclusa (dentro la finestra
 * di progressive della zona e dalla parte della zona di tutti i suoi piani): i pezzi fuori, col punto sul piano dove entrano o
 * escono (bisezione sul segmento). ends: se c'è, vi si aggiungono i punti sul piano { x, y, zone, plane } (per chiudere l'ingombro).
 */
export function zoneSplit(pts, zones, ends = null) {
  if (!zones.length) return [pts];
  const g = (z, x, y) => Math.min(...z.planes.map((q) => wallSide(q, x, y)));
  const inZ = (q) => zones.find((z) => q.p >= z.w0 && q.p <= z.w1 && g(z, q.x, q.y) > 0) || null;
  const out = [];
  let cur = [], prevZ = null;
  pts.forEach((q, i) => {
    const zq = inZ(q);
    if (i) {
      const a = pts[i - 1], z = zq || prevZ;
      if (!!zq !== !!prevZ && z) {
        let t0 = 0, t1 = 1;
        const at = (t) => [a.x + (q.x - a.x) * t, a.y + (q.y - a.y) * t];
        const inside0 = g(z, a.x, a.y) > 0;
        for (let it = 0; it < 50; it++) { const t = (t0 + t1) / 2, [x, y] = at(t); if ((g(z, x, y) > 0) === inside0) t0 = t; else t1 = t; }
        const t = (t0 + t1) / 2, [x, y] = at(t), b = { p: a.p + (q.p - a.p) * t, x, y };
        if (ends) { let pl = z.planes[0], best = Infinity; for (const pq of z.planes) { const d = Math.abs(wallSide(pq, x, y)); if (d < best) { best = d; pl = pq; } } ends.push({ x, y, zone: z, plane: pl }); }
        if (zq) { cur.push(b); out.push(cur); cur = []; } else cur.push(b);
      }
    }
    if (!zq) cur.push(q);
    prevZ = zq;
  });
  if (cur.length) out.push(cur);
  return out.filter((l) => l.length > 1);
}

/* =========================================================================
   Velo (0.22): la superficie finita dell'opera come TIN, per l'idraulico
   (richiesta dell'utente 2026-10-19: «superfici tin che ricalcano come un
   velo il post-operam»: interno del canale, cima dei muri, banchine e scarpe
   fino al terreno, solo l'impronta dell'opera). La stessa via della pezza
   sugli IFC già consegnati (scripts/velo-ifc), qui sulla superficie finita
   dei tratti (mesh.surface): la si guarda dall'alto, esatta, senza campioni.
   1. facce candidate: superfici aperte = tutte le non verticali; solidi (i
      tratti a ponte: la struttura) = solo le facce rivolte in su;
   2. la parte visibile di ogni faccia: poligoni convessi, togliendo in pianta
      dove un'altra faccia sta sopra (dove due si sovrappongono, all'interno
      delle curve strette, vince la più alta);
   3. pareti verticali (muri interni a piombo, salti): una TIN non ha due
      quote nello stesso punto → il pezzo basso arretra di delta (1 cm) al
      piede della parete, che diventa una scarpa ripidissima;
   4. TIN vincolata sui bordi dei pezzi (Delaunator iniettato + vincoli per
      scambio di diagonale) coi vertici sulla griglia del millimetro: gli
      orientamenti sono esatti e con le coordinate al mm nel file nessun
      triangolo si gira; si tengono i triangoli dentro l'impronta, i buchi
      chiusi piccoli e le tacche strette si riempiono.
   ========================================================================= */
export const VELO = Object.freeze({ delta: 0.01, nz: 0.05, tolz: 0.005, amin: 1e-7, weld: 1e-3, cliff: 0.02, hole: 5, notch: 0.5 });

const area2 = (p) => { let a = 0; for (let i = 0, n = p.length; i < n; i++) { const q = p[i], r = p[(i + 1) % n]; a += q[0] * r[1] - r[0] * q[1]; } return a / 2; };
const bbox2 = (p) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return [x0, y0, x1, y1]; };
/** Il poligono convesso p (antiorario) dalla parte a x + b y + c >= 0 (Sutherland-Hodgman), senza punti doppi; null se resta meno di un triangolo. */
function clipHalf(p, a, b, c) {
  const out = [], n = p.length;
  for (let i = 0; i < n; i++) {
    const P = p[i], Q = p[(i + 1) % n], dp = a * P[0] + b * P[1] + c, dq = a * Q[0] + b * Q[1] + c;
    if (dp >= 0) out.push(P);
    if ((dp >= 0) !== (dq >= 0)) { const t = dp / (dp - dq); out.push([P[0] + t * (Q[0] - P[0]), P[1] + t * (Q[1] - P[1])]); }
  }
  const r = [];
  for (const q of out) { const l = r[r.length - 1]; if (!l || Math.abs(l[0] - q[0]) > 1e-9 || Math.abs(l[1] - q[1]) > 1e-9) r.push(q); }
  while (r.length > 1 && Math.abs(r[0][0] - r[r.length - 1][0]) <= 1e-9 && Math.abs(r[0][1] - r[r.length - 1][1]) <= 1e-9) r.pop();
  return r.length >= 3 ? r : null;
}
/** Retta del lato i di un poligono antiorario: a x + b y + c >= 0 a sinistra (dentro). */
const edgeLine = (p, i) => { const [ax, ay] = p[i], [bx, by] = p[(i + 1) % p.length]; return [-(by - ay), bx - ax, (by - ay) * ax - (bx - ax) * ay]; };
/** I pezzi convessi di P fuori dal convesso C; P intero se C non lo copre per un'area (non si spezza sulle rette di C che lo attraversano). */
function subtractConvex(P, C, amin) {
  let inter = P;
  for (let i = 0; i < C.length && inter; i++) { const [a, b, c] = edgeLine(C, i); if (Math.hypot(a, b) >= 1e-9) inter = clipHalf(inter, a, b, c); }
  if (!inter || area2(inter) <= amin) return [P];
  const out = [];
  let cur = P;
  for (let i = 0; i < C.length && cur; i++) {
    const [a, b, c] = edgeLine(C, i);
    if (Math.hypot(a, b) < 1e-9) continue;                   // lato nullo: il semipiano sarebbe tutto il piano (pezzi doppi)
    const o = clipHalf(cur, -a, -b, -c);
    if (o && area2(o) > amin) out.push(o);
    cur = clipHalf(cur, a, b, c);
    if (cur && area2(cur) <= amin) cur = null;
  }
  return out;
}

/**
 * Il velo: la TIN della superficie vista dall'alto di un insieme di mesh. sets = [{ positions, index, solid }] in coordinate locali
 * (solid: solo le facce rivolte in su). Delaunator iniettato (quello del Terrain Sculptor). opt: le soglie di VELO (delta =
 * arretramento al piede delle pareti verticali). Ritorna { x, y, z: Float64Array (x, y sulla griglia del millimetro), tri:
 * Uint32Array (antiorari visti dall'alto), area (m² in pianta), walls (lati in cima a una parete verticale), lost (bordi dei
 * pezzi che la TIN non ha potuto rispettare) } o null se non c'è niente da vedere.
 */
export function veloTin(sets, Delaunator, opt = {}) {
  const { delta: DELTA, nz: NZ, tolz: TOLZ, amin: AMIN, weld: WELD, cliff: CLIFF, hole: HOLE, notch: NOTCH } = { ...VELO, ...opt };
  /* 1. facce candidate: in pianta antiorarie, z = A x + B y + C */
  const TXY = [], PA = [], PB = [], PC = [];
  for (const m of sets) {
    const P = m && m.positions, I = m && m.index;
    if (!P || !I) continue;
    for (let k = 0; k < I.length; k += 3) {
      const a = 3 * I[k], b = 3 * I[k + 1], c = 3 * I[k + 2];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz);
      if (!(l > 1e-12)) continue;
      if (m.solid ? nz / l <= NZ : Math.abs(nz / l) <= NZ) continue;
      const A = -nx / nz, B = -ny / nz, t = [[P[a], P[a + 1]], [P[b], P[b + 1]], [P[c], P[c + 1]]];
      TXY.push(area2(t) < 0 ? [t[0], t[2], t[1]] : t);
      PA.push(A); PB.push(B); PC.push(P[a + 2] - A * P[a] - B * P[a + 1]);
    }
  }
  const NC = TXY.length;
  if (!NC) return null;
  const zP = (i, x, y) => PA[i] * x + PB[i] * y + PC[i];
  // celle di 2 m: indici fino a ±100 km dall'origine locale
  const HC = 2, hkey = (i, j) => (i + 50000) * 100000 + (j + 50000);
  const makeHash = (n, bb) => {
    const g = new Map();
    for (let i = 0; i < n; i++) {
      const [x0, y0, x1, y1] = bb(i);
      for (let a = Math.floor(x0 / HC); a <= Math.floor(x1 / HC); a++) for (let b = Math.floor(y0 / HC); b <= Math.floor(y1 / HC); b++) {
        const k = hkey(a, b); let L = g.get(k); if (!L) g.set(k, (L = [])); L.push(i);
      }
    }
    return g;
  };
  const near = (g, bb, x0, y0, x1, y1) => {
    const s = new Set();
    for (let a = Math.floor(x0 / HC); a <= Math.floor(x1 / HC); a++) for (let b = Math.floor(y0 / HC); b <= Math.floor(y1 / HC); b++) { const L = g.get(hkey(a, b)); if (L) for (const q of L) s.add(q); }
    return [...s].filter((q) => { const B = bb(q); return B[0] <= x1 && B[2] >= x0 && B[1] <= y1 && B[3] >= y0; });
  };
  const TB = TXY.map(bbox2), gC = makeHash(NC, (i) => TB[i]);
  const inTri = (p, x, y, e) => { for (let i = 0; i < 3; i++) { const [ax, ay] = p[i], [bx, by] = p[(i + 1) % 3]; if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < -e * Math.hypot(bx - ax, by - ay)) return false; } return true; };
  // la quota del velo esatto in un punto (la faccia più alta), NaN fuori
  const zEnv = (x, y) => {
    let z = NaN;
    const L = gC.get(hkey(Math.floor(x / HC), Math.floor(y / HC)));
    if (L) for (const q of L) { if (!inTri(TXY[q], x, y, 1e-7)) continue; const v = zP(q, x, y); if (!(v <= z)) z = v; }
    return z;
  };
  /* 2. parti visibili: si toglie la zona dove un'altra faccia sta sopra; sulle facce coincidenti vince l'indice più alto */
  const pieces = [];
  for (let i = 0; i < NC; i++) {
    const P = TXY[i], [x0, y0, x1, y1] = TB[i];
    let regs = [P];
    for (const q of near(gC, (j) => TB[j], x0, y0, x1, y1)) {
      if (q === i) continue;
      const Q = TXY[q], da = PA[q] - PA[i], db = PB[q] - PB[i], dc = PC[q] - PC[i];
      let dmax = 0;
      for (const [x, y] of P) dmax = Math.max(dmax, Math.abs(da * x + db * y + dc));
      for (const [x, y] of Q) dmax = Math.max(dmax, Math.abs(da * x + db * y + dc));
      let C;
      if (dmax < TOLZ) { if (q < i) continue; C = Q; } else { C = clipHalf(Q, da, db, dc); if (!C || area2(C) <= AMIN) continue; }
      const cb = bbox2(C), nx = [];
      for (const R of regs) { const rb = bbox2(R); if (rb[0] > cb[2] || cb[0] > rb[2] || rb[1] > cb[3] || cb[1] > rb[3]) nx.push(R); else nx.push(...subtractConvex(R, C, AMIN)); }
      regs = nx;
      if (!regs.length) break;
    }
    for (const r of regs) pieces.push({ poly: r, i });
  }
  if (!pieces.length) return null;
  /* 3. pareti verticali: il lato di un pezzo che appena fuori ha il velo più basso di cliff sta in cima a una parete; la striscia
        larga delta fuori da quel lato (e un ottagono attorno ai capi) si toglie ai pezzi più bassi */
  const orig = pieces.map((p) => p.poly), strips = [];
  const R8 = DELTA / Math.cos(Math.PI / 8), e0 = 0.001;      // la striscia parte 1 mm dentro il pezzo alto
  for (const p of pieces) {
    const poly = p.poly, n = poly.length, i = p.i;
    for (let e = 0; e < n; e++) {
      const [ax, ay] = poly[e], [bx, by] = poly[(e + 1) % n], L = Math.hypot(bx - ax, by - ay);
      if (L < 1e-5) continue;
      const ox = (by - ay) / L, oy = -(bx - ax) / L;          // normale uscente
      let lo = 0;
      for (const t of [0.1, 0.5, 0.9]) {
        const x = ax + t * (bx - ax), y = ay + t * (by - ay), ze = zEnv(x + ox * 0.003, y + oy * 0.003);
        if (Number.isFinite(ze) && ze < zP(i, x, y) - CLIFF) lo++;
      }
      if (!lo) continue;
      const za = zP(i, ax, ay), zb = zP(i, bx, by);
      strips.push({ poly: [[ax - ox * e0, ay - oy * e0], [ax + ox * DELTA, ay + oy * DELTA], [bx + ox * DELTA, by + oy * DELTA], [bx - ox * e0, by - oy * e0]],
        pts: [[ax, ay, za], [bx, by, zb], [(ax + bx) / 2, (ay + by) / 2, (za + zb) / 2]], i });
      for (const [x, y, z] of [[ax, ay, za], [bx, by, zb]]) strips.push({ poly: Array.from({ length: 8 }, (_, k) => [x + R8 * Math.cos(k * Math.PI / 4 + Math.PI / 8), y + R8 * Math.sin(k * Math.PI / 4 + Math.PI / 8)]), pts: [[x, y, z]], i });
    }
  }
  for (const s of strips) if (area2(s.poly) < 0) s.poly.reverse();
  const SB = strips.map((s) => bbox2(s.poly)), gS = makeHash(strips.length, (k) => SB[k]);
  const width = (p) => { let L = 0; for (let i = 0, n = p.length; i < n; i++) L = Math.max(L, Math.hypot(p[(i + 1) % n][0] - p[i][0], p[(i + 1) % n][1] - p[i][1])); return 2 * area2(p) / L; };
  const live = [];
  for (const p of pieces) {
    const [x0, y0, x1, y1] = bbox2(p.poly);
    let regs = [p.poly];
    for (const k of near(gS, (j) => SB[j], x0, y0, x1, y1)) {
      const s = strips[k];
      if (s.i === p.i || !s.pts.some(([x, y, z]) => zP(p.i, x, y) < z - CLIFF / 2)) continue;
      const nx = [];
      for (const R of regs) { const rb = bbox2(R); if (rb[0] > SB[k][2] || SB[k][0] > rb[2] || rb[1] > SB[k][3] || SB[k][1] > rb[3]) nx.push(R); else nx.push(...subtractConvex(R, s.poly, AMIN)); }
      regs = nx;
      if (!regs.length) break;
    }
    for (const r of regs) if (width(r) >= 0.002) live.push({ poly: r, i: p.i });   // via le schegge (< 2 mm): resti numerici lungo i bordi
  }
  /* 4. vertici sulla griglia del millimetro (uno per XY: la quota più alta) e vincoli sui bordi dei pezzi */
  const VX = [], VY = [], VZ = [], IX = [], IY = [], vmap = new Map();
  const vid = (x, y, z) => {
    const ix = Math.round(x / WELD), iy = Math.round(y / WELD), k = ix + "," + iy;
    let id = vmap.get(k);
    if (id === undefined) { id = VX.length; vmap.set(k, id); IX.push(ix); IY.push(iy); VX.push(ix * WELD); VY.push(iy * WELD); VZ.push(z); }
    else if (z > VZ[id]) VZ[id] = z;
    return id;
  };
  const cons = new Map();
  for (const p of live) {
    const ids = p.poly.map(([x, y]) => vid(x, y, zP(p.i, x, y)));
    for (let e = 0; e < ids.length; e++) { const a = ids[e], b = ids[(e + 1) % ids.length]; if (a !== b) cons.set(a < b ? a + "," + b : b + "," + a, [a, b]); }
  }
  const NV = VX.length;
  if (NV < 3) return null;
  // vincoli spezzati sui vertici che ci cadono sopra (giunti a T), solo se la quota torna: un vertice a un'altra quota è un piede di parete
  const gV = new Map();
  for (let v = 0; v < NV; v++) { const k = hkey(Math.floor(VX[v] / HC), Math.floor(VY[v] / HC)); let L = gV.get(k); if (!L) gV.set(k, (L = [])); L.push(v); }
  const segs = [];
  for (const [a, b] of cons.values()) {
    const ax = VX[a], ay = VY[a], bx = VX[b], by = VY[b], L2 = (bx - ax) ** 2 + (by - ay) ** 2, on = [];
    for (let i = Math.floor(Math.min(ax, bx) / HC); i <= Math.floor(Math.max(ax, bx) / HC); i++) for (let j = Math.floor(Math.min(ay, by) / HC); j <= Math.floor(Math.max(ay, by) / HC); j++) {
      const Lv = gV.get(hkey(i, j));
      if (Lv) for (const v of Lv) {
        if (v === a || v === b) continue;
        const t = ((VX[v] - ax) * (bx - ax) + (VY[v] - ay) * (by - ay)) / L2;
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        if (Math.abs((bx - ax) * (VY[v] - ay) - (by - ay) * (VX[v] - ax)) / Math.sqrt(L2) >= WELD) continue;
        if (Math.abs(VZ[v] - (VZ[a] + t * (VZ[b] - VZ[a]))) > CLIFF) continue;
        on.push([t, v]);
      }
    }
    on.sort((p, q) => p[0] - q[0]);
    let prev = a;
    for (const [, v] of on) { segs.push([prev, v]); prev = v; }
    segs.push([prev, b]);
  }
  /* 5. TIN vincolata: Delaunay sugli interi del millimetro, poi i vincoli per scambio di diagonale */
  const coords = new Float64Array(NV * 2);
  for (let v = 0; v < NV; v++) { coords[2 * v] = IX[v]; coords[2 * v + 1] = IY[v]; }
  const D = new Delaunator(coords), tri = D.triangles, he = D.halfedges;
  const nxt = (e) => (e % 3 === 2 ? e - 2 : e + 1), prv = (e) => (e % 3 === 0 ? e + 2 : e - 1);
  const vEdge = new Int32Array(NV).fill(-1);
  for (let e = 0; e < tri.length; e++) if (vEdge[tri[e]] < 0 || he[e] < 0) vEdge[tri[e]] = e;   // i bordi dell'inviluppo prima: il giro completo
  const orient = (a, b, c) => (IX[b] - IX[a]) * (IY[c] - IY[a]) - (IY[b] - IY[a]) * (IX[c] - IX[a]);   // esatto: interi sotto 2^53
  const outEdges = (a) => {
    const out = [], s = vEdge[a];
    let e = s;
    do { out.push(e); const t = he[prv(e)]; if (t < 0) break; e = t; } while (e !== s);
    if (e !== s || (out.length === 1 && he[prv(s)] < 0)) { let f = he[s]; while (f >= 0) { const g = nxt(f); if (g === s) break; out.push(g); f = he[g]; } }
    return out;
  };
  const findEdge = (a, b) => { for (const e of outEdges(a)) { if (tri[nxt(e)] === b) return e; if (tri[prv(e)] === b) return prv(e); } return -1; };
  const link = (a, b) => { he[a] = b; if (b >= 0) he[b] = a; };
  const flip = (a) => {
    const b = he[a], ar = prv(a), al = nxt(a), bl = prv(b), br = nxt(b);
    const p0 = tri[ar], pr = tri[a], pl = tri[al], p1 = tri[bl];
    tri[a] = p1; tri[b] = p0;
    const hbl = he[bl], har = he[ar];
    link(a, hbl); link(b, har); link(ar, bl);
    vEdge[p0] = ar; vEdge[p1] = bl; vEdge[pr] = br; vEdge[pl] = al;
  };
  const conKey = (a, b) => (a < b ? a * NV + b : b * NV + a), fixed = new Set();
  const crosses = (a, b, c, d) => {
    const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
    return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
  };
  const inCircle = (a, b, c, d) => {
    const ax = VX[a] - VX[d], ay = VY[a] - VY[d], bx = VX[b] - VX[d], by = VY[b] - VY[d], cx = VX[c] - VX[d], cy = VY[c] - VY[d];
    const det = (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
    return orient(a, b, c) > 0 ? det > 1e-12 : det < -1e-12;
  };
  const ahead = (a, b, q) => (VX[q] - VX[a]) * (VX[b] - VX[a]) + (VY[q] - VY[a]) * (VY[b] - VY[a]) > 0;
  let lost = 0;
  const insert = (a, b, depth = 0) => {
    if (a === b) return;
    if (findEdge(a, b) >= 0) { fixed.add(conKey(a, b)); return; }
    if (depth > 40) { lost++; return; }
    // il primo lato attraversato: il triangolo attorno ad a che contiene la direzione ab (un vertice sulla retta: si spezza lì)
    let start = -1;
    for (const e of outEdges(a)) {
      const q = tri[nxt(e)], r = tri[prv(e)];
      if (orient(a, b, q) === 0 && ahead(a, b, q)) { insert(a, q, depth + 1); insert(q, b, depth + 1); return; }
      if (orient(a, b, r) === 0 && ahead(a, b, r)) { insert(a, r, depth + 1); insert(r, b, depth + 1); return; }
      if (crosses(a, b, q, r)) { start = e; break; }
    }
    if (start < 0) { lost++; return; }
    // si cammina fino a b raccogliendo i lati attraversati
    const list = [];
    let e = nxt(start);
    for (let guard = 0; guard < 100000; guard++) {
      const u = tri[e], v = tri[nxt(e)];
      if (fixed.has(conKey(u, v))) { lost++; return; }        // incrocia un vincolo già messo
      list.push([u, v]);
      const f = he[e];
      if (f < 0) { lost++; return; }
      const s = tri[prv(f)];
      if (s === b) break;
      const os = orient(a, b, s);
      if (os === 0) { insert(a, s, depth + 1); insert(s, b, depth + 1); return; }
      e = (os > 0) === (orient(a, b, u) > 0) ? prv(f) : nxt(f);   // s dalla parte di u → si esce da (s, v), altrimenti da (u, s)
    }
    const fresh = [];
    let guard = 0;
    while (list.length) {
      if (++guard > 1e6) { lost++; return; }
      const [u, v] = list.shift(), ed = findEdge(u, v);
      if (ed < 0) continue;
      const p0 = tri[prv(ed)], p1 = tri[prv(he[ed])], ou = orient(p0, p1, u), ov = orient(p0, p1, v);
      if (!((ou > 0 && ov < 0) || (ou < 0 && ov > 0))) { list.push([u, v]); continue; }   // quadrilatero concavo: dopo
      flip(ed);
      if (p0 !== a && p0 !== b && p1 !== a && p1 !== b && crosses(a, b, p0, p1)) list.push([p0, p1]); else fresh.push([p0, p1]);
    }
    fixed.add(conKey(a, b));
    for (let pass = 0, sw = true; sw && pass < 20; pass++) {   // Delaunay di nuovo sui lati nuovi non vincolati
      sw = false;
      for (const [u, v] of fresh) {
        if (fixed.has(conKey(u, v))) continue;
        const ed = findEdge(u, v);
        if (ed < 0 || he[ed] < 0) continue;
        const p0 = tri[prv(ed)], p1 = tri[prv(he[ed])];
        if (inCircle(u, v, p0, p1)) { const ou = orient(p0, p1, u), ov = orient(p0, p1, v); if ((ou > 0 && ov < 0) || (ou < 0 && ov > 0)) { flip(ed); sw = true; } }
      }
    }
  };
  for (const [a, b] of segs) insert(a, b);
  /* 6. i triangoli dentro l'impronta (baricentro in un pezzo), poi buchi chiusi piccoli e tacche strette */
  const OB = orig.map(bbox2), gP = makeHash(orig.length, (i) => OB[i]);
  const inPoly = (p, x, y) => { for (let i = 0, n = p.length; i < n; i++) { const [ax, ay] = p[i], [bx, by] = p[(i + 1) % n]; if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < -1e-10) return false; } return true; };
  const NT = tri.length / 3, inside = new Uint8Array(NT);
  for (let t = 0; t < NT; t++) {
    const a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
    if (!orient(a, b, c)) continue;
    const x = (VX[a] + VX[b] + VX[c]) / 3, y = (VY[a] + VY[b] + VY[c]) / 3, L = gP.get(hkey(Math.floor(x / HC), Math.floor(y / HC)));
    if (L && L.some((q) => inPoly(orig[q], x, y))) inside[t] = 1;
  }
  const comp = new Int32Array(NT).fill(-1), comps = [];
  for (let t0 = 0; t0 < NT; t0++) {
    if (inside[t0] || comp[t0] >= 0) continue;
    const id = comps.length, st = [t0];
    comp[t0] = id;
    let A = 0, hull = false;
    while (st.length) {
      const t = st.pop();
      A += Math.abs(orient(tri[3 * t], tri[3 * t + 1], tri[3 * t + 2])) * WELD * WELD / 2;
      for (let k = 0; k < 3; k++) {
        const o = he[3 * t + k];
        if (o < 0) { hull = true; continue; }
        const u = Math.floor(o / 3);
        if (!inside[u] && comp[u] < 0) { comp[u] = id; st.push(u); }
      }
    }
    comps.push({ A, hull });
  }
  const fill = new Uint8Array(NT);
  for (let t = 0; t < NT; t++) if (!inside[t] && comp[t] >= 0 && !comps[comp[t]].hull && comps[comp[t]].A <= HOLE) fill[t] = 1;
  for (let changed = true, pass = 0; changed && pass < 50; pass++) {
    changed = false;
    for (let t = 0; t < NT; t++) {
      if (inside[t] || fill[t]) continue;
      const a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
      if (Math.max(Math.hypot(VX[b] - VX[a], VY[b] - VY[a]), Math.hypot(VX[c] - VX[b], VY[c] - VY[b]), Math.hypot(VX[a] - VX[c], VY[a] - VY[c])) >= NOTCH) continue;
      let nb = 0;                                             // almeno due lati verso triangoli tenuti: sta in una fessura, non sporge
      for (let k = 0; k < 3; k++) { const o = he[3 * t + k]; if (o >= 0) { const u = Math.floor(o / 3); if (inside[u] || fill[u]) nb++; } }
      if (nb >= 2) { fill[t] = 1; changed = true; }
    }
  }
  const keep = [];
  let area = 0;
  for (let t = 0; t < NT; t++) {
    if (!inside[t] && !fill[t]) continue;
    const a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2], o = orient(a, b, c);
    if (!o) continue;
    if (o > 0) keep.push(a, b, c); else keep.push(a, c, b);
    area += Math.abs(o) * WELD * WELD / 2;
  }
  // solo i vertici usati, numerati di seguito
  const map = new Int32Array(NV).fill(-1), x = [], y = [], z = [];
  const idx = keep.map((v) => { if (map[v] < 0) { map[v] = x.length; x.push(VX[v]); y.push(VY[v]); z.push(VZ[v]); } return map[v]; });
  return { x: Float64Array.from(x), y: Float64Array.from(y), z: Float64Array.from(z), tri: Uint32Array.from(idx), area, walls: strips.filter((s) => s.pts.length > 1).length, lost };
}

/**
 * Le mesh del velo di un'opera: per tratto la superficie finita (mesh.surface, aperta); nei tratti a ponte, dove le terre non ci
 * sono, la struttura (rivestimento, U o scatolare, o il tubo) come solido: se ne vedono le facce in su. I tratti tolti dai tagli no.
 */
export function veloSets(parts) {
  const out = [];
  for (const t of parts || []) {
    if (!t || t.gone || !t.mesh) continue;
    if (t.bridge != null) { const m = t.mesh.lining || t.mesh.pipe; if (m && m.index && m.index.length) out.push({ positions: m.positions, index: m.index, solid: true }); }
    else if (t.mesh.surface && t.mesh.surface.index.length) out.push({ positions: t.mesh.surface.positions, index: t.mesh.surface.index, solid: false });
  }
  return out;
}

/**
 * La griglia regolare sulla TIN (punti a griglia, .grd): nodi sui multipli esatti di step in coordinate di mappa (O + locali: le
 * griglie di file diversi combaciano), quota nel triangolo che contiene il nodo, NaN fuori. Ritorna { step, i0, j0 (E del primo
 * nodo = i0 · step, N = j0 · step), nx, ny, z: Float32Array (righe da sud, ognuna da ovest), n (nodi con quota), zMin, zMax };
 * un errore con .nodes se i nodi passano maxNodes (il riquadro di un'opera lunga e obliqua a passo fitto).
 */
export function veloGrid(tin, O, step, { maxNodes = 150e6 } = {}) {
  const S = step, X = tin.x, Y = tin.y, Z = tin.z, T = tin.tri;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let v = 0; v < X.length; v++) { x0 = Math.min(x0, X[v]); x1 = Math.max(x1, X[v]); y0 = Math.min(y0, Y[v]); y1 = Math.max(y1, Y[v]); }
  const i0 = Math.ceil((x0 + O.x) / S - 1e-9), i1 = Math.floor((x1 + O.x) / S + 1e-9), j0 = Math.ceil((y0 + O.y) / S - 1e-9), j1 = Math.floor((y1 + O.y) / S + 1e-9);
  const nx = i1 - i0 + 1, ny = j1 - j0 + 1;
  if (!(nx > 0 && ny > 0)) return { step: S, i0, j0, nx: 0, ny: 0, z: new Float32Array(0), n: 0, zMin: NaN, zMax: NaN };
  if (nx * ny > maxNodes) { const e = new Error(`griglia di ${nx} × ${ny} nodi`); e.nodes = nx * ny; e.nx = nx; e.ny = ny; throw e; }
  const G = new Float32Array(nx * ny).fill(NaN);
  let n = 0, zMin = Infinity, zMax = -Infinity;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2], ax = X[a], ay = Y[a], bx = X[b], by = Y[b], cx = X[c], cy = Y[c];
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-14) continue;
    const ia = Math.max(i0, Math.ceil((Math.min(ax, bx, cx) + O.x) / S - 1e-9)), ib = Math.min(i1, Math.floor((Math.max(ax, bx, cx) + O.x) / S + 1e-9));
    const ja = Math.max(j0, Math.ceil((Math.min(ay, by, cy) + O.y) / S - 1e-9)), jb = Math.min(j1, Math.floor((Math.max(ay, by, cy) + O.y) / S + 1e-9));
    for (let j = ja; j <= jb; j++) for (let i = ia; i <= ib; i++) {
      const k = (j - j0) * nx + (i - i0);
      if (G[k] === G[k]) continue;                           // già preso (nodo su un lato comune)
      const px = i * S - O.x, py = j * S - O.y;
      const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den, l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den, l3 = 1 - l1 - l2;
      if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
      const zz = l1 * Z[a] + l2 * Z[b] + l3 * Z[c];
      G[k] = zz; n++;
      if (zz < zMin) zMin = zz;
      if (zz > zMax) zMax = zz;
    }
  }
  return { step: S, i0, j0, nx, ny, z: G, n, zMin, zMax };
}
