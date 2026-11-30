/* ============================================================================
   Tappi delle sezioni (v2.10.2) — modulo puro, senza import: test/test_caps.js.

   Con un piano di taglio attivo (section box, piano su faccia, sezione ⟂ dell'asse)
   three.js scarta i frammenti dalla parte tolta e gli elementi restano GUSCI VUOTI.
   Qui si calcola la faccia piena sul piano, come nel taglio della vista di Sviluppo
   profili (tools/profile-sweep, C.sliceLoops / C.nestLoops, 0.10–0.14):
   - per ogni elemento (un range di triangoli del bucket) attraversato dal piano si
     prendono i soli triangoli tagliati, si uniscono i vertici per POSIZIONE (web-ifc
     duplica i vertici a ogni faccia per le normali) e si concatenano i segmenti in
     anelli chiusi; le catene che non si chiudono (mesh non a tenuta) diventano solo
     contorno;
   - gli anelli, portati nel 2D del piano, si annidano (pari = esterno, dispari = foro)
     e si triangolano con la funzione passata dal chiamante (THREE.ShapeUtils);
   - il tappo si scosta di `eps` dalla parte tenuta, così lo stesso piano non lo taglia
     e gli ALTRI piani attivi (le facce del box) lo rifilano col clipping normale.
   Piano come in three.js: distanza = n·p + c, si tiene la parte con distanza ≥ 0.
   ============================================================================ */

/** Ingombro di ogni range { start, count } (triangoli) di una geometria indicizzata:
 *  Float32Array con [minx, miny, minz, maxx, maxy, maxz] per range. */
