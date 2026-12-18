/* =========================================================================
   Sviluppo profili (Profile Sweep) — lettori e scrittori, tool 17 di viewifc.com
   Autore: Alessandro Perugini — BIM Coordinator. Licenza AGPL-3.0.

   Lettori: DXF ASCII (parser nostro) e DWG (LibreDWG in WebAssembly, nel
   vendor, caricato solo quando serve). Tutti e due danno lo stesso
   «disegno»: { insunits, polys: [{ layer, pts: [{ x, y, b }], closed, src }],
   counts, inserts, skipped }. Linee e archi sciolti dello stesso layer si
   concatenano in polilinee (un profilo a volte arriva così).

   Scrittori: polilinea 3D in DXF (R12, la apre qualunque CAD), LandXML 1.2
   (asse con Line/Curve + profilo a PVI, come il tool Alignment → LandXML:
   coordinate «Nord Est», azimut da nord).

   Fatti misurati sui DWG dell'utente (2026-10-04): AC1032, INSUNITS = 4
   (millimetri) ma coordinate in METRI → l'unità dichiarata non si usa mai
   da sola per scalare: la pagina la mostra e lascia decidere.
   ========================================================================= */

/* -------------------------------------------------------------------------
   DXF ASCII
   ------------------------------------------------------------------------- */

/** Testo di un DXF da byte: UTF-8 se valido (DXF 2007+), altrimenti Windows-1252. */
export function decodeDXF(bytes) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch (e) { return new TextDecoder("windows-1252").decode(bytes); }
}

/**
 * DXF ASCII → disegno. Legge LWPOLYLINE, POLYLINE (2D e 3D; le mesh no),
 * LINE e ARC della sezione ENTITIES; i blocchi (INSERT) si contano e basta.
 * OCS: si gestisce il caso comune dell'estrusione (0,0,−1) (specchiato in X).
 */
export function parseDXF(text) {
  if (text.startsWith("AutoCAD Binary DXF")) throw new Error("DXF_BINARY");
  const L = text.split(/\r\n|\r|\n/);
  const out = { insunits: null, acadver: null, polys: [], counts: {}, inserts: 0, skipped: 0 };
  const segs = [];
  let i = 0, section = null;
  const code = () => parseInt(L[i], 10);
  // ciclo a coppie (codice, valore)
  while (i + 1 < L.length) {
    const c = code(), v = L[i + 1].trim();
    if (c === 0 && v === "SECTION") { section = (L[i + 3] || "").trim(); i += 4; continue; }
    if (c === 0 && v === "ENDSEC") { section = null; i += 2; continue; }
    if (c === 0 && v === "EOF") break;
    if (section === "HEADER" && c === 9) {
      if (v === "$INSUNITS") out.insunits = parseInt(L[i + 3], 10);
      if (v === "$ACADVER") out.acadver = (L[i + 3] || "").trim();
      i += 2; continue;
    }
    if (section === "ENTITIES" && c === 0) {
      const type = v;
      out.counts[type] = (out.counts[type] || 0) + 1;
      i += 2;
      // raccogli i gruppi dell'entità fino al prossimo 0
      const g = [];
      while (i + 1 < L.length && code() !== 0) { g.push([code(), L[i + 1]]); i += 2; }
      const get = (k, d) => { for (const [a, b] of g) if (a === k) return b; return d; };
      const layer = String(get(8, "0")).trim();
      const mir = Number(get(230, 1)) < 0;              // estrusione (0,0,−1): X specchiata
      if (type === "LWPOLYLINE") {
        const pts = [];
        for (const [a, b] of g) {
          if (a === 10) pts.push({ x: Number(b) * (mir ? -1 : 1), y: 0, b: 0 });
          else if (a === 20 && pts.length) pts[pts.length - 1].y = Number(b);
          else if (a === 42 && pts.length) pts[pts.length - 1].b = Number(b) * (mir ? -1 : 1);
        }
        const closed = (parseInt(get(70, "0"), 10) & 1) === 1;
        if (pts.length >= 2) out.polys.push({ layer, pts, closed, src: "LWPOLYLINE", z: Number(get(38, 0)) });
      } else if (type === "POLYLINE") {
        const flags = parseInt(get(70, "0"), 10);
        const pts = [];
        // VERTEX … SEQEND
        while (i + 1 < L.length) {
          const vt = L[i + 1].trim();
          if (code() !== 0) { i += 2; continue; }
          if (vt === "SEQEND") { i += 2; while (i + 1 < L.length && code() !== 0) i += 2; break; }
          if (vt !== "VERTEX") break;
          i += 2;
          const vg = [];
          while (i + 1 < L.length && code() !== 0) { vg.push([code(), L[i + 1]]); i += 2; }
          const vget = (k, d) => { for (const [a, b] of vg) if (a === k) return b; return d; };
          const vf = parseInt(vget(70, "0"), 10);
          if (vf & 16) continue;                          // punto di controllo di una spline
          pts.push({ x: Number(vget(10, 0)), y: Number(vget(20, 0)), z: Number(vget(30, 0)), b: Number(vget(42, 0)) });
        }
        if (flags & (16 | 64)) { out.skipped++; continue; }   // mesh e polyface: non sono linee
        if (pts.length >= 2) out.polys.push({ layer, pts, closed: (flags & 1) === 1, src: flags & 8 ? "POLYLINE3D" : "POLYLINE" });
      } else if (type === "LINE") {
        segs.push({ layer, x0: Number(get(10, 0)), y0: Number(get(20, 0)), x1: Number(get(11, 0)), y1: Number(get(21, 0)), b: 0 });
      } else if (type === "ARC") {
        const cx = Number(get(10, 0)) * (mir ? -1 : 1), cy = Number(get(20, 0)), r = Number(get(40, 0));
        let a0 = Number(get(50, 0)) * Math.PI / 180, a1 = Number(get(51, 0)) * Math.PI / 180;
        if (mir) { const t = Math.PI - a1; a1 = Math.PI - a0; a0 = t; }
        segs.push(arcSeg(layer, cx, cy, r, a0, a1, mir));
      } else if (type === "INSERT") out.inserts++;
      continue;
    }
    i += 2;
  }
  out.polys.push(...chainSegments(segs));
  return out;
}

/** Arco (centro, raggio, angoli antiorari a0 → a1) come lato con bulge. */
function arcSeg(layer, cx, cy, r, a0, a1, flip = false) {
  let sw = a1 - a0;
  while (sw <= 0) sw += 2 * Math.PI;
  const s = { layer, x0: cx + r * Math.cos(a0), y0: cy + r * Math.sin(a0), x1: cx + r * Math.cos(a1), y1: cy + r * Math.sin(a1), b: Math.tan(sw / 4) };
  if (flip) return { layer, x0: s.x1, y0: s.y1, x1: s.x0, y1: s.y0, b: -s.b };
  return s;
}

/**
 * Linee e archi sciolti → polilinee, layer per layer, unendo i capi che
 * coincidono (entro tol). Un lato percorso al contrario cambia segno al bulge.
 */
export function chainSegments(segs, tol = 1e-3) {
  const byLayer = new Map();
  for (const s of segs) { if (!byLayer.has(s.layer)) byLayer.set(s.layer, []); byLayer.get(s.layer).push(s); }
  const out = [];
  const key = (x, y) => Math.round(x / tol) + "," + Math.round(y / tol);
  for (const [layer, list] of byLayer) {
    const ends = new Map();                              // capo → [indice del lato]
    const add = (k, idx) => { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(idx); };
    list.forEach((s, idx) => { add(key(s.x0, s.y0), idx); add(key(s.x1, s.y1), idx); });
    const used = new Uint8Array(list.length);
    const other = (k, idx) => (ends.get(k) || []).find((j) => j !== idx && !used[j]);
    // parti da un capo libero (grado 1) se c'è, così la catena non nasce a metà
    const order = list.map((_, idx) => idx).sort((a, b) => {
      const da = Math.min(ends.get(key(list[a].x0, list[a].y0)).length, ends.get(key(list[a].x1, list[a].y1)).length);
      const db = Math.min(ends.get(key(list[b].x0, list[b].y0)).length, ends.get(key(list[b].x1, list[b].y1)).length);
      return da - db;
    });
    for (const start of order) {
      if (used[start]) continue;
      used[start] = 1;
      let s = list[start];
      if ((ends.get(key(s.x0, s.y0)) || []).some((j) => j !== start && !used[j]) && !(ends.get(key(s.x1, s.y1)) || []).some((j) => j !== start && !used[j])) {
        s = { ...s, x0: s.x1, y0: s.y1, x1: s.x0, y1: s.y0, b: -s.b };      // il capo libero davanti
      }
      const pts = [{ x: s.x0, y: s.y0, b: s.b }, { x: s.x1, y: s.y1, b: 0 }];
      // avanti
      for (;;) {
        const tail = pts[pts.length - 1], k = key(tail.x, tail.y), j = other(k, -1);
        if (j === undefined) break;
        used[j] = 1;
        let t = list[j];
        if (key(t.x0, t.y0) !== k) t = { ...t, x0: t.x1, y0: t.y1, x1: t.x0, y1: t.y0, b: -t.b };
        tail.b = t.b;
        pts.push({ x: t.x1, y: t.y1, b: 0 });
      }
      const closed = pts.length > 2 && key(pts[0].x, pts[0].y) === key(pts[pts.length - 1].x, pts[pts.length - 1].y);
      out.push({ layer, pts, closed, src: "LINE/ARC" });
    }
  }
  return out;
}

/* -------------------------------------------------------------------------
   DWG (LibreDWG in WebAssembly)
   ------------------------------------------------------------------------- */

let dwgLib = null;                                       // { mod, wasmBinary }

/**
 * DWG → disegno. base = URL della cartella vendor/libredwg-web/ (con la
 * barra finale). Il .wasm si scarica una volta; per ogni file un'istanza
 * nuova (vedi README del vendor). In Node si può passare { wasmBinary }.
 */
export async function readDWG(bytes, { base, wasmBinary } = {}) {
  if (!dwgLib) {
    const mod = await import(new URL("dist/libredwg-web.js", base).href);
    const bin = wasmBinary || new Uint8Array(await (await fetch(new URL("wasm/libredwg-web.wasm", base))).arrayBuffer());
    dwgLib = { mod, wasmBinary: bin };
  }
  const { mod, wasmBinary: bin } = dwgLib;
  const inst = await mod.createModule({ wasmBinary: bin });
  const lib = mod.LibreDwg.createByWasmInstance(inst);
  const dwg = lib.dwg_read_data(bytes, mod.Dwg_File_Type.DWG);
  if (!dwg) throw new Error("DWG_READ");
  const db = lib.convert(dwg);
  return dwgToDrawing(db);
}

/** Database convertito da libredwg-web → disegno (stessa forma di parseDXF). */
export function dwgToDrawing(db) {
  const out = { insunits: db.header ? db.header.INSUNITS ?? null : null, acadver: null, polys: [], counts: {}, inserts: 0, skipped: 0 };
  const segs = [];
  for (const e of db.entities || []) {
    out.counts[e.type] = (out.counts[e.type] || 0) + 1;
    const layer = String(e.layer ?? "0");
    const mir = e.extrusionDirection && e.extrusionDirection.z < 0;
    if (e.type === "LWPOLYLINE") {
      const pts = (e.vertices || []).map((v) => ({ x: v.x * (mir ? -1 : 1), y: v.y, b: (v.bulge || 0) * (mir ? -1 : 1) }));
      if (pts.length >= 2) out.polys.push({ layer, pts, closed: (e.flag & 512) !== 0, src: "LWPOLYLINE", z: e.elevation || 0 });
    } else if (e.type === "POLYLINE2D" || e.type === "POLYLINE3D") {
      if (e.flag & (16 | 64)) { out.skipped++; continue; }
      const pts = (e.vertices || []).filter((v) => !(v.flag & 16)).map((v) => ({ x: v.x, y: v.y, z: v.z || 0, b: v.bulge || 0 }));
      if (pts.length >= 2) out.polys.push({ layer, pts, closed: (e.flag & 1) !== 0, src: e.type === "POLYLINE3D" ? "POLYLINE3D" : "POLYLINE" });
    } else if (e.type === "LINE") {
      segs.push({ layer, x0: e.startPoint.x, y0: e.startPoint.y, x1: e.endPoint.x, y1: e.endPoint.y, b: 0 });
    } else if (e.type === "ARC") {
      const cx = e.center.x * (mir ? -1 : 1);
      let a0 = e.startAngle, a1 = e.endAngle;
      if (mir) { const t = Math.PI - a1; a1 = Math.PI - a0; a0 = t; }
      segs.push(arcSeg(layer, cx, e.center.y, e.radius, a0, a1, mir));
    } else if (e.type === "INSERT") out.inserts++;
  }
  out.polys.push(...chainSegments(segs));
  return out;
}

/** Disegno da byte, riconoscendo il formato dalla firma: DWG «AC10…», altrimenti DXF. */
export async function readDrawing(bytes, opts = {}) {
  const sig = String.fromCharCode(...bytes.subarray(0, 6));
  if (/^AC1\d{3}$/.test(sig)) return { ...(await readDWG(bytes, opts)), format: "DWG", version: sig };
  const d = parseDXF(decodeDXF(bytes));
  return { ...d, format: "DXF", version: d.acadver };
}

/**
 * Riepilogo per layer: [{ layer, n (polilinee), verts, length, arcs, closed, bbox }]
 * ordinato per nome. Serve alla pagina per proporre la polilinea giusta.
 */
export function layerSummary(drawing, polyLength) {
  const m = new Map();
  for (const p of drawing.polys) {
    let r = m.get(p.layer);
    if (!r) m.set(p.layer, r = { layer: p.layer, n: 0, verts: 0, length: 0, arcs: 0, closed: 0, bbox: [Infinity, Infinity, -Infinity, -Infinity] });
    r.n++; r.verts += p.pts.length; r.length += polyLength(p); if (p.closed) r.closed++;
    for (const q of p.pts) {
      if (q.b) r.arcs++;
      if (q.x < r.bbox[0]) r.bbox[0] = q.x; if (q.y < r.bbox[1]) r.bbox[1] = q.y;
      if (q.x > r.bbox[2]) r.bbox[2] = q.x; if (q.y > r.bbox[3]) r.bbox[3] = q.y;
    }
  }
  return [...m.values()].sort((a, b) => a.layer.localeCompare(b.layer));
}

/**
 * Layer proposto per ogni ruolo dai nomi (PLANIMETRICO / ASSE; CONDOTTA /
 * SCORRIMENTO / PROGETTO… / QUOTE; TERRENO). Fuori i layer della tabella sotto
 * il profilo (cartiglio, testi, linee delle sezioni: Roads li mette in
 * P_CART*, P_SEZIONI-*). Fra più candidati: prima la parola più forte, poi la
 * linea fatta di meno pezzi e più vertici (il terreno vero, non 36 trattini).
 * «IDR MDL quote» (inalveazione 400X250) è la linea di progetto: QUOTE è la
 * parola più debole, la vince qualunque nome più chiaro.
 */
const NOT_LINE = /SEZION|CART|TXT|TEST|QUOTA[-_ ]?RIF|GRIGLI|GRID|CHITARR|TABELL/i;
export function guessLayers(summary) {
  const before = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
  const pick = (res, not) => {
    let best = null, bk = null;
    for (const r of summary) {
      if (NOT_LINE.test(r.layer) || (not && not.test(r.layer))) continue;
      const w = res.findIndex((re) => re.test(r.layer));
      if (w < 0) continue;
      const k = [w, r.n, -r.verts / r.n];          // parola più forte, meno pezzi, più vertici per pezzo
      if (!bk || before(k, bk)) { best = r; bk = k; }
    }
    return best;
  };
  return {
    plan: pick([/PLANIM|PIANTA|TRACCIAT|ALIGN/i, /ASSE/i]),
    design: pick([/SCORR|CONDOTT|FONDO|LIVELLETT/i, /PROGETT|TUBAZ|FOSSO|CANAL|INALVEAZ/i, /\bQUOT[AE]\b/i], /TERREN|GROUND/i),
    ground: pick([/TERREN|GROUND|ESISTENT/i]),
  };
}

/**
 * Ruolo di un disegno appena aperto. Prima le COORDINATE: la pianta sta in
 * coordinate cartografiche (Gauss-Boaga, UTM: numeri > 10 000), il profilo in
 * coordinate piccole (progressive, quote). Poi il NOME DEL FILE (PLANIMETRICO /
 * ALTIMETRICO / PROFILO) e solo alla fine i nomi dei layer: nel fosso VI02
 * «asse» sta nei layer di tutti e due i disegni («asse profilo» in pianta,
 * «quote scorrimento asse» nel profilo).
 * Ritorna { plan, design, ground, sum } (nomi di layer o null).
 */
export function classifyDrawing(drawing, fileName, polyLength) {
  const sum = layerSummary(drawing, polyLength);
  const big = (a, b) => Math.min(Math.abs(a), Math.abs(b)) > 10000;
  const cart = (r) => big(r.bbox[0], r.bbox[2]) && big(r.bbox[1], r.bbox[3]);
  const planL = sum.filter(cart), profL = sum.filter((r) => !cart(r));
  const longest = (rows) => rows.slice().sort((a, b) => b.length - a.length)[0] || null;
  const out = { plan: null, design: null, ground: null, sum };
  const fn = String(fileName || "").replace(/\.[^.]+$/, "");
  const nameKind = /PLANIMETR|PIANTA|TRACCIAT/i.test(fn) ? "plan" : /ALTIMETR|PROFIL|LONGITUDIN/i.test(fn) ? "prof" : null;
  if (planL.length) out.plan = (guessLayers(planL).plan || longest(planL)).layer;
  if (profL.length) {
    const g = guessLayers(profL);
    out.design = g.design ? g.design.layer : null;
    out.ground = g.ground ? g.ground.layer : null;
    // nessun nome utile in un disegno tutto in coordinate piccole: la linea più lunga
    if (!planL.length && !out.design && !out.ground) {
      if (nameKind === "plan") out.plan = (g.plan || longest(profL)).layer;
      else out.design = longest(profL).layer;
    } else if (!planL.length && nameKind === "plan" && g.plan) {
      out.plan = g.plan.layer; out.design = null; out.ground = null;      // pianta in coordinate locali
    } else if (!out.design && out.ground) {
      // il terreno c'è ma il progetto ha un nome che non diciamo: la linea in meno pezzi che copre
      // almeno metà delle progressive del terreno, fuori dalla tabella
      const gr = profL.find((r) => r.layer === out.ground), span = (r) => r.bbox[2] - r.bbox[0];
      const cand = profL.filter((r) => r !== gr && !NOT_LINE.test(r.layer) && r.n <= 3 && span(r) >= 0.5 * span(gr))
        .sort((a, b) => a.n - b.n || b.length - a.length);
      if (cand.length) out.design = cand[0].layer;
    }
  }
  return out;
}

/* -------------------------------------------------------------------------
   Più opere nello stesso progetto (scelte dell'utente 2026-10-04): il nome
   dell'opera viene dal file della pianta ripulito dalle parole di servizio;
   quando arrivano più piante e più profili, un profilo va alla pianta che gli
   somiglia nel nome (file + layer) e nella lunghezza (scala delle distanze
   compresa) — nella pagina si corregge da un menu.
   ------------------------------------------------------------------------- */
const SERVICE = "profil[oi]|profile|planimetric[oaie]|planimetri[ae]|altimetric[oaie]|altimetri[ae]|pianta|plan|asse|axis|alignment|longitudinale|tracciato";
const SERVICE_RE = new RegExp(`(^|[\\s_\\-–.]+)(${SERVICE})(?=$|[\\s_\\-–.]+)`, "gi");
const EDGE_SEP = /^[\s_\-–.]+|[\s_\-–.]+$/g;

/** «Asse Planimetria Sud fosso VI02 TO02.dwg» → «Sud fosso VI02 TO02»; se non resta nulla, il nome del file. */
export function workName(fileName) {
  const base = String(fileName || "").replace(/\.[^.\\/]+$/, "").trim();
  const s = base.replace(SERVICE_RE, " ").replace(EDGE_SEP, "").replace(/\s{2,}/g, " ").trim();
  return s || base;
}

/**
 * Tipo di sezione dai nomi di file e layer: «inalveazione … 400X250» o
 * «canale 400x250» → canale a U con interno 4,00 × 2,50 (numeri grandi =
 * centimetri); «fosso» → fosso trapezio. Il «50x50x50» di un fosso (tre
 * misure) non è una U; «scatolare» → scatolare (0.9). Ritorna { type: "channel"|"box", B?, H? } | { type: "ditch" } | null.
 */
export function guessSection(...names) {
  const s = names.filter(Boolean).join(" ");
  if (/INALVEAZ|CANAL|SCATOLAR|CULVERT/i.test(s)) {
    const out = { type: /SCATOLAR|CULVERT/i.test(s) ? "box" : "channel" };            // scatolare (0.9): il canale chiuso
    const m = /(?<![\d.,x×])(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)(?!\d|[.,]\d|\s*[x×]\s*\d)/i.exec(s);
    if (m) {
      let a = parseFloat(m[1].replace(",", ".")), b = parseFloat(m[2].replace(",", "."));
      if (a >= 20 && b >= 20) { a /= 100; b /= 100; }
      if (a > 0.2 && a < 30 && b > 0.2 && b < 30) { out.B = a; out.H = b; }
    }
    return out;
  }
  if (/FOSS[OI]|CUNETT/i.test(s)) return { type: "ditch" };
  return null;
}

const STOP = new Set(["idr", "mdl", "quote", "quota", "scorrimento", "layer", "di", "del", "della", "dei", "il", "la", "lo", "e", "the", "of", "and", "dwg", "dxf"]);
const nameTokens = (...ss) => {
  const out = new Set();
  for (const t of ss.join(" ").replace(SERVICE_RE, " ").toLowerCase().split(/[^0-9a-zà-ÿ]+/)) if (t && !STOP.has(t) && !/^0+$/.test(t)) out.add(t);
  return out;
};

/**
 * Abbina i profili alle piante. plans [{ name (file), layer, length }],
 * profs [{ name (file), layer (progetto), span (estensione in X nel disegno) }],
 * scaleOf(lunghezza pianta, span) → scala delle distanze (core.distanceScale).
 * Punteggio = somiglianza dei nomi (Jaccard sulle parole) + 0,6 se le lunghezze
 * tornano entro il 2 % (0,3 entro il 10 %). Si prende la coppia migliore, poi
 * la seguente fra le libere; un solo profilo e una sola pianta rimasti si
 * abbinano comunque. Ritorna, per ogni profilo, l'indice della pianta o −1.
 */
