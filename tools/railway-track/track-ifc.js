/* =========================================================================
   Armamento ferroviario (Railway Track) — export IFC 4x3 (tool 21, F3)
   Autore: Alessandro Perugini — BIM Coordinator. Licenza AGPL-3.0.

   Senza DOM (si prova in Node: test/test_track_ifc.js, col web-ifc del viewer
   e con IfcOpenShell). La pagina lo carica solo quando si esporta.
   - Coordinate del file = coordinate dei binari (quelle del federato), niente
     IfcMapConversion; IfcSite nell'origine della scena (metri tondi); gli
     IfcAlignment in coordinate ASSOLUTE (come la Trazione elettrica: stessa
     scrittura di ocs-ifc.js 0.24.0, verificata con IfcOpenShell).
   - Struttura: IfcProject → IfcSite → IfcRailway → un IfcRailwayPart .TRACK.
     per binario (IFC4X3_ADD2: TRACK, non TRACKSTRUCTURE delle bozze), che
     contiene rotaie, traverse e ballast; gli assi nel sito.
   - Rotaie: IfcRail .RAIL. per tratto e lato, tipo IfcRailType per profilo;
     geometria = estrusi del profilo vero (IfcArbitraryClosedProfileDef, uno
     per tipo e lato) lungo la spezzata della rotaia (track-core railSegments:
     entro 1 mm dalla linea vera, rollio compreso). Leggeri e leggibili da tutti
     (niente IfcSectionedSolidHorizontal, che il web-ifc del viewer ignora).
   - Traverse: IfcTrackElement .SLEEPER. una per una, tipo IfcTrackElementType
     .SLEEPER. con la forma in un IfcRepresentationMap; un solo
     IfcProductDefinitionShape per tipo (lo schema lo ammette, F0 §6.5);
     placement cartesiano girato sulla tangente e sul rollio.
   - Ballast: IfcCourse .BALLASTBED. per tratto = il letto sotto le traverse
     (a facce; sezioni tolte dove l'interpolazione le rifà entro 5 mm), che
     aggrega gli intasi fra le traverse: IfcCourse .BALLASTBED. «Intaso k»
     (fra la traversa k e la k+1) con la forma condivisa per tipo di traversa
     e passo, come le traverse. Qto_CourseBaseQuantities del tratto: lunghezza
     e volume (letto + intasi). Prima gli intasi erano IfcMappedItem dentro il
     letto: il web-ifc li leggeva bene, IfcOpenShell li rifaceva uno per uno
     (22 ms l'uno, 19 s per 482 m di binario).
   - Deviatoi (tappa 4, 0.6.4): un IfcRailwayPart .TURNOUTTRACK. per
     deviatoio, aggregato nel .TRACK. del suo corretto (il deviatoio va con
     il binario del corretto), che contiene: le rotaie dal G.E. ai giunti
     d'uscita dei due binari (IfcRail .RAIL., tolte dalle rotaie del
     binario), gli aghi (IfcRail .BLADE.) e le controrotaie (IfcRail
     .CHECKRAIL.) a facce, i traversoni uno per uno (IfcTrackElement
     .SLEEPER., tipo «Traversone»: estruso del rettangolo, numero del piano
     di posa nel Tag), le traverse «F» (il tipo della traversa) e il ballast
     fra i traversoni (IfcCourse .BALLASTBED., col volume in Qto). Pset
     «turnout» sul deviatoio e su aghi, controrotaie e cuore (0.6.7: col
     materiale del pezzo, campo «mat»); «ballast» (0.6.7, prima «turnout»)
     sul ballast fra i traversoni, col campo «turnout»; «bearer» su
     traversoni e «F»; «rail» sulle rotaie.
   - Cuore (0.6.5): il getto del cuore monoblocco, un IfcTrackElement .FROG.
     coi suoi pezzi a facce (zampe di lepre, punta, corpo, base), al posto
     delle due rotaie che si incrociano; Pset «turnout».
   - Pset: job.resolve(kind, valori) → Pset risolti (modulo comune
     pset-core.js col modello del progetto); valori da track-core psetValues.
     I valori uguali si scrivono una volta (IfcPropertySingleValue e
     IfcPropertySet condivisi): con 16 000 traverse il file non raddoppia.
     Dalla 0.4.1 anche IfcProject (somme dei binari esportati) e IfcSite
     (origine E, N). 0.6.8: anche gli intasi, coi Pset «ballast» (progressiva,
     volume e passo loro: psetValues ctx.crib); prima ne erano senza, e i
     controlli IDS (A1 Codice e Disciplina su ogni elemento) li davano mancanti.
   - Schema (0.6.8, job.schema): IFC4X3_ADD2 (di partenza) come sopra; IFC4 e
     IFC2X3 scritti qui, non convertiti, con le classi che hanno:
     - IfcRail, IfcTrackElement, IfcCourse → IfcBuildingElementProxy senza
       PredefinedType (in IFC4 è facoltativo; in IFC2X3 c'è solo la
       CompositionType, vuota) e senza tipi: IfcBuildingElementProxyType ha un
       PredefinedType obbligatorio, che le occorrenze ereditano, e gli IDS di
       commessa («elementi senza attributo PredefinedType») lo vietano. Nome,
       descrizione (progressive), ObjectType (rotaia, traversa, «Pietrisco»),
       Tag, Pset, Qto, materiali e aggregazione degli intasi restano;
     - IfcRailway → IfcBuilding, IfcRailwayPart .TRACK. → IfcBuildingStorey
       (uno per binario, ObjectType «Binario»), .TURNOUTTRACK. →
       IfcBuildingStorey .PARTIAL. aggregato in quello del corretto;
     - niente assi (IfcAlignment è dell'IFC 4x3);
     - IFC4: le forme come in 4x3 (IfcTriangulatedFaceSet, IfcIndexedPolyCurve;
       le liste di punti senza TagList); IFC2X3: IfcFacetedBrep a triangoli,
       profilo delle rotaie IfcPolyline, stili in IfcPresentationStyleAssignment,
       IfcMaterial solo col nome, quantità senza Formula.
   ========================================================================= */