export function rangeBoxes(pos, index, ranges) {
  const out = new Float32Array(ranges.length * 6);
  for (let r = 0; r < ranges.length; r++) {
    const a = ranges[r].start * 3, b = a + ranges[r].count * 3;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = a; k < b; k++) {
      const v = index[k] * 3, x = pos[v], y = pos[v + 1], z = pos[v + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    out.set([x0, y0, z0, x1, y1, z1], r * 6);
  }
  return out;
}

/** Il piano { nx, ny, nz, c } attraversa l'ingombro r? (centro e semidiagonale proiettati) */
export function boxCrosses(boxes, r, p) {
  const o = r * 6;
  const cx = (boxes[o] + boxes[o + 3]) / 2, cy = (boxes[o + 1] + boxes[o + 4]) / 2, cz = (boxes[o + 2] + boxes[o + 5]) / 2;
  const ex = (boxes[o + 3] - boxes[o]) / 2, ey = (boxes[o + 4] - boxes[o + 1]) / 2, ez = (boxes[o + 5] - boxes[o + 2]) / 2;
  if (!(ex >= 0)) return false;                                   // range vuoto (ingombro infinito)
  const d = p.nx * cx + p.ny * cy + p.nz * cz + p.c;
  const e = Math.abs(p.nx) * ex + Math.abs(p.ny) * ey + Math.abs(p.nz) * ez;
  return Math.abs(d) <= e;
}

/** L'ingombro r sta tutto dalla parte tolta del piano p (distanza < 0 ovunque)? Allora un altro piano
 *  lo nasconde per intero e il suo tappo non serve. */
export function boxOutside(boxes, r, p) {
  const o = r * 6;
  const x = p.nx >= 0 ? boxes[o + 3] : boxes[o], y = p.ny >= 0 ? boxes[o + 4] : boxes[o + 1], z = p.nz >= 0 ? boxes[o + 5] : boxes[o + 2];
  return p.nx * x + p.ny * y + p.nz * z + p.c < 0;          // il vertice più avanti lungo la normale
}

/* ---- elementi fuori dalle sezioni, fuori anche dal disegno (v2.11.2) ----
   Il clipping di three.js scarta i pixel della parte tolta solo DOPO aver trasformato ogni
   vertice e colorato ogni pixel: un section box su un piano di un edificio costava come
   l'edificio intero. Il viewer toglie dall'index disegnato gli elementi il cui ingombro sta
   tutto dalla parte tolta di almeno un piano (i piani valgono in AND: la parte tenuta è
   l'intersezione dei semispazi). Gli elementi attraversati restano interi: li rifila il clipping. */

/** Maschera dei range da non disegnare: 1 = ingombro tutto oltre `eps` dalla parte tolta di un
 *  piano { nx, ny, nz, c }. Prudente: nel dubbio (ingombro vuoto, NaN) l'elemento resta. */
export function cullMask(boxes, count, planes, eps = 1e-4) {
  const mask = new Uint8Array(count);
  let n = 0;
  for (let r = 0; r < count; r++) {
    const o = r * 6;
    for (const p of planes) {
      const x = p.nx >= 0 ? boxes[o + 3] : boxes[o], y = p.ny >= 0 ? boxes[o + 4] : boxes[o + 1], z = p.nz >= 0 ? boxes[o + 5] : boxes[o + 2];
      if (p.nx * x + p.ny * y + p.nz * z + p.c < -eps) { mask[r] = 1; n++; break; }   // il vertice più avanti lungo la normale
    }
  }
  return { mask, n };
}

/** Index compatto dei soli range con keep(r) vero, nell'ordine, coi nuovi start:
 *  { index (stesso tipo di `index`), ranges: [{ start, count, expressID }] }. */
export function packRanges(index, ranges, keep) {
  const flags = new Uint8Array(ranges.length);
  let tot = 0;
  for (let r = 0; r < ranges.length; r++) if (keep(ranges[r], r)) { flags[r] = 1; tot += ranges[r].count * 3; }
  const out = new index.constructor(tot), kept = [];
  let o = 0;
  for (let r = 0; r < ranges.length; r++) {
    if (!flags[r]) continue;
    const rg = ranges[r];
    out.set(index.subarray(rg.start * 3, (rg.start + rg.count) * 3), o);
    const k = { start: o / 3, count: rg.count, expressID: rg.expressID };
    if (rg.size !== undefined) k.size = rg.size;                 // grandezza per lo sfoltimento (v2.15.0)
    kept.push(k);
    o += rg.count * 3;
  }
  return { index: out, ranges: kept };
}

/** Spigoli (x,y,z,x,y,z di seguito) da disegnare: fuori = i due estremi oltre `eps` dalla parte
 *  tolta dello STESSO piano. Float32Array compatta, o null se non se ne toglie nessuno. */
export function cullSegments(seg, planes, eps = 1e-4) {
  const n = Math.floor(seg.length / 6), keep = new Uint8Array(n);
  let k = 0;
  for (let s = 0; s < n; s++) {
    const o = s * 6;
    let out = false;
    for (const p of planes) {
      if (p.nx * seg[o] + p.ny * seg[o + 1] + p.nz * seg[o + 2] + p.c < -eps &&
          p.nx * seg[o + 3] + p.ny * seg[o + 4] + p.nz * seg[o + 5] + p.c < -eps) { out = true; break; }
    }
    if (!out) { keep[s] = 1; k++; }
  }
  if (k === n) return null;
  const res = new Float32Array(k * 6);
  for (let s = 0, w = 0; s < n; s++) if (keep[s]) { res.set(seg.subarray ? seg.subarray(s * 6, s * 6 + 6) : seg.slice(s * 6, s * 6 + 6), w); w += 6; }
  return res;
}

/* ---- raggio sotto il cursore: solo i triangoli degli ingombri attraversati (v2.14.1) ----
   Il raycast di three.js prova TUTTI i triangoli di una mesh: sui bucket per materiale del viewer
   (pochi oggetti da milioni di triangoli) un raggio costava ~40 ms per milione di triangoli, e la
   rotella ne lancia uno a ogni ripresa. Qui si tengono gli ingombri di ogni elemento (un range del
   bucket) e, per gli elementi grossi, di ogni blocco di `chunk` triangoli consecutivi; il raggio
   scorre gli ingombri e restituisce i soli tratti di index da provare. Scarto prudente: nel dubbio
   (ingombro con NaN, raggio radente entro `pad`) il tratto resta. */

/** Ingombri per il raggio di una geometria indicizzata coi range { start, count } (triangoli) in
 *  fila a coprire tutto l'index: { rs: start dei range (+ fine), rb: ingombro per range, rc: primo
 *  blocco di ogni range (+ fine), cb: ingombro per blocco, chunk }. I range fino a `chunk`
 *  triangoli non hanno blocchi. null se i range non coprono l'index di fila. */
export function pickBoxes(pos, index, ranges, chunk = 64) {
  const nR = ranges.length;
  let at = 0, nC = 0;
  for (let r = 0; r < nR; r++) {
    const rg = ranges[r];
    if (rg.start !== at || !(rg.count >= 0)) return null;
    at += rg.count;
    if (rg.count > chunk) nC += Math.ceil(rg.count / chunk);
  }
  if (at * 3 !== index.length) return null;
  const B = pos instanceof Float32Array ? Float32Array : Float64Array;   // min/max di float32 restano esatti
  const rs = new Uint32Array(nR + 1), rb = new B(nR * 6), rc = new Uint32Array(nR + 1), cb = new B(nC * 6);
  let c = 0;
  for (let r = 0; r < nR; r++) {
    const start = ranges[r].start, count = ranges[r].count, end = (start + count) * 3;
    const step = (count > chunk ? chunk : Math.max(count, 1)) * 3;
    rs[r] = start; rc[r] = c;
    let X0 = Infinity, Y0 = Infinity, Z0 = Infinity, X1 = -Infinity, Y1 = -Infinity, Z1 = -Infinity, bad = false;
    for (let a = start * 3; a < end; a += step) {
      const b = Math.min(a + step, end);
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let k = a; k < b; k++) {
        const v = index[k] * 3, x = pos[v], y = pos[v + 1], z = pos[v + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
        if (x !== x || y !== y || z !== z) x0 = y0 = z0 = x1 = y1 = z1 = NaN;   // vertice non valido: blocco sempre provato
      }
      if (count > chunk) { const o = c * 6; cb[o] = x0; cb[o + 1] = y0; cb[o + 2] = z0; cb[o + 3] = x1; cb[o + 4] = y1; cb[o + 5] = z1; c++; }
      if (x0 !== x0) bad = true;
      if (x0 < X0) X0 = x0; if (y0 < Y0) Y0 = y0; if (z0 < Z0) Z0 = z0;
      if (x1 > X1) X1 = x1; if (y1 > Y1) Y1 = y1; if (z1 > Z1) Z1 = z1;
    }
    if (bad) X0 = Y0 = Z0 = X1 = Y1 = Z1 = NaN;                     // come il blocco: range sempre provato
    const o = r * 6; rb[o] = X0; rb[o + 1] = Y0; rb[o + 2] = Z0; rb[o + 3] = X1; rb[o + 4] = Y1; rb[o + 5] = Z1;
  }
  rs[nR] = at; rc[nR] = c;
  return { rs, rb, rc, cb, chunk };
}

/** Tratti di triangoli [da, a) — di seguito in un array, in ordine — che la semiretta
 *  { ox, oy, oz, dx, dy, dz } può colpire: quelli dei range e dei blocchi di `acc` (pickBoxes) il cui
 *  ingombro, allargato di `pad`, è attraversato. I tratti contigui escono uniti. */
export function pickRuns(acc, ray, pad = 1e-4) {
  const { rs, rb, rc, cb, chunk } = acc;
  const ox = ray.ox, oy = ray.oy, oz = ray.oz, dx = ray.dx, dy = ray.dy, dz = ray.dz;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  /* metodo delle lastre; un asse parallelo al raggio chiede solo l'origine dentro la lastra. Ogni
     confronto è scritto perché un NaN (ingombro non valido) lasci passare */
  const hit = (b, o) => {
    let t0 = 0, t1 = Infinity, lo, hi;
    if (dx === 0) { if (ox < b[o] - pad || ox > b[o + 3] + pad) return false; }
    else {
      if (ix > 0) { lo = (b[o] - pad - ox) * ix; hi = (b[o + 3] + pad - ox) * ix; } else { lo = (b[o + 3] + pad - ox) * ix; hi = (b[o] - pad - ox) * ix; }
      if (lo > t0) t0 = lo; if (hi < t1) t1 = hi;
      if (t0 > t1) return false;
    }
    if (dy === 0) { if (oy < b[o + 1] - pad || oy > b[o + 4] + pad) return false; }
    else {
      if (iy > 0) { lo = (b[o + 1] - pad - oy) * iy; hi = (b[o + 4] + pad - oy) * iy; } else { lo = (b[o + 4] + pad - oy) * iy; hi = (b[o + 1] - pad - oy) * iy; }
      if (lo > t0) t0 = lo; if (hi < t1) t1 = hi;
      if (t0 > t1) return false;
    }
    if (dz === 0) { if (oz < b[o + 2] - pad || oz > b[o + 5] + pad) return false; }
    else {
      if (iz > 0) { lo = (b[o + 2] - pad - oz) * iz; hi = (b[o + 5] + pad - oz) * iz; } else { lo = (b[o + 5] + pad - oz) * iz; hi = (b[o + 2] - pad - oz) * iz; }
      if (lo > t0) t0 = lo; if (hi < t1) t1 = hi;
      if (t0 > t1) return false;
    }
    return true;
  };
  const out = [];
  let ra = 0, rz = 0;                                              // tratto aperto [ra, rz)
  const nR = rs.length - 1;
  for (let r = 0; r < nR; r++) {
    const s = rs[r], e = rs[r + 1];
    if (e === s || !hit(rb, r * 6)) continue;
    const c0 = rc[r], c1 = rc[r + 1];
    if (c1 === c0) {
      if (s === rz) rz = e; else { if (rz > ra) out.push(ra, rz); ra = s; rz = e; }
      continue;
    }
    for (let c = c0; c < c1; c++) {
      if (!hit(cb, c * 6)) continue;
      const a = s + (c - c0) * chunk, z = Math.min(a + chunk, e);
      if (a === rz) rz = z; else { if (rz > ra) out.push(ra, rz); ra = a; rz = z; }
    }
  }
  if (rz > ra) out.push(ra, rz);
  return out;
}

/* ---- sfoltimento in movimento (v2.15.0) ----
   Il disegno costa in proporzione ai triangoli (misurato: ~1,5 ms per milione su una scheda da
   ufficio), e i bucket per materiale vanno alla scheda interi. Mentre la vista si muove il viewer
   disegna solo gli elementi più grandi, quanti ne stanno nel tempo di un fotogramma, e da fermo
   tutto. Perché basti accorciare il drawRange, senza rifare index, gli elementi di ogni bucket
   stanno in ordine di grandezza decrescente (sortRangesBySize, al caricamento): «i più grandi»
   è sempre il tratto iniziale, e packRanges, che tiene l'ordine, conserva la proprietà dopo un
   nascondi/isola o uno scarto delle sezioni. */

/** Grandezza di ogni range { start, count } (triangoli): il lato del quadrato che ha l'area della
 *  sua proiezione media. Per un solido convesso la proiezione media è un quarto della superficie
 *  (Cauchy), quindi non dipende da come l'elemento è girato: una barra d'armatura lunga 6 m resta
 *  piccola anche se è piegata o in diagonale, dove l'ingombro la farebbe grande. Il valore è
 *  arrotondato a gradini del 5 %: copie dello stesso pezzo in posti diversi escono dai float con
 *  grandezze diverse per un soffio, e la soglia ne disegnerebbe alcune sì e altre no, a caso.
 *  Float32Array; un range con un vertice NaN vale Infinity (nel dubbio si disegna sempre). */
export function rangeSizes(pos, index, ranges) {
  const out = new Float32Array(ranges.length);
  for (let r = 0; r < ranges.length; r++) {
    const a = ranges[r].start * 3, b = a + ranges[r].count * 3;
    let a2 = 0;                                                  // somma dei doppi delle aree
    for (let k = a; k < b; k += 3) {
      const i = index[k] * 3, j = index[k + 1] * 3, l = index[k + 2] * 3;
      const ux = pos[j] - pos[i], uy = pos[j + 1] - pos[i + 1], uz = pos[j + 2] - pos[i + 2];
      const vx = pos[l] - pos[i], vy = pos[l + 1] - pos[i + 1], vz = pos[l + 2] - pos[i + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      a2 += Math.sqrt(cx * cx + cy * cy + cz * cz);
    }
    const s = Math.sqrt(a2 / 8);                                 // superficie / 4 = a2 / 8
    out[r] = s === s ? Math.exp(Math.round(Math.log(s) * 20) / 20) : Infinity;   // log(0) = −∞ → 0
  }
  return out;
}

/** Index e range riordinati dal più grande al più piccolo (a parità resta l'ordine di prima):
 *  { index (stesso tipo di `index`, lungo quanto i range), ranges: [{ start, count, expressID, size }] }.
 *  `index` può avere capacità in eccesso oltre l'ultimo range. */
export function sortRangesBySize(pos, index, ranges) {
  const size = rangeSizes(pos, index, ranges), n = ranges.length;
  const ord = new Uint32Array(n);
  let tot = 0;
  for (let i = 0; i < n; i++) { ord[i] = i; tot += ranges[i].count * 3; }
  ord.sort((a, b) => (size[b] - size[a]) || (a - b));            // Infinity − Infinity = NaN → ordine di prima
  const out = new index.constructor(tot), sorted = new Array(n);
  let o = 0;
  for (let i = 0; i < n; i++) {
    const rg = ranges[ord[i]];
    out.set(index.subarray(rg.start * 3, (rg.start + rg.count) * 3), o);
    sorted[i] = { start: o / 3, count: rg.count, expressID: rg.expressID, size: size[ord[i]] };
    o += rg.count * 3;
  }
  return { index: out, ranges: sorted };
}

/** Triangoli del tratto iniziale fatto dai range di grandezza ≥ s (range in ordine decrescente). */
export function lodPrefix(ranges, s) {
  let lo = 0, hi = ranges.length;                                // lo = primo range con size < s
  while (lo < hi) { const m = (lo + hi) >> 1; if (ranges[m].size >= s) lo = m + 1; else hi = m; }
  if (lo < ranges.length) return ranges[lo].start;
  return lo ? ranges[lo - 1].start + ranges[lo - 1].count : 0;
}

/** La soglia sotto la quale non disegnare per stare in `budget` triangoli, su più liste di
 *  range (una per mesh, ognuna in ordine decrescente). 0 = ci sta tutto. La soglia è unica per
 *  tutte le mesh, e gli elementi di pari grandezza restano o spariscono insieme: mille barre
 *  uguali non si disegnano a metà. Per questo i triangoli disegnati possono stare sotto il budget.
 *  Con `scales` (una distanza > 0 per lista: quanto è lontana quella mesh) la soglia è una
 *  grandezza APPARENTE, grandezza / distanza: nella mesh i si disegnano i range di grandezza
 *  ≥ soglia · scales[i], cioè da vicino restano anche i pezzi piccoli e da lontano no. */
export function lodThreshold(lists, budget, scales) {
  let tot = 0, max = 0;
  for (let i = 0; i < lists.length; i++) {
    const rs = lists[i];
    if (!rs.length) continue;
    const last = rs[rs.length - 1], sc = scales ? scales[i] : 1;
    tot += last.start + last.count;
    for (let k = 0; k < rs.length; k++) if (rs[k].size < Infinity) { if (rs[k].size / sc > max) max = rs[k].size / sc; break; }
  }
  if (tot <= budget) return 0;
  let lo = 0, hi = max * 1.001 + 1e-12;                          // f(lo) = tutto > budget; f(hi) = solo gli Infinity
  for (let it = 0; it < 36; it++) {
    const mid = (lo + hi) / 2;
    let f = 0;
    for (let i = 0; i < lists.length; i++) f += lodPrefix(lists[i], scales ? mid * scales[i] : mid);
    if (f <= budget) hi = mid; else lo = mid;
  }
  return hi;
}

/* ---- zone (v2.15.0) ----
   Un bucket per materiale copre tutto il modello: la sua sfera d'ingombro tocca sempre
   l'inquadratura e three.js lo manda alla scheda intero anche quando si guarda un solo locale.
   I bucket grandi si dividono in ZONE compatte (elementi vicini fra loro, un numero simile di
   triangoli per zona): ogni zona è una mesh a sé, coi suoi vertici, e quelle fuori
   dall'inquadratura three.js le salta da solo. Non si toglie niente di visibile, e rende anche
   da fermi. La divisione è per elementi interi: un elemento non si spezza mai fra due zone. */

/** Gruppi di range (indici in `ranges`, in ordine crescente) che fanno da zone: si taglia a metà
 *  dei triangoli lungo l'asse più lungo dei centri degli elementi, finché ogni gruppo sta in
 *  `maxTris` triangoli o resta un elemento solo. */
export function zoneGroups(pos, index, ranges, maxTris) {
  const n = ranges.length, bx = rangeBoxes(pos, index, ranges);
  const c = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let r = 0; r < n; r++) for (let a = 0; a < 3; a++) {
    const v = (bx[r * 6 + a] + bx[r * 6 + 3 + a]) / 2;
    c[a][r] = v === v && Math.abs(v) < Infinity ? v : 0;          // range vuoto o NaN: al centro
  }
  const ids = new Uint32Array(n), out = [];
  for (let i = 0; i < n; i++) ids[i] = i;
  const rec = (g) => {
    let tris = 0;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < g.length; i++) {
      tris += ranges[g[i]].count;
      for (let a = 0; a < 3; a++) { const v = c[a][g[i]]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    }
    if (tris <= maxTris || g.length < 2) { out.push(Uint32Array.from(g).sort()); return; }
    let ax = 0;
    for (let a = 1; a < 3; a++) if (hi[a] - lo[a] > hi[ax] - lo[ax]) ax = a;
    const k = c[ax];
    g.sort((p, q) => (k[p] - k[q]) || (p - q));                  // centri uguali: ordine di prima
    let acc = 0, cut = 0;
    while (cut < g.length - 1 && acc + ranges[g[cut]].count <= tris / 2) acc += ranges[g[cut++]].count;
    if (!cut) cut = 1;
    rec(g.subarray(0, cut)); rec(g.subarray(cut));
  };
  if (n) rec(ids);
  return out;
}

/** Il bucket diviso in zone: [{ pos, nor, index, ranges: [{ start, count, expressID }] }], ognuna
 *  coi SOLI suoi vertici (stessi tipi degli array in ingresso, che possono avere capacità in
 *  eccesso). Conta sul fatto che ogni range usa un tratto di vertici suo (nei bucket del viewer
 *  ogni geometria accoda i propri): se due range condividessero dei vertici, verrebbero copiati
 *  in tutte e due le zone — giusto lo stesso, solo più memoria. */
export function splitBucket(pos, nor, index, ranges, maxTris) {
  const n = ranges.length, vS = new Uint32Array(n), vL = new Uint32Array(n);
  for (let r = 0; r < n; r++) {
    const a = ranges[r].start * 3, b = a + ranges[r].count * 3;
    let lo = Infinity, hi = -1;
    for (let k = a; k < b; k++) { const v = index[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi >= lo) { vS[r] = lo; vL[r] = hi - lo + 1; }
  }
  return zoneGroups(pos, index, ranges, maxTris).map((g) => {
    let nv = 0, nt = 0;
    for (let i = 0; i < g.length; i++) { nv += vL[g[i]]; nt += ranges[g[i]].count; }
    const P = new pos.constructor(nv * 3), N = new nor.constructor(nv * 3), I = new index.constructor(nt * 3), R = [];
    let vo = 0, io = 0;
    for (let i = 0; i < g.length; i++) {
      const r = g[i], rg = ranges[r], a = vS[r], len = vL[r], d = vo - a;
      P.set(pos.subarray(a * 3, (a + len) * 3), vo * 3);
      N.set(nor.subarray(a * 3, (a + len) * 3), vo * 3);
      R.push({ start: io / 3, count: rg.count, expressID: rg.expressID });
      for (let k = rg.start * 3, e = k + rg.count * 3; k < e; k++) I[io++] = index[k] + d;
      vo += len;
    }
    return { pos: P, nor: N, index: I, ranges: R };
  });
}

/**
 * Fetta dei triangoli [start, start + count) col piano p { nx, ny, nz, c }.
 * weld = distanza sotto la quale due punti di taglio sono lo stesso punto (m).
 * I punti di taglio si uniscono per POSIZIONE, non per lato: le booleane di web-ifc lasciano
 * giunzioni a T (il lato lungo di un triangolo contro due lati corti dei vicini, coi vertici
 * propri) e unendo i lati la fetta non si chiudeva (soletta con aperture, muro con un foro:
 * M2_200_EX_BIM_252, 2.10.2). I segmenti che compaiono un numero pari di volte (facce interne
 * doppie) si annullano. Ritorna { loops: [number[] (x, y, z di seguito)], open: number[]
 * (segmenti x,y,z,x,y,z delle catene che restano aperte: mesh non a tenuta) }.
 */
export function sliceRange(pos, index, start, count, p, weld = 1e-4) {
  const a = start * 3, b = a + count * 3, q = 1 / weld, w2 = weld * weld;
  const F = (v) => p.nx * pos[3 * v] + p.ny * pos[3 * v + 1] + p.nz * pos[3 * v + 2] + p.c;
  // griglia di passo weld: un punto nuovo cerca un gemello nelle 27 celle vicine
  const X = [], grid = new Map();
  const pid = (x, y, z) => {
    const i = Math.floor(x * q), j = Math.floor(y * q), k = Math.floor(z * q);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
      const l = grid.get((i + di) + "," + (j + dj) + "," + (k + dk));
      if (l) for (const id of l) {
        const dx = X[3 * id] - x, dy = X[3 * id + 1] - y, dz = X[3 * id + 2] - z;
        if (dx * dx + dy * dy + dz * dz <= w2) return id;
      }
    }
    const id = X.length / 3, kk = i + "," + j + "," + k, l = grid.get(kk);
    X.push(x, y, z);
    if (l) l.push(id); else grid.set(kk, [id]);
    return id;
  };
  // punto sul lato u–v; ordinato per F, così i due triangoli del lato fanno lo stesso conto
  const cut = (u, v, fu, fv) => {
    if (fu > fv) { const t = u; u = v; v = t; const g = fu; fu = fv; fv = g; }
    const t = fu / (fu - fv);
    return pid(pos[3 * u] + t * (pos[3 * v] - pos[3 * u]), pos[3 * u + 1] + t * (pos[3 * v + 1] - pos[3 * u + 1]), pos[3 * u + 2] + t * (pos[3 * v + 2] - pos[3 * u + 2]));
  };
  const segs = new Map();
  for (let k = a; k < b; k += 3) {
    const ia = index[k], ib = index[k + 1], ic = index[k + 2];
    const fa = F(ia), fb = F(ib), fc = F(ic);
    const sa = fa >= 0, sb = fb >= 0, sc = fc >= 0;
    if (sa === sb && sb === sc) continue;
    const e = [];
    if (sa !== sb) e.push(cut(ia, ib, fa, fb));
    if (sb !== sc) e.push(cut(ib, ic, fb, fc));
    if (sc !== sa) e.push(cut(ic, ia, fc, fa));
    if (e.length !== 2 || e[0] === e[1]) continue;
    const kk = Math.min(e[0], e[1]) * 4294967296 + Math.max(e[0], e[1]);   // intero esatto fino a 2 M punti
    const sg = segs.get(kk);
    if (sg) sg[2]++; else segs.set(kk, [e[0], e[1], 1]);
  }
  const A = [], B = [];
  for (const sg of segs.values()) if (sg[2] % 2) { A.push(sg[0]); B.push(sg[1]); }
  // segmenti → anelli
  const adj = new Map(), add = (pt, s) => { const l = adj.get(pt); if (l) l.push(s); else adj.set(pt, [s]); };
  for (let s = 0; s < A.length; s++) { add(A[s], s); add(B[s], s); }
  const used = new Uint8Array(A.length), loops = [], open = [];
  for (let s0 = 0; s0 < A.length; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const st = A[s0], chain = [st];
    let cur = B[s0], closed = false;
    for (;;) {
      if (cur === st) { closed = true; break; }
      chain.push(cur);
      let nx = -1;
      for (const s of adj.get(cur)) if (!used[s]) { nx = s; break; }
      if (nx < 0) break;
      used[nx] = 1;
      cur = A[nx] === cur ? B[nx] : A[nx];
    }
    if (closed && chain.length >= 3) {
      const xyz = [];
      for (const id of chain) xyz.push(X[3 * id], X[3 * id + 1], X[3 * id + 2]);
      loops.push(xyz);
    } else {
      for (let i = 0; i + 1 < chain.length; i++) { const u = chain[i], v = chain[i + 1]; open.push(X[3 * u], X[3 * u + 1], X[3 * u + 2], X[3 * v], X[3 * v + 1], X[3 * v + 2]); }
    }
  }
  return { loops, open };
}

const shoelace = (P) => { let s = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; };

/**
 * Anelli piani [[x, y], …] → regioni da riempire: ogni esterno coi suoi fori per profondità di
 * annidamento (pari = esterno, dispari = foro del più piccolo che lo contiene); il verso non conta.
 * Ritorna [{ outer, holes, area }]. (Come nestLoops di tools/profile-sweep/profile-core.js.)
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
  // un punto un poco dentro l'anello: il medio del lato più lungo spostato verso l'interno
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

/** Base ortonormale (u, v) del piano di normale n. */
export function planeBasis(nx, ny, nz) {
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  let ux, uy, uz;                                                  // u = n × asse meno allineato
  if (ax <= ay && ax <= az) { ux = 0; uy = nz; uz = -ny; }
  else if (ay <= az) { ux = -nz; uy = 0; uz = nx; }
  else { ux = ny; uy = -nx; uz = 0; }
  const l = Math.hypot(ux, uy, uz); ux /= l; uy /= l; uz /= l;
  return { u: [ux, uy, uz], v: [ny * uz - nz * uy, nz * ux - nx * uz, nx * uy - ny * ux] };
}

/**
 * Anelli 3D sul piano p → triangoli del tappo, accodati a pv (x, y, z) e ix; i contorni vanno in
 * lines. triangulate(contour, holes) → [[i, j, k], …] indici nei punti di contour seguiti da quelli
 * dei fori (la firma di THREE.ShapeUtils.triangulateShape con array [x, y]). eps = scostamento del
 * tappo verso la parte tenuta. Ritorna il numero di regioni riempite.
 */
export function capLoops(loops, p, triangulate, pv, ix, lines, eps = 1e-3, basis = planeBasis(p.nx, p.ny, p.nz)) {
  const { u, v } = basis, L2 = [], L3 = [];
  const ox = p.nx * eps, oy = p.ny * eps, oz = p.nz * eps;
  for (const lp of loops) {
    const a = [], b = [];
    for (let i = 0; i < lp.length; i += 3) {
      const x = lp[i], y = lp[i + 1], z = lp[i + 2];
      const q = [x * u[0] + y * u[1] + z * u[2], x * v[0] + y * v[1] + z * v[2]], l = a[a.length - 1];
      if (l && Math.abs(l[0] - q[0]) < 1e-9 && Math.abs(l[1] - q[1]) < 1e-9) continue;
      a.push(q); b.push(x, y, z);
    }
    while (a.length > 1 && Math.abs(a[0][0] - a[a.length - 1][0]) < 1e-9 && Math.abs(a[0][1] - a[a.length - 1][1]) < 1e-9) { a.pop(); b.length -= 3; }
    // punti allineati (le diagonali delle facce triangolate tagliano il lato a metà): via
    for (let i = 0; a.length > 3 && i < a.length;) {
      const p0 = a[(i + a.length - 1) % a.length], p1 = a[i], p2 = a[(i + 1) % a.length];
      const ux = p1[0] - p0[0], uy = p1[1] - p0[1], wx = p2[0] - p1[0], wy = p2[1] - p1[1];
      const cr = ux * wy - uy * wx, lu = Math.hypot(ux, uy), lw = Math.hypot(wx, wy);
      if (Math.abs(cr) <= 1e-9 * lu * lw && ux * wx + uy * wy > 0) { a.splice(i, 1); b.splice(3 * i, 3); }
      else i++;
    }
    L2.push(a); L3.push(b);
    for (let i = 0; i < b.length; i += 3) {
      const j = (i + 3) % b.length;
      lines.push(b[i] + ox, b[i + 1] + oy, b[i + 2] + oz, b[j] + ox, b[j + 1] + oy, b[j + 2] + oz);
    }
  }
  let n = 0;
  for (const r of nestLoops(L2)) {
    const ids = [r.outer, ...r.holes], lo = L2[r.outer];
    if (ids.some((k) => L2[k].length < 3)) continue;
    let per = 0;
    for (let i = 0; i < lo.length; i++) { const q = lo[(i + 1) % lo.length]; per += Math.hypot(q[0] - lo[i][0], q[1] - lo[i][1]); }
    if (r.area < 1e-4 * per) continue;                           // fettina più sottile di ~0,2 mm: solo il contorno
    let faces;
    try { faces = triangulate(L2[r.outer], r.holes.map((k) => L2[k])); } catch (_) { continue; }
    if (!faces || !faces.length) continue;
    const base = pv.length / 3;
    for (const k of ids) { const b = L3[k]; for (let i = 0; i < b.length; i += 3) pv.push(b[i] + ox, b[i + 1] + oy, b[i + 2] + oz); }
    for (const f of faces) ix.push(base + f[0], base + f[1], base + f[2]);
    n++;
  }
  return n;
}