export function matchProfiles(plans, profs, scaleOf = () => 1) {
  const A = plans.map((p) => nameTokens(String(p.name || "").replace(/\.[^.\\/]+$/, ""), p.layer || ""));
  const B = profs.map((p) => nameTokens(String(p.name || "").replace(/\.[^.\\/]+$/, ""), p.layer || ""));
  const lenScore = (L, span) => {
    if (!(L > 0) || !(span > 0)) return 0;
    const e = Math.abs(L / (span * scaleOf(L, span)) - 1);
    return e < 0.02 ? 1 : e < 0.1 ? 0.5 : 0;
  };
  const cand = [];
  plans.forEach((p, i) => profs.forEach((q, j) => {
    let inter = 0;
    for (const t of A[i]) if (B[j].has(t)) inter++;
    const uni = A[i].size + B[j].size - inter;
    cand.push({ i, j, s: (uni ? inter / uni : 0) + 0.6 * lenScore(p.length, q.span) });
  }));
  cand.sort((a, b) => b.s - a.s || a.i - b.i || a.j - b.j);
  const pick = profs.map(() => -1), used = new Set();
  for (const { i, j, s } of cand) if (s > 0 && pick[j] < 0 && !used.has(i)) { pick[j] = i; used.add(i); }
  const freeP = plans.map((_, i) => i).filter((i) => !used.has(i)), freeQ = profs.map((_, j) => j).filter((j) => pick[j] < 0);
  if (freeP.length === 1 && freeQ.length === 1) pick[freeQ[0]] = freeP[0];
  return pick;
}

/**
 * Pezzi di una polilinea di PIANTA da unire in un solo asse: si concatenano
 * per capi vicini (girandoli se serve); i buchi restano come lati dritti e si
 * contano. Ritorna { poly, gaps: [{ at, len }] }.
 */
export function joinPlanPieces(polys) {
  if (polys.length === 1) return { poly: polys[0], gaps: [] };
  const rev = (p) => {
    const q = p.pts, out = [];
    for (let i = q.length - 1; i >= 0; i--) out.push({ x: q[i].x, y: q[i].y, b: i > 0 ? -(q[i - 1].b || 0) : 0 });
    return { ...p, pts: out };
  };
  const left = polys.slice(1);
  let cur = { ...polys[0], pts: polys[0].pts.map((p) => ({ ...p })) };
  const gaps = [];
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  while (left.length) {
    const h = cur.pts[0], t = cur.pts[cur.pts.length - 1];
    let best = null;
    left.forEach((p, idx) => {
      const a = p.pts[0], b = p.pts[p.pts.length - 1];
      for (const [dist, where, flip] of [[d(t, a), "tail", false], [d(t, b), "tail", true], [d(h, b), "head", false], [d(h, a), "head", true]])
        if (!best || dist < best.dist) best = { dist, where, flip, idx };
    });
    const p0 = left.splice(best.idx, 1)[0], p = best.flip ? rev(p0) : p0;
    if (best.where === "tail") {
      if (best.dist > 1e-3) gaps.push({ len: best.dist });
      cur.pts[cur.pts.length - 1].b = 0;
      cur.pts.push(...p.pts.slice(best.dist > 1e-3 ? 0 : 1).map((q) => ({ ...q })));
    } else {
      if (best.dist > 1e-3) gaps.push({ len: best.dist });
      const head = p.pts.map((q) => ({ ...q }));
      if (best.dist <= 1e-3) head.pop();
      head[head.length - 1].b = head[head.length - 1].b || 0;
      cur.pts = head.concat(cur.pts);
    }
  }
  return { poly: cur, gaps };
}

/* -------------------------------------------------------------------------
   Scrittori
   ------------------------------------------------------------------------- */

const f4 = (v) => (Math.round(v * 1e4) / 1e4).toFixed(4);

/**
 * Polilinee 3D in DXF R12 (AC1009): HEADER minimo + una POLYLINE con flag 8
 * per asse, coi suoi VERTEX (flag 32), ognuna sul suo layer. Coordinate al
 * decimo di millimetro. list = [{ pts: [{ x, y, z }], layer }].
 */
export function dxf3DPolylines(list) {
  const ln = [];
  const g = (c, v) => { ln.push(String(c), String(v)); };
  const layers = [...new Set(list.map((a) => a.layer))];
  g(0, "SECTION"); g(2, "HEADER"); g(9, "$ACADVER"); g(1, "AC1009"); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "TABLES");
  g(0, "TABLE"); g(2, "LAYER"); g(70, layers.length);
  layers.forEach((l, i) => { g(0, "LAYER"); g(2, l); g(70, 0); g(62, 1 + (i % 6)); g(6, "CONTINUOUS"); });
  g(0, "ENDTAB"); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "ENTITIES");
  for (const { pts, layer } of list) {
    g(0, "POLYLINE"); g(8, layer); g(66, 1); g(10, "0.0"); g(20, "0.0"); g(30, "0.0"); g(70, 8);
    for (const p of pts) { g(0, "VERTEX"); g(8, layer); g(10, f4(p.x)); g(20, f4(p.y)); g(30, f4(p.z)); g(70, 32); }
    g(0, "SEQEND"); g(8, layer);
  }
  g(0, "ENDSEC"); g(0, "EOF");
  return ln.join("\r\n") + "\r\n";
}
/** Una sola polilinea 3D (l'asse di un'opera). */
export function dxf3DPolyline(pts, { layer = "ASSE_3D" } = {}) { return dxf3DPolylines([{ pts, layer }]); }

/**
 * DXF R12 con le piante (0.11, scelta dell'utente: «DXF 2D della pianta», da riportare nel CAD):
 * una POLYLINE 2D per opera nel suo layer, vertici in coordinate assolute col bulge degli archi
 * (gruppo 42, come le LWPOLYLINE da cui vengono). list: [{ pts: [{ x, y, b }], layer }].
 */
export function dxfPolylines2D(list) {
  const ln = [];
  const g = (c, v) => { ln.push(String(c), String(v)); };
  const layers = [...new Set(list.map((a) => a.layer))];
  g(0, "SECTION"); g(2, "HEADER"); g(9, "$ACADVER"); g(1, "AC1009"); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "TABLES");
  g(0, "TABLE"); g(2, "LAYER"); g(70, layers.length);
  layers.forEach((l, i) => { g(0, "LAYER"); g(2, l); g(70, 0); g(62, 1 + (i % 6)); g(6, "CONTINUOUS"); });
  g(0, "ENDTAB"); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "ENTITIES");
  for (const { pts, layer } of list) {
    g(0, "POLYLINE"); g(8, layer); g(66, 1); g(10, "0.0"); g(20, "0.0"); g(30, "0.0"); g(70, 0);
    pts.forEach((p, i) => {
      g(0, "VERTEX"); g(8, layer); g(10, f4(p.x)); g(20, f4(p.y)); g(30, "0.0");
      if (i < pts.length - 1 && p.b) g(42, p.b.toFixed(9));
    });
    g(0, "SEQEND"); g(8, layer);
  }
  g(0, "ENDSEC"); g(0, "EOF");
  return ln.join("\r\n") + "\r\n";
}

/**
 * Nomi di layer validi in R12 per gli assi delle opere: lettere, cifre, $ - _,
 * al massimo 31 caratteri, tutti diversi. «Sud fosso VI02 TO02» → «ASSE_3D_SUD_FOSSO_VI02_TO02».
 */
export function dxfLayerNames(names, prefix = "ASSE_3D") {
  const seen = new Set();
  return names.map((n) => {
    const clean = String(n || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9$_-]+/g, "_").replace(/^_+|_+$/g, "");
    let base = (clean ? prefix + "_" + clean : prefix).slice(0, 31), out = base, k = 2;
    while (seen.has(out)) { const suf = "_" + k++; out = base.slice(0, 31 - suf.length) + suf; }
    seen.add(out);
    return out;
  });
}

const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const f6 = (v) => v.toFixed(6);
const ne = (x, y) => f6(y) + " " + f6(x);                // LandXML: Nord Est
const azimuth = (dx, dy) => { const a = Math.atan2(dx, dy); return a < 0 ? a + 2 * Math.PI : a; };   // da nord, orario

/**
 * PVI del profilo dall'asse 3D, togliendo quelli allineati (stessa
 * livelletta). Un salto verticale (due quote alla stessa progressiva) in
 * LandXML non si scrive: la quota a monte va 1 mm prima, quella a valle
 * resta sulla progressiva. Ritorna [{ s, z }].
 */
export function profilePVI(pts3d, eps = 1e-4, curves = []) {      // allineati entro 0,1 mm
  // raccordi parabolici (0.12): curves [{ p, z, L }] in progressiva di pianta. I punti dell'asse dentro un
  // raccordo (i suoi campioni e i capi) si tolgono; al loro posto il PVI col raccordo (L), che resta sempre
  let src = pts3d;
  if (curves.length) {
    const inside = (p) => curves.some((c) => p > c.p - c.L / 2 - 1e-6 && p < c.p + c.L / 2 + 1e-6);
    src = pts3d.filter((q) => !inside(q.p)).concat(curves.map((c) => ({ p: c.p, z: c.z, L: c.L }))).sort((a, b) => a.p - b.p);
  }
  const raw = [];
  for (const p of src) {
    const last = raw[raw.length - 1];
    if (last && p.p - last.s < 1e-6) {
      const prev = raw[raw.length - 2];
      if (!prev || last.s - 0.001 > prev.s + 1e-6) last.s -= 0.001; else raw.pop();
      raw.push({ s: p.p, z: p.z, L: p.L || 0 });
      continue;
    }
    raw.push({ s: p.p, z: p.z, L: p.L || 0 });
  }
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    if (i > 0 && i < raw.length - 1 && !(raw[i].L > 0)) {
      const a = out[out.length - 1], b = raw[i], c = raw[i + 1];
      const zLin = a.z + (c.z - a.z) * (b.s - a.s) / (c.s - a.s);
      if (Math.abs(zLin - b.z) <= eps) continue;
    }
    out.push(raw[i].L > 0 ? { s: raw[i].s, z: raw[i].z, L: raw[i].L } : { s: raw[i].s, z: raw[i].z });
  }
  return out;
}

/**
 * Segmenti verticali dai PVI (L > 0 = raccordo parabolico centrato sul PVI, come i
 * ParaCurve di LandXML): [{ s, L, z, g0, g1, t: "CONSTANTGRADIENT"|"PARABOLICARC" }],
 * la stessa catena del tool LandXML → IFC (lxVsegs).
 */
export function verticalSegments(pvi) {
  const out = [];
  if (pvi.length < 2) return out;
  let cur = pvi[0].s, curZ = pvi[0].z;
  for (let i = 1; i < pvi.length; i++) {
    const g = (pvi[i].z - pvi[i - 1].z) / ((pvi[i].s - pvi[i - 1].s) || 1), last = i === pvi.length - 1;
    let gN = g, Lc = 0;
    if (!last && pvi[i].L > 0) { gN = (pvi[i + 1].z - pvi[i].z) / ((pvi[i + 1].s - pvi[i].s) || 1); Lc = pvi[i].L; }
    const tEnd = pvi[i].s - Lc / 2;
    if (tEnd - cur > 1e-9) out.push({ s: cur, L: tEnd - cur, z: curZ, g0: g, g1: g, t: "CONSTANTGRADIENT" });
    curZ += g * (tEnd - cur); cur = tEnd;
    if (Lc > 0) { out.push({ s: cur, L: Lc, z: curZ, g0: g, g1: gN, t: "PARABOLICARC" }); curZ += (g + gN) / 2 * Lc; cur += Lc; }
    if (!(Lc > 0) || last) curZ = pvi[i].z;                 // sul PVI la quota esatta (niente somme che derivano)
  }
  return out;
}

/**
 * LandXML 1.2: un Alignment per asse con CoordGeom (Line / Curve dai lati
 * dell'asse in pianta) e Profile/ProfAlign coi PVI. Un asse solo ({ name,
 * axis, pvi }) o più (alignments: [{ name, axis, pvi }], nomi resi unici come
 * vuole lo schema). stamp = { date: "AAAA-MM-GG", time: "hh:mm:ss" }.
 */
export function landXML({ name, axis, pvi, alignments, stamp, app = "viewifc.com — Sviluppo profili" }) {
  const I = "        ";
  const list = alignments || [{ name, axis, pvi }];
  const seen = new Set();
  const body = [];
  for (const a of list) {
    let nm = String(a.name || "Asse"), k = 2;
    while (seen.has(nm)) nm = `${a.name} (${k++})`;
    seen.add(nm);
    const geo = [];
    for (const g of a.axis.segs) {
      if (g.t === "L") {
        geo.push(I + `<Line staStart="${f6(g.s0)}" dir="${f6(azimuth(g.ux, g.uy))}" length="${f6(g.len)}">`,
          I + `  <Start>${ne(g.x0, g.y0)}</Start>`, I + `  <End>${ne(g.x1, g.y1)}</End>`, I + "</Line>");
      } else {
        const dir = Math.sign(g.sweep), t0 = g.a0, t1 = g.a0 + g.sweep;
        const d0 = azimuth(-Math.sin(t0) * dir, Math.cos(t0) * dir), d1 = azimuth(-Math.sin(t1) * dir, Math.cos(t1) * dir);
        geo.push(I + `<Curve rot="${dir > 0 ? "ccw" : "cw"}" staStart="${f6(g.s0)}" dirStart="${f6(d0)}" dirEnd="${f6(d1)}" radius="${f6(g.r)}" length="${f6(g.len)}">`,
          I + `  <Start>${ne(g.x0, g.y0)}</Start>`, I + `  <Center>${ne(g.cx, g.cy)}</Center>`, I + `  <End>${ne(g.x1, g.y1)}</End>`, I + "</Curve>");
      }
    }
    const prof = a.pvi && a.pvi.length >= 2
      ? ["      <Profile>", `        <ProfAlign name="${xmlEsc(nm)}">`, ...a.pvi.map((p) => (p.L > 0 ? `          <ParaCurve length="${f6(p.L)}">${f6(p.s)} ${f6(p.z)}</ParaCurve>` : `          <PVI>${f6(p.s)} ${f6(p.z)}</PVI>`)), "        </ProfAlign>", "      </Profile>"]
      : [];
    body.push(`    <Alignment name="${xmlEsc(nm)}" staStart="0.000000" length="${f6(a.axis.length)}">`, "      <CoordGeom>", ...geo, "      </CoordGeom>", ...prof, "    </Alignment>");
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.landxml.org/schema/LandXML-1.2 http://www.landxml.org/schema/LandXML-1.2/LandXML-1.2.xsd" date="${stamp.date}" time="${stamp.time}" version="1.2">`,
    "  <Units>",
    '    <Metric areaUnit="squareMeter" linearUnit="meter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="HPA" angularUnit="radians" directionUnit="radians"/>',
    "  </Units>",
    `  <Application name="${xmlEsc(app)}" manufacturer="viewifc.com"/>`,
    "  <Alignments>",
    ...body,
    "  </Alignments>",
    "</LandXML>",
    "",
  ].join("\n");
}

/* -------------------------------------------------------------------------
   IFC 4x3 (IFC4X3_ADD2) del fosso
   Coordinate come il DTM di Revit dell'utente: l'origine (E, N arrotondati)
   sta nel placement dell'IfcSite, la geometria è in metri locali — i due file
   si federano senza conti in viewer, Navisworks e Revit. Niente
   IfcMapConversion (il sistema di riferimento dei disegni non è dichiarato).
   - IfcAlignment: rette e archi veri in pianta (IfcCompositeCurve +
     segmenti di progetto), livellette a pendenza costante fra i PVI
     (IfcGradientCurve). Curve madri canoniche (retta lungo +x) e la
     direzione nel placement del segmento. L'asse NON segue il sito: placement
     nell'origine del mondo e punti in coordinate assolute, perché c'è chi
     (il viewer) legge gli StartPoint come coordinate di mappa e ignora il
     placement — così torna in entrambi i casi.
   - Per ogni tratto: rivestimento = IfcCourse .PROTECTION., scavo =
     IfcEarthworksCut .CUT., riporto = IfcEarthworksFill .EMBANKMENT. (scelte
     dell'utente). Lo scavo è una sottrazione: lo schema vuole un elemento da
     forare (VoidsElements 1:1) → un IfcGeographicElement .TERRAIN. SENZA
     geometria ("terreno esistente": il DTM vero è il file dell'utente).
   - Geometria a mesh esplicita (IfcTriangulatedFaceSet), quantità nei Qto
     standard e progressive/sezione in un pset del tool.
   - Canale a U (inalveazione, 0.4 — scelte dell'utente): per tratto il canale
     = IfcPipeSegment .GUTTER. (U + muro di testa e dente del salto in fondo),
     magrone = IfcSlab .USERDEFINED. «Magrone», cuneo in misto cementato e
     rinterro = IfcEarthworksFill .BACKFILL. (materiali diversi), scavo come
     nel fosso. Il volume del canale sta nel pset (il Qto dei tubi non ha
     volumi): nei Qto la sezione lorda e netta.
   ------------------------------------------------------------------------- */
const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
/** GlobalId IFC (22 caratteri) da 16 byte casuali, o da rnd(i) → byte nei test. */
export function ifcGuid(rnd = null) {
  const b = new Uint8Array(16);
  if (rnd) for (let i = 0; i < 16; i++) b[i] = rnd(i) & 255;
  else if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const chunk = (v, n) => { let s = ""; for (let i = n - 1; i >= 0; i--) s += B64[Math.floor(v / 64 ** i) % 64]; return s; };
  let out = chunk(b[0], 2);
  for (let i = 1; i < 16; i += 3) out += chunk((b[i] << 16) + (b[i + 1] << 8) + b[i + 2], 4);
  return out;
}
/** Stringa STEP: apici raddoppiati, barre raddoppiate, fuori dall'ASCII \X2\hhhh\X0\ (ISO 10303-21). */
export function stepStr(s) {
  let out = "";
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (ch === "'") out += "''";
    else if (ch === "\\") out += "\\\\";
    else if (c >= 32 && c <= 126) out += ch;
    else { let h = ""; for (const u of ch.split("")) h += u.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0"); out += "\\X2\\" + h + "\\X0\\"; }
  }
  return "'" + out + "'";
}
/** Reale STEP: punto sempre presente, niente zeri in coda, niente −0. */
export function stepReal(x, dec = 6) {
  if (!Number.isFinite(x)) x = 0;
  let s = x.toFixed(dec);
  if (s.indexOf(".") < 0) s += ".";
  s = s.replace(/(\.\d*?)0+$/, "$1");
  return s === "-0." ? "0." : s;
}

/* -------------------------------------------------------------------------
   Pset configurabili (0.19.0) — col modulo comune tools/common/pset-core.js
   (lo stesso della Trazione elettrica). profile-io resta SENZA import (lo
   carica anche la Trazione elettrica per i DWG): qui ci sono solo i tipi di
   oggetto che ifcDitch scrive, i campi che ognuno ha e il modello di partenza
   (= il Pset fisso di prima: stesso nome, stesse proprietà, stesso ordine,
   stessi tipi IFC). La pagina passa job.pset = { resolve(kind, campi) →
   [{ name, props: [{ name, type, value }] }], write(sets, w, oggetti) } = le
   funzioni del modulo col modello del progetto; senza, ifcDitch scrive il
   modello di partenza con psetLocal (stesse righe di writeStep).
   ------------------------------------------------------------------------- */
/** i tipi di oggetto, a gruppi per l'editor: opera, terre, ponte */
export const PSET_GROUPS = {
  work: ["lining", "channel", "box", "pipe"],
  earth: ["cut", "fill", "emb", "backfill", "mix", "lean", "bed", "surround", "cover", "pfill", "restore"],
  bridge: ["bridge", "void"],
};
export const PSET_KINDS = Object.values(PSET_GROUPS).flat();
const PK_PART = PSET_KINDS.filter((k) => k !== "bridge");                // gli oggetti di un tratto (lo spazio del ponte compreso)
const PK_WORK = PSET_GROUPS.work, PK_CH = ["channel", "box"];
/** i campi che un modello può usare: tipi di oggetto che li hanno e tipo IFC proposto */
export const PSET_FIELDS = [
  { key: "work", kinds: PSET_KINDS, type: "label" }, { key: "part", kinds: PK_PART, type: "label" },
  { key: "p0", kinds: PSET_KINDS, type: "length" }, { key: "p1", kinds: PSET_KINDS, type: "length" }, { key: "length", kinds: PSET_KINDS, type: "length" },
  { key: "vol", kinds: PK_PART, type: "volume" }, { key: "blend", kinds: PK_PART.filter((k) => k !== "void"), type: "label" },
  { key: "bridge", kinds: PK_PART, type: "label" }, { key: "hMax", kinds: ["bridge"], type: "length" },
  { key: "section", kinds: PK_WORK, type: "label" }, { key: "ref", kinds: [...PK_CH, "pipe"], type: "label" },
  { key: "b", kinds: ["lining"], type: "length" }, { key: "h", kinds: ["lining"], type: "length" }, { key: "m", kinds: ["lining"], type: "ratio" }, { key: "t", kinds: ["lining"], type: "length" },
  { key: "berm", kinds: ["lining", ...PK_CH, "emb"], type: "length" }, { key: "cutSlope", kinds: ["lining", ...PK_CH], type: "ratio" }, { key: "fillSlope", kinds: ["lining", "emb"], type: "ratio" },
  { key: "B", kinds: PK_CH, type: "length" }, { key: "H", kinds: PK_CH, type: "length" }, { key: "tw", kinds: PK_CH, type: "length" }, { key: "ts", kinds: PK_CH, type: "length" },
  { key: "tt", kinds: ["box"], type: "length" }, { key: "coverB", kinds: ["box"], type: "length" }, { key: "mW", kinds: PK_CH, type: "ratio" }, { key: "ch", kinds: PK_CH, type: "length" },
  { key: "tm", kinds: PK_CH, type: "length" }, { key: "backSlope", kinds: PK_CH, type: "ratio" }, { key: "hw", kinds: PK_CH, type: "length" }, { key: "key", kinds: PK_CH, type: "length" },
  { key: "drop", kinds: PK_CH, type: "length" },
  { key: "pipeMat", kinds: ["pipe"], type: "label" }, { key: "norm", kinds: ["pipe"], type: "label" }, { key: "dn", kinds: ["pipe"], type: "label" },
  { key: "De", kinds: ["pipe"], type: "length" }, { key: "s", kinds: ["pipe"], type: "length" }, { key: "Di", kinds: ["pipe"], type: "length" },
  { key: "width", kinds: ["cut"], type: "length" }, { key: "bedT", kinds: ["cut"], type: "length" }, { key: "coverT", kinds: ["cut"], type: "length" }, { key: "restoreT", kinds: ["cut"], type: "length" },
  { key: "wallsV", kinds: ["cut"], type: "length" }, { key: "wallsS", kinds: ["cut"], type: "length" }, { key: "shore", kinds: ["cut"], type: "area" },
  { key: "embLen", kinds: ["emb"], type: "length" },
];
/** il volume di ogni oggetto del tratto (chiave in part.vol) */
const PSET_VOL = { lining: "lining", channel: "lining", box: "lining", pipe: "pipe", cut: "cut", fill: "fill", emb: "emb", backfill: "fill", mix: "mix", lean: "lean",
  bed: "bed", surround: "surround", cover: "cover", pfill: "fill", restore: "restore", void: "void" };
/**
 * I valori dei campi di un oggetto: kind (PSET_KINDS), w = opera ({ name, section }), part = il tratto come lo
 * riceve ifcDitch (nome senza l'opera davanti) o, per kind «bridge», il ponte ({ p0, p1, length, hMax }).
 * I valori che il Pset fisso scriveva sempre ci sono sempre (0 se mancano), quelli facoltativi solo se servono.
 */