import * as C from "../railway-ocs/ocs-core.js?v=0.24.0";
import * as K from "./track-catalog.js?v=0.6.8";
import * as TC from "./track-core.js?v=0.6.8";
import { stepValue } from "../common/pset-core.js?v=1.1.0";
import { ifcGuid, stepStr, stepReal, chainage } from "../profile-sweep/profile-io.js?v=0.23.2";

/* nomi di partenza (la pagina li passa nella sua lingua) */
export const IFC_LABELS = {
  site: "Sito", railway: "Armamento ferroviario", track: "Binario", railL: "Rotaia sinistra", railR: "Rotaia destra", sleeper: "Traversa", ballast: "Ballast", crib: "Intaso",
  part: "tratto", steel: "Acciaio", concrete: "Calcestruzzo armato precompresso", stone: "Pietrisco", offset: "Offset dall'asse ricevuto",
  turnout: "Deviatoio", bearer: "Traversone", bladeS: "Ago dritto", bladeC: "Ago curvo", check: "Controrotaia", toBallast: "Ballast fra i traversoni", plainF: "Traversa F",
  frog: "Cuore", derived: "ricavato da",
  left: "S", right: "D", bSec: "sezione tipo", bSc: "supercompattato", bwSleeper: "a filo traverse", bwCrest: "alla quota della cresta", fallBoth: "a schiena d'asino", fallL: "a una falda verso sinistra", fallR: "a una falda verso destra",
};
/* colori come nella vista (rotaie grigio chiaro, traverse chiare, ballast scuro; nei deviatoi rotaie in acciaio ambrato,
   aghi e controrotaie in rame, traversoni velati d'ambra) */
const RGB = { rail: [0.706, 0.729, 0.753], sleeper: [0.933, 0.918, 0.878], ballast: [0.486, 0.439, 0.384], toRail: [0.851, 0.714, 0.463], toPart: [0.784, 0.439, 0.235], bearer: [0.918, 0.839, 0.643] };

/**
 * job = {
 *   name (progetto), fileName?, app: { name, version }, date?, guid?: () → GlobalId (test),
 *   schema?: "IFC4X3_ADD2" (di partenza) | "IFC4" | "IFC2X3" (0.6.8),
 *   origin: { x, y } (E, N dell'IfcSite: l'origine della scena), labels?: { …IFC_LABELS nella lingua della pagina },
 *   resolve?: (kind, valori) → [{ name, props: [{ name, type, value }] }]  (senza: niente Pset propri),
 *   tracks: [{ name, T (binario del motore), gauge, align (scrivere l'IfcAlignment), parts (track-core trackPieces) }],
 *   turnouts?: [{ at (indice in tracks del corretto), name, desc, fs, ...track-switch turnoutExport (vals, bearers, plain,
 *     slab, blades, checks, frog), rails: [{ track (nome), s0, ...track-core railPieces }] }]
 * } → { text (STEP), n: { tracks, rails, sleepers, ballast, cribs, aligns, segs, psets, turnouts, bearers, blades, checks, frogs } }
 */
