/* =========================================================================
   Armamento ferroviario (Railway Track) — export in solidi DXF (tool 21, 0.4.0; 0.4.1)
   Autore: Alessandro Perugini — BIM Coordinator. Licenza AGPL-3.0.

   Senza DOM (si prova in Node: test/test_track_dxf.js; collaudo in AutoCAD
   con scripts/track-f0/acad-check.ps1). La pagina lo carica solo quando si
   esporta. Il DWG non si scrive nel browser: il DXF R2000 coi 3DSOLID si
   apre in AutoCAD e Civil 3D così com'è, «Salva con nome» lo fa DWG.
   - Stessi oggetti dell'IFC (track-core trackPieces), in coordinate vere:
     - rotaia del tratto = un 3DSOLID: le sezioni vere del profilo ai capi
       degli estrusi dell'IFC (railSegments, entro 1 mm), unite da facce piane
       (in sopraelevazione che cambia, triangoli); dalla 0.6.7 un 3DSOLID per
       pezzo continuo, coi buchi dei deviatoi aperti come nell'IFC;
     - ballast del tratto = un 3DSOLID per letto (lo stesso solido a facce
       dell'IfcCourse);
     - traverse e intasi = INSERT di un blocco per tipo (intasi: tipo e
       passo), girati nello spazio sulla posa (normale + rotazione).
   - 0.4.1: l'asse di ogni binario come POLYLINE 3D (quota della livelletta,
     entro 1 mm) coi Pset del binario; progetto e sito come due POINT
     nell'origine del sito (come l'IfcSite), solo se hanno Pset: in Civil 3D
     i property set stanno sugli oggetti, e così anche questi arrivano.
   - Deviatoi (tappa 4, 0.6.4): gli stessi pezzi dell'IFC sui layer del
     corretto («BP - Traversoni», «BP - Rotaie dei deviatoi», «BP - Aghi e
     controrotaie», ballast fra i traversoni in «BP - Ballast»): traversoni
     come 3DSOLID uno per uno, traverse «F» come INSERT del blocco della
     traversa, rotaie come quelle dei binari, aghi, controrotaie e ballast
     come 3DSOLID; XDATA coi Pset «bearer», «rail» e «turnout».
   - Cuore (0.6.5): il getto del cuore monoblocco come blocco coi suoi pezzi
     (zampe di lepre, punta, corpo, base: un 3DSOLID ciascuno), inserito una
     volta nella PMC, in «BP - Cuori»: in AutoCAD è un oggetto solo, coi Pset
     «turnout».
   - Layer per binario e componente («BP - Rotaie»), colori come nella vista.
   - I dati viaggiano in XDATA «VIEWIFC» su ogni oggetto: nome, classe IFC,
     poi ogni Pset del modello del progetto come { nome Pset, coppie nome →
     valore } (1000 testo, 1040 numero, 1071 intero, 1070 logico) — da lì il
     passo per Civil 3D li farà diventare property set.
   ========================================================================= */
import * as C from "../railway-ocs/ocs-core.js?v=0.24.0";
import * as K from "./track-catalog.js?v=0.6.8";
import * as TC from "./track-core.js?v=0.6.8";
import { TYPES } from "../common/pset-core.js?v=1.1.0";
import { solidSAT, dxfSolids } from "../common/dxf-solids.js?v=1.1.0";