export function psetFields(kind, w, part, lb = {}) {
  const fin = (x) => (Number.isFinite(x) ? x : 0);
  if (kind === "bridge") return { work: w.name || "", p0: fin(part.p0), p1: fin(part.p1), length: fin(part.length), hMax: Number.isFinite(part.hMax) ? part.hMax : null };
  const sec = part.section || w.section || {}, vol = part.vol || {};
  const f = { work: w.name || "", part: part.name || "", p0: fin(part.p0), p1: fin(part.p1), length: fin(part.length), vol: fin(vol[PSET_VOL[kind]]),
    blend: part.blendNote || null, bridge: part.bridge ? part.bridge.name || "" : null };
  if (kind === "void") return f;
  if (kind === "lining") {
    Object.assign(f, { section: lb.sectionName || "Fosso trapezio", b: fin(sec.b), h: fin(sec.h), m: fin(sec.m), t: fin(sec.t), berm: fin(sec.berm), cutSlope: fin(sec.cut), fillSlope: fin(sec.fill) });
  } else if (kind === "channel" || kind === "box") {
    const box = kind === "box", m = sec.m || 0, ch = sec.ch || 0;
    Object.assign(f, { section: box ? lb.boxName || "Scatolare" : lb.channelName || "Canale a U", B: fin(sec.B), H: fin(sec.H), tw: fin(sec.tw), ts: fin(sec.ts),
      tt: box ? sec.tt || 0 : null, coverB: box ? sec.cover || 0 : null, mW: m > 0 ? m : null, ch: ch > 0 ? ch : null, tm: fin(sec.tm), berm: fin(sec.berm),
      cutSlope: fin(sec.cut), backSlope: fin(sec.fill), hw: fin(sec.hw), key: fin(sec.key),
      ref: sec.ref === "top" ? (box ? lb.refTopB || "Estradosso della soletta" : lb.refTop || "Cielo") : sec.ref === "base" ? lb.refBase || "Piano di posa" : lb.refInvert || "Fondo interno",
      drop: part.drops && part.drops.length ? fin(part.drops[0].dz) : null });
  } else if (kind === "pipe") {
    Object.assign(f, { section: lb.pipeName || "Tubo circolare", pipeMat: sec.matName || sec.mat || "", norm: sec.norm || null, dn: String(sec.dn), De: fin(sec.De), s: fin(sec.s), Di: fin(sec.De - 2 * sec.s),
      ref: sec.ref === "axis" ? lb.refAxis || "Asse del tubo" : sec.ref === "bottom" ? lb.refBottom || "Generatrice inferiore esterna" : sec.ref === "trench" ? lb.refTrench || "Fondo scavo" : lb.refInvert || "Fondo interno" });
  } else if (kind === "cut" && sec.type === "pipe") {                     // scavo a trincea del tubo
    Object.assign(f, { width: fin(part.width), bedT: sec.bed != null ? sec.bed : 0.1 + sec.dn / 10000, coverT: fin(sec.cover), restoreT: sec.restore > 0 ? sec.restore : null,
      wallsV: part.walls ? fin(part.walls.vertical) : 0, wallsS: part.walls ? fin(part.walls.slope) : 0, shore: fin(part.shore) });
  } else if (kind === "emb") {
    Object.assign(f, { berm: sec.berm != null ? sec.berm : 0.5, fillSlope: sec.bank || 1.5, embLen: (part.bank || []).reduce((a, r) => a + r.p1 - r.p0, 0) });
  }
  return f;
}
/** il modello di partenza = il Pset fisso di prima (nomi delle proprietà nella lingua della pagina, da lb) */
export function psetDefault(lb = {}) {
  const P = (key, name) => ({ name, src: "field", key, type: PSET_FIELDS.find((x) => x.key === key).type });
  const work = P("work", lb.work || "Opera"), p0 = P("p0", lb.p0 || "Progressiva iniziale"), p1 = P("p1", lb.p1 || "Progressiva finale"), len = P("length", lb.length || "Lunghezza");
  const common = [work, p0, p1, len, P("blend", lb.blend || "Raccordo")];
  const ch = (box) => [...common, P("section", lb.section || "Sezione"), P("B", lb.B || "Larghezza interna"), P("H", lb.H || "Altezza interna"), P("tw", lb.tw || "Spessore pareti"),
    box ? P("ts", lb.tsB || "Spessore platea") : P("ts", lb.ts || "Spessore soletta"), ...(box ? [P("tt", lb.tt || "Spessore soletta superiore"), P("coverB", lb.coverB || "Ricoprimento minimo")] : []),
    P("mW", lb.mW || "Scarpa delle pareti"), P("ch", lb.ch || "Smussi"), P("tm", lb.tm || "Spessore magrone"), P("berm", lb.berm || "Banchina"),
    P("cutSlope", lb.cutSlope || "Scarpa in sterro"), P("backSlope", lb.backSlope || "Scarpa del rinterro"), P("hw", lb.hw || "Muro di testa"), P("key", lb.key || "Dente"),
    P("ref", lb.ref || "Linea del profilo"), P("drop", lb.drop || "Salto"), P("vol", lb.volume || "Volume calcestruzzo")];
  const name = lb.pset || "ViewIFC_SviluppoProfili";
  return { v: 1, sets: [
    { name, kinds: ["lining"], props: [...common, P("section", lb.section || "Sezione"), P("b", lb.b || "Fondo"), P("h", lb.h || "Altezza"), P("m", lb.m || "Scarpa sponde"),
      P("t", lb.t || "Spessore rivestimento"), P("berm", lb.berm || "Banchina"), P("cutSlope", lb.cutSlope || "Scarpa in sterro"), P("fillSlope", lb.fillSlope || "Scarpa in riporto")] },
    { name, kinds: ["channel"], props: ch(false) },
    { name, kinds: ["box"], props: ch(true) },
    { name, kinds: ["pipe"], props: [...common, P("section", lb.section || "Sezione"), P("pipeMat", lb.pipeMat || "Materiale"), P("norm", lb.norm || "Norma"), P("dn", lb.dn || "DN"),
      P("De", lb.De || "Diametro esterno"), P("s", lb.s || "Spessore"), P("Di", lb.Di || "Diametro interno"), P("ref", lb.ref || "Linea del profilo")] },
    { name, kinds: ["cut"], props: [...common, P("width", lb.width || "Larghezza al fondo"), P("bedT", lb.bed || "Letto di posa"), P("coverT", lb.cover || "Ricoprimento sopra l'estradosso"),
      P("restoreT", lb.restore || "Ripristino"), P("wallsV", lb.wallsV || "Pareti verticali"), P("wallsS", lb.wallsS || "Pareti a scarpa"), P("shore", lb.shore || "Pareti da blindare")] },
    { name, kinds: ["emb"], props: [...common, P("berm", lb.berm || "Banchina"), P("fillSlope", lb.fillSlope || "Scarpa in riporto"), P("embLen", lb.embLen || "Lunghezza in rilevato")] },
    { name, kinds: ["fill", "backfill", "mix", "lean", "bed", "surround", "cover", "pfill", "restore"], props: common },
    { name, kinds: ["bridge"], props: [work, p0, p1, len, P("hMax", lb.bridgeH || "Altezza massima sul terreno")] },
    { name, kinds: ["void"], props: [work, P("bridge", lb.bridge || "Ponte"), p0, p1, len] },
  ] };
}
/* senza il modulo (Node, chiamanti vecchi): il modello di partenza risolto e scritto come pset-core
   (resolve + writeStep: proprietà vuote saltate, stesse righe) — solo campi, solo i tipi che usa */
const PSET_IFC = { label: "IFCLABEL", length: "IFCLENGTHMEASURE", area: "IFCAREAMEASURE", volume: "IFCVOLUMEMEASURE", ratio: "IFCPOSITIVERATIOMEASURE" };
const psetLocal = {
  resolve(tpl, kind, f) {
    const out = [];
    for (const s of tpl.sets) {
      if (!s.kinds.includes(kind)) continue;
      const props = s.props.map((p) => ({ name: p.name, type: p.type, value: f[p.key] })).filter((p) => (typeof p.value === "number" ? Number.isFinite(p.value) : p.value != null && String(p.value).trim() !== ""));
      if (props.length) out.push({ name: s.name, props });
    }
    return out;
  },
  write(sets, w, targets) {
    for (const s of sets) {
      const ps = s.props.map((p) => w.e(`IFCPROPERTYSINGLEVALUE(${w.S(p.name)},$,${PSET_IFC[p.type]}(${typeof p.value === "number" ? w.R(p.value, 6) : w.S(String(p.value).trim())}),$)`));
      const ref = w.e(`IFCPROPERTYSET(${w.G()},${w.oh},${w.S(s.name)},$,(${ps.join(",")}))`);
      w.e(`IFCRELDEFINESBYPROPERTIES(${w.G()},${w.oh},$,$,(${targets.join(",")}),${ref})`);
    }
  },
};

/**
 * job = {
 *   name (progetto), origin: { x, y } (E, N dell'IfcSite),
 *   works: [{ name, axis (planAxis), pvi [{ s, z }], section: { b, h, m, t, berm, cut, fill } (fosso)
 *               o { type: "channel", B, H, tw, ts, tm, om, se, cut, berm, fill, hw, key, wedge, ref } (canale),
 *             parts: [{ name, p0, p1, length, mesh: { lining, cut, fill (+ lean, mix) } (coordinate locali),
 *                       vol: { lining, cut, fill (+ lean, mix) }, drops? [{ dz }],
 *                       section? (0.9: la sezione del tratto, se diversa da quella dell'opera; scatolare =
 *                       { type: "box", …canale, tt, ch, cover } → IfcPipeSegment .CULVERT.), blendNote? (raccordo),
 *                       bridge? (0.15: tratto a ponte { id, name, p0, p1, length, hMax } — senza terre, mesh.void = spazio
 *                       riservato sotto l'opera → IfcBridge col tratto dentro e un IfcBuildingElementProxy .PROVISIONFORSPACE.) }] }]
 *     — oppure un'opera sola coi campi axis, pvi, section, parts direttamente nel job (nome = name);
 *   labels: { … nomi dei pset/proprietà nella lingua della pagina },
 *   pset?: { resolve(kind, campi), write(sets, w, oggetti) } (0.19.0: il modello Pset del progetto col modulo
 *     comune; senza = il modello di partenza psetDefault(labels), lo stesso Pset fisso di prima),
 *   app: { name, version }, date (Date), guid?: () => stringa (test)
 * } → testo STEP. Un IFC unico per tutte le opere (scelta dell'utente): un
 * IfcAlignment per opera, i tratti col nome dell'opera davanti e la proprietà
 * «Opera» nel pset; tutti gli scavi forano lo stesso terreno.
 */