export function trackIfc(job) {
  const L = [];
  let id = 0;
  const e = (s) => { L.push("#" + ++id + "=" + s + ";"); return "#" + id; };
  const G = () => "'" + (job.guid ? job.guid() : ifcGuid()) + "'";
  const R = (x, d = 6) => stepReal(x, d), S = stepStr, lb = { ...IFC_LABELS, ...(job.labels || {}) };
  const O = job.origin || { x: 0, y: 0 };
  const date = job.date || new Date();
  const n = { tracks: 0, rails: 0, sleepers: 0, ballast: 0, cribs: 0, aligns: 0, segs: 0, psets: 0, turnouts: 0, bearers: 0, blades: 0, checks: 0, frogs: 0 };
  // schema (0.6.8): X4 = IFC4X3_ADD2 (classi ferroviarie, assi); V2 = IFC2X3 (forme a facce, stili e quantità del 2x3)
  const SCH = job.schema === "IFC4" || job.schema === "IFC2X3" ? job.schema : "IFC4X3_ADD2", X4 = SCH === "IFC4X3_ADD2", V2 = SCH === "IFC2X3";
  const TESS = V2 ? "Brep" : "Tessellation", TAGS = X4 ? ",$" : "";   // tipo della rappresentazione a facce; TagList delle liste di punti (4x3)
  // elemento: la classe ferroviaria col suo PredefinedType in 4x3; altrimenti IfcBuildingElementProxy senza PredefinedType
  // (IFC4) o CompositionType (IFC2X3). a = GlobalId, OwnerHistory, Name, Description, ObjectType, placement, forma, Tag
  const elem = (cls, pd, a) => e(X4 ? `${cls}(${a},.${pd}.)` : `IFCBUILDINGELEMENTPROXY(${a},$)`);

  // --- progetto (come la Trazione elettrica)
  const org = e(`IFCORGANIZATION($,'viewifc.com',$,$,$)`);
  const pao = e(`IFCPERSONANDORGANIZATION(${e("IFCPERSON($,$,$,$,$,$,$,$)")},${org},$)`);
  const app = e(`IFCAPPLICATION(${org},${S(job.app.version)},${S(job.app.name)},'viewifc-railway-track')`);
  const oh = e(`IFCOWNERHISTORY(${pao},${app},$,.ADDED.,$,$,$,${Math.floor(date.getTime() / 1000)})`);
  const U = [e("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"), e("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)"), e("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)"), e("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")];
  const ua = e(`IFCUNITASSIGNMENT((${U.join(",")}))`);
  const o3 = e("IFCCARTESIANPOINT((0.,0.,0.))");
  const DIRS = new Map();
  const D3 = (x, y, z) => { const k = [x, y, z].map((v) => R(v, 9)).join(","); if (!DIRS.has(k)) DIRS.set(k, e(`IFCDIRECTION((${k}))`)); return DIRS.get(k); };
  const Z = D3(0, 0, 1);
  const wcs = e(`IFCAXIS2PLACEMENT3D(${o3},${Z},${D3(1, 0, 0)})`);
  const ctx = e(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${wcs},$)`);
  const body = e(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const axisCtx = e(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const proj = e(`IFCPROJECT(${G()},${oh},${S(job.name || "")},$,$,$,$,(${ctx}),${ua})`);
  const P3 = (x, y, z, d = 4) => e(`IFCCARTESIANPOINT((${R(x, d)},${R(y, d)},${R(z, d)}))`);
  const A3 = (p, ax, rd) => e(`IFCAXIS2PLACEMENT3D(${p},${ax || "$"},${rd || "$"})`);
  const LP = (rel, a) => e(`IFCLOCALPLACEMENT(${rel || "$"},${a})`);
  const a0 = A3(o3);
  const sitePl = LP(null, A3(P3(O.x, O.y, 0)));
  const site = e(`IFCSITE(${G()},${oh},${S(lb.site)},$,$,${sitePl},$,$,.ELEMENT.,$,$,0.,$,$)`);
  e(`IFCRELAGGREGATES(${G()},${oh},$,$,${proj},(${site}))`);
  const railPl = LP(sitePl, a0);
  const railway = X4 ? e(`IFCRAILWAY(${G()},${oh},${S(job.name || lb.railway)},${S(lb.railway)},$,${railPl},$,$,.ELEMENT.,$)`)
    : e(`IFCBUILDING(${G()},${oh},${S(job.name || lb.railway)},${S(lb.railway)},$,${railPl},$,$,.ELEMENT.,$,$,$)`);
  e(`IFCRELAGGREGATES(${G()},${oh},$,$,${site},(${railway}))`);
  const inSite = [], partsOut = [], mats = { steel: [], concrete: [], stone: [] };

  // --- stili
  const ST = {};
  const st = (k) => ST[k] || (ST[k] = e(`IFCSURFACESTYLE(${S(k)},.BOTH.,(${e(`IFCSURFACESTYLESHADING(${e(`IFCCOLOURRGB($,${RGB[k].map((v) => R(v, 3)).join(",")})`)}${V2 ? "" : ",0."})`)}))`));
  const STA = {};   // IFC2X3: lo stile passa da un IfcPresentationStyleAssignment
  const sty = (k) => (V2 ? STA[k] || (STA[k] = e(`IFCPRESENTATIONSTYLEASSIGNMENT((${st(k)}))`)) : st(k));
  const styled = (item, k) => { e(`IFCSTYLEDITEM(${item},(${sty(k)}),$)`); return item; };

  // --- Pset: valori uguali scritti una volta (IfcPropertySingleValue e IfcPropertySet condivisi), un rel per set
  const PV = new Map(), PSETS = new Map();
  const psetsOf = (kind, vals, target) => {
    if (!job.resolve) return;
    for (const s of job.resolve(kind, vals) || []) {
      if (!s.props || !s.props.length) continue;
      const refs = s.props.map((p) => {
        const v = stepValue(p.type, p.value, S, (x, d) => R(x, d)), k = p.name + "\u0000" + v;
        if (!PV.has(k)) PV.set(k, e(`IFCPROPERTYSINGLEVALUE(${S(p.name)},$,${v},$)`));
        return PV.get(k);
      });
      const key = s.name + "\u0000" + refs.join(",");
      if (!PSETS.has(key)) { PSETS.set(key, { ref: e(`IFCPROPERTYSET(${G()},${oh},${S(s.name)},$,(${refs.join(",")}))`), targets: [] }); n.psets++; }
      PSETS.get(key).targets.push(target);
    }
  };

  // --- tipi
  const RAILTYPES = new Map(), SLTYPES = new Map(), PROFILES = new Map(), CRIBMAPS = new Map();
  // tipi solo in 4x3 (0.6.8: in IFC4 e 2X3 niente IfcBuildingElementProxyType, il cui PredefinedType passerebbe alle occorrenze)
  const railType = (rail) => RAILTYPES.get(rail) || (RAILTYPES.set(rail, { ty: X4 ? e(`IFCRAILTYPE(${G()},${oh},${S(rail)},${S(K.RAILS[rail].label + " · " + K.RAILS[rail].std)},$,$,$,$,$,.RAIL.)`) : null, occ: [] }), RAILTYPES.get(rail));
  const P2 = (u, v) => `(${R(u, 6)},${R(v, 6)})`;
  const profileOf = (rail, side, pr) => {
    const k = rail + "|" + side;
    if (!PROFILES.has(k)) {
      let curve;
      // IFC2X3: spezzata chiusa ripetendo il primo punto
      if (V2) curve = e(`IFCPOLYLINE((${[...pr.pts, pr.pts[0]].map(([u, v]) => e(`IFCCARTESIANPOINT(${P2(u, v)})`)).join(",")}))`);
      else {
        // poligono chiuso dagli indici (1 … n, 1): il contorno del catalogo non ripete il primo punto
        const pts = e(`IFCCARTESIANPOINTLIST2D((${pr.pts.map(([u, v]) => P2(u, v)).join(",")})${TAGS})`);
        curve = e(`IFCINDEXEDPOLYCURVE(${pts},(IFCLINEINDEX((${[...pr.pts.keys()].map((i) => i + 1).join(",")},1))),.F.)`);
      }
      PROFILES.set(k, e(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,${S(rail + " " + (side === "left" ? lb.left : lb.right))},${curve})`));
    }
    return PROFILES.get(k);
  };
  const faceSet = (pos, idx, dx = 0, dy = 0, d = 4) => {
    if (V2) {
      // IFC2X3: IfcFacetedBrep, un IfcFace per triangolo sui punti condivisi
      const P = [];
      for (let i = 0; i < pos.length; i += 3) P.push(e(`IFCCARTESIANPOINT((${R(pos[i] - dx, d)},${R(pos[i + 1] - dy, d)},${R(pos[i + 2], d)}))`));
      const F = [];
      for (let i = 0; i < idx.length; i += 3) F.push(e(`IFCFACE((${e(`IFCFACEOUTERBOUND(${e(`IFCPOLYLOOP((${P[idx[i]]},${P[idx[i + 1]]},${P[idx[i + 2]]}))`)},.T.)`)}))`));
      return e(`IFCFACETEDBREP(${e(`IFCCLOSEDSHELL((${F.join(",")}))`)})`);
    }
    const pts = [];
    for (let i = 0; i < pos.length; i += 3) pts.push(`(${R(pos[i] - dx, d)},${R(pos[i + 1] - dy, d)},${R(pos[i + 2], d)})`);
    const tri = [];
    for (let i = 0; i < idx.length; i += 3) tri.push(`(${idx[i] + 1},${idx[i + 1] + 1},${idx[i + 2] + 1})`);
    return e(`IFCTRIANGULATEDFACESET(${e(`IFCCARTESIANPOINTLIST3D((${pts.join(",")})${TAGS})`)},$,.T.,(${tri.join(",")}),$)`);
  };
  const shapeRep = (items, kind) => e(`IFCSHAPEREPRESENTATION(${body},'Body','${kind}',(${items.join(",")}))`);
  const CTO0 = e(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${o3},1.,$)`);
  // forma condivisa: un IfcMappedItem per tipo; in 4x3 e IFC4 anche un IfcProductDefinitionShape solo per tutte le
  // occorrenze, in IFC2X3 no (ShapeOfProduct SET [1:1]: ogni occorrenza il suo, sullo stesso IfcMappedItem)
  const mapped = (mi) => { const mk = () => e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep([mi], "MappedRepresentation")}))`), one = V2 ? null : mk(); return () => one || mk(); };
  const sleeperType = (type) => {
    if (SLTYPES.has(type)) return SLTYPES.get(type);
    const m = K.sleeperMesh(type), item = styled(faceSet(m.pos, m.idx), "sleeper");
    const map = e(`IFCREPRESENTATIONMAP(${a0},${shapeRep([item], TESS)})`);
    const ty = X4 ? e(`IFCTRACKELEMENTTYPE(${G()},${oh},${S(K.SLEEPERS[type].label)},${S(K.SLEEPERS[type].std)},$,$,(${map}),$,$,.SLEEPER.)`) : null;
    const T = { ty, map, pds: mapped(e(`IFCMAPPEDITEM(${map},${CTO0})`)), occ: [] };
    SLTYPES.set(type, T);
    return T;
  };
  const cribPds = (type, Gp) => {
    const k = type + "|" + Gp;
    if (!CRIBMAPS.has(k)) {
      const m = TC.cribMesh(type, Gp), map = e(`IFCREPRESENTATIONMAP(${a0},${shapeRep([styled(faceSet(m.pos, m.idx, 0, 0, 5), "ballast")], TESS)})`);
      CRIBMAPS.set(k, mapped(e(`IFCMAPPEDITEM(${map},${CTO0})`)));
    }
    return CRIBMAPS.get(k)();
  };

  // --- assi (stessa scrittura di ocs-ifc.js 0.24.0 writeAlign: pianta, profilo, sopraelevazione, progressiva)
  const P2e = (x, y) => e(`IFCCARTESIANPOINT((${R(x)},${R(y)}))`);
  const D2 = (a) => e(`IFCDIRECTION((${R(Math.cos(a), 12)},${R(Math.sin(a), 12)}))`);
  const line0 = () => e(`IFCLINE(${e("IFCCARTESIANPOINT((0.,0.))")},${e(`IFCVECTOR(${e("IFCDIRECTION((1.,0.))")},1.)`)})`);
  const circle0 = (sgn, r) => e(`IFCCIRCLE(${e(`IFCAXIS2PLACEMENT2D(${e(`IFCCARTESIANPOINT((0.,${R(sgn * r)}))`)},${e(`IFCDIRECTION((0.,${sgn > 0 ? "-1." : "1."}))`)})`)},${R(r)})`);
  const writeAlign = (t) => {
    const T = t.T, segs = T.H.segs, hCurve = [], hBiz = [];
    segs.forEach((g, i) => {
      const nx = segs[i + 1], end = C.hEval(g, g.len);
      const kink = nx ? Math.abs(Math.atan2(Math.sin(nx.th0 - end.th), Math.cos(nx.th0 - end.th))) : 0;
      const trans = !nx ? ".DISCONTINUOUS." : kink < 1e-6 ? ".CONTSAMEGRADIENT." : ".CONTINUOUS.";
      const pl = e(`IFCAXIS2PLACEMENT2D(${P2e(g.x0, g.y0)},${D2(g.th0)})`);
      const rad = (k) => (Math.abs(k) > 1e-15 ? 1 / k : 0);
      let type, parent, s0 = 0, len = g.len;
      const dk = (g.k1 - g.k0) / g.len;
      if (g.t === "L" || (Math.abs(g.k0) < 1e-15 && Math.abs(g.k1) < 1e-15)) { type = "LINE"; parent = line0(); }
      else if (g.t === "A" || Math.abs(dk) < 1e-15) { type = "CIRCULARARC"; const sg = Math.sign(g.k0); parent = circle0(sg, 1 / Math.abs(g.k0)); len = sg * g.len; }
      else {
        type = "CLOTHOID";
        const A = Math.sign(dk) * Math.sqrt(1 / Math.abs(dk));
        s0 = g.k0 * A * Math.abs(A);
        parent = e(`IFCCLOTHOID(${e(`IFCAXIS2PLACEMENT2D(${e("IFCCARTESIANPOINT((0.,0.))")},${e("IFCDIRECTION((1.,0.))")})`)},${R(A, 6)})`);
      }
      hCurve.push(e(`IFCCURVESEGMENT(${trans},${pl},IFCLENGTHMEASURE(${R(s0)}),IFCLENGTHMEASURE(${R(len)}),${parent})`));
      const r0 = type === "LINE" ? 0 : rad(g.k0), r1 = type === "LINE" ? 0 : type === "CIRCULARARC" ? r0 : rad(g.k1);
      hBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'H${i + 1}',$,$,$,$,${e(`IFCALIGNMENTHORIZONTALSEGMENT($,$,${P2e(g.x0, g.y0)},${R(g.th0, 12)},${R(r0)},${R(r1)},${R(g.len)},$,.${type}.)`)})`));
    });
    const comp = e(`IFCCOMPOSITECURVE((${hCurve.join(",")}),.F.)`);
    const reps = [e(`IFCSHAPEREPRESENTATION(${axisCtx},'FootPrint','Curve2D',(${comp}))`)];
    const vs = (T.V && T.V.segs) || [], vCurve = [], vBiz = [];
    vs.forEach((v, i) => {
      if (!(v.len > 1e-9)) return;
      const nv = Math.hypot(1, v.g0), nx = vs[i + 1];
      const trans = !nx ? ".DISCONTINUOUS." : Math.abs(nx.g0 - v.g1) < 1e-9 ? ".CONTSAMEGRADIENT." : ".CONTINUOUS.";
      const pl = e(`IFCAXIS2PLACEMENT2D(${e(`IFCCARTESIANPOINT((${R(v.u0)},${R(v.z0)}))`)},${e(`IFCDIRECTION((${R(1 / nv, 12)},${R(v.g0 / nv, 12)}))`)})`);
      const bend = v.R && Math.abs(v.g1 - v.g0) > 1e-12;
      if (bend && v.circ) {
        const r = Math.abs(v.R), sg = Math.sign(v.g1 - v.g0), a0v = Math.atan(v.g0);
        const a1v = Math.asin(Math.max(-1, Math.min(1, Math.sin(a0v) + sg * v.len / r)));
        const sh = sg > 0 ? 1.5 * Math.PI : 0.5 * Math.PI, cx = -sg * r * Math.sin(a0v), cy = sg * r * Math.cos(a0v);
        const cir = e(`IFCCIRCLE(${e(`IFCAXIS2PLACEMENT2D(${e(`IFCCARTESIANPOINT((${R(cx)},${R(cy)}))`)},${e("IFCDIRECTION((1.,0.))")})`)},${R(r)})`);
        vCurve.push(e(`IFCCURVESEGMENT(${trans},${pl},IFCLENGTHMEASURE(${R(r * (a0v + sh))}),IFCLENGTHMEASURE(${R(r * (a1v - a0v))}),${cir})`));
        vBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'V${i + 1}',$,$,$,$,${e(`IFCALIGNMENTVERTICALSEGMENT($,$,${R(v.u0)},${R(v.len)},${R(v.z0)},${R(v.g0, 9)},${R(v.g1, 9)},${R(v.R)},.CIRCULARARC.)`)})`));
      } else if (bend) {
        const c2 = (v.g1 - v.g0) / (2 * v.len);
        const par = e(`IFCPOLYNOMIALCURVE(${e(`IFCAXIS2PLACEMENT2D(${e("IFCCARTESIANPOINT((0.,0.))")},${e("IFCDIRECTION((1.,0.))")})`)},(0.,1.),(0.,${R(v.g0, 9)},${R(c2, 12)}),$)`);
        vCurve.push(e(`IFCCURVESEGMENT(${trans},${pl},IFCPARAMETERVALUE(0.),IFCPARAMETERVALUE(${R(v.len)}),${par})`));
        vBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'V${i + 1}',$,$,$,$,${e(`IFCALIGNMENTVERTICALSEGMENT($,$,${R(v.u0)},${R(v.len)},${R(v.z0)},${R(v.g0, 9)},${R(v.g1, 9)},${R(v.len / (v.g1 - v.g0))},.PARABOLICARC.)`)})`));
      } else {
        vCurve.push(e(`IFCCURVESEGMENT(${trans},${pl},IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(${R(v.len * nv)}),${line0()})`));
        vBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'V${i + 1}',$,$,$,$,${e(`IFCALIGNMENTVERTICALSEGMENT($,$,${R(v.u0)},${R(v.len)},${R(v.z0)},${R(v.g0, 9)},${R(v.g0, 9)},$,.CONSTANTGRADIENT.)`)})`));
      }
    });
    if (vCurve.length) reps.push(e(`IFCSHAPEREPRESENTATION(${axisCtx},'Axis','Curve3D',(${e(`IFCGRADIENTCURVE((${vCurve.join(",")}),.F.,${comp},$)`)}))`));
    const cs = (T.cant || []).slice().sort((p, q) => p.u - q.u), cBiz = [];
    if (cs.some((c) => c.c > 0)) {
      const lr = (c, dir) => (dir > 0 ? [0, c] : dir < 0 ? [c, 0] : [0, 0]);
      for (let i = 0; i + 1 < cs.length; i++) {
        const a = cs[i], b = cs[i + 1], len = b.u - a.u;
        if (!(len > 1e-6)) continue;
        const dir = a.dir || b.dir, [l0, r0] = lr(a.c, a.dir || dir), [l1, r1] = lr(b.c, b.dir || dir);
        const same = Math.abs(l0 - l1) < 1e-9 && Math.abs(r0 - r1) < 1e-9;
        cBiz.push(e(`IFCALIGNMENTSEGMENT(${G()},${oh},'C${cBiz.length + 1}',$,$,$,$,${e(`IFCALIGNMENTCANTSEGMENT($,$,${R(a.u)},${R(len)},${R(l0, 5)},${R(l1, 5)},${R(r0, 5)},${R(r1, 5)},.${same ? "CONSTANTCANT" : "LINEARTRANSITION"}.)`)})`));
      }
    }
    const off = T.off || {}, hasOff = !!(off.h || off.v || (off.rows && off.rows.length));
    const desc = hasOff ? S(lb.offset + ": " + R(off.h || 0, 3) + " / " + R(off.v || 0, 3) + (off.rows && off.rows.length ? " (+" + off.rows.length + ")" : "")) : "$";
    const align = e(`IFCALIGNMENT(${G()},${oh},${S(t.name)},${desc},$,${LP(null, A3(o3))},${e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${reps.join(",")}))`)},$)`);
    const hor = e(`IFCALIGNMENTHORIZONTAL(${G()},${oh},$,$,$,$,$)`);
    e(`IFCRELNESTS(${G()},${oh},$,$,${hor},(${hBiz.join(",")}))`);
    const nested = [hor];
    if (vBiz.length) { const ver = e(`IFCALIGNMENTVERTICAL(${G()},${oh},$,$,$,$,$)`); e(`IFCRELNESTS(${G()},${oh},$,$,${ver},(${vBiz.join(",")}))`); nested.push(ver); }
    if (cBiz.length) { const can = e(`IFCALIGNMENTCANT(${G()},${oh},$,$,$,$,$,${R(t.gauge || 1.5, 5)})`); e(`IFCRELNESTS(${G()},${oh},$,$,${can},(${cBiz.join(",")}))`); nested.push(can); }
    const s0 = T.s0 || 0, g0 = segs[0];
    const ref = e(`IFCREFERENT(${G()},${oh},${S(chainage(s0))},$,$,${LP(null, A3(P3(g0.x0, g0.y0, 0)))},$,.STATION.)`);
    const pst = e(`IFCPROPERTYSET(${G()},${oh},'Pset_Stationing',$,(${e(`IFCPROPERTYSINGLEVALUE('Station',$,IFCLENGTHMEASURE(${R(s0)}),$)`)}))`);
    e(`IFCRELDEFINESBYPROPERTIES(${G()},${oh},$,$,(${ref}),${pst})`);
    nested.push(ref);
    e(`IFCRELNESTS(${G()},${oh},$,$,${align},(${nested.join(",")}))`);
    inSite.push(align); n.aligns++;
    return align;
  };

  // rotaia estrusa lungo la spezzata (binari e deviatoi): r = { side, rail, prof, segs }
  const railShape = (r, sty) => {
    const prof = profileOf(r.rail, r.side, r.prof), items = [];
    for (const g of r.segs) items.push(styled(e(`IFCEXTRUDEDAREASOLID(${prof},${A3(P3(g.o[0] - O.x, g.o[1] - O.y, g.o[2]), D3(...g.z), D3(...g.x))},${Z},${R(g.len, 4)})`), sty));
    n.segs += items.length;
    return e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep(items, "SweptSolid")}))`);
  };

  // --- binari
  const TRK = [];
  const qto = (el, name, list) => e(`IFCRELDEFINESBYPROPERTIES(${G()},${oh},$,$,(${el}),${e(`IFCELEMENTQUANTITY(${G()},${oh},${S(name)},$,$,(${list.map(([t, nm, v]) => e(`${t}(${S(nm)},$,$,${R(v, 4)}${V2 ? "" : ",$"})`)).join(",")}))`)})`);
  for (const t of job.tracks || []) {
    const T = t.T, s0 = T.s0 || 0, Ltr = T.H.length, parts = t.parts || [], multi = parts.length > 1;
    if (t.align !== false && X4) writeAlign(t);   // assi solo in 4x3
    const pl = LP(railPl, a0);
    const rp = X4 ? e(`IFCRAILWAYPART(${G()},${oh},${S(t.name)},${S(chainage(s0) + " – " + chainage(s0 + Ltr))},${S(lb.track)},${pl},$,$,.ELEMENT.,.LONGITUDINAL.,.TRACK.)`)
      : e(`IFCBUILDINGSTOREY(${G()},${oh},${S(t.name)},${S(chainage(s0) + " – " + chainage(s0 + Ltr))},${S(lb.track)},${pl},$,$,.ELEMENT.,$)`);
    partsOut.push(rp); n.tracks++; TRK.push({ rp, pl, kids: [] });
    psetsOf("track", TC.psetValues("track", parts, { name: t.name, s0, L: Ltr, lb }), rp);
    const inPart = [];
    const range = (p) => chainage(s0 + p.u0) + " – " + chainage(s0 + p.u1);
    for (const p of parts) {
      const tag = multi ? " " + p.i : "", ctxP = { name: t.name, s0, L: Ltr, part: p, lb };
      // rotaie: estrusi del profilo lungo la spezzata
      for (const r of p.rails) {
        if (!r.segs.length) continue;
        const el = elem("IFCRAIL", "RAIL", `${G()},${oh},${S((r.side === "left" ? lb.railL : lb.railR) + tag)},${S(range(p))},${S(K.RAILS[r.rail].label)},${LP(pl, a0)},${railShape(r, "rail")},$`);
        railType(r.rail).occ.push(el); mats.steel.push(el); inPart.push(el); n.rails++;
        psetsOf("rail", TC.psetValues("rail", r, ctxP), el);
      }
      // ballast: il letto del tratto (a facce) che aggrega gli intasi; un intaso = un oggetto con la forma condivisa
      // per tipo di traversa e passo (IfcOpenShell e gli altri lo istanziano: come IfcMappedItem dentro il letto
      // IfcOpenShell rifaceva ogni intaso, 22 ms l'uno, minuti per binario)
      if (p.beds.length || p.cribs.length) {
        const items = p.beds.map((b) => styled(faceSet(b.pos, b.idx, O.x, O.y, 3), "ballast"));
        const bpl = LP(pl, a0);
        const el = elem("IFCCOURSE", "BALLASTBED", `${G()},${oh},${S(lb.ballast + tag)},${S(range(p))},${S(lb.stone)},${bpl},${items.length ? e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep(items, TESS)}))`) : "$"},$`);
        mats.stone.push(el); inPart.push(el); n.ballast++;
        qto(el, "Qto_CourseBaseQuantities", [["IFCQUANTITYLENGTH", "Length", p.u1 - p.u0], ["IFCQUANTITYVOLUME", "Volume", p.vol]]);
        psetsOf("ballast", TC.psetValues("ballast", p, ctxP), el);
        const kids = [];
        for (const c of p.cribs) {
          const q = c.pose, cpl = LP(bpl, A3(P3(q.o[0] - O.x, q.o[1] - O.y, q.o[2]), D3(...q.z), D3(...q.x)));
          const ce = elem("IFCCOURSE", "BALLASTBED", `${G()},${oh},${S(lb.crib + " " + c.k)},${S(chainage(s0 + c.u))},${S(lb.crib)},${cpl},${cribPds(c.type, c.G)},${S(String(c.k))}`);
          kids.push(ce); mats.stone.push(ce); n.cribs++;
          psetsOf("ballast", TC.psetValues("ballast", c, { ...ctxP, crib: true }), ce);   // 0.6.8: prima senza Pset
        }
        if (kids.length) e(`IFCRELAGGREGATES(${G()},${oh},$,$,${el},(${kids.join(",")}))`);
      }
      // traverse una per una
      for (const s of p.sleepers) {
        const Ty = sleeperType(s.type), q = s.pose;
        const spl = LP(pl, A3(P3(q.o[0] - O.x, q.o[1] - O.y, q.o[2]), D3(...q.z), D3(...q.x)));
        const el = elem("IFCTRACKELEMENT", "SLEEPER", `${G()},${oh},${S(lb.sleeper + " " + s.k)},${S(chainage(s0 + s.u))},${S(K.SLEEPERS[s.type].label)},${spl},${Ty.pds()},${S(String(s.k))}`);
        Ty.occ.push(el); mats.concrete.push(el); inPart.push(el); n.sleepers++;
        psetsOf("sleeper", TC.psetValues("sleeper", s, ctxP), el);
      }
    }
    if (inPart.length) e(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${G()},${oh},$,$,(${inPart.join(",")}),${rp})`);
  }
  if (partsOut.length) e(`IFCRELAGGREGATES(${G()},${oh},$,$,${railway},(${partsOut.join(",")}))`);

  // --- deviatoi (0.6.4): nel .TRACK. del corretto
  const RECTS = new Map(), BEARERT = { ty: null, occ: [] };
  const p2d0 = e(`IFCAXIS2PLACEMENT2D(${e("IFCCARTESIANPOINT((0.,0.))")},$)`);
  const rect = (len, w) => { const k = R(len, 4) + "|" + R(w, 4); if (!RECTS.has(k)) RECTS.set(k, e(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${p2d0},${R(len, 4)},${R(w, 4)})`)); return RECTS.get(k); };
  const mm = (v) => Math.round(v * 1000);
  for (const t of job.turnouts || []) {
    const tk = TRK[t.at];
    if (!tk) continue;
    const tpl = LP(tk.pl, a0), main = t.vals.main;
    const tp = X4 ? e(`IFCRAILWAYPART(${G()},${oh},${S(t.name)},${S(t.desc || "")},${S(t.fs || lb.turnout)},${tpl},$,$,.ELEMENT.,.LONGITUDINAL.,.TURNOUTTRACK.)`)
      : e(`IFCBUILDINGSTOREY(${G()},${oh},${S(t.name)},${S(t.desc || "")},${S(t.fs || lb.turnout)},${tpl},$,$,.PARTIAL.,$)`);
    tk.kids.push(tp); n.turnouts++;   // nel binario del corretto, o del deviato se il corretto non c'è
    psetsOf("turnout", TC.psetValues("turnout", t.vals), tp);
    const inT = [], here = () => LP(tpl, a0), tess = (m, sty) => e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep([styled(faceSet(m.pos, m.idx, O.x, O.y, 5), sty)], TESS)}))`);
    // rotaie del deviatoio (dal G.E. ai giunti d'uscita, sui due binari)
    for (const r of t.rails || []) {
      if (!r.segs.length) continue;
      const el = elem("IFCRAIL", "RAIL", `${G()},${oh},${S((r.side === "left" ? lb.railL : lb.railR) + " · " + r.track)},${S(chainage(r.s0 + r.u0) + " – " + chainage(r.s0 + r.u1))},${S(K.RAILS[r.rail].label)},${here()},${railShape(r, "toRail")},$`);
      railType(r.rail).occ.push(el); mats.steel.push(el); inT.push(el); n.rails++;
      psetsOf("rail", TC.psetValues("rail", r, { name: r.track, s0: r.s0, part: { i: null, u0: r.u0, u1: r.u1 }, lb }), el);
    }
    // aghi e controrotaie (a facce: la sezione cambia lungo l'ago)
    for (const b of t.blades || []) {
      const el = elem("IFCRAIL", "BLADE", `${G()},${oh},${S(b.which === "straight" ? lb.bladeS : lb.bladeC)},$,${S(K.RAILS[b.rail] ? K.RAILS[b.rail].label : b.rail)},${here()},${tess(b, "toPart")},$`);
      mats.steel.push(el); inT.push(el); n.blades++;
      psetsOf("turnout", TC.psetValues("turnout", t.vals, { mat: lb.steel }), el);
    }
    for (const c of t.checks || []) {
      const el = elem("IFCRAIL", "CHECKRAIL", `${G()},${oh},${S(lb.check + " · " + (c.which === "main" ? main : t.vals.branch || ""))},$,'UIC 33',${here()},${tess(c, "toPart")},$`);
      mats.steel.push(el); inT.push(el); n.checks++;
      psetsOf("turnout", TC.psetValues("turnout", t.vals, { mat: lb.steel }), el);
    }
    // cuore (0.6.5): il getto, un elemento coi suoi pezzi a facce; nel tipo il disegno RFI (o da quale è ricavato)
    if (t.frog) {
      const items = t.frog.parts.map((p) => styled(faceSet(p.pos, p.idx, O.x, O.y, 5), "toPart"));
      const el = elem("IFCTRACKELEMENT", "FROG", `${G()},${oh},${S(lb.frog)},${S(chainage(t.frog.sta))},${S(t.frog.fs || lb.derived + " " + t.frog.ref)},${here()},${e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep(items, TESS)}))`)},$`);
      mats.steel.push(el); inT.push(el); n.frogs++;
      psetsOf("turnout", TC.psetValues("turnout", t.vals, { mat: lb.steel }), el);
    }
    // traversoni: il rettangolo estruso dalla base lungo la normale al piano delle rotaie del corretto (0.6.6: inclinati con la
    // sopraelevazione), x lungo il traversone; numero del piano di posa nel Tag
    if (X4 && t.bearers && t.bearers.length && !BEARERT.ty) BEARERT.ty = e(`IFCTRACKELEMENTTYPE(${G()},${oh},${S(lb.bearer)},${S(lb.concrete)},$,$,$,$,$,.SLEEPER.)`);
    for (const b of t.bearers || []) {
      const ty = `${lb.bearer} ${mm(b.w)} × ${mm(b.h)}`, solid = styled(e(`IFCEXTRUDEDAREASOLID(${rect(b.len, b.w)},${a0},${Z},${R(b.h, 4)})`), "bearer");
      const bpl = LP(tpl, A3(P3(b.o[0] - O.x, b.o[1] - O.y, b.o[2]), D3(...b.z), D3(...b.x)));
      const el = elem("IFCTRACKELEMENT", "SLEEPER", `${G()},${oh},${S(lb.bearer + (b.n !== "" && b.n != null ? " " + b.n : ""))},${S(chainage(b.sta))},${S(ty)},${bpl},${e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep([solid], "SweptSolid")}))`)},${S(String(b.n ?? ""))}`);
      BEARERT.occ.push(el); mats.concrete.push(el); inT.push(el); n.bearers++;
      psetsOf("bearer", TC.psetValues("bearer", { ...b, type: ty }, { name: main, turnout: t.vals.name, lb }), el);
    }
    // traverse «F» del piano di posa: il tipo della traversa, come nei binari
    for (const q of t.plain || []) {
      const Ty = sleeperType(q.type), spl = LP(tpl, A3(P3(q.o[0] - O.x, q.o[1] - O.y, q.o[2]), D3(...q.z), D3(...q.x)));
      const el = elem("IFCTRACKELEMENT", "SLEEPER", `${G()},${oh},${S(lb.plainF)},${S(chainage(q.sta))},${S(K.SLEEPERS[q.type].label)},${spl},${Ty.pds()},'F'`);
      Ty.occ.push(el); mats.concrete.push(el); inT.push(el); n.bearers++;
      psetsOf("bearer", TC.psetValues("bearer", { ...q, type: K.SLEEPERS[q.type].label }, { name: main, turnout: t.vals.name, lb }), el);
    }
    // ballast fra i traversoni
    if (t.slab) {
      const el = elem("IFCCOURSE", "BALLASTBED", `${G()},${oh},${S(lb.toBallast)},$,${S(lb.stone)},${here()},${e(`IFCPRODUCTDEFINITIONSHAPE($,$,(${shapeRep([styled(faceSet(t.slab.pos, t.slab.idx, O.x, O.y, 4), "ballast")], TESS)}))`)},$`);
      mats.stone.push(el); inT.push(el); n.ballast++;
      qto(el, "Qto_CourseBaseQuantities", [["IFCQUANTITYVOLUME", "Volume", t.slab.vol]]);
      psetsOf("ballast", TC.psetValues("ballast", t.slab, { name: main, turnout: t.vals.name, from: t.vals.from, to: t.vals.to, lb }), el);   // 0.6.7: è ballast
    }
    if (inT.length) e(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${G()},${oh},$,$,(${inT.join(",")}),${tp})`);
  }
  for (const tk of TRK) if (tk.kids.length) e(`IFCRELAGGREGATES(${G()},${oh},$,$,${tk.rp},(${tk.kids.join(",")}))`);
  for (const T of [...RAILTYPES.values(), ...SLTYPES.values(), BEARERT]) if (T.ty && T.occ.length) e(`IFCRELDEFINESBYTYPE(${G()},${oh},$,$,(${T.occ.join(",")}),${T.ty})`);
  for (const [k, cat] of [["steel", "Steel"], ["concrete", "Concrete"], ["stone", "Aggregate"]]) if (mats[k].length) e(`IFCRELASSOCIATESMATERIAL(${G()},${oh},$,$,(${mats[k].join(",")}),${e(`IFCMATERIAL(${S(lb[k])}${V2 ? "" : `,$,${S(cat)}`})`)})`);
  // 0.4.1: Pset del progetto (i binari esportati) e del sito (la sua origine)
  psetsOf("project", TC.psetValues("project", (job.tracks || []).map((t) => ({ name: t.name, parts: t.parts || [], L: t.T.H.length, s0: t.T.s0 || 0 })), { name: job.name || "" }), proj);
  psetsOf("site", TC.psetValues("site", { E: O.x, N: O.y }, { name: job.name || "" }), site);
  for (const P of PSETS.values()) e(`IFCRELDEFINESBYPROPERTIES(${G()},${oh},$,$,(${P.targets.join(",")}),${P.ref})`);
  if (inSite.length) e(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${G()},${oh},$,$,(${inSite.join(",")}),${site})`);

  const iso = date.toISOString().slice(0, 19);
  const text = [
    "ISO-10303-21;", "HEADER;",
    `FILE_DESCRIPTION(('ViewDefinition [${X4 ? "ReferenceView" : V2 ? "CoordinationView_V2.0" : "ReferenceView_V1.2"}]'),'2;1');`,
    `FILE_NAME(${S((job.fileName || job.name || "railway-track") + ".ifc")},'${iso}',(''),('viewifc.com'),${S(job.app.name + " " + job.app.version)},'viewifc.com','');`,
    `FILE_SCHEMA(('${SCH}'));`, "ENDSEC;", "DATA;", ...L, "ENDSEC;", "END-ISO-10303-21;", "",
  ].join("\n");
  return { text, n };
}