/* nomi di partenza (la pagina li passa nella sua lingua) */
export const DXF_LABELS = {
  lRails: "Rotaie", lSleepers: "Traverse", lCribs: "Intasi", lBallast: "Ballast", lAxis: "Asse", lPrj: "Progetto e sito",   // layer
  lBearers: "Traversoni", lToRails: "Rotaie dei deviatoi", lBlades: "Aghi e controrotaie", lFrogs: "Cuori",
  railL: "Rotaia sinistra", railR: "Rotaia destra", sleeper: "Traversa", crib: "Intaso", ballast: "Ballast", site: "Sito",   // oggetti
  bearer: "Traversone", bladeS: "Ago dritto", bladeC: "Ago curvo", check: "Controrotaia", toBallast: "Ballast fra i traversoni", plainF: "Traversa F", frog: "Cuore",
  left: "S", right: "D", bSec: "sezione tipo", bSc: "supercompattato", bwSleeper: "a filo traverse", bwCrest: "alla quota della cresta",
  fallBoth: "a schiena d'asino", fallL: "a una falda verso sinistra", fallR: "a una falda verso destra",
  steel: "Acciaio", concrete: "Calcestruzzo armato precompresso", stone: "Pietrisco",   // materiali (campo Pset «mat», 0.6.7)
};
/* colori ACI (R2000 non ha i colori veri): rotaie grigio chiaro, traverse quasi bianche, ballast e intasi bruni; nei
   deviatoi rotaie ambra, aghi e controrotaie rame, traversoni paglierini */
const ACI = { rails: 9, sleepers: 254, cribs: 37, ballast: 35, axis: 1, prj: 7, toRails: 42, blades: 32, bearers: 51, frogs: 30 };
export const XDATA_APP = "VIEWIFC";

/**
 * job = { name, app: { name, version }, labels?, resolve?: (kind, valori) → Pset risolti (pset-core resolve),
 *         origin?: { x, y } (l'origine del sito, come nell'IFC; di partenza il primo punto del primo binario, al metro),
 *         tracks: [{ name, T, parts (track-core trackPieces) }],
 *         turnouts?: [{ at (indice in tracks del corretto), ...track-switch turnoutExport, rails: [{ track (nome), s0, T,
 *           ...track-core railPieces }] }] (come per l'IFC; le rotaie col loro binario T) }
 * → { parts (DXF a pezzi), size, n: { tracks, rails, sleepers, cribs, ballast, blocks, faces, axes, points, turnouts,
 *     bearers, blades, checks, frogs }, warn: [testi] }
 */