export function ifcDitch(job) {
  const L = [];
  let id = 0;
  const e = (s) => { L.push("#" + ++id + "=" + s + ";"); return "#" + id; };
  const G = () => "'" + (job.guid ? job.guid() : ifcGuid()) + "'";
  const R = (x, d = 6) => stepReal(x, d), S = stepStr, lb = job.labels || {};
  const O = job.origin || { x: 0, y: 0 };
  const date = job.date || new Date();
  const works = job.works || [{ name: job.name, axis: job.axis, pvi: job.pvi, section: job.section, parts: job.parts }];
  // --- progetto
  const org = e(`IFCORGANIZATION($,'viewifc.com',$,$,$)`);
  const pao = e(`IFCPERSONANDORGANIZATION(${e("IFCPERSON($,$,$,$,$,$,$,$)")},${org},$)`);
  const app = e(`IFCAPPLICATION(${org},${S(job.app.version)},${S(job.app.name)},'viewifc-profile-sweep')`);
  const oh = e(`IFCOWNERHISTORY(${pao},${app},$,.ADDED.,$,$,$,${Math.floor(date.getTime() / 1000)})`);
  const U = [e("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"), e("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)"), e("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)"), e("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")];
  const ua = e(`IFCUNITASSIGNMENT((${U.join(",")}))`);
  const o3 = e("IFCCARTESIANPOINT((0.,0.,0.))");
  const wcs = e(`IFCAXIS2PLACEMENT3D(${o3},${e("IFCDIRECTION((0.,0.,1.))")},${e("IFCDIRECTION((1.,0.,0.))")})`);
  const ctx = e(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${wcs},$)`);
  const body = e(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const axisCtx = e(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const proj = e(`IFCPROJECT(${G()},${oh},${S(job.name)},$,$,$,$,(${ctx}),${ua})`);
  const sitePl = e(`IFCLOCALPLACEMENT($,${e(`IFCAXIS2PLACEMENT3D(${e(`IFCCARTESIANPOINT((${R(O.x, 4)},${R(O.y, 4)},0.))`)},$,$)`)})`);
  const site = e(`IFCSITE(${G()},${oh},${S(lb.site || "Sito")},$,$,${sitePl},$,$,.ELEMENT.,$,$,0.,$,$)`);
  e(`IFCRELAGGREGATES(${G()},${oh},$,$,${proj},(${site}))`);
  const here = () => e(`IFCLOCALPLACEMENT(${sitePl},${e(`IFCAXIS2PLACEMENT3D(${o3},$,$)`)})`);
  const contained = [];

  // --- asse: IfcAlignment in coordinate ASSOLUTE (E, N), placement nell'origine del mondo:
  //     chi legge gli StartPoint come coordinate di mappa (il viewer) e chi applica il
  //     placement trovano lo stesso asse, sopra le mesh (relative al sito)
  const P2 = (x, y) => e(`IFCCARTESIANPOINT((${R(x)},${R(y)}))`);
  const D2 = (a) => e(`IFCDIRECTION((${R(Math.cos(a), 12)},${R(Math.sin(a), 12)}))`);
  const dirAt = (g, end) => (g.t === "L" ? Math.atan2(g.uy, g.ux) : g.a0 + (end ? g.sweep : 0) + Math.sign(g.sweep) * Math.PI / 2);
  for (const w of works) {
    const ax = w.axis;
    const alnPl = e(`IFCLOCALPLACEMENT($,${e(`IFCAXIS2PLACEMENT3D(${o3},$,$)`)})`);   // uno per asse
    const hCurve = [], hBiz = [];
    ax.segs.forEach((g, i) => {
      const next = ax.segs[i + 1];
      const kink = next ? Math.abs(Math.atan2(Math.sin(dirAt(next, false) - dirAt(g, true)), Math.cos(dirAt(next, false) - dirAt(g, true)))) : 0;
      const trans = !next ? ".DISCONTINUOUS." : kink < 1e-6 ? ".CONTSAMEGRADIENT." : ".CONTINUOUS.";       // polilinea con angoli: solo continuità di posizione
      if (g.t === "L") {
        const th = Math.atan2(g.uy, g.ux);
        const line = e(`IFCLINE(${e("IFCCARTESIANPOINT((0.,0.))")},${e(`IFCVECTOR(${e("IFCDIRECTION((1.,0.))")},1.)`)})`);
        hCurve.push(e(`IFCCURVESEGMENT(${trans},${e(`IFCAXIS2PLACEMENT2D(${P2(g.x0, g.y0)},${D2(th)})`)},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(${R(g.len)}),${line})`));
        hBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'H${i + 1}',$,$,$,$,${e(`IFCALIGNMENTHORIZONTALSEGMENT($,$,${P2(g.x0, g.y0)},${R(th, 12)},0.,0.,${R(g.len)},$,.LINE.)`)})`));
      } else {
        const sgn = Math.sign(g.sweep), th = g.a0 + sgn * Math.PI / 2;           // tangente all'inizio dell'arco
        const circle = e(`IFCCIRCLE(${e(`IFCAXIS2PLACEMENT2D(${e(`IFCCARTESIANPOINT((0.,${R(sgn * g.r)}))`)},${e(`IFCDIRECTION((0.,${sgn > 0 ? "-1." : "1."}))`)})`)},${R(g.r)})`);
        hCurve.push(e(`IFCCURVESEGMENT(${trans},${e(`IFCAXIS2PLACEMENT2D(${P2(g.x0, g.y0)},${D2(th)})`)},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(${R(sgn * g.len)}),${circle})`));
        hBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'H${i + 1}',$,$,$,$,${e(`IFCALIGNMENTHORIZONTALSEGMENT($,$,${P2(g.x0, g.y0)},${R(th, 12)},${R(sgn * g.r)},${R(sgn * g.r)},${R(g.len)},$,.CIRCULARARC.)`)})`));
      }
    });
    const comp = e(`IFCCOMPOSITECURVE((${hCurve.join(",")}),.F.)`);
    const reps = [e(`IFCSHAPEREPRESENTATION(${axisCtx},'FootPrint','Curve2D',(${comp}))`)];
    const pvi = w.pvi || [];
    const vCurve = [], vBiz = [];
    if (pvi.some((p) => p.L > 0)) {
      // raccordi parabolici (0.12): la forma del tool LandXML → IFC (verificata col kernel di IfcOpenShell: in ADD2
      // l'IfcCurveSegment ri-ancora la curva madre su Location/RefDirection) — parabola = IfcPolynomialCurve (0, g0, c2)
      const vs = verticalSegments(pvi);
      vs.forEach((v, i) => {
        const n = Math.hypot(1, v.g0), nx = vs[i + 1];
        const trans = !nx ? ".DISCONTINUOUS." : Math.abs(nx.g0 - v.g1) < 1e-9 ? ".CONTSAMEGRADIENT." : ".CONTINUOUS.";
        const pl = e(`IFCAXIS2PLACEMENT2D(${e(`IFCCARTESIANPOINT((${R(v.s)},${R(v.z)}))`)},${e(`IFCDIRECTION((${R(1 / n, 12)},${R(v.g0 / n, 12)}))`)})`);
        if (v.t === "PARABOLICARC") {
          const c2 = (v.g1 - v.g0) / (2 * v.L);
          const par = e(`IFCPOLYNOMIALCURVE(${e(`IFCAXIS2PLACEMENT2D(${e("IFCCARTESIANPOINT((0.,0.))")},${e("IFCDIRECTION((1.,0.))")})`)},(0.,1.),(0.,${R(v.g0, 9)},${R(c2, 12)}),$)`);
          vCurve.push(e(`IFCCURVESEGMENT(${trans},${pl},IFCPARAMETERVALUE(0.),IFCPARAMETERVALUE(${R(v.L)}),${par})`));
          vBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'V${i + 1}',$,$,$,$,${e(`IFCALIGNMENTVERTICALSEGMENT($,$,${R(v.s)},${R(v.L)},${R(v.z)},${R(v.g0, 9)},${R(v.g1, 9)},${R(v.L / (v.g1 - v.g0))},.PARABOLICARC.)`)})`));
        } else {
          const line = e(`IFCLINE(${e("IFCCARTESIANPOINT((0.,0.))")},${e(`IFCVECTOR(${e("IFCDIRECTION((1.,0.))")},1.)`)})`);
          vCurve.push(e(`IFCCURVESEGMENT(${trans},${pl},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(${R(v.L * n)}),${line})`));
          vBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'V${i + 1}',$,$,$,$,${e(`IFCALIGNMENTVERTICALSEGMENT($,$,${R(v.s)},${R(v.L)},${R(v.z)},${R(v.g0, 9)},${R(v.g0, 9)},$,.CONSTANTGRADIENT.)`)})`));
        }
      });
    } else for (let i = 0; i + 1 < pvi.length; i++) {
      const a = pvi[i], b = pvi[i + 1], Lh = b.s - a.s;
      if (!(Lh > 0)) continue;
      const g = (b.z - a.z) / Lh, n = Math.hypot(1, g), last = i + 2 === pvi.length;
      const line = e(`IFCLINE(${e("IFCCARTESIANPOINT((0.,0.))")},${e(`IFCVECTOR(${e("IFCDIRECTION((1.,0.))")},1.)`)})`);
      const pl = e(`IFCAXIS2PLACEMENT2D(${e(`IFCCARTESIANPOINT((${R(a.s)},${R(a.z)}))`)},${e(`IFCDIRECTION((${R(1 / n, 12)},${R(g / n, 12)}))`)})`);
      vCurve.push(e(`IFCCURVESEGMENT(${last ? ".DISCONTINUOUS." : ".CONTINUOUS."},${pl},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(${R(Lh * n)}),${line})`));
      vBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'V${i + 1}',$,$,$,$,${e(`IFCALIGNMENTVERTICALSEGMENT($,$,${R(a.s)},${R(Lh)},${R(a.z)},${R(g, 9)},${R(g, 9)},$,.CONSTANTGRADIENT.)`)})`));
    }
    if (vCurve.length) reps.push(e(`IFCSHAPEREPRESENTATION(${axisCtx},'Axis','Curve3D',(${e(`IFCGRADIENTCURVE((${vCurve.join(",")}),.F.,${comp},$)`)}))`));
    const align = e(`IFCALIGNMENT(${G()},${oh},${S(w.name)},$,$,${alnPl},${e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${reps.join(",")}))`)},$)`);
    const hor = e(`IFCALIGNMENTHORIZONTAL(${G()},${oh},$,$,$,$,$)`);
    e(`IFCRELNESTS(${G()},${oh},$,$,${hor},(${hBiz.join(",")}))`);
    const nested = [hor];
    if (vBiz.length) { const ver = e(`IFCALIGNMENTVERTICAL(${G()},${oh},$,$,$,$,$)`); e(`IFCRELNESTS(${G()},${oh},$,$,${ver},(${vBiz.join(",")}))`); nested.push(ver); }
    e(`IFCRELNESTS(${G()},${oh},$,$,${align},(${nested.join(",")}))`);
    contained.push(align);
  }

  // --- stili, materiale, terreno da forare
  const style = (rgb, name, tr = 0) => {
    const c = e(`IFCCOLOURRGB($,${R(rgb[0], 3)},${R(rgb[1], 3)},${R(rgb[2], 3)})`);
    return e(`IFCSURFACESTYLE(${S(name)},.BOTH.,(${e(`IFCSURFACESTYLESHADING(${c},${R(tr, 2)})`)}))`);
  };
  const stLin = style([0.72, 0.72, 0.7], lb.lining || "cls"), stCut = style([0.66, 0.5, 0.33], lb.cut || "scavo", 0.5), stFill = style([0.55, 0.62, 0.4], lb.fill || "riporto", 0.4);
  // la sezione di un tratto: la sua (opere con sezioni diverse, 0.9) o quella dell'opera
  const secOf = (w, p) => p.section || w.section;
  const anyCh = works.some((w) => w.parts.some((p) => { const s = secOf(w, p); return s && (s.type === "channel" || s.type === "box"); }));
  const stLean = anyCh ? style([0.84, 0.84, 0.8], lb.lean || "magrone") : null, stMix = anyCh ? style([0.62, 0.58, 0.5], lb.mix || "misto cementato") : null;
  const stBack = anyCh ? style([0.78, 0.68, 0.48], lb.backfill || "rinterro", 0.4) : null;
  const terrain = e(`IFCGEOGRAPHICELEMENT(${G()},${oh},${S(lb.terrain || "Terreno esistente")},$,$,${here()},$,$,.TERRAIN.)`);
  contained.push(terrain);
  const shape = (m, st) => {
    const n = m.positions.length / 3, pts = new Array(n), idx = new Array(m.index.length / 3);
    for (let i = 0; i < n; i++) pts[i] = `(${R(m.positions[3 * i], 4)},${R(m.positions[3 * i + 1], 4)},${R(m.positions[3 * i + 2], 4)})`;
    for (let t = 0; t < m.index.length; t += 3) idx[t / 3] = `(${m.index[t] + 1},${m.index[t + 1] + 1},${m.index[t + 2] + 1})`;
    const item = e(`IFCTRIANGULATEDFACESET(${e(`IFCCARTESIANPOINTLIST3D((${pts.join(",")}),$)`)},$,.T.,(${idx.join(",")}),$)`);
    e(`IFCSTYLEDITEM(${item},(${st}),$)`);
    return e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${e(`IFCSHAPEREPRESENTATION(${body},'Body','Tessellation',(${item}))`)}))`);
  };
  // Pset (0.19.0): il modello del progetto dalla pagina (job.pset, modulo comune) o quello di partenza;
  // i numeri al decimo di millimetro come prima
  const PT = job.pset || (() => { const tpl = psetDefault(lb); return { resolve: (k, f) => psetLocal.resolve(tpl, k, f), write: psetLocal.write }; })();
  const psw = { e, G, S, R: (x) => R(x, 4), oh };
  const pset = (target, kind, w, part) => PT.write(PT.resolve(kind, psetFields(kind, w, part, lb)), psw, [target]);
  const qto = (target, name, list) => {
    const qs = list.map(([t, n, v]) => e(`${t}(${S(n)},$,$,${R(v, 4)},$)`));
    e(`IFCRELDEFINESBYPROPERTIES(${G()},${oh},$,$,(${target}),${e(`IFCELEMENTQUANTITY(${G()},${oh},${S(name)},$,$,(${qs.join(",")}))`)})`);
  };
  const courses = [], pipes = [], slabs = [], mixes = [], backs = [], mcsCourses = [];
  // tubo in trincea: colore e materiale del tubo per catalogo, uno stile per strato (creati solo se servono)
  const pipeMats = [], layerMats = {}, styles = {};
  const once = (k, make) => styles[k] || (styles[k] = make());
  const PIPE_RGB = { pvc: [0.78, 0.42, 0.22], pe: [0.22, 0.22, 0.22], cls: [0.72, 0.72, 0.7], ghisa: [0.3, 0.3, 0.33], acciaio: [0.45, 0.5, 0.56] };
  const LAYER_RGB = { bed: [0.86, 0.8, 0.6], surround: [0.9, 0.85, 0.68], cover: [0.82, 0.76, 0.58], fill: [0.78, 0.68, 0.48], restore: [0.3, 0.3, 0.3] };
  const pipeStyle = (mat) => once("pipe:" + mat, () => style(PIPE_RGB[mat] || [0.6, 0.6, 0.6], lb.pipe || "tubo"));
  const layerStyle = (k) => once("layer:" + k, () => style(LAYER_RGB[k], k, k === "restore" ? 0 : 0.4));
  const stMcs = () => once("mcs", () => style([0.56, 0.54, 0.5], lb.mcsMat || "Misto cemento-sassi"));   // rivestimento del fosso (0.25)
  const bridges = new Map();
  const bridgeOf = (w, part) => {
    const key = (w.name || "") + "\u0000" + part.bridge.id;
    if (!bridges.has(key)) {
      const br = part.bridge, name = (w.name ? w.name + " - " : "") + (br.name || lb.bridge || "Ponte");
      const ent = e(`IFCBRIDGE(${G()},${oh},${S(name)},${S(lb.bridgeNote || "Da progettare: segnaposto")},$,${here()},$,$,.ELEMENT.,.NOTDEFINED.)`);
      pset(ent, "bridge", w, br);
      bridges.set(key, { ent, list: [] });
    }
    return bridges.get(key);
  };
  for (const w of works) for (const part0 of w.parts) {
    const sec = secOf(w, part0), part = { ...part0, name: (w.name ? w.name + " - " : "") + part0.name };
    const put = (x) => { if (part.bridge) bridgeOf(w, part).list.push(x); else contained.push(x); };
    if (part.bridge && part.mesh.void && part.mesh.void.index.length) {      // lo spazio riservato al ponte (0.15)
      const v = e(`IFCBUILDINGELEMENTPROXY(${G()},${oh},${S(part.name + " - " + (lb.bridgeSpace || "spazio riservato al ponte"))},$,${S(lb.bridgeSpaceType || "Spazio riservato al ponte")},${here()},${shape(part.mesh.void, once("void", () => style([0.45, 0.66, 0.9], lb.bridgeSpace || "spazio riservato al ponte", 0.6)))},$,.PROVISIONFORSPACE.)`);
      put(v);
      pset(v, "void", w, part0);
      qto(v, "Qto_BuildingElementProxyQuantities", [["IFCQUANTITYVOLUME", "NetVolume", part.vol.void || 0]]);
    }
    const ps = (target, kind) => pset(target, kind, w, part0);
    if (sec.type === "pipe") {
      // tubo in trincea: IfcPipeSegment rigido, strati IfcEarthworksFill, ripristino IfcCourse, scavo a trincea
      const Di = sec.De - 2 * sec.s;
      const p = e(`IFCPIPESEGMENT(${G()},${oh},${S(part.name + " - " + (lb.pipe || "tubo"))},$,$,${here()},${shape(part.mesh.pipe, pipeStyle(sec.mat))},$,.RIGIDSEGMENT.)`);
      put(p); pipeMats.push([p, sec]);
      ps(p, "pipe");
      qto(p, "Qto_PipeSegmentBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYAREA", "GrossCrossSectionArea", Math.PI * sec.De ** 2 / 4], ["IFCQUANTITYAREA", "NetCrossSectionArea", Math.PI * (sec.De ** 2 - Di ** 2) / 4]]);
      for (const [key, name, mname] of [["bed", lb.bedL || "letto di posa", lb.bedMat || "Materiale del letto di posa"], ["surround", lb.surround || "rinfianco", lb.surroundMat || "Materiale di rinfianco"],
        ["cover", lb.coverL || "ricoprimento", lb.coverMat || "Materiale di ricoprimento"], ["fill", lb.backfill || "reinterro", lb.fillMat || "Materiale di reinterro"]]) {
        if (!(part.vol[key] > 0.01) || !part.mesh[key] || !part.mesh[key].index.length) continue;
        const f = e(`IFCEARTHWORKSFILL(${G()},${oh},${S(part.name + " - " + name)},$,$,${here()},${shape(part.mesh[key], layerStyle(key))},$,.BACKFILL.)`);
        put(f); (layerMats[mname] ||= []).push(f);
        ps(f, key === "fill" ? "pfill" : key);
        qto(f, "Qto_EarthworksFillBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "CompactedVolume", part.vol[key]]]);
      }
      if (part.vol.restore > 0.01 && part.mesh.restore && part.mesh.restore.index.length) {
        const c = e(`IFCCOURSE(${G()},${oh},${S(part.name + " - " + (lb.restoreL || "ripristino"))},$,$,${here()},${shape(part.mesh.restore, layerStyle("restore"))},$,.PAVEMENT.)`);
        put(c);
        ps(c, "restore");
        qto(c, "Qto_CourseBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYLENGTH", "Thickness", sec.restore], ["IFCQUANTITYVOLUME", "Volume", part.vol.restore]]);
      }
      if (part.vol.emb > 0.01 && part.mesh.emb && part.mesh.emb.index.length) {      // rilevato di protezione dove il tubo esce dal terreno (0.7.1)
        const f = e(`IFCEARTHWORKSFILL(${G()},${oh},${S(part.name + " - " + (lb.emb || "rilevato"))},$,$,${here()},${shape(part.mesh.emb, stFill)},$,.EMBANKMENT.)`);
        put(f); (layerMats[lb.embMat || "Materiale per rilevato"] ||= []).push(f);
        ps(f, "emb");
        qto(f, "Qto_EarthworksFillBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "CompactedVolume", part.vol.emb]]);
      }
      if (part.vol.cut > 0.01 && part.mesh.cut.index.length) {
        const k = e(`IFCEARTHWORKSCUT(${G()},${oh},${S(part.name + " - " + (lb.cut || "scavo"))},$,$,${here()},${shape(part.mesh.cut, stCut)},$,.TRENCH.)`);
        e(`IFCRELVOIDSELEMENT(${G()},${oh},$,$,${terrain},${k})`);
        ps(k, "cut");
        qto(k, "Qto_EarthworksCutBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYLENGTH", "Width", part.width], ["IFCQUANTITYVOLUME", "UndisturbedVolume", part.vol.cut]]);
      }
      continue;
    }
    if (sec.type === "channel" || sec.type === "box") {
      // canale a U: tubo «gutter» (U + muro di testa), magrone, cuneo, scavo, rinterro; scatolare (0.9): tubo
      // «culvert» (U + soletta + muro di testa), il resto come il canale
      const box = sec.type === "box", m = sec.m || 0, ch = sec.ch || 0, tt = box ? sec.tt || 0 : 0;
      // sezione lorda: trapezio esterno (pareti a scarpa) + soletta; netta = lorda − luce (smussi tolti)
      const off = sec.tw * Math.hypot(1, m), uo = sec.B / 2 - m * sec.ts + off, uoT = sec.B / 2 + m * sec.H + off;
      const gross = (uo + uoT) * (sec.H + sec.ts) + 2 * uoT * tt, water = (sec.B + m * sec.H) * sec.H - ch * ch * (box ? 2 : 1);
      const p = e(`IFCPIPESEGMENT(${G()},${oh},${S(part.name + " - " + (box ? lb.box || "scatolare" : lb.channel || "canale"))},$,$,${here()},${shape(part.mesh.lining, stLin)},$,${box ? ".CULVERT." : ".GUTTER."})`);
      pipes.push(p); put(p);
      ps(p, box ? "box" : "channel");
      qto(p, "Qto_PipeSegmentBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYAREA", "GrossCrossSectionArea", gross], ["IFCQUANTITYAREA", "NetCrossSectionArea", gross - water]]);
      if (part.mesh.lean && part.mesh.lean.index.length) {
        const s = e(`IFCSLAB(${G()},${oh},${S(part.name + " - " + (lb.lean || "magrone"))},$,${S(lb.leanType || "Magrone")},${here()},${shape(part.mesh.lean, stLean)},$,.USERDEFINED.)`);
        slabs.push(s); put(s);
        ps(s, "lean");
        qto(s, "Qto_SlabBaseQuantities", [["IFCQUANTITYLENGTH", "Width", sec.tm], ["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "NetVolume", part.vol.lean]]);
      }
      if (part.vol.mix > 0.01 && part.mesh.mix && part.mesh.mix.index.length) {
        const f = e(`IFCEARTHWORKSFILL(${G()},${oh},${S(part.name + " - " + (lb.mix || "misto cementato"))},$,$,${here()},${shape(part.mesh.mix, stMix)},$,.BACKFILL.)`);
        mixes.push(f); put(f);
        ps(f, "mix");
        qto(f, "Qto_EarthworksFillBaseQuantities", [["IFCQUANTITYVOLUME", "CompactedVolume", part.vol.mix]]);
      }
      if (part.vol.cut > 0.01 && part.mesh.cut.index.length) {
        const k = e(`IFCEARTHWORKSCUT(${G()},${oh},${S(part.name + " - " + (lb.cut || "scavo"))},$,$,${here()},${shape(part.mesh.cut, stCut)},$,.CUT.)`);
        e(`IFCRELVOIDSELEMENT(${G()},${oh},$,$,${terrain},${k})`);
        ps(k, "cut");
        qto(k, "Qto_EarthworksCutBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "UndisturbedVolume", part.vol.cut]]);
      }
      if (part.vol.fill > 0.01 && part.mesh.fill.index.length) {
        const f = e(`IFCEARTHWORKSFILL(${G()},${oh},${S(part.name + " - " + (lb.backfill || "rinterro"))},$,$,${here()},${shape(part.mesh.fill, stBack)},$,.BACKFILL.)`);
        backs.push(f); put(f);
        ps(f, "backfill");
        qto(f, "Qto_EarthworksFillBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "CompactedVolume", part.vol.fill]]);
      }
      continue;
    }
    // rivestimento in misto cemento-sassi (0.25, sec.mat): stesso IfcCourse, il suo colore e il suo materiale
    const mcs = sec.mat === "mcs";
    const c = e(`IFCCOURSE(${G()},${oh},${S(part.name + " - " + (lb.lining || "rivestimento"))},$,$,${here()},${shape(part.mesh.lining, mcs ? stMcs() : stLin)},$,.PROTECTION.)`);
    (mcs ? mcsCourses : courses).push(c); put(c);
    ps(c, "lining");
    qto(c, "Qto_CourseBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYLENGTH", "Thickness", sec.t], ["IFCQUANTITYVOLUME", "Volume", part.vol.lining]]);
    if (part.vol.cut > 0.01 && part.mesh.cut.index.length) {
      const k = e(`IFCEARTHWORKSCUT(${G()},${oh},${S(part.name + " - " + (lb.cut || "scavo"))},$,$,${here()},${shape(part.mesh.cut, stCut)},$,.CUT.)`);
      e(`IFCRELVOIDSELEMENT(${G()},${oh},$,$,${terrain},${k})`);
      ps(k, "cut");
      qto(k, "Qto_EarthworksCutBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "UndisturbedVolume", part.vol.cut]]);
    }
    if (part.vol.fill > 0.01 && part.mesh.fill.index.length) {                // sotto i 10 litri non è un riporto
      const f = e(`IFCEARTHWORKSFILL(${G()},${oh},${S(part.name + " - " + (lb.fill || "riporto"))},$,$,${here()},${shape(part.mesh.fill, stFill)},$,.EMBANKMENT.)`);
      put(f);
      ps(f, "fill");
      qto(f, "Qto_EarthworksFillBaseQuantities", [["IFCQUANTITYLENGTH", "Length", part.length], ["IFCQUANTITYVOLUME", "CompactedVolume", part.vol.fill]]);
    }
  }
  if (courses.length || pipes.length) e(`IFCRELASSOCIATESMATERIAL(${G()},${oh},$,$,(${[...courses, ...pipes].join(",")}),${e(`IFCMATERIAL(${S(lb.concrete || "Calcestruzzo")},$,'Concrete')`)})`);   // solo se c'è calcestruzzo
  const mat = (list, name, cat) => { if (list.length) e(`IFCRELASSOCIATESMATERIAL(${G()},${oh},$,$,(${list.join(",")}),${e(`IFCMATERIAL(${S(name)},$,${S(cat)})`)})`); };
  mat(slabs, lb.leanMat || "Calcestruzzo magro", "Concrete");
  mat(mcsCourses, lb.mcsMat || "Misto cemento-sassi", "Concrete");
  mat(mixes, lb.mixMat || "Misto cementato", "Soil");
  mat(backs, lb.backMat || "Materiale per rilevato stradale", "Soil");
  const byName = new Map();
  for (const [p, sec] of pipeMats) { const n = sec.matName || sec.mat || "Tubo"; if (!byName.has(n)) byName.set(n, { cat: sec.mat === "cls" ? "Concrete" : sec.mat === "ghisa" || sec.mat === "acciaio" ? "Metal" : "Plastic", list: [] }); byName.get(n).list.push(p); }
  for (const [n, x] of byName) mat(x.list, n, x.cat);
  for (const [n, list] of Object.entries(layerMats)) mat(list, n, "Soil");
  e(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${G()},${oh},$,$,(${contained.join(",")}),${site})`);
  if (bridges.size) {                                     // i ponti (0.15) sotto il sito, coi loro tratti dentro
    e(`IFCRELAGGREGATES(${G()},${oh},$,$,${site},(${[...bridges.values()].map((x) => x.ent).join(",")}))`);
    for (const x of bridges.values()) if (x.list.length) e(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${G()},${oh},$,$,(${x.list.join(",")}),${x.ent})`);
  }

  const iso = date.toISOString().slice(0, 19);
  return [
    "ISO-10303-21;", "HEADER;",
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
    `FILE_NAME(${S((job.fileName || job.name) + ".ifc")},'${iso}',(''),('viewifc.com'),${S(job.app.name + " " + job.app.version)},'viewifc.com','');`,
    "FILE_SCHEMA(('IFC4X3_ADD2'));", "ENDSEC;", "DATA;", ...L, "ENDSEC;", "END-ISO-10303-21;", "",
  ].join("\n");
}

/**
 * Computo per tratto in CSV (separatore ;, decimali con la virgola o col punto).
 * work: true → prima colonna = opera (p.work), come nell'IFC unico di più opere.
 * cols = volumi in colonna, nell'ordine (fosso: cls, scavo, riporto; canale:
 * cls, magrone, misto cementato, scavo, rinterro); quelli che un tratto non ha valgono 0.
 * sec: true → dopo il tratto la colonna «Sezione» (p.sec), per le opere con sezioni diverse (0.9).
 */
export function ditchCSV(parts, { head, total = "TOTALE", comma = true, work = false, cols = ["lining", "cut", "fill"], sec = false } = {}) {
  const n = (v, d) => { const s = (v || 0).toFixed(d); return comma ? s.replace(".", ",") : s; };
  const q = (s) => (/[;"\n]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s));
  const rows = [head.map(q).join(";")];
  const tot = { length: 0 };
  for (const k of cols) tot[k] = 0;
  const pre = (v) => (work ? [v] : []);
  for (const p of parts) {
    rows.push([...pre(q(p.work || "")), q(p.name), ...(sec ? [q(p.sec || "")] : []), n(p.p0, 3), n(p.p1, 3), n(p.length, 3), ...cols.map((k) => n(p.vol[k], 3))].join(";"));
    tot.length += p.length;
    for (const k of cols) tot[k] += p.vol[k] || 0;
  }
  if (parts.length > 1) rows.push([...pre(q(total)), work ? "" : q(total), ...(sec ? [""] : []), "", "", n(tot.length, 3), ...cols.map((k) => n(tot[k], 3))].join(";"));
  return "﻿" + rows.join("\r\n") + "\r\n";
}

/* -------------------------------------------------------------------------
   File di progetto .profiles (0.5): lo snapshot del salvataggio automatico
   (documento v: 2 della pagina: opere, disegni una volta per did, DTM,
   occhi) su disco, per portarlo su un altro PC o tenerne più versioni.
   Binario e SENZA perdite, come il .terrain del Terrain Sculptor:
     "PSWEEP01" · uint32 LE lunghezza dell'intestazione · intestazione JSON
     (UTF-8) · zeri fino a multiplo di 8 · blocchi, ognuno allineato a 8
   L'intestazione porta { format, v, ...extra, doc, blocks }: doc è lo
   snapshot con i DTM che rimandano ai blocchi ({ blk: i }); i numeri non
   finiti (NaN, ±Infinity) passano come { $num: "…" } (il JSON li farebbe null).
   Blocchi del DTM: punti a componenti separate (tutte le x, le y, le quote)
   e a «piani di byte»; triangoli a differenze (uint32 che si avvolge) e a
   piani di byte: cifre alte che si ripetono, e il gzip le schiaccia. Il gzip
   lo fa chi chiama (CompressionStream nel browser). Il DTM è facoltativo:
   chi non lo mette lo lascia in doc.dtmRefs (nome, percorso) da ricaricare.
   IFC di contesto (0.14), facoltativo come il DTM (fuori: doc.ctxRefs): per
   file le parti per classe (ctxAssemble del motore) coi blocchi P (Float32 a
   componenti separate e a piani), C (r, g, b a piani), I ed E (a differenze).
   Un progetto senza contesto resta identico byte per byte; chi apre con una
   versione di prima non lo vede (i blocchi in più si ignorano).
   ------------------------------------------------------------------------- */
const PRJ_MAGIC = "PSWEEP01", PRJ_FORMAT = "profile-sweep-project", PRJ_V = 1;
const pad8 = (n) => (8 - (n % 8)) % 8;
function bytePlanes(u8, size) {                          // n elementi da size byte → size piani
  const n = u8.length / size, out = new Uint8Array(u8.length);
  for (let k = 0; k < size; k++) { const o = k * n; for (let i = 0; i < n; i++) out[o + i] = u8[size * i + k]; }
  return out;
}
function unBytePlanes(u8, size) {
  const n = u8.length / size, out = new Uint8Array(u8.length);
  for (let k = 0; k < size; k++) { const o = k * n; for (let i = 0; i < n; i++) out[size * i + k] = u8[o + i]; }
  return out;
}
function encPoints(p) {                                  // x,y,z,x,y,z… → x… y… z… → piani
  const n = p.length / 3, c = new Float64Array(p.length);
  for (let i = 0; i < n; i++) { c[i] = p[3 * i]; c[n + i] = p[3 * i + 1]; c[2 * n + i] = p[3 * i + 2]; }
  return bytePlanes(new Uint8Array(c.buffer), 8);
}
function encF32xyz(p) {                                 // come encPoints, in Float32 (le mesh del contesto)
  const n = p.length / 3, c = new Float32Array(p.length);
  for (let i = 0; i < n; i++) { c[i] = p[3 * i]; c[n + i] = p[3 * i + 1]; c[2 * n + i] = p[3 * i + 2]; }
  return bytePlanes(new Uint8Array(c.buffer), 4);
}
function decF32xyz(u8) {
  const c = new Float32Array(unBytePlanes(u8, 4).buffer), n = c.length / 3, p = new Float32Array(c.length);
  for (let i = 0; i < n; i++) { p[3 * i] = c[i]; p[3 * i + 1] = c[n + i]; p[3 * i + 2] = c[2 * n + i]; }
  return p;
}
const encRGB = (c) => bytePlanes(c, 3), decRGB = (u8) => unBytePlanes(u8, 3);
function decPoints(u8) {
  const c = new Float64Array(unBytePlanes(u8, 8).buffer), n = c.length / 3, p = new Float64Array(c.length);
  for (let i = 0; i < n; i++) { p[3 * i] = c[i]; p[3 * i + 1] = c[n + i]; p[3 * i + 2] = c[2 * n + i]; }
  return p;
}
function encFaces(f) {
  const d = new Uint32Array(f.length);
  let prev = 0;
  for (let i = 0; i < f.length; i++) { d[i] = (f[i] - prev) >>> 0; prev = f[i]; }
  return bytePlanes(new Uint8Array(d.buffer), 4);
}
function decFaces(u8) {
  const d = new Uint32Array(unBytePlanes(u8, 4).buffer), f = new Uint32Array(d.length);
  let prev = 0;
  for (let i = 0; i < d.length; i++) { prev = (prev + d[i]) >>> 0; f[i] = prev; }
  return f;
}
const numOut = (k, v) => (typeof v === "number" && !Number.isFinite(v) ? { $num: String(v) } : v);
const numIn = (k, v) => (v && typeof v === "object" && typeof v.$num === "string" && Object.keys(v).length === 1 ? Number(v.$num) : v);

/** È un gzip? (i primi due byte) — il file si salva compresso, ma si apre anche com'è. */
export const isGzip = (u8) => u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b;

/**
 * snapshot della pagina (v: 2) → byte del file (da comprimere).
 * extra va nell'intestazione (versione del tool, data, riassunto per chi apre).
 */
export function encodeProject(doc, extra = {}) {
  const blocks = [];
  const dtms = (doc.dtms || []).map((t) => {
    const P = t.points instanceof Float64Array ? t.points : Float64Array.from(t.points);
    const F = t.faces instanceof Uint32Array ? t.faces : Uint32Array.from(t.faces);
    if (P.length % 3 || F.length % 3) throw new Error(`DTM ${t.name}: punti o triangoli non a terne`);
    blocks.push({ name: t.name + ":points", enc: "f64-xyz-planes", data: encPoints(P) });
    blocks.push({ name: t.name + ":faces", enc: "u32-delta-planes", data: encFaces(F) });
    return { ...t, points: { blk: blocks.length - 2 }, faces: { blk: blocks.length - 1 } };
  });
  const ctx = (doc.ctx || []).map((m) => ({ ...m, parts: m.parts.map((p, j) => {
    if (p.P.length % 3 || p.C.length !== p.P.length || p.I.length % 3 || p.E.length % 5) throw new Error(`contesto ${m.name}: parte ${j} non valida`);
    const at = blocks.length;
    blocks.push({ name: `${m.name}:${j}:P`, enc: "f32-xyz-planes", data: encF32xyz(p.P instanceof Float32Array ? p.P : Float32Array.from(p.P)) });
    blocks.push({ name: `${m.name}:${j}:C`, enc: "u8-rgb-planes", data: encRGB(p.C instanceof Uint8Array ? p.C : Uint8Array.from(p.C)) });
    blocks.push({ name: `${m.name}:${j}:I`, enc: "u32-delta-planes", data: encFaces(p.I instanceof Uint32Array ? p.I : Uint32Array.from(p.I)) });
    blocks.push({ name: `${m.name}:${j}:E`, enc: "u32-delta-planes", data: encFaces(p.E instanceof Uint32Array ? p.E : Uint32Array.from(p.E)) });
    return { ...p, P: { blk: at }, C: { blk: at + 1 }, I: { blk: at + 2 }, E: { blk: at + 3 } };
  }) }));
  const header = { format: PRJ_FORMAT, v: PRJ_V, ...extra, doc: { ...doc, dtms, ...(doc.ctx ? { ctx } : {}) },
    blocks: blocks.map((b) => ({ name: b.name, enc: b.enc, length: b.data.length })) };
  const hb = new TextEncoder().encode(JSON.stringify(header, numOut));
  let size = 12 + hb.length + pad8(12 + hb.length);
  for (const b of blocks) size += b.data.length + pad8(b.data.length);
  const out = new Uint8Array(size);
  for (let i = 0; i < 8; i++) out[i] = PRJ_MAGIC.charCodeAt(i);
  new DataView(out.buffer).setUint32(8, hb.length, true);
  out.set(hb, 12);
  let o = 12 + hb.length + pad8(12 + hb.length);
  for (const b of blocks) { out.set(b.data, o); o += b.data.length + pad8(b.data.length); }
  return out;
}

/** byte del file (già decompressi) → { doc, header } — errori in italiano, li mostra la pagina */
export function decodeProject(u8) {
  const bad = (m) => { throw new Error(m); };
  if (!(u8 instanceof Uint8Array)) u8 = new Uint8Array(u8);
  if (u8.length < 12 || String.fromCharCode(...u8.subarray(0, 8)) !== PRJ_MAGIC) bad("non è un progetto di Sviluppo profili");
  const hl = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(8, true);
  if (12 + hl > u8.length) bad("file di progetto troncato");
  let h;
  try { h = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + hl)), numIn); } catch (e) { bad("intestazione del progetto illeggibile"); }
  if (!h || h.format !== PRJ_FORMAT) bad("non è un progetto di Sviluppo profili");
  if (!(h.v >= 1)) bad("versione del progetto non valida");
  if (h.v > PRJ_V) bad(`progetto di una versione più recente (formato ${h.v}): aggiorna la pagina`);
  const doc = h.doc;
  if (!doc || (doc.v !== 1 && doc.v !== 2) || (doc.v === 2 && !Array.isArray(doc.works))) bad("contenuto del progetto non valido");
  let o = 12 + hl + pad8(12 + hl);
  const got = [];
  for (const b of h.blocks || []) {
    if (!(b.length >= 0) || o + b.length > u8.length) bad("file di progetto troncato");
    got.push({ enc: b.enc, data: u8.slice(o, o + b.length) });
    o += b.length + pad8(b.length);
  }
  const blk = (r, enc, size) => {
    const b = r && got[r.blk];
    if (!b || b.enc !== enc || b.data.length % size) bad("DTM del progetto danneggiato");
    return b.data;
  };
  if (doc.v === 2) doc.dtms = (doc.dtms || []).map((t) => {
    const points = decPoints(blk(t.points, "f64-xyz-planes", 24)), faces = decFaces(blk(t.faces, "u32-delta-planes", 12));
    const n = points.length / 3;
    for (let i = 0; i < faces.length; i++) if (faces[i] >= n) bad("DTM del progetto danneggiato");
    return { ...t, points, faces };
  });
  const cblk = (r, enc, size) => {
    const b = r && got[r.blk];
    if (!b || b.enc !== enc || b.data.length % size) bad("contesto del progetto danneggiato");
    return b.data;
  };
  if (doc.v === 2 && Array.isArray(doc.ctx)) doc.ctx = doc.ctx.map((m) => ({ ...m, parts: (m.parts || []).map((p) => {
    const P = decF32xyz(cblk(p.P, "f32-xyz-planes", 12)), C = decRGB(cblk(p.C, "u8-rgb-planes", 3));
    const I = decFaces(cblk(p.I, "u32-delta-planes", 12)), E = decFaces(cblk(p.E, "u32-delta-planes", 20));
    const n = P.length / 3;
    if (C.length !== P.length) bad("contesto del progetto danneggiato");
    for (let i = 0; i < I.length; i++) if (I[i] >= n) bad("contesto del progetto danneggiato");
    for (let e = 0; e < E.length; e += 5) if (E[e] > E[e + 1] || E[e + 1] > n || E[e + 2] > E[e + 3] || E[e + 3] > I.length) bad("contesto del progetto danneggiato");
    return { ...p, P, C, I, E };
  }) }));
  delete h.doc;
  return { doc, header: h };
}

/* -------------------------------------------------------------------------
   DTM da punti x,y,z (0.6): CSV, TXT, XYZ, PTS — le regole del Terrain
   Sculptor (parsePoints): separatore virgola, tab o spazi, oppure «;» con la
   virgola decimale; una prima colonna intera progressiva (numero di punto)
   si salta; righe senza 3 numeri (intestazione, note) si contano e basta.
   A pezzi, perché il rilievo intero è 183 MB e 6 M punti: le righe si
   leggono man mano (push del testo come arriva, anche a metà riga) e si
   tengono solo i punti dentro il riquadro, se c'è (il corridoio delle opere).
   Il modo (separatore, colonna del numero) si decide sulle prime 50 righe.
   ------------------------------------------------------------------------- */
export function pointsReader({ bbox = null } = {}) {
  let rest = "", sample = [], mode = null, n = 0, read = 0, skipped = 0, out = 0;
  let P = new Float64Array(3 * 65536);
  const keep = (x, y, z) => {
    read++;
    if (bbox && (x < bbox.x0 || x > bbox.x1 || y < bbox.y0 || y > bbox.y1)) { out++; return; }
    if (3 * n + 3 > P.length) { const Q = new Float64Array(P.length * 2); Q.set(P); P = Q; }
    P[3 * n] = x; P[3 * n + 1] = y; P[3 * n + 2] = z; n++;
  };
  const nums = (l, semi) => {
    const toks = semi ? l.split(";") : l.split(/[,\t ]+/), v = [];
    for (const s of toks) { const t = s.trim(); if (!t) continue; const x = +(semi ? t.replace(",", ".") : t); if (Number.isFinite(x)) v.push(x); }
    return v;
  };
  const decide = () => {
    const semi = sample.filter((l) => l.includes(";")).length > sample.length / 2;
    const rows = sample.map((l) => nums(l, semi)).filter((r) => r.length >= 3);
    let id = false;
    if (rows.length > 1 && rows.filter((r) => r.length >= 4).length > rows.length * 0.9) {
      let prog = 0;
      for (let r = 1; r < rows.length; r++) if (Number.isInteger(rows[r][0]) && rows[r][0] > rows[r - 1][0]) prog++;
      id = prog > (rows.length - 1) * 0.9;
    }
    mode = { semi, o: id ? 1 : 0 };
    const s = sample; sample = null;
    for (const l of s) line(l);
  };
  const line = (l) => {
    const v = nums(l, mode.semi);
    if (v.length < 3 + mode.o) { skipped++; return; }
    keep(v[mode.o], v[mode.o + 1], v[mode.o + 2]);
  };
  const feed = (l) => {
    l = l.trim();
    if (!l) return;
    if (mode) line(l);
    else { sample.push(l); if (sample.length >= 50) decide(); }
  };
  return {
    push(text) {
      const s = rest + text, parts = s.split(/\r?\n|\r/);
      rest = parts.pop();
      for (const l of parts) feed(l);
    },
    end() {
      if (rest) feed(rest);
      rest = "";
      if (!mode) decide();
      if (read < 3) throw new Error("servono almeno 3 punti x,y,z");
      return { points: P.slice(0, 3 * n), count: n, read, skipped, outside: out, idColumn: mode.o === 1 };
    },
  };
}

/* -------------------------------------------------------------------------
   Rhino .3dm (0.8) — rhino3dm iniettato (quello del Terrain Sculptor).
   Scelte dell'utente (2026-10-05): coordinate attorno all'ORIGINE LOCALE del
   progetto (la stessa delle mesh dell'IFC; scritta nel documento e segnata
   da un TextDot sul layer «Origine»); layer «Opera > classe» (un padre per
   opera, un sottolayer per classe, un oggetto per tratto); asse 3D e DTM del
   corridoio; spigoli vivi oltre 30°. Le mesh di rhino3dm sono in float:
   vicino all'origine il centesimo di millimetro, a 4,6 milioni di metri
   mezzo metro — per questo l'origine locale.
   ------------------------------------------------------------------------- */

/**
 * Spigoli vivi: ogni vertice si divide fra i gruppi di facce che lo usano
 * con normali entro deg l'una dall'altra (rispetto alla prima del gruppo);
 * oltre, vertici propri. Rhino media le normali sui vertici condivisi: senza
 * divisione una parete e un fondo a 90° si sfumano a fasce. Il tubo a 48
 * lati (7,5° fra due facce) resta liscio. Le posizioni non cambiano: la mesh
 * resta chiusa (Rhino unisce i vertici coincidenti nella topologia).
 * Ritorna { positions: Float64Array, index: Uint32Array }.
 */
export function sharpEdges({ positions: P, index: I }, deg = 30) {
  const nV = P.length / 3, nF = I.length / 3, cos = Math.cos(deg * Math.PI / 180);
  const N = new Float64Array(nF * 3), ok = new Uint8Array(nF);
  for (let f = 0; f < nF; f++) {
    const a = 3 * I[3 * f], b = 3 * I[3 * f + 1], c = 3 * I[3 * f + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
    const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx, l = Math.hypot(x, y, z);
    if (l > 1e-12) { N[3 * f] = x / l; N[3 * f + 1] = y / l; N[3 * f + 2] = z / l; ok[f] = 1; }
  }
  // facce di ogni vertice (CSR)
  const deg0 = new Uint32Array(nV + 1);
  for (let k = 0; k < I.length; k++) deg0[I[k] + 1]++;
  for (let v = 0; v < nV; v++) deg0[v + 1] += deg0[v];
  const fill = deg0.slice(0, nV), inc = new Uint32Array(I.length);
  for (let k = 0; k < I.length; k++) inc[fill[I[k]]++] = k;               // k = posizione nell'indice (faccia k / 3)
  const out = [], idx = new Uint32Array(I.length);
  for (let v = 0; v < nV; v++) {
    const seeds = [];                                                       // { f: faccia che fa da normale (−1 = degenere), v: nuovo vertice }
    for (let q = deg0[v]; q < deg0[v + 1]; q++) {
      const k = inc[q], f = (k / 3) | 0;
      let g = null;
      if (!ok[f]) g = seeds[0] || null;                                     // faccia degenere (area nulla): col primo gruppo
      else for (const s of seeds) if (s.f >= 0 && N[3 * s.f] * N[3 * f] + N[3 * s.f + 1] * N[3 * f + 1] + N[3 * s.f + 2] * N[3 * f + 2] >= cos) { g = s; break; }
      if (!g) {
        g = { f: ok[f] ? f : -1, v: out.length / 3 };
        seeds.push(g);
        out.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
      }
      idx[k] = g.v;
    }
  }
  return { positions: Float64Array.from(out), index: idx };
}

const RHINO_NAMES = { origin: "Origine", originDot: "Origine E {x} · N {y}", axis: "Asse 3D", dtm: "Terreno (DTM)" };

/* mesh in blocco (come il Terrain Sculptor): createFromThreejsJSON parla three.js (Y in alto), Rhino (X, Y, Z) → (X, Z, −Y).
   Via le facce con due vertici che in float cadono nello stesso punto (distinti in double per meno di un decimo
   di millimetro, a qualche km dall'origine): per Rhino una faccia così rende INVALIDA tutta la mesh (Grasshopper
   «Invalid mesh»). Togliendola la mesh resta chiusa: i suoi due lati veri coincidono e Rhino li cuce. */
export function rhinoMesh(rhino, P, I) {
  const n = P.length / 3, pos = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) { pos[3 * k] = P[3 * k]; pos[3 * k + 1] = P[3 * k + 2]; pos[3 * k + 2] = -P[3 * k + 1]; }
  const eq = (a, b) => (a *= 3, b *= 3, pos[a] === pos[b] && pos[a + 1] === pos[b + 1] && pos[a + 2] === pos[b + 2]);
  const J = new Uint32Array(I.length);
  let m = 0;
  for (let k = 0; k < I.length; k += 3) {
    const a = I[k], b = I[k + 1], c = I[k + 2];
    if (eq(a, b) || eq(b, c) || eq(a, c)) continue;
    J[m++] = a; J[m++] = b; J[m++] = c;
  }
  const me = rhino.Mesh.createFromThreejsJSON({ data: { attributes: { position: { itemSize: 3, type: "Float32Array", array: pos } }, index: { array: J.slice(0, m) } } });
  me.normals().computeNormals(); me.compact();
  return me;
}

/**
 * .3dm (Rhino 7 e 8, metri). job = {
 *   origin: { x, y } (le mesh sono già in coordinate locali; asse e DTM assoluti, li sposta lo scrittore),
 *   works: [{ name, rgb, axis: [{ x, y, z }…] assoluti, classes: [{ key, label, rgb, objects: [{ name, mesh }] }] }],
 *   dtm: { name, positions (assoluti), index } o una lista (un oggetto per file), names, splitDeg (30), version (7) }.
 * Layer: «Origine» (TextDot nell'origine), per opera un padre con i sottolayer «Asse 3D» e uno per classe
 * (solo se ha oggetti), «Terreno (DTM)». Ritorna { bytes, report: { objects, closed, open: [nomi], layers } }.
 */
export function build3dm(rhino, { origin = { x: 0, y: 0 }, works = [], dtm = null, names = {}, splitDeg = 30, version = 7 } = {}) {
  const NM = { ...RHINO_NAMES, ...names };
  const doc = new rhino.File3dm();
  doc.settings().modelUnitSystem = rhino.UnitSystem.Meters;
  doc.strings().set("viewifc.origine", `${origin.x};${origin.y}`);
  const report = { objects: 0, closed: 0, open: [], layers: [] };
  const layer = (name, rgb, parent = null) => {
    const l = new rhino.Layer();
    l.name = name; l.color = { r: rgb[0], g: rgb[1], b: rgb[2], a: 255 };
    if (parent) l.parentLayerId = parent;
    const i = doc.layers().add(l);
    report.layers.push(parent ? null : name);
    return { index: i, id: doc.layers().get(i).id };
  };
  const attr = (li, name) => { const a = new rhino.ObjectAttributes(); a.layerIndex = li; if (name) a.name = name; return a; };
  const fmt = (v) => String(Math.round(v * 1000) / 1000);
  const lo = layer(NM.origin, [191, 215, 48]);
  doc.objects().add(new rhino.TextDot(NM.originDot.replace("{x}", fmt(origin.x)).replace("{y}", fmt(origin.y)), [0, 0, 0]), attr(lo.index, NM.origin));
  const used = new Map();
  for (const w of works) {
    let name = w.name || "—";                                      // nomi dei padri unici (Rhino non vuole due layer uguali allo stesso livello)
    const n = (used.get(name) || 0) + 1; used.set(name, n);
    if (n > 1) name += ` (${n})`;
    const top = layer(name, w.rgb || [120, 120, 120]);
    if (w.axis && w.axis.length > 1) {
      const la = layer(NM.axis, [111, 138, 0], top.id), pl = new rhino.Polyline(w.axis.length);
      for (const p of w.axis) pl.add(p.x - origin.x, p.y - origin.y, p.z);
      doc.objects().addPolyline(pl, attr(la.index, `${name} - ${NM.axis}`));
    }
    for (const c of w.classes || []) {
      const objs = (c.objects || []).filter((o) => o.mesh && o.mesh.index.length);
      if (!objs.length) continue;
      const lc = layer(c.label, c.rgb || [150, 150, 150], top.id);
      for (const o of objs) {
        const m = splitDeg > 0 ? sharpEdges(o.mesh, splitDeg) : o.mesh, me = rhinoMesh(rhino, m.positions, m.index);
        report.objects++;
        if (me.isClosed) report.closed++; else report.open.push(o.name);
        doc.objects().addMesh(me, attr(lc.index, o.name));
      }
    }
  }
  const dtms = (Array.isArray(dtm) ? dtm : dtm ? [dtm] : []).filter((t) => t && t.index && t.index.length);
  if (dtms.length) {
    const ld = layer(NM.dtm, [140, 132, 112]);
    for (const t of dtms) {
      const P = t.positions, Q = new Float64Array(P.length);
      for (let k = 0; k < P.length; k += 3) { Q[k] = P[k] - origin.x; Q[k + 1] = P[k + 1] - origin.y; Q[k + 2] = P[k + 2]; }
      doc.objects().addMesh(rhinoMesh(rhino, Q, t.index), attr(ld.index, t.name || NM.dtm));
    }
  }
  report.layers = report.layers.filter(Boolean);
  const opt = new rhino.File3dmWriteOptions();
  opt.version = version;
  const bytes = doc.toByteArrayOptions(opt);
  doc.delete && doc.delete();
  return { bytes, report };
}

/* -------------------------------------------------------------------------
   Tavole (0.16): DXF R2000 (AC1015) — layer coi colori, tipo di linea
   tratteggiato, stile di testo romans.shx, testi ruotati, layout con le
   finestre. Collaudato in AutoCAD 2027 (2026-10-06): AUDIT senza errori,
   «Salva con nome» in DWG. Il DWG non si scrive nel browser (LibreDWG del
   vendor è compilato senza scrittura) e il .3dm non porta testi in scala.
   Fatti del collaudo: ogni layout vuole la sua finestra principale (id 1)
   prima delle altre, se no quelle dei layout non attivi non nascono;
   PSLTSCALE vale per layout (flag 70 di AcDbLayout); romans.shx non ha la
   lineetta «–» (si stampa «?»).
   ------------------------------------------------------------------------- */

const dxNum = (v) => { const r = Math.round(v * 1e6) / 1e6; return Number.isInteger(r) ? r.toFixed(1) : String(r); };
/** Testo DXF R2000 (non UTF-8): i caratteri fuori dall'ASCII diventano \U+XXXX. */
export const dxfText = (s) => String(s).replace(/[^\x20-\x7e]/g, (c) => "\\U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"));

/**
 * Un DXF R2000 da riempire: layer(name, { color, ltype, plot }), ltype(name, desc, pattern
 * [trattini > 0, vuoti < 0]), style(name, font); entità in `model` o in un layout (layout(name, paper)
 * → l'elenco delle sue entità): { t: "line", a, b } · { t: "poly", pts ([x, y] o [x, y, bulge]), closed } · { t: "text", x, y, h,
 * s, rot, style, ha (0 sin, 1 centro, 2 destra), va (0 base, 1 basso, 2 mezzo, 3 alto) } · { t: "solid",
 * pts } · { t: "viewport", cx, cy, w, h (carta), vx, vy, vh (modello) }; ognuna con layer (e ltype,
 * color facoltativi). toString() emette tutto e assegna gli handle.
 */