export function trackDxf(job) {
  const lb = { ...DXF_LABELS, ...(job.labels || {}) }, railChord = job.railChord || 0.002;
  const w = dxfSolids({ insunits: 6 });
  w.appid(XDATA_APP);
  const n = { tracks: 0, rails: 0, sleepers: 0, cribs: 0, ballast: 0, blocks: 0, faces: 0, axes: 0, points: 0, turnouts: 0, bearers: 0, blades: 0, checks: 0, frogs: 0 }, warn = new Set();
  const sat = (mesh, opt) => {
    const r = solidSAT(mesh, opt);
    for (const x of r.warn) warn.add(x);
    n.faces += r.nFaces;
    return r;
  };
  // XDATA: nome, classe IFC, Pset
  const xd = (name, cls, kind, vals, sets = job.resolve && kind ? job.resolve(kind, vals) : null) => {
    const items = [[1000, name], [1000, cls]];
    for (const s of sets || []) {
      if (!s.props || !s.props.length) continue;
      items.push([1000, s.name], [1002, "{"]);
      for (const p of s.props) {
        const k = (TYPES[p.type] || TYPES.label).k;
        items.push([1000, p.name], k === "s" ? [1000, p.value] : k === "b" ? [1070, p.value ? 1 : 0] : k === "i" ? [1071, p.value] : [1040, p.value]);
      }
      items.push([1002, "}"]);
    }
    return [{ app: XDATA_APP, items }];
  };
  // blocchi: traverse per tipo, intasi per tipo e passo (forme nel riferimento della posa)
  const blk = new Map();
  const sleeperBlock = (type) => {
    const key = "s|" + type;
    if (!blk.has(key)) {
      const name = w.block(`${lb.sleeper} ${K.SLEEPERS[type].label}`, [{ t: "3dsolid", sat: sat(TC.sleeperGeom(type).mesh, { origin: [0, 0, 0] }).lines, layer: "0" }]);
      blk.set(key, name); n.blocks++;
    }
    return blk.get(key);
  };
  const cribBlock = (type, G) => {
    const key = "c|" + type + "|" + G.toFixed(4);
    if (!blk.has(key)) {
      const name = w.block(`${lb.crib} ${K.SLEEPERS[type].label} ${(G * 1000).toFixed(0)}`, [{ t: "3dsolid", sat: sat(TC.cribMesh(type, G), { origin: [0, 0, 0] }).lines, layer: "0" }]);
      blk.set(key, name); n.blocks++;
    }
    return blk.get(key);
  };

  // progetto e sito (0.4.1): due punti nell'origine del sito, solo se il modello dà loro dei Pset
  const tracks = job.tracks || [];
  const O = job.origin || (tracks.length ? (() => { const f = C.trackFrame(tracks[0].T, 0); return { x: Math.round(f.x), y: Math.round(f.y) }; })() : { x: 0, y: 0 });
  const prjVals = TC.psetValues("project", tracks.map((t) => ({ name: t.name, parts: t.parts || [], L: t.T.H.length, s0: t.T.s0 || 0 })), { name: job.name || "" });
  for (const [kind, name, cls, vals] of [["project", job.name || "", "IfcProject", prjVals], ["site", lb.site, "IfcSite", TC.psetValues("site", { E: O.x, N: O.y }, { name: job.name || "" })]]) {
    const sets = job.resolve ? job.resolve(kind, vals) : null;
    if (!sets || !sets.length) continue;
    w.model.push({ t: "point", p: [O.x, O.y, 0], layer: w.layer(lb.lPrj, ACI.prj), xdata: xd(name, cls, kind, vals, sets) });
    n.points++;
  }
  for (const t of tracks) {
    const T = t.T, s0 = T.s0 || 0, Ltr = T.H.length, parts = t.parts || [], multi = parts.length > 1;
    const L = {
      rails: w.layer(`${t.name} - ${lb.lRails}`, ACI.rails), sleepers: w.layer(`${t.name} - ${lb.lSleepers}`, ACI.sleepers),
      cribs: w.layer(`${t.name} - ${lb.lCribs}`, ACI.cribs), ballast: w.layer(`${t.name} - ${lb.lBallast}`, ACI.ballast),
    };
    n.tracks++;
    // asse (0.4.1): POLYLINE 3D alla quota della livelletta, coi Pset del binario (nel DXF il binario non ha altri oggetti)
    w.model.push({ t: "polyline3d", pts: axisPoints(T), layer: w.layer(`${t.name} - ${lb.lAxis}`, ACI.axis),
      xdata: xd(t.name, "IfcRailwayPart.TRACK", "track", TC.psetValues("track", parts, { name: t.name, s0, L: Ltr, lb })) });
    n.axes++;
    for (const p of parts) {
      const tag = multi ? " " + p.i : "", ctxP = { name: t.name, s0, L: Ltr, part: p, lb };
      // rotaie: sezioni vere ai capi degli estrusi, unite da facce piane; un 3DSOLID per pezzo continuo (0.6.7: sotto i
      // deviatoi la rotaia del binario ha i buchi, e un solido solo li richiudeva sopra le rotaie e gli aghi del
      // deviatoio; nell'IFC ogni estruso è a sé). La rotaia spezzata: ogni pezzo coi Pset del suo tratto e la sua lunghezza
      for (const r of p.rails) {
        const runs = railRuns(r.segs);
        for (const g of runs) {
          const s = railSolid(T, { ...r, segs: g }), len = g.reduce((a, q) => a + q.len, 0);
          const cx = runs.length > 1 ? { ...ctxP, part: { ...p, u0: g[0].u0, u1: g[g.length - 1].u1 } } : ctxP;
          w.model.push({ t: "3dsolid", sat: s.lines, origin: s.origin, layer: L.rails, xdata: xd((r.side === "left" ? lb.railL : lb.railR) + tag, "IfcRail.RAIL", "rail", TC.psetValues("rail", { ...r, segs: g, len }, cx)) });
          n.rails++;
        }
      }
      // ballast: un solido per letto, coi Pset del tratto
      for (const b of p.beds) {
        const s = sat(b);
        w.model.push({ t: "3dsolid", sat: s.lines, origin: s.origin, layer: L.ballast, xdata: xd(lb.ballast + tag, "IfcCourse.BALLASTBED", "ballast", TC.psetValues("ballast", p, ctxP)) });
        n.ballast++;
      }
      for (const c of p.cribs) {
        const q = c.pose;
        // 0.6.8: coi Pset del ballast (progressiva, volume e passo dell'intaso), come nell'IFC; prima senza
        w.model.push({ t: "insert", block: cribBlock(c.type, c.G), o: q.o, x: q.x, z: q.z, layer: L.cribs, xdata: xd(lb.crib + " " + c.k, "IfcCourse.BALLASTBED", "ballast", TC.psetValues("ballast", c, { ...ctxP, crib: true })) });
        n.cribs++;
      }
      for (const s of p.sleepers) {
        const q = s.pose;
        w.model.push({ t: "insert", block: sleeperBlock(s.type), o: q.o, x: q.x, z: q.z, layer: L.sleepers, xdata: xd(lb.sleeper + " " + s.k, "IfcTrackElement.SLEEPER", "sleeper", TC.psetValues("sleeper", s, ctxP)) });
        n.sleepers++;
      }
    }
  }
  // deviatoi (0.6.4): sui layer del binario che li prende (il corretto, o il deviato se il corretto non c'è)
  for (const t of job.turnouts || []) {
    const tk = tracks[t.at];
    if (!tk) continue;
    const L = {
      rails: w.layer(`${tk.name} - ${lb.lToRails}`, ACI.toRails), blades: w.layer(`${tk.name} - ${lb.lBlades}`, ACI.blades),
      bearers: w.layer(`${tk.name} - ${lb.lBearers}`, ACI.bearers), ballast: w.layer(`${tk.name} - ${lb.lBallast}`, ACI.ballast),
    };
    if (t.frog) L.frogs = w.layer(`${tk.name} - ${lb.lFrogs}`, ACI.frogs);
    // Pset come nell'IFC (0.6.7): aghi, controrotaie e cuore col materiale; il ballast fra i traversoni è ballast
    const vals = TC.psetValues("turnout", t.vals, { mat: lb.steel }), cx = { name: t.vals.main, turnout: t.vals.name, lb }, mm = (v) => Math.round(v * 1000);
    const solid = (m, layer, name, cls, kind, v) => { const s = sat(m); w.model.push({ t: "3dsolid", sat: s.lines, origin: s.origin, layer, xdata: xd(name, cls, kind, v) }); };
    n.turnouts++;
    for (const r of t.rails || []) {
      if (!r.segs.length) continue;
      const s = railSolid(r.T, r);
      w.model.push({ t: "3dsolid", sat: s.lines, origin: s.origin, layer: L.rails, xdata: xd((r.side === "left" ? lb.railL : lb.railR) + " · " + r.track, "IfcRail.RAIL", "rail", TC.psetValues("rail", r, { name: r.track, s0: r.s0, part: { i: null, u0: r.u0, u1: r.u1 }, lb })) });
      n.rails++;
    }
    for (const b of t.blades || []) { solid(b, L.blades, b.which === "straight" ? lb.bladeS : lb.bladeC, "IfcRail.BLADE", "turnout", vals); n.blades++; }
    for (const c of t.checks || []) { solid(c, L.blades, lb.check + " · " + ((c.which === "main" ? t.vals.main : t.vals.branch) || ""), "IfcRail.CHECKRAIL", "turnout", vals); n.checks++; }
    // cuore (0.6.5): un blocco per cuore coi pezzi del getto attorno alla PMC, inserito lì
    if (t.frog) {
      const o = t.frog.pmc, ents = t.frog.parts.map((p) => ({ t: "3dsolid", sat: sat({ pos: Float64Array.from(p.pos, (v, i) => v - o[i % 3]), idx: p.idx }, { origin: [0, 0, 0] }).lines, layer: "0" }));
      // nome del blocco in ASCII: un nome con caratteri scritti «\U+» (il «·» del nome del deviatoio) AutoCAD non lo
      // riconosce, e l'AUDIT cancellava l'INSERT
      const block = w.block(`${lb.frog} ${n.frogs + 1} ${t.vals.key} ${t.vals.side}`.replace(/[^\x20-\x7e]/g, "-"), ents);
      w.model.push({ t: "insert", block, o, x: [1, 0, 0], z: [0, 0, 1], layer: L.frogs, xdata: xd(lb.frog, "IfcTrackElement.FROG", "turnout", vals) });
      n.frogs++;
    }
    for (const b of t.bearers || []) {
      const pos = [], idx = [];
      TC.pushBoxFrame(pos, idx, b.o, b.x, b.y, b.z, b.len, b.w, b.h);
      solid({ pos, idx }, L.bearers, lb.bearer + (b.n !== "" && b.n != null ? " " + b.n : ""), "IfcTrackElement.SLEEPER", "bearer", TC.psetValues("bearer", { ...b, type: `${lb.bearer} ${mm(b.w)} × ${mm(b.h)}` }, cx));
      n.bearers++;
    }
    for (const q of t.plain || []) {
      w.model.push({ t: "insert", block: sleeperBlock(q.type), o: q.o, x: q.x, z: q.z, layer: L.bearers, xdata: xd(lb.plainF, "IfcTrackElement.SLEEPER", "bearer", TC.psetValues("bearer", { ...q, type: K.SLEEPERS[q.type].label }, cx)) });
      n.bearers++;
    }
    if (t.slab) { solid(t.slab, L.ballast, lb.toBallast, "IfcCourse.BALLASTBED", "ballast", TC.psetValues("ballast", t.slab, { ...cx, from: t.vals.from, to: t.vals.to })); n.ballast++; }
  }
  const parts = w.parts();
  return { parts, size: parts.reduce((a, p) => a + p.length, 0), n, warn: [...warn] };

  // una rotaia (r = { side, rail, segs }, segs senza buchi: railRuns) del binario T come solido: le sezioni vere ai
  // capi degli estrusi, unite dal primo all'ultimo
  function railSolid(T, r) {
    const pr = TC.railProfile(r.rail, r.side, railChord), us = [r.segs[0].u0, ...r.segs.map((g) => g.u1)], [ra, rb] = pr.ref;
    const rings = us.map((u) => { const R = TC.railFrame(T, u); return pr.pts.map(([a, b]) => TC.rf3(R, a + ra, b + rb)); });
    return sat(TC.sweepRings(rings, pr.pts));
  }
}

/* pezzi continui di una rotaia: i segs (track-core railSegments) spezzati dove uno parte oltre la fine del precedente
   (i buchi dei deviatoi, track-core trackPieces railClip) → [[seg, …], …] */
export function railRuns(segs, tol = 1e-6) {
  const out = [];
  for (const g of segs) {
    const last = out[out.length - 1];
    if (last && g.u0 - last[last.length - 1].u1 <= tol) last.push(g); else out.push([g]);
  }
  return out;
}

/* punti dell'asse: le progressive del binario al metro (e i capi degli elementi), alla quota della livelletta; tolti
   quelli che la corda fra i vicini tenuti rifà entro tol (m) — in rettifilo restano i capi */
export function axisPoints(T, tol = 0.001) {
  const P = C.trackStations(T, 1).map((u) => { const f = C.trackFrame(T, u); return [f.x, f.y, f.zIn]; });
  if (P.length <= 2) return P;
  const off = (p, a, b) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2, w = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const t = L2 > 0 ? Math.max(0, Math.min(1, (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / L2)) : 0;
    return Math.hypot(w[0] - t * d[0], w[1] - t * d[1], w[2] - t * d[2]);
  };
  const out = [P[0]];
  for (let i = 0; i < P.length - 1;) {
    let j = i + 1;
    while (j + 1 < P.length && j + 1 - i <= 2000) { let fit = true; for (let k = i + 1; k <= j; k++) if (off(P[k], P[i], P[j + 1]) > tol) { fit = false; break; } if (!fit) break; j++; }
    out.push(P[j]); i = j;
  }
  return out;
}