export function dxfR2000({ insunits = 6 } = {}) {
  const layers = [{ name: "0", color: 7, ltype: "Continuous" }];
  const ltypes = [], styles = [{ name: "Standard", font: "txt" }], model = [], layouts = [];
  return {
    model,
    layer(name, { color = 7, ltype = "Continuous", plot = true } = {}) { if (!layers.some((l) => l.name === name)) layers.push({ name, color, ltype, plot }); return name; },
    ltype(name, desc, pattern) { ltypes.push({ name, desc, pattern }); return name; },
    style(name, font) { styles.push({ name, font }); return name; },
    layout(name, paper = { w: 420, h: 297 }) { const L = { name, ents: [], paper }; layouts.push(L); return L.ents; },
    toString() { return emit(); },
  };

  function emit() {
    let hnd = 0x20;
    const H = () => (hnd++).toString(16).toUpperCase();
    const out = [];
    const g = (c, v) => { out.push(String(c), typeof v === "number" ? dxNum(v) : String(v)); };
    const gi = (c, v) => { out.push(String(c), String(Math.round(v))); };
    const hRoot = H(), hGroups = H(), hLayouts = H(), hPsn = H(), hNormal = H();
    const hTbl = {};
    for (const t of ["VPORT", "LTYPE", "LAYER", "STYLE", "VIEW", "UCS", "APPID", "DIMSTYLE", "BLOCK_RECORD"]) hTbl[t] = H();
    // blocchi: *Model_Space, *Paper_Space (il layout attivo, il primo), *Paper_Space0… gli altri
    const lays = layouts.length ? layouts : [{ name: "Layout1", ents: [], paper: { w: 420, h: 297 } }];
    const blocks = [{ name: "*Model_Space", layout: "Model", ents: model, ps: false },
      ...lays.map((L, i) => ({ name: i ? "*Paper_Space" + (i - 1) : "*Paper_Space", layout: L.name, ents: L.ents, ps: true, paper: L.paper }))];
    for (const b of blocks) {
      b.hRec = H(); b.hBlk = H(); b.hEnd = H(); b.hLay = H();
      if (!b.ps) continue;
      // la finestra principale del layout (id 1, il foglio stesso) prima delle altre (id 2, 3…)
      const P = b.paper;
      let id = 2;
      b.ents = [{ t: "viewport", cx: P.w / 2, cy: P.h / 2, w: P.w * 1.05, h: P.h * 1.05, vx: P.w / 2, vy: P.h / 2, vh: P.h * 1.05, id: 1, status: 1 },
        ...b.ents.map((e) => (e.t === "viewport" ? { ...e, id: id, status: id++ } : e))];
    }

    g(0, "SECTION"); g(2, "HEADER");
    g(9, "$ACADVER"); g(1, "AC1015"); g(9, "$ACADMAINTVER"); gi(70, 6); g(9, "$DWGCODEPAGE"); g(3, "ANSI_1252");
    g(9, "$INSBASE"); g(10, 0); g(20, 0); g(30, 0);
    g(9, "$LTSCALE"); g(40, 1); g(9, "$PSLTSCALE"); gi(70, 0);
    g(9, "$TEXTSTYLE"); g(7, "Standard"); g(9, "$CLAYER"); g(8, "0"); g(9, "$CELTYPE"); g(6, "ByLayer"); g(9, "$DIMSTYLE"); g(2, "Standard");
    g(9, "$INSUNITS"); gi(70, insunits); g(9, "$MEASUREMENT"); gi(70, 1);
    const seed = out.length; g(9, "$HANDSEED"); g(5, "0");
    g(0, "ENDSEC");
    g(0, "SECTION"); g(2, "CLASSES"); g(0, "ENDSEC");

    g(0, "SECTION"); g(2, "TABLES");
    const table = (name, n, body, dim = false) => {
      g(0, "TABLE"); g(2, name); g(5, hTbl[name]); g(330, "0"); g(100, "AcDbSymbolTable"); gi(70, n);
      if (dim) g(100, "AcDbDimStyleTable");
      body(); g(0, "ENDTAB");
    };
    const rec = (type, sub, name, codeH = 5) => { g(0, type); g(codeH, H()); g(330, hTbl[type]); g(100, "AcDbSymbolTableRecord"); g(100, sub); g(2, name); gi(70, 0); };
    const ext = extentsOf(model) || { x0: 0, y0: 0, x1: 100, y1: 100 };
    table("VPORT", 1, () => {
      rec("VPORT", "AcDbViewportTableRecord", "*Active");
      g(10, 0); g(20, 0); g(11, 1); g(21, 1); g(12, (ext.x0 + ext.x1) / 2); g(22, (ext.y0 + ext.y1) / 2);
      g(13, 0); g(23, 0); g(14, 1); g(24, 1); g(15, 10); g(25, 10); g(16, 0); g(26, 0); g(36, 1); g(17, 0); g(27, 0); g(37, 0);
      g(40, Math.max(ext.y1 - ext.y0, (ext.x1 - ext.x0) / 1.8) * 1.1); g(41, 1.8); g(42, 50); g(43, 0); g(44, 0); g(50, 0); g(51, 0);
      gi(71, 0); gi(72, 1000); gi(73, 1); gi(74, 3); gi(75, 0); gi(76, 0); gi(77, 0); gi(78, 0);
      gi(281, 0); gi(65, 1); g(110, 0); g(120, 0); g(130, 0); g(111, 1); g(121, 0); g(131, 0); g(112, 0); g(122, 1); g(132, 0); gi(79, 0); g(146, 0);
    });
    const allLt = [{ name: "ByBlock", desc: "", pattern: [] }, { name: "ByLayer", desc: "", pattern: [] }, { name: "Continuous", desc: "Solid line", pattern: [] }, ...ltypes];
    table("LTYPE", allLt.length, () => {
      for (const t of allLt) {
        rec("LTYPE", "AcDbLinetypeTableRecord", t.name);
        g(3, dxfText(t.desc)); gi(72, 65); gi(73, t.pattern.length); g(40, t.pattern.reduce((a, v) => a + Math.abs(v), 0));
        for (const v of t.pattern) { g(49, v); gi(74, 0); }
      }
    });
    table("LAYER", layers.length, () => {
      for (const l of layers) {
        rec("LAYER", "AcDbLayerTableRecord", l.name);
        gi(62, l.color); g(6, l.ltype); if (l.plot === false) gi(290, 0); gi(370, -3); g(390, hNormal);
      }
    });
    table("STYLE", styles.length, () => {
      for (const s of styles) { rec("STYLE", "AcDbTextStyleTableRecord", s.name); g(40, 0); g(41, 1); g(50, 0); gi(71, 0); g(42, 2.5); g(3, s.font); g(4, ""); }
    });
    table("VIEW", 0, () => {});
    table("UCS", 0, () => {});
    table("APPID", 1, () => rec("APPID", "AcDbRegAppTableRecord", "ACAD"));
    table("DIMSTYLE", 1, () => rec("DIMSTYLE", "AcDbDimStyleTableRecord", "Standard", 105), true);
    table("BLOCK_RECORD", blocks.length, () => {
      for (const b of blocks) {
        g(0, "BLOCK_RECORD"); g(5, b.hRec); g(330, hTbl.BLOCK_RECORD); g(100, "AcDbSymbolTableRecord"); g(100, "AcDbBlockTableRecord");
        g(2, b.name); g(340, b.hLay); gi(70, 0); gi(280, 1); gi(281, 0);
      }
    });
    g(0, "ENDSEC");

    // le entità dei layout non attivi stanno nel loro blocco, quelle del modello e del layout attivo in ENTITIES
    g(0, "SECTION"); g(2, "BLOCKS");
    for (const b of blocks) {
      g(0, "BLOCK"); g(5, b.hBlk); g(330, b.hRec); g(100, "AcDbEntity"); if (b.ps) gi(67, 1); g(8, "0"); g(100, "AcDbBlockBegin");
      g(2, b.name); gi(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, b.name); g(1, "");
      if (b.ps && b.name !== "*Paper_Space") for (const e of b.ents) entity(e, b);
      g(0, "ENDBLK"); g(5, b.hEnd); g(330, b.hRec); g(100, "AcDbEntity"); if (b.ps) gi(67, 1); g(8, "0"); g(100, "AcDbBlockEnd");
    }
    g(0, "ENDSEC");
    g(0, "SECTION"); g(2, "ENTITIES");
    for (const b of blocks) if (!b.ps || b.name === "*Paper_Space") for (const e of b.ents) entity(e, b);
    g(0, "ENDSEC");

    g(0, "SECTION"); g(2, "OBJECTS");
    g(0, "DICTIONARY"); g(5, hRoot); g(330, "0"); g(100, "AcDbDictionary"); gi(281, 1);
    g(3, "ACAD_GROUP"); g(350, hGroups); g(3, "ACAD_LAYOUT"); g(350, hLayouts); g(3, "ACAD_PLOTSTYLENAME"); g(350, hPsn);
    const sub = (h) => { g(0, "DICTIONARY"); g(5, h); g(102, "{ACAD_REACTORS"); g(330, hRoot); g(102, "}"); g(330, hRoot); g(100, "AcDbDictionary"); gi(281, 1); };
    sub(hGroups);
    sub(hLayouts); for (const b of blocks) { g(3, dxfText(b.layout)); g(350, b.hLay); }
    g(0, "ACDBDICTIONARYWDFLT"); g(5, hPsn); g(102, "{ACAD_REACTORS"); g(330, hRoot); g(102, "}"); g(330, hRoot); g(100, "AcDbDictionary"); gi(281, 1);
    g(3, "Normal"); g(350, hNormal); g(100, "AcDbDictionaryWithDefault"); g(340, hNormal);
    g(0, "ACDBPLACEHOLDER"); g(5, hNormal); g(102, "{ACAD_REACTORS"); g(330, hPsn); g(102, "}"); g(330, hPsn);
    blocks.forEach((b, i) => {
      const P = b.paper || { w: 420, h: 297 };
      g(0, "LAYOUT"); g(5, b.hLay); g(102, "{ACAD_REACTORS"); g(330, hLayouts); g(102, "}"); g(330, hLayouts);
      g(100, "AcDbPlotSettings"); g(1, ""); g(2, "none_device"); g(4, ""); g(6, "");
      g(40, 0); g(41, 0); g(42, 0); g(43, 0); g(44, P.w); g(45, P.h); g(46, 0); g(47, 0); g(48, 0); g(49, 0); g(140, 0); g(141, 0);
      g(142, 1); g(143, 1); gi(70, b.ps ? 640 : 1712); gi(72, 1); gi(73, 0); gi(74, b.ps ? 5 : 0); g(7, ""); gi(75, b.ps ? 16 : 0); g(147, 1); g(148, 0); g(149, 0);
      // flag 70 = 0: PSLTSCALE spento anche nei layout (il tratteggio è in unità del modello)
      g(100, "AcDbLayout"); g(1, dxfText(b.layout)); gi(70, 0); gi(71, i);
      g(10, 0); g(20, 0); g(11, P.w); g(21, P.h); g(12, 0); g(22, 0); g(32, 0);
      g(14, 0); g(24, 0); g(34, 0); g(15, P.w); g(25, P.h); g(35, 0); g(146, 0);
      g(13, 0); g(23, 0); g(33, 0); g(16, 1); g(26, 0); g(36, 0); g(17, 0); g(27, 1); g(37, 0); gi(76, 0);
      g(330, b.hRec);
    });
    g(0, "ENDSEC");
    g(0, "EOF");
    out[seed + 3] = (hnd + 0x100).toString(16).toUpperCase();
    return out.join("\r\n") + "\r\n";

    function head(type, e, b, subclass) {
      g(0, type); g(5, H()); g(330, b.hRec); g(100, "AcDbEntity"); if (b.ps) gi(67, 1); g(8, e.layer || "0");
      if (e.ltype) g(6, e.ltype);
      if (e.color != null) gi(62, e.color);
      g(100, subclass);
    }
    function entity(e, b) {
      if (e.t === "line") {
        head("LINE", e, b, "AcDbLine"); g(10, e.a[0]); g(20, e.a[1]); g(30, 0); g(11, e.b[0]); g(21, e.b[1]); g(31, 0);
      } else if (e.t === "poly") {
        head("LWPOLYLINE", e, b, "AcDbPolyline"); gi(90, e.pts.length); gi(70, e.closed ? 1 : 0); g(43, 0);
        for (const p of e.pts) { g(10, p[0]); g(20, p[1]); if (p[2]) g(42, p[2]); }        // terzo valore: bulge del lato che parte dal vertice
      } else if (e.t === "text") {
        head("TEXT", e, b, "AcDbText");
        g(10, e.x); g(20, e.y); g(30, 0); g(40, e.h); g(1, dxfText(e.s)); if (e.rot) g(50, e.rot); g(7, e.style || "Standard");
        if (e.ha) gi(72, e.ha);
        if (e.ha || e.va) { g(11, e.x); g(21, e.y); g(31, 0); }
        g(100, "AcDbText"); if (e.va) gi(73, e.va);
      } else if (e.t === "circle") {
        head("CIRCLE", e, b, "AcDbCircle"); g(10, e.c[0]); g(20, e.c[1]); g(30, 0); g(40, e.r);
      } else if (e.t === "solid") {
        head("SOLID", e, b, "AcDbTrace");
        const q = e.pts, q3 = q[3] || q[2];
        g(10, q[0][0]); g(20, q[0][1]); g(30, 0); g(11, q[1][0]); g(21, q[1][1]); g(31, 0); g(12, q[2][0]); g(22, q[2][1]); g(32, 0); g(13, q3[0]); g(23, q3[1]); g(33, 0);
      } else if (e.t === "viewport") {
        head("VIEWPORT", { layer: e.layer || "0" }, b, "AcDbViewport");
        g(10, e.cx); g(20, e.cy); g(30, 0); g(40, e.w); g(41, e.h); gi(68, e.status); gi(69, e.id);
        g(12, e.vx); g(22, e.vy); g(13, 0); g(23, 0); g(14, 10); g(24, 10); g(15, 10); g(25, 10);
        g(16, 0); g(26, 0); g(36, 1); g(17, 0); g(27, 0); g(37, 0);
        g(42, 50); g(43, 0); g(44, 0); g(45, e.vh); g(50, 0); g(51, 0); gi(72, 1000);
        gi(90, e.locked ? 32864 + 16384 : 32864); g(1, ""); gi(281, 0); gi(71, 1); gi(74, 0);
        g(110, 0); g(120, 0); g(130, 0); g(111, 1); g(121, 0); g(131, 0); g(112, 0); g(122, 1); g(132, 0); gi(79, 0); g(146, 0); gi(170, 0);
      }
    }
  }
}

/** Riquadro delle entità (linee, polilinee, solidi, punti d'inserimento dei testi). */
export function extentsOf(ents) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; };
  for (const e of ents) {
    if (e.t === "line") { add(e.a[0], e.a[1]); add(e.b[0], e.b[1]); }
    else if (e.t === "poly" || e.t === "solid") for (const p of e.pts) add(p[0], p[1]);
    else if (e.t === "text") add(e.x, e.y);
    else if (e.t === "circle") { add(e.c[0] - e.r, e.c[1] - e.r); add(e.c[0] + e.r, e.c[1] + e.r); }
  }
  return x0 < Infinity ? { x0, y0, x1, y1 } : null;
}

/** Righe della chitarra nell'ordine del riferimento dell'utente, con l'altezza in carta (mm). */
export const GUITAR_ROWS = Object.freeze([
  { k: "pts", mm: 10 }, { k: "zT", mm: 16 }, { k: "dp", mm: 12 }, { k: "ds", mm: 16 }, { k: "ip", mm: 12 },
  { k: "is", mm: 16 }, { k: "zS", mm: 16 }, { k: "zF", mm: 16 }, { k: "hF", mm: 12 }, { k: "gr", mm: 12 },
]);
/** Layer della tavola del profilo: nome, colore ACI, tipo di linea. */
export const SHEET_LAYERS = Object.freeze({
  terr: ["PRF_TERRENO", 3], des: ["PRF_SCORRIMENTO", 1], bot: ["PRF_FONDO_SCAVO", 30], env: ["PRF_INGOMBRO", 4], ref: ["PRF_RIFERIMENTO", 5],
  frame: ["CHT_CORNICE", 6], rows: ["CHT_RIGHE", 7], head: ["CHT_INTESTAZIONI", 7], val: ["CHT_VALORI", 7],
  lead: ["CHT_RICHIAMI", 8, "TRATTEGGIO"], grade: ["CHT_LIVELLETTE", 7], title: ["TAV_TITOLI", 2],
  sTerr: ["SEZ_TERRENO", 3], sWork: ["SEZ_OPERA", 7], sStrata: ["SEZ_STRATI", 42], sCut: ["SEZ_SCAVO", 30], sSurf: ["SEZ_PROGETTO", 1],
  sAxis: ["SEZ_ASSE", 8, "TRATTEGGIO"], sMarks: ["SEZ_QUOTE", 4], sAreas: ["SEZ_AREE", 7],
});
/** Layer della pianta georeferita: nome, colore ACI, tipo di linea (l'ingombro grigio dalla 0.26: arancio come lo scavo si confondeva col ciglio). */
export const PLAN_LAYERS = Object.freeze({
  axis: ["PLN_ASSE", 1, "ASSE_PIANTA"], stake: ["PLN_PICCHETTI", 7], cut: ["PLN_SEZIONI", 2], cutText: ["PLN_SEZIONI_TESTI", 7], text: ["PLN_TESTI", 2],
  foot: ["PLN_INGOMBRO", 8], work: ["PLN_OPERA", 7],
});
/** Layer delle scarpate in pianta (0.26): cigli, piedi e barbette, uno per lo scavo e uno per il rinterro (le scarpe che scendono: riporto, rilevato); nome, colore ACI. */
export const SLOPE_LAYERS = Object.freeze({ cut: ["PLN_BARBETTE_SCAVO", 30], fill: ["PLN_BARBETTE_RINTERRO", 3] });
/** Layer dei tagli (0.18): la linea verticale nel profilo, la traccia nella sezione sul taglio e in pianta; nome, colore ACI. */
export const TRIM_LAYERS = Object.freeze({ prf: ["PRF_TAGLI", 6], sez: ["SEZ_TAGLIO", 6], pln: ["PLN_TAGLI", 6] });
/** Layer del tabulato dei movimenti terra (0.17): nome, colore ACI. */
export const EARTH_LAYERS = Object.freeze({ frame: ["TAB_CORNICE", 6], rows: ["TAB_RIGHE", 7], text: ["TAB_TESTI", 7], tot: ["TAB_TOTALI", 2] });
/** Altezze del tabulato in mm di carta: intestazione (classi, sottotitoli), righe. */
export const EARTH_MM = Object.freeze({ head: 8, sub: 6, row: 5, gap: 10, off: 20 });
/** Uno scarto in % col segno, al centesimo («0.00» senza segno quando arrotonda a zero, non «-0.00»); vuoto se non c'è. */
export const diffText = (v) => { if (!Number.isFinite(v)) return ""; const r = Math.round(v * 100) / 100; return r === 0 ? "0.00" : (r > 0 ? "+" : "") + r.toFixed(2); };
/** Distanza fra i segmenti ab e cd (0 se si incrociano). */
export function segDist(a, b, c, d) {
  const or = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  if (or(a, b, c) * or(a, b, d) < 0 && or(c, d, a) * or(c, d, b) < 0) return 0;
  const ps = (p, q, r) => {                                   // punto p, segmento qr
    const dx = r[0] - q[0], dy = r[1] - q[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / l2)) : 0;
    return Math.hypot(p[0] - q[0] - t * dx, p[1] - q[1] - t * dy);
  };
  return Math.min(ps(a, c, d), ps(b, c, d), ps(c, a, b), ps(d, a, b));
}
/** Sposta un'entità del DXF di (dx, dy) (punti nuovi: un punto condiviso fra due entità non si sposta due volte). */
function shiftEnt(e, dx, dy) {
  const sp = (q) => [q[0] + dx, q[1] + dy, ...q.slice(2)];
  if (e.t === "line") { e.a = sp(e.a); e.b = sp(e.b); }
  else if (e.t === "poly" || e.t === "solid") e.pts = e.pts.map(sp);
  else if (e.t === "text") { e.x += dx; e.y += dy; }
  else if (e.t === "circle") e.c = sp(e.c);
}
/** Righe della chitarrina delle sezioni correnti (mm di carta): quote terreno e progetto, distanze parziali e dall'asse. */
export const CROSS_ROWS = Object.freeze([{ k: "zT", mm: 14 }, { k: "zP", mm: 14 }, { k: "dp", mm: 10 }, { k: "da", mm: 12 }]);
/**
 * Testi in fila senza sovrapporsi: c = i centri voluti (crescenti o no), w = passo minimo fra due centri.
 * I testi che si toccherebbero diventano un gruppo a passo w centrato sulla media dei loro centri (il più
 * vicino possibile alle loro colonne); lo = centro minimo (non entrare nella cornice). Ritorna i centri,
 * nello stesso ordine di c.
 */
export function spreadCenters(c, w, lo = -Infinity) {
  const idx = c.map((_, i) => i).sort((a, b) => c[a] - c[b]);
  const cl = [];
  for (const i of idx) {
    cl.push({ items: [i], sum: c[i] });
    for (;;) {
      const B = cl[cl.length - 1], x0 = Math.max(lo, B.sum / B.items.length - (B.items.length - 1) * w / 2);
      B.x0 = x0;
      const A = cl[cl.length - 2];
      if (!A || A.x0 + A.items.length * w <= x0 + 1e-9) break;
      A.items.push(...B.items); A.sum += B.sum; cl.pop();
    }
  }
  const out = new Array(c.length);
  for (const B of cl) B.items.forEach((i, k) => { out[i] = B.x0 + k * w; });
  return out;
}
/** Progressiva come nei disegni: 0+125.00. */
export const chainage = (p) => { const r = Math.round(p * 100) / 100, k = Math.floor(r / 1000 + 1e-9); return k + "+" + (r - 1000 * k).toFixed(2).padStart(6, "0"); };

/**
 * Le tavole del profilo con la chitarra, nello SPAZIO MODELLO di un DXF R2000 (l'impaginazione la fa
 * l'utente): X = progressiva × v / h (1:1000 / 1:100 → progressiva / 10), Y = QUOTA VERA; una finestra a
 * 1:v rende le distanze a 1:h. Le opere una accanto all'altra. Testi e righe in mm di carta (1 mm =
 * v / 1000 unità). sheets = [{ name, lo, hi, zRef?, cols (C.guitarTable), terrain, design, bottom
 * (pezzi [[p, z]…]), envelope? ({ top, base }: l'ingombro dell'opera, layer PRF_INGOMBRO; senza = non si disegna), grades
 * (C.gradeRuns), sections? (C.crossSheets) }]; rows = chiavi di GUITAR_ROWS da
 * mettere (l'ordine resta quello di GUITAR_ROWS); labels = { rows: { k: testo }, title: (nome) => testo,
 * cross: { rows: { zT, zP, dp, da }, marks: { inv, exc, crest, toe }, areas: { chiave: testo }, unit, title:
 * (n, progressiva, kind, ponte) => testo } }. Le sezioni correnti (0.16): non deformate (1 unità = 1 m), ognuna col
 * suo piano di riferimento, in griglia sotto la chitarra della sua opera e larga in carta quanto lei; cross = { guitar,
 * marks, areas, scale? }: chitarrina, quote sul disegno, aree e la scala 1:scale di testi e spazi (0.23.2; senza = 1:v,
 * la stessa finestra del profilo; con un'altra serve una finestra a parte, e l'asse va sul tratteggio TRATTEGGIO_SEZ).
 * La pianta georeferita (0.16, terzo passo): con plan = { scale (1:scale), step, every, tick } e per opera
 * sh.plan = { verts (C.axisVertices), at (p → C.planAt), foot? (C.planFootprint: l'ingombro, anelli chiusi), work?
 * (C.planWork: l'opera vista dall'alto), slopes? (C.planSlopes, 0.26: cigli, piedi e barbette delle scarpate, layer SLOPE_LAYERS
 * solo se ce ne sono) } l'asse va
 * in coordinate VERE con le finche delle sezioni (tick mm per lato, la progressiva oltre il capo sinistro, il
 * numero in un riquadro a destra; senza sezioni picchetti ogni step e progressive ogni every, più inizio e
 * fine), nome dell'opera e freccia nel verso dello scorrimento; profili e sezioni si spostano sotto la
 * pianta di multipli di 100 m (labels.plan.note(dy) ricorda che quota = Y − dy).
 * Il tabulato dei movimenti terra (0.17): con sh.earth (C.earthSheet) una tabella a destra delle sezioni dell'opera, in alto, in più
 * colonne se è più alta della griglia (layer EARTH_LAYERS, misure EARTH_MM); con summary (C.earthSummary) e almeno due opere col
 * tabulato il riepilogo dopo l'ultima. labels.earth = { title: (nome) => testo, head: { n, p, dp, note }, classes: { chiave: testo },
 * sub: { a, v, c, sa, sv, sc } (sottotitoli di area, parziale, progressivo; s… per le blindature), kinds: { kind: nota }, total, tool,
 * diff, summary, work, unitV, unitS }.
 * I tagli (0.18, layer TRIM_LAYERS solo se ce ne sono): sh.trims (C.profileSheet) = una linea verticale nel profilo dal fondo scavo
 * al terreno o alla linea di progetto; cs.trims (C.clipCross; prima cs.trim) = le tracce del taglio nella sezione sul taglio (due se
 * una spezzata la prende dai due lati); sh.plan.trims = [{ a, b, pts?, closed? }] le tracce in pianta (pts = la spezzata, 0.24; closed = il poligono di un taglio locale, 0.27).
 * Ritorna il testo del DXF.
 */
export function profileSheetsDXF({ sheets, rows = GUITAR_ROWS.map((r) => r.k), labels, scale = { h: 1000, v: 100 }, text = { val: 2, head: 2.5, title: 4 }, gap = 40,
  cross = { guitar: true, marks: true, areas: true }, plan = null, summary = null }) {
  const doc = dxfR2000();
  let EL = null, tabTop = null;                                 // layer del tabulato (solo se serve), cima della prima tabella
  const TL = {}, trimLayer = (k) => (TL[k] ||= doc.layer(TRIM_LAYERS[k][0], { color: TRIM_LAYERS[k][1] }));   // layer dei tagli, solo se ce ne sono
  // mm = unità del modello per mm di carta: 1:v nel profilo, 1:cross.scale nelle sezioni correnti (0.23.2, unit() la cambia
  // mentre si disegnano); kx = X per metro di progressiva
  const kx = scale.v / scale.h, pmm = scale.v / 1000, cmm = (cross.scale || scale.v) / 1000;
  let mm, VOFF, VW;
  const tx = (s, h) => String(s).length * h * 0.8 * mm;        // larghezza di un testo in romans.shx (~0,8 h per carattere)
  // valori verticali centrati sul loro asse a 0,4 mm dalla linea (a sinistra; il «dopo» di un salto a destra): con
  // l'allineamento «in basso» AutoCAD lascia lo spazio delle discendenti (0,3 h) e due salti a 5 m si toccavano.
  const unit = (u) => { mm = u; VOFF = (0.4 + text.val / 2) * mm; VW = (text.val + 0.4) * mm; };
  unit(pmm);
  doc.ltype("TRATTEGGIO", "Tratteggio __ __ __", [3 * mm, -1.5 * mm]);   // 3 mm pieno, 1,5 vuoto in carta
  if (cmm !== pmm) doc.ltype("TRATTEGGIO_SEZ", "Tratteggio __ __ __", [3 * cmm, -1.5 * cmm]);   // l'asse delle sezioni, alla loro scala
  const L = {};
  for (const [k, [name, color, ltype]] of Object.entries(SHEET_LAYERS)) L[k] = doc.layer(name, { color, ltype: k === "sAxis" && cmm !== pmm ? "TRATTEGGIO_SEZ" : ltype || "Continuous" });
  doc.style("PROFILI", "romans.shx");
  const M = doc.model;
  const T = (layer, x, y, h, s, o = {}) => M.push({ t: "text", layer, style: "PROFILI", x, y, h: h * mm, s, ...o });
  const f3 = (v) => (Number.isFinite(v) ? v.toFixed(3) : ""), f2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : "");
  const want = GUITAR_ROWS.filter((r) => rows.includes(r.k));
  const headW = Math.max(40, ...want.map((r) => (labels.rows[r.k] || r.k).length * text.head * 0.8 + 8)) * mm;
  const crossHeadW = Math.max(30, ...CROSS_ROWS.map((r) => ((((labels.cross || {}).rows) || {})[r.k] || r.k).length * text.head * 0.8 + 8)) * cmm;
  // in una riga i testi che si toccherebbero (colonne obbligate vicine) si distribuiscono attorno alle loro colonne
  const vrow = (items, ym, lo) => {
    const xs = spreadCenters(items.map((q) => q.c), VW, lo);
    items.forEach((q, i) => T(L.val, xs[i], ym, text.val, q.s, { rot: 90, ha: 1, va: 2 }));
  };
  let X0 = 0;
  for (const sh of sheets) {
    // 6 mm fra la cornice e la prima colonna (i valori stanno a sinistra della loro linea), 6 dopo l'ultima
    const X = (p) => X0 + 6 * mm + (p - sh.lo) * kx, xEnd = X(sh.hi) + 6 * mm;
    const env = sh.envelope ? [...sh.envelope.top, ...sh.envelope.base] : [];
    const all = [...sh.cols.flatMap((c) => [c.zT, ...c.zS, ...c.zF]), ...[...sh.terrain, ...sh.design, ...sh.bottom, ...env].flat().map((q) => q[1])].filter(Number.isFinite);
    const zMin = all.length ? Math.min(...all) : 0, zMax = all.length ? Math.max(...all) : 1;
    const zRef = Number.isFinite(sh.zRef) ? sh.zRef : Math.floor(zMin - 1);
    // profilo: terreno (DTM), scorrimento, fondo scavo e l'ingombro dell'opera (cima e fondo, 0.23.1: solo se sh.envelope)
    for (const [k, list] of [["terr", sh.terrain], ["des", sh.design], ["bot", sh.bottom], ["env", env]]) for (const l of list) M.push({ t: "poly", layer: L[k], pts: l.map(([p, z]) => [X(p), z]) });
    for (const t of sh.trims || []) M.push({ t: "line", layer: trimLayer("prf"), a: [X(t.p), t.z0], b: [X(t.p), t.z1] });       // i tagli (0.18): opera chiusa sul piano
    // piano di riferimento: linea, quota col triangolino, asse verticale a sinistra
    M.push({ t: "line", layer: L.ref, a: [X0 - headW, zRef], b: [xEnd, zRef] });
    T(L.ref, X0 - 1.5 * mm, zRef + 2.5 * mm, text.head, zRef.toFixed(3), { ha: 2 });
    M.push({ t: "poly", layer: L.ref, closed: true, pts: [[X0 - 9 * mm, zRef + 2 * mm], [X0 - 5 * mm, zRef + 2 * mm], [X0 - 7 * mm, zRef]] });
    M.push({ t: "line", layer: L.frame, a: [X0, zRef], b: [X0, Math.max(zMax, zRef) + 5 * mm] });
    // richiami: dalla quota più alta della colonna giù fino al piano di riferimento
    for (const c of sh.cols) {
      const top = Math.max(...[c.zT, ...c.zS].filter(Number.isFinite));
      if (Number.isFinite(top) && top > zRef) M.push({ t: "line", layer: L.lead, a: [X(c.p), top], b: [X(c.p), zRef] });
    }
    T(L.title, X0 - headW, Math.max(zMax, zRef) + 12 * mm, text.title, labels.title(sh.name));
    // chitarra: le righe scelte, sotto il piano di riferimento
    let y = zRef;
    for (const r of want) {
      const h = r.mm * mm, ym = y - h / 2, yb = y - h;
      M.push({ t: "line", layer: L.rows, a: [X0 - headW, yb], b: [xEnd, yb] });
      T(L.head, X0 - headW + 3 * mm, ym, text.head, labels.rows[r.k] || r.k, { va: 2 });
      const tick = (x) => M.push({ t: "line", layer: L.rows, a: [x, y], b: [x, yb] });
      const it = [], vtx = (x, s, after = false) => { if (s) it.push({ c: x + (after ? 1 : -1) * VOFF, s }); };
      const pair = (c, vals, fmt) => {                          // un valore a sinistra della colonna; due (prima | dopo) ai due lati
        const v = vals.map(fmt);
        vtx(X(c.p), v[0]);
        if (v.length > 1 && v[1] !== v[0]) vtx(X(c.p), v[1], true);
      };
      for (let i = 0; i < sh.cols.length; i++) {
        const c = sh.cols[i], x = X(c.p);
        if (r.k === "pts") vtx(x, String(c.n));
        else if (r.k === "zT") vtx(x, f3(c.zT));
        else if (r.k === "ds") vtx(x, f2(c.p));
        else if (r.k === "is") vtx(x, f2(c.ip));
        else if (r.k === "zS") pair(c, c.zS, f3);
        else if (r.k === "zF") pair(c, c.zF, f3);
        else if (r.k === "hF") pair(c, c.hF, f2);
        else if ((r.k === "dp" || r.k === "ip") && i) { const v = f2(r.k === "dp" ? c.dp : c.dip); if (v) it.push({ c: (X(sh.cols[i - 1].p) + x) / 2, s: v }); }
        if ((r.k === "dp" || r.k === "ip") && i && i < sh.cols.length - 1) tick(x);
      }
      vrow(it, ym, X0 + VW / 2);
      if (r.k === "gr") for (const gr of sh.grades) {
        const xa = X(gr.p0), xb = X(gr.p1), w = xb - xa, s1 = (gr.g >= 0 ? "+" : "") + (gr.g * 100).toFixed(2) + "%", s2 = "L = " + gr.L.toFixed(2);
        if (gr.p0 > sh.lo + 1e-6) tick(xa);
        if (Math.max(tx(s1, text.val), tx(s2, text.val)) <= w - 2 * mm) {
          T(L.grade, (xa + xb) / 2, ym + 1.5 * mm, text.val, s1, { ha: 1, va: 2 });
          T(L.grade, (xa + xb) / 2, ym - 2 * mm, text.val, s2, { ha: 1, va: 2 });
        } else if (tx(s1, text.val) <= h - 1 * mm) T(L.grade, (xa + xb) / 2, ym, text.val, s1, { rot: 90, ha: 1, va: 2 });
      }
      y = yb;
    }
    // cornice delle intestazioni e chiusura a destra
    M.push({ t: "poly", layer: L.frame, closed: true, pts: [[X0 - headW, y], [X0, y], [X0, zRef], [X0 - headW, zRef]] });
    M.push({ t: "line", layer: L.rows, a: [xEnd, zRef], b: [xEnd, y] });
    const yTop = y - 20 * mm;
    let xMax = xEnd, yBot = yTop;
    if (sh.sections && sh.sections.length) ({ x: xMax, y: yBot } = crossGrid(sh.sections, X0 - headW, yTop, xEnd - (X0 - headW)));
    // tabulato dei movimenti terra a destra delle sezioni, in alto; più colonne se è più alto della griglia
    if (sh.earth && sh.earth.rows.length) { tabTop = tabTop == null ? yTop : tabTop; xMax = drawEarth(sh.earth, sh.name, Math.max(xMax, xEnd) + EARTH_MM.off * mm, yTop, yTop - yBot); }
    X0 = Math.max(xEnd, xMax) + gap * mm + headW;
  }
  const withEarth = sheets.filter((s) => s.earth && s.earth.rows.length);
  if (summary && withEarth.length > 1) drawSummary(summary, X0 - headW, tabTop);
  if (plan && sheets.some((s) => s.plan)) drawPlan();
  return doc.toString();

  /* ---- tabulato dei movimenti terra (0.17): una tabella per opera, a sezioni ragguagliate ---- */
  function earthLayers() {
    if (!EL) { EL = {}; for (const [k, [name, color]] of Object.entries(EARTH_LAYERS)) EL[k] = doc.layer(name, { color }); }
    return EL;
  }
  // una tabella: cols = [{ w (mm), head, sub?, group? }] (group = testo sopra più colonne: { text, span }); ritorna
  // { x (ascisse dei bordi), row(i, valori, layer), lines(yb) } per disegnare righe e bordi
  function tableFrame(x0, yTop, cols) {
    const E = earthLayers(), xs = [x0];
    for (const c of cols) xs.push(xs[xs.length - 1] + c.w * mm);
    const hH = (EARTH_MM.head + EARTH_MM.sub) * mm, yH = yTop - hH, yS = yTop - EARTH_MM.head * mm;
    M.push({ t: "poly", layer: E.frame, closed: true, pts: [[xs[0], yTop], [xs[xs.length - 1], yTop], [xs[xs.length - 1], yH], [xs[0], yH]] });
    cols.forEach((c, i) => {
      if (i) M.push({ t: "line", layer: E.frame, a: [xs[i], c.group || c.cont ? yS : yTop], b: [xs[i], yH] });
      if (c.group) {
        const x1 = xs[i + c.group.span];
        M.push({ t: "line", layer: E.frame, a: [xs[i], yS], b: [x1, yS] });
        if (i) M.push({ t: "line", layer: E.frame, a: [xs[i], yTop], b: [xs[i], yS] });
        T(E.text, (xs[i] + x1) / 2, (yTop + yS) / 2, text.head, c.group.text, { ha: 1, va: 2 });
      }
      if (c.sub != null) T(E.text, (xs[i] + xs[i + 1]) / 2, (yS + yH) / 2, text.val, c.sub, { ha: 1, va: 2 });
      else T(E.text, (xs[i] + xs[i + 1]) / 2, (yTop + yH) / 2, text.val, c.head, { ha: 1, va: 2 });
    });
    const rh = EARTH_MM.row * mm, pad = 1.5 * mm;
    return {
      xs, yH,
      // una riga: vals[i] = testo della colonna i (null = niente); align[i] 0 sinistra, 1 centro, 2 destra
      row(k, vals, layer, align) {
        const yb = yH - (k + 1) * rh, ym = yb + rh / 2;
        vals.forEach((s, i) => {
          if (s == null || s === "") return;
          const a = align[i], x = a === 0 ? xs[i] + pad : a === 1 ? (xs[i] + xs[i + 1]) / 2 : xs[i + 1] - pad;
          T(layer, x, ym, text.val, s, { ha: a, va: 2 });
        });
        M.push({ t: "line", layer: E.rows, a: [xs[0], yb], b: [xs[xs.length - 1], yb] });
      },
      // i bordi verticali delle righe fino a yb; merge = colonne da 0 a merge-1 senza bordi dentro (la scritta dei totali)
      close(yb, from = 0, merge = 0) {
        xs.forEach((x, i) => { if (!(i > 0 && i < merge)) M.push({ t: "line", layer: E.rows, a: [x, from ? from : yH], b: [x, yb] }); });
      },
    };
  }
  // larghezza di una colonna in mm per i suoi testi più 4 mm di margine: in romans.shx maiuscole e spazi ~1 h, cifre ~0,85 h, il resto
  // ~0,8 h (con 0,8 h per tutti «VI02 come tubo PVC 315» sbordava nella colonna dopo)
  function glyphW(s, h) { return [...String(s)].reduce((a, c) => a + h * (/[A-Z ]/.test(c) ? 1 : /[0-9]/.test(c) ? 0.85 : /[.,:;'|!]/.test(c) ? 0.5 : 0.8), 0); }
  function colW(strs, h = text.val, min = 10) { return Math.max(min, ...strs.map((s) => glyphW(s, h) + 4)); }
  function drawEarth(et, name, x0, yTop, gridH) {
    const E = earthLayers(), EL0 = labels.earth || {}, H0 = EL0.head || {}, CL = EL0.classes || {}, SB = EL0.sub || {}, KD = EL0.kinds || {};
    const fA = (v) => (Number.isFinite(v) ? v.toFixed(3) : ""), fV = (v) => (Number.isFinite(v) ? v.toFixed(2) : "");
    const fD = diffText;
    const rows = et.rows, keys = et.keys;
    // testi per colonna: numero, progressiva, distanza, per classe area | parziale | progressivo, nota
    const cells = rows.map((r, i) => [r.n == null ? "" : String(r.n), chainage(r.p), i ? fV(r.dp) : "",
      ...keys.flatMap((k) => [fA(r.a[k]), i ? fV(r.v[k]) : "", fV(r.c[k])]), KD[r.kind] || ""]);
    const tots = [[EL0.total || "Totale", et.total], ...(et.tool ? [[EL0.tool || "Computo", et.tool]] : [])];
    const sub = (k) => (k === "shore" ? [SB.sa || "Alt. m", SB.sv || "Parz. mq", SB.sc || "Progr. mq"] : [SB.a || "Area mq", SB.v || "Parz. mc", SB.c || "Progr. mc"]);
    const cols = [{ head: H0.n || "Sez." }, { head: H0.p || "Progressiva" }, { head: H0.dp || "Dist. parz." }];
    for (const k of keys) sub(k).forEach((s, j) => cols.push({ sub: s, ...(j ? { cont: true } : { group: { text: CL[k] || k, span: 3 } }) }));
    cols.push({ head: H0.note || "Note" });
    cols.forEach((c, i) => {
      const vals = cells.map((r) => r[i]);
      if (i >= 3 && i < 3 + 3 * keys.length && (i - 3) % 3 === 1) for (const [, t] of tots) vals.push(fV(t[keys[(i - 3) / 3 | 0]]));
      c.w = colW([c.sub != null ? c.sub : c.head, ...vals]);
    });
    // la scritta del gruppo ci deve stare nelle sue tre colonne
    cols.forEach((c, i) => { if (c.group) { const need = glyphW(c.group.text, text.head) + 4, have = c.w + cols[i + 1].w + cols[i + 2].w; if (need > have) c.w += need - have; } });
    // i totali (e lo scarto) portano la scritta nelle prime tre colonne
    const lead = colW([...tots.map(([s]) => s), EL0.diff || "Scarto %"]);
    const w3 = cols[0].w + cols[1].w + cols[2].w;
    if (lead > w3) cols[1].w += lead - w3;
    const nT = tots.length + (et.tool ? 1 : 0), rh = EARTH_MM.row;
    const hH = EARTH_MM.head + EARTH_MM.sub, per = Math.max(20, Math.floor((gridH / mm - hH - nT * rh) / rh));
    const align = cols.map((_, i) => (i === 0 || i === 1 ? 1 : i === cols.length - 1 ? 0 : 2));
    T(L.title, x0, yTop + 4 * mm, 3.5, EL0.title ? EL0.title(name) : name);
    let x = x0, xEndT = x0;
    for (let c0 = 0; c0 < rows.length; c0 += per) {
      const chunk = cells.slice(c0, c0 + per), last = c0 + per >= rows.length;
      const F = tableFrame(x, yTop, cols);
      chunk.forEach((vals, k) => F.row(k, vals, E.text, align));
      let yb = F.yH - chunk.length * rh * mm;
      F.close(yb);
      if (last) {
        const y0 = yb;
        const tv = (t) => ["", "", "", ...keys.flatMap((k) => ["", fV(t[k]), ""]), ""];
        tots.forEach(([s, t], j) => { const v = tv(t); v[0] = s; F.row(chunk.length + j, v, E.tot, align.map((a, i) => (i === 0 ? 0 : a))); });
        if (et.tool) { const v = ["", "", "", ...keys.flatMap((k) => ["", fD(et.diff[k]), ""]), ""]; v[0] = EL0.diff || "Scarto %"; F.row(chunk.length + tots.length, v, E.tot, align.map((a, i) => (i === 0 ? 0 : a))); }
        yb = y0 - nT * rh * mm;
        F.close(yb, y0, 3);
      }
      xEndT = F.xs[F.xs.length - 1];
      x = xEndT + EARTH_MM.gap * mm;
    }
    return xEndT;
  }
  // il riepilogo di tutte le opere (C.earthSummary): una riga per opera coi volumi per classe, totale, computo, scarto
  function drawSummary(sm, x0, yTop) {
    const E = earthLayers(), EL0 = labels.earth || {}, CL = EL0.classes || {};
    const fV = (v) => (Number.isFinite(v) ? v.toFixed(2) : ""), fD = diffText;
    const lines = [...sm.rows.map((r) => [r.name, r.total]), [EL0.total || "Totale", sm.total], ...(sm.tool ? [[EL0.tool || "Computo", sm.tool]] : [])];
    const cells = lines.map(([s, t]) => [s, ...sm.keys.map((k) => fV(t[k]))]);
    if (sm.tool) cells.push([EL0.diff || "Scarto %", ...sm.keys.map((k) => fD(sm.diff[k]))]);
    const cols = [{ head: EL0.work || "Opera" }, ...sm.keys.map((k) => ({ group: { text: CL[k] || k, span: 1 }, sub: k === "shore" ? EL0.unitS || "mq" : EL0.unitV || "mc" }))];
    cols.forEach((c, i) => { c.w = colW([c.sub != null ? c.sub : c.head, ...cells.map((r) => r[i])]); if (c.group) c.w = Math.max(c.w, glyphW(c.group.text, text.head) + 4); });
    T(L.title, x0, yTop + 4 * mm, 3.5, EL0.summary || "Riepilogo");
    const F = tableFrame(x0, yTop, cols), align = cols.map((_, i) => (i ? 2 : 0)), nW = sm.rows.length;
    cells.forEach((v, k) => F.row(k, v, k < nW ? E.text : E.tot, align));
    F.close(F.yH - cells.length * EARTH_MM.row * mm);
  }

  /* ---- pianta georeferita: l'asse in E/N veri, profili e sezioni spostati sotto ---- */
  function drawPlan() {
    const k = plan.scale / 1000, step = plan.step || 25, every = plan.every || 100, Lt = (plan.tick || 10) * k;   // k = metri per mm di carta
    const hN = text.val, hP = text.val, hT = 3.5, pad = 0.4;                         // numeri delle sezioni, progressive, nome; margine dei riquadri (mm)
    doc.ltype("ASSE_PIANTA", "Asse __ . __", [8 * k, -1.5 * k, 1 * k, -1.5 * k]);
    const PL = {}, SLL = {};
    for (const [key, [name, color, ltype]] of Object.entries(PLAN_LAYERS)) PL[key] = doc.layer(name, { color, ltype: ltype || "Continuous" });
    const PM = [];
    const PT = (layer, x, y, h, s, o = {}) => PM.push({ t: "text", layer, style: "PROFILI", x, y, h: h * k, s, ...o });
    // un testo lungo la direzione (dx, dy) ma sempre leggibile, flip = girato di 180°: rotazione in (−80°, 100°], così i testi
    // quasi verticali leggono tutti dal basso in alto (con (−90°, 90°] due progressive vicine si capovolgevano l'una rispetto all'altra)
    const rot = (dx, dy) => { const a = Math.atan2(dy, dx) * 180 / Math.PI, r = ((a % 360) + 360) % 360; return r > 100 + 1e-9 && r <= 280 + 1e-9 ? { r: r - 180, flip: true } : { r: r > 280 ? r - 360 : r, flip: false }; };
    // testi di traverso sul prolungamento delle tacche, oltre Lt dal lato side (+1 sinistra, −1 destra), lungo l'asse occupano solo
    // l'altezza del testo: ognuno al primo posto libero allontanandosi dall'asse (più file: ai salti le sezioni stanno a 2 m), con la
    // distanza vera fra i testi (in curva i prolungamenti si stringono). Ritorna per testo { p, o (inizio), end (fine) } dall'asse.
    const radial = (pos, at, items, side, h, layer) => {
      const rowW = (Math.max(1, ...items.map((q) => q.s.length)) * 0.8 * h + 1.5) * k, clear = (h + 0.6) * k, placed = [];
      for (const q of items) {
        const len = q.s.length * 0.8 * h * k;
        let r = 0, o, a, b;
        for (;; r++) {
          o = Lt + 1.5 * k + r * rowW; a = pos(q.p, side * o); b = pos(q.p, side * (o + len));
          if (r >= 5 || !placed.some((z) => segDist(a, b, z.a, z.b) < clear)) break;
        }
        placed.push({ a, b, p: q.p, o, end: o + len });
        const w = at(q.p), R = side > 0 ? rot(-w.ty, w.tx) : rot(w.ty, -w.tx);
        PT(layer, a[0], a[1], h, q.s, { rot: R.r, ha: R.flip ? 2 : 0, va: 2 });
      }
      return placed;
    };
    for (const sh of sheets) {
      if (!sh.plan) continue;
      const { verts, at } = sh.plan, lo = sh.lo, hi = sh.hi;
      const pos = (p, off) => { const w = at(p); return [w.x - w.ty * off, w.y + w.tx * off]; };        // off > 0 a sinistra guardando avanti
      PM.push({ t: "poly", layer: PL.axis, pts: verts.map((v) => [v.x, v.y, v.b || 0]) });
      for (const t of sh.plan.trims || []) {                                                              // le tracce dei tagli (0.18; spezzate dalla 0.24)
        if (t.pts && t.pts.length > 2) PM.push({ t: "poly", layer: trimLayer("pln"), closed: !!t.closed, pts: t.pts.map((q) => [q[0], q[1]]) });   // chiusa: taglio locale (0.27)
        else PM.push({ t: "line", layer: trimLayer("pln"), a: [t.a[0], t.a[1]], b: [t.b[0], t.b[1]] });
      }
      for (const ring of sh.plan.foot || []) PM.push({ t: "poly", layer: PL.foot, closed: true, pts: ring.map((q) => [q[0], q[1]]) });   // ingombro (C.planFootprint)
      const wk = sh.plan.work;                                                                            // l'opera vista dall'alto (C.planWork)
      if (wk) {
        for (const l of wk.lines) PM.push({ t: "poly", layer: PL.work, pts: l.map((q) => [q[0], q[1]]) });
        for (const [a, b] of wk.cross) PM.push({ t: "line", layer: PL.work, a: [a[0], a[1]], b: [b[0], b[1]] });
      }
      // le scarpate (0.26, C.planSlopes): cigli e piedi, barbette dal ciglio verso il piede; scavo e rilevato su due layer
      for (const k of Object.keys(SLOPE_LAYERS)) {
        const sl = sh.plan.slopes && sh.plan.slopes[k];
        if (!sl || (!sl.lines.length && !sl.ticks.length)) continue;
        const ly = SLL[k] ||= doc.layer(SLOPE_LAYERS[k][0], { color: SLOPE_LAYERS[k][1] });
        for (const l of sl.lines) if (l.length > 1) PM.push({ t: "poly", layer: ly, pts: l.map((q) => [q[0], q[1]]) });
        for (const [a, b] of sl.ticks) PM.push({ t: "line", layer: ly, a: [a[0], a[1]], b: [b[0], b[1]] });
      }
      // finche delle sezioni come quelle di Roads (esempio dell'utente): tutte lunghe Lt per lato e ⟂ al lato su cui cadono; la
      // progressiva in metri («350.000») oltre il capo sinistro e il numero in un riquadro attaccato al capo destro, di traverso come
      // la finca. Niente spostamenti né file: ai salti (sezioni a 2 m) le finche stanno vicine come in Roads (prima i numeri spostati
      // su più file allungavano le tacche: «disordinate, non lunghe tutte uguali»)
      const secs = sh.sections || [];
      let bwMax = 0;
      for (const s of secs) {
        const w = at(s.p), R = rot(w.ty, -w.tx), r = [w.ty, -w.tx], tg = [w.tx, w.ty];
        PM.push({ t: "line", layer: PL.cut, a: pos(s.p, Lt), b: pos(s.p, -Lt) });
        const [px, py] = pos(s.p, Lt + 1 * k);
        PT(PL.cutText, px, py, hP, s.p.toFixed(3), { rot: R.r, ha: R.flip ? 0 : 2, va: 2 });       // il testo finisce (o comincia, se girato) a 1 mm dal capo
        const nb = String(s.n), bw = (nb.length * 0.8 * hN + 2 * pad) * k, bh = (hN + 2 * pad) * k;
        bwMax = Math.max(bwMax, bw);
        const [cx, cy] = pos(s.p, -(Lt + bw / 2));
        const cn = (a, b) => [cx + r[0] * a * bw / 2 + tg[0] * b * bh / 2, cy + r[1] * a * bw / 2 + tg[1] * b * bh / 2];
        PM.push({ t: "poly", layer: PL.cut, closed: true, pts: [cn(-1, -1), cn(1, -1), cn(1, 1), cn(-1, 1)] });
        PT(PL.cutText, cx, cy, hN, nb, { rot: R.r, ha: 1, va: 2 });
      }
      // senza sezioni nel file: picchetti ogni step e progressive (ogni every, inizio e fine) a destra; con le sezioni no (scelta
      // dell'utente: le finche portano già la progressiva)
      if (!secs.length) {
        for (let p = Math.ceil((lo - 1e-6) / step) * step; p <= hi + 1e-6; p += step) PM.push({ t: "line", layer: PL.stake, a: pos(p, -1.5 * k), b: pos(p, 1.5 * k) });
        const lab = [lo, ...Array.from({ length: Math.max(0, Math.floor(hi / every) - Math.ceil(lo / every) + 1) }, (_, i) => (Math.ceil(lo / every) + i) * every), hi]
          .filter((p, i, a) => p >= lo - 1e-6 && p <= hi + 1e-6 && a.findIndex((q) => Math.abs(q - p) < 1e-6) === i).sort((a, b) => a - b);
        for (const q of radial(pos, at, lab.map((p) => ({ p, s: chainage(p) })), -1, hP, PL.stake)) PM.push({ t: "line", layer: PL.stake, a: pos(q.p, 2 * k), b: pos(q.p, -(q.o - 0.5 * k)) });
      }
      // nome dell'opera e freccia nel verso dello scorrimento (dove lo scorrimento scende) oltre i riquadri dei numeri (a destra;
      // senza sezioni a sinistra, libera), nel tratto più dritto (un testo diritto lungo un asse che piega lo attraversava), a pari
      // merito il più vicino a metà
      const ds = (sh.design || []).filter((l) => l.length), z0 = ds.length ? ds[0][0][1] : 0, z1 = ds.length ? ds[ds.length - 1][ds[ds.length - 1].length - 1][1] : 0;
      const span = Math.max(String(sh.name).length * 0.8 * hT, 20) * k + 4 * k, mid = (lo + hi) / 2;
      const side = secs.length ? -1 : 1, oA = secs.length ? Lt + bwMax + 3 * k : 4 * k;
      let pm = mid;
      if (hi - lo > span) {
        let best = Infinity;
        const nc = Math.min(400, Math.ceil((hi - lo - span) / k));
        for (let i = 0; i <= nc; i++) {
          const p = lo + span / 2 + (hi - lo - span) * i / Math.max(1, nc), c = at(p);
          let dev = 0;
          for (let j = 0; j <= 8; j++) { const q = at(p - span / 2 + span * j / 8); dev = Math.max(dev, Math.abs((q.x - c.x) * c.ty - (q.y - c.y) * c.tx)); }
          const sc = dev + 0.001 * Math.abs(p - mid);
          if (sc < best - 1e-9) { best = sc; pm = p; }
        }
      }
      const dir = z1 <= z0 + 1e-9 ? 1 : -1, w = at(pm), t = [w.tx * dir, w.ty * dir], n = [-w.ty, w.tx];
      const [ax, ay] = pos(pm, side * oA), half = 10 * k, head = 3 * k, wing = 0.9 * k;
      const tip = [ax + t[0] * half, ay + t[1] * half], hb = [tip[0] - t[0] * head, tip[1] - t[1] * head];
      PM.push({ t: "line", layer: PL.text, a: [ax - t[0] * half, ay - t[1] * half], b: hb });
      PM.push({ t: "solid", layer: PL.text, pts: [tip, [hb[0] + n[0] * wing, hb[1] + n[1] * wing], [hb[0] - n[0] * wing, hb[1] - n[1] * wing]] });
      const RN = rot(w.tx, w.ty), [nx, ny] = pos(pm, side * (oA + (2 + hT / 2) * k));
      PT(PL.text, nx, ny, hT, sh.name, { rot: RN.r, ha: 1, va: 2 });
    }
    // profili e sezioni sotto la pianta, spostati di multipli di 100 m (la quota si legge come Y − dy)
    const pe = extentsOf(PM), ex = extentsOf(M);
    const dx = Math.floor((pe.x0 - ex.x0) / 100) * 100, dy = Math.floor((pe.y0 - 30 * k - ex.y1 - 1) / 100) * 100;
    for (const e of M) shiftEnt(e, dx, dy);
    const note = labels.plan && labels.plan.note ? labels.plan.note(String(dy)) : "quota = Y - " + dy;
    T(L.title, ex.x0 + dx, ex.y1 + dy + 8 * mm, 3, note);
    M.push(...PM);
  }

  /* ---- sezioni correnti ---- */
  function crossSize(s) {
    const cs = s.cs;
    const zs = [...cs.terrain.map((q) => q[1]), ...cs.design.map((q) => q[1]), ...(cs.cut || []).map((q) => q[1]), ...(cs.surface || []).flat().map((q) => q[1]),
      ...cs.structure.polys.flat().map((q) => q[1]), ...cs.structure.circles.flatMap((c) => [c.z - c.r, c.z + c.r]), ...cs.strata.flatMap((x) => x.poly.map((q) => q[1])), cs.zS, cs.zF]
      .filter(Number.isFinite);
    const zMin = Math.min(...zs), zTop = Math.max(...zs), zRef = Math.floor(zMin - 1);
    const hw = cross.guitar ? crossHeadW : 22 * mm, w = hw + 12 * mm + (cs.u1 - cs.u0), A = areaCols(cs, w);
    const gH = cross.guitar ? CROSS_ROWS.reduce((a, r) => a + r.mm, 0) * mm : 0;
    // fw = quanto occupa in larghezza, titolo compreso: «Sezione 12 - 0+065.64 - vertice di progetto» è più largo della sezione
    // di un tubo e finiva sopra quella accanto
    const title = crossTitle(s), fw = Math.max(w, glyphW(title, 3.5) * mm);
    return { zRef, zTop, hw, w, fw, A, title, h: 9 * mm + (zTop - zRef) + 3 * mm + gH + (A.ss.length ? 2 * mm + Math.ceil(A.ss.length / A.per) * 4 * mm : 0) };
  }
  function crossTitle(s) { const CL = labels.cross || {}; return CL.title ? CL.title(s.n, chainage(s.p), s.kind, s.cs.bridge) : s.n + " - " + chainage(s.p); }
  /* le aree della sezione come testi, in colonne larghe quanto il più lungo dentro la larghezza w */
  function areaCols(cs, w) {
    const CL = labels.cross || {};
    const ss = cross.areas ? cs.areas.map((a) => ((CL.areas || {})[a.key] || a.key) + " " + a.a.toFixed(3) + " " + (CL.unit || "m2")) : [];
    const cw = ss.length ? Math.max(...ss.map((x) => x.length)) * text.val * mm + 6 * mm : 1;      // ~1 h per carattere: con 0,8 «mq» e il testo dopo si toccavano
    return { ss, cw, per: Math.max(1, Math.floor((w + 4 * mm) / cw)) };
  }
  // in griglia: 25 mm di carta fra due sezioni affiancate e 20 fra due file (erano 15 e 15: «un po' troppo vicine», 0.23.1);
  // tutto alla scala delle sezioni (0.23.2), file larghe in carta quanto il profilo (width è nelle unità del profilo)
  function crossGrid(secs, x0, y0, width) {
    unit(cmm);
    try {
      const gx = 25 * mm, gy = 20 * mm, W = width * cmm / pmm;
      let bx = x0, by = y0, rowH = 0, xMax = x0;
      for (const s of secs) {
        const z = crossSize(s);
        if (bx > x0 && bx + z.fw > x0 + W) { bx = x0; by -= rowH + gy; rowH = 0; }
        crossBlock(s, bx, by, z);
        xMax = Math.max(xMax, bx + z.fw);
        bx += z.fw + gx; rowH = Math.max(rowH, z.h);
      }
      return { x: xMax, y: by - rowH };
    } finally { unit(pmm); }
  }
  function crossBlock(s, bx, by, size) {
    const cs = s.cs, CL = labels.cross || {}, { zRef, zTop, hw } = size;
    const X = (u) => bx + hw + 6 * mm + (u - cs.u0), xR = X(cs.u1) + 6 * mm;
    const yD = by - 9 * mm - (zTop - zRef), Y = (z) => yD + (z - zRef);
    const P = (pts) => pts.map(([u, z]) => [X(u), Y(z)]);
    T(L.title, bx, by - 4 * mm, 3.5, size.title);
    // sagome: terreno (spezzato fuori dal DTM), opera, strati, scavo, superficie finita, asse
    let piece = [];
    const flush = () => { if (piece.length > 1) M.push({ t: "poly", layer: L.sTerr, pts: P(piece) }); piece = []; };
    for (const q of cs.terrain) { if (Number.isFinite(q[1])) piece.push(q); else flush(); }
    flush();
    for (const poly of cs.structure.polys) M.push({ t: "poly", layer: L.sWork, closed: true, pts: P(poly) });
    for (const c of cs.structure.circles) M.push({ t: "circle", layer: L.sWork, c: [X(c.u), Y(c.z)], r: c.r });
    for (const st of cs.strata) M.push({ t: "poly", layer: L.sStrata, closed: true, pts: P(st.poly) });
    if (cs.cut) M.push({ t: "poly", layer: L.sCut, pts: P(cs.cut) });
    for (const l of cs.surface || []) M.push({ t: "poly", layer: L.sSurf, pts: P(l) });          // a pezzi: nel canale aperto non attraversa l'acqua
    M.push({ t: "line", layer: L.sAxis, a: [X(0), yD], b: [X(0), Y(zTop) + 3 * mm] });
    for (const t of cs.trim ? cs.trims || [cs.trim] : []) M.push({ t: "line", layer: trimLayer("sez"), a: [X(t.u), yD], b: [X(t.u), Y(zTop) + 3 * mm] });   // la traccia del taglio (due se una spezzata prende la sezione dai due lati)
    // piano di riferimento con la quota e il triangolino, come nel profilo
    M.push({ t: "line", layer: L.ref, a: [bx, yD], b: [xR, yD] });
    T(L.ref, bx + hw - 1.5 * mm, yD + 2.5 * mm, text.head, zRef.toFixed(3), { ha: 2 });
    M.push({ t: "poly", layer: L.ref, closed: true, pts: [[bx + hw - 9 * mm, yD + 2 * mm], [bx + hw - 5 * mm, yD + 2 * mm], [bx + hw - 7 * mm, yD]] });
    // quote sul disegno: scorrimento e fondo scavo a destra dell'asse (sopra e sotto), cigli e piedi verso fuori;
    // un'etichetta che toccherebbe una già messa sale di una riga (piede e ciglio quasi nello stesso punto)
    if (cross.marks) {
      const boxes = [], th = text.val * mm, gapY = 0.6 * th;
      for (const m of cs.marks) {
        const s1 = ((CL.marks || {})[m.key] || m.key) + " " + m.z.toFixed(3), x = X(m.u), yy = Y(m.z), out = m.u < -1e-6 ? -1 : 1, w = tx(s1, text.val);
        M.push({ t: "line", layer: L.sMarks, a: [x, yy], b: [x + out * 1.5 * mm, yy] });
        const down = m.key === "exc", tx0 = x + out * 2 * mm, bx0 = out < 0 ? tx0 - w : tx0;
        let by0 = down ? yy - 0.6 * mm - th : yy + 0.6 * mm;
        for (let k = 0; k < 8 && boxes.some((b) => b.x0 < bx0 + w && bx0 < b.x1 && b.y0 < by0 + th + gapY && by0 < b.y1 + gapY); k++) by0 += (down ? -1 : 1) * (th + gapY);
        boxes.push({ x0: bx0, x1: bx0 + w, y0: by0, y1: by0 + th });
        if (Math.abs(by0 - (down ? yy - 0.6 * mm - th : yy + 0.6 * mm)) > 1e-9) M.push({ t: "line", layer: L.sMarks, a: [x + out * 1.5 * mm, yy], b: [tx0, by0 + th / 2] });
        T(L.sMarks, tx0, by0, text.val, s1, { ha: out < 0 ? 2 : 0, va: 1 });
      }
    }
    let y = yD;
    if (cross.guitar) {
      const tb = s.table;
      for (const c of tb) {
        const top = Math.max(...[c.zT, ...c.zP].filter(Number.isFinite));
        if (Number.isFinite(top) && top > zRef) M.push({ t: "line", layer: L.lead, a: [X(c.u), Y(top)], b: [X(c.u), yD] });
      }
      for (const r of CROSS_ROWS) {
        const h = r.mm * mm, ym = y - h / 2, yb = y - h, it = [];
        const vtx = (x, s, after = false) => it.push({ c: x + (after ? 1 : -1) * VOFF, s });
        M.push({ t: "line", layer: L.rows, a: [bx, yb], b: [xR, yb] });
        T(L.head, bx + 3 * mm, ym, text.head, (CL.rows || {})[r.k] || r.k, { va: 2 });
        tb.forEach((c, i) => {
          const x = X(c.u);
          if (r.k === "zT") { if (Number.isFinite(c.zT)) vtx(x, c.zT.toFixed(3)); }
          else if (r.k === "zP") { if (c.zP.length) vtx(x, c.zP[0].toFixed(3)); if (c.zP.length > 1) vtx(x, c.zP[1].toFixed(3), true); }
          else if (r.k === "da") vtx(x, c.da.toFixed(2));
          else if (r.k === "dp" && i) {
            it.push({ c: (X(tb[i - 1].u) + x) / 2, s: c.dp.toFixed(2) });
            if (i < tb.length - 1) M.push({ t: "line", layer: L.rows, a: [x, y], b: [x, yb] });
          }
        });
        vrow(it, ym, bx + hw + VW / 2);
        y = yb;
      }
      M.push({ t: "poly", layer: L.frame, closed: true, pts: [[bx, y], [bx + hw, y], [bx + hw, yD], [bx, yD]] });
      M.push({ t: "line", layer: L.rows, a: [xR, yD], b: [xR, y] });
    }
    // aree sotto la chitarrina, in colonne larghe quanto il testo più lungo
    const { ss, cw, per } = size.A;
    ss.forEach((x, i) => T(L.sAreas, bx + (i % per) * cw, y - (4 + 4 * Math.floor(i / per)) * mm, text.val, x, { va: 2 }));
  }
}

/* =========================================================================
   Velo (0.22): la superficie finita (C.veloTin, C.veloGrid) nei formati
   dell'idraulico — TIN LandXML, punti a griglia «E N Z», griglia Surfer
   (.grd). I vertici della TIN stanno sulla griglia del millimetro e
   l'origine locale su multipli di 10 m: le coordinate al mm sono esatte.
   ========================================================================= */
const r4 = (v) => String(+v.toFixed(4));
/**
 * Una o più TIN in un LandXML 1.2: surfaces = [{ name, desc, tin, O }] (tin: x, y, z locali attorno a O, tri antiorari).
 * Punti «N E quota» numerati da 1, facce antiorarie viste dall'alto, area in pianta e quote minima e massima.
 */
export function veloLandXML({ surfaces, stamp, app = "viewifc.com — Sviluppo profili" }) {
  const seen = new Set(), body = [];
  for (const s of surfaces) {
    let nm = String(s.name || "Velo"), k = 2;
    while (seen.has(nm)) nm = `${s.name} (${k++})`;
    seen.add(nm);
    const { x, y, z, tri } = s.tin, O = s.O || { x: 0, y: 0 };
    let zMin = Infinity, zMax = -Infinity;
    for (const v of z) { if (v < zMin) zMin = v; if (v > zMax) zMax = v; }
    const pts = new Array(x.length), faces = new Array(tri.length / 3);
    for (let v = 0; v < x.length; v++) pts[v] = `          <P id="${v + 1}">${(y[v] + O.y).toFixed(3)} ${(x[v] + O.x).toFixed(3)} ${r4(z[v])}</P>`;
    for (let t = 0; t < tri.length; t += 3) faces[t / 3] = `          <F>${tri[t] + 1} ${tri[t + 1] + 1} ${tri[t + 2] + 1}</F>`;
    body.push(`    <Surface name="${xmlEsc(nm)}"${s.desc ? ` desc="${xmlEsc(s.desc)}"` : ""}>`,
      `      <Definition surfType="TIN" area2DSurf="${(s.tin.area || 0).toFixed(3)}" elevMin="${zMin.toFixed(3)}" elevMax="${zMax.toFixed(3)}">`,
      "        <Pnts>", ...pts, "        </Pnts>", "        <Faces>", ...faces, "        </Faces>", "      </Definition>", "    </Surface>");
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.landxml.org/schema/LandXML-1.2 http://www.landxml.org/schema/LandXML-1.2/LandXML-1.2.xsd" date="${stamp.date}" time="${stamp.time}" version="1.2">`,
    "  <Units>",
    '    <Metric areaUnit="squareMeter" linearUnit="meter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="HPA" angularUnit="radians" directionUnit="radians"/>',
    "  </Units>",
    `  <Application name="${xmlEsc(app)}" manufacturer="viewifc.com"/>`,
    "  <Surfaces>",
    ...body,
    "  </Surfaces>",
    "</LandXML>",
    "",
  ].join("\n");
}

/** I nodi con quota di una griglia (C.veloGrid) come testo «E N quota» al mm, per est e poi per nord, righe CRLF. */
export function gridXYZ(g) {
  const out = [], S = g.step;
  for (let i = 0; i < g.nx; i++) {
    const E = ((g.i0 + i) * S).toFixed(3);
    for (let j = 0; j < g.ny; j++) { const z = g.z[j * g.nx + i]; if (z === z) out.push(`${E} ${((g.j0 + j) * S).toFixed(3)} ${z.toFixed(3)}`); }
  }
  return out.length ? out.join("\r\n") + "\r\n" : "";
}

/** Il nodo vuoto di Surfer (oltre questo valore non c'è quota). */
export const SURFER_BLANK = 1.70141e38;
/**
 * Una griglia (C.veloGrid) come .grd binario di Surfer: il 6 («DSBB»: nx, ny int16, estremi e quote in double, poi float32) se
 * ogni lato sta in 32 767 nodi, altrimenti il 7 («DSRB»: sezioni con int32 e double). Righe da sud, ognuna da ovest; i nodi senza
 * quota = SURFER_BLANK. Estremi = i nodi agli angoli (non i bordi delle celle). Ritorna { bytes: Uint8Array, version: 6 | 7 }.
 */
export function surferGrid(g) {
  const S = g.step, N = g.nx * g.ny, at = (i) => +(i * S).toFixed(9), x0 = at(g.i0), y0 = at(g.j0);   // 6463937 · 0,1 = 646393,7000000001
  const zMin = Number.isFinite(g.zMin) ? g.zMin : 0, zMax = Number.isFinite(g.zMax) ? g.zMax : 0;
  if (g.nx <= 32767 && g.ny <= 32767) {
    const buf = new ArrayBuffer(56 + 4 * N), dv = new DataView(buf);
    [0x44, 0x53, 0x42, 0x42].forEach((c, i) => dv.setUint8(i, c));
    dv.setInt16(4, g.nx, true); dv.setInt16(6, g.ny, true);
    [x0, at(g.i0 + g.nx - 1), y0, at(g.j0 + g.ny - 1), zMin, zMax].forEach((v, i) => dv.setFloat64(8 + 8 * i, v, true));
    const F = new Float32Array(buf, 56, N);
    for (let k = 0; k < N; k++) { const z = g.z[k]; F[k] = z === z ? z : SURFER_BLANK; }
    if (new Uint8Array(new Float32Array([1]).buffer)[3] !== 0x3f) for (let k = 0; k < N; k++) dv.setFloat32(56 + 4 * k, F[k], true);   // macchina big-endian
    return { bytes: new Uint8Array(buf), version: 6 };
  }
  const buf = new ArrayBuffer(12 + 8 + 72 + 8 + 8 * N), dv = new DataView(buf);
  let o = 0;
  const tag = (s) => { for (let i = 0; i < 4; i++) dv.setUint8(o + i, s.charCodeAt(i)); o += 4; };
  const i32 = (v) => { dv.setInt32(o, v, true); o += 4; }, f64 = (v) => { dv.setFloat64(o, v, true); o += 8; };
  tag("DSRB"); i32(4); i32(1);                                // versione 1: vuoti i valori >= BlankValue
  tag("GRID"); i32(72); i32(g.ny); i32(g.nx); f64(x0); f64(y0); f64(S); f64(S); f64(zMin); f64(zMax); f64(0); f64(SURFER_BLANK);
  tag("DATA"); i32(8 * N);
  for (let k = 0; k < N; k++) { const z = g.z[k]; f64(z === z ? z : SURFER_BLANK); }
  return { bytes: new Uint8Array(buf), version: 7 };
}
