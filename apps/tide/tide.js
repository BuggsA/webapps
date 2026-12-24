/* ==========================================================================
   Tide — the moon moving the ocean, on a globe seen from the moon.

   Built (see docs/tide-build-plan.md): Phase 0 data prep + harmonic engine
   (lib/harmonics.js, gated on NOAA); Phase 1 the globe (camera at the
   sub-lunar point, EOT20 tide field as light on water, land, day/night,
   the moon disc); Phase 2 your place (Open-Meteo / NOAA series, the
   readout, inland grace, offline); Phase 3 time (scrub −3 d … +15 d,
   play at 1 h/s); Phase 4 chrome + a11y + reduced motion; Phase 5 finish.

   Seaside edition. Tides and sunlight are separate globe layers.
   Ports and the selected-coast pennant use the same camera projection.
   The planner and the globe share the original forecast and astronomy.

     TIME MODEL          — now0, live / hold / play, scrub, clock
     PLACE + SERIES      — geocode, device, coast distance, NOAA proximity,
                           loadSeries() (cached), turning points, heightAt();
                           up to 3 saved places, cycled by tapping the name
                           (phase 10: docs/tide-v2-plan.md)
     PICK                — long-press the globe to set your place: unproject(),
                           nearestCoast() snap, a tethered preview card (Tonight's
                           .card shape) with an explicit "Use this place" commit —
                           docs/tide-tap-select-research.md, built 2026-09-17
     READOUT             — updateReadout(): state line, rows, range, moon, sun;
                           OFFICIAL_TIDES (phase 11: docs/tide-v2-plan.md) —
                           per-country hand-off links, the model-vs-NOAA
                           comparison line, the open-coast error note
     WEEK                — the next 7 days as rows + the 14-day lowest/highest
                           line (docs/tide-v2-plan.md phase 7), inside Detail
     DATUM + UNITS       — heightNum()'s datum shift, tideRate() (phase 8:
                           docs/tide-v2-plan.md), the two word controls
     DAYLIGHT + CALENDAR — civilTwilight(), daylight-filtered turns, the
                           .ics export (phase 9: docs/tide-v2-plan.md), source
     DETAIL              — setDetail()/sizeDetail(): the on-demand panel for turns/
                           range/moon/sun (source + hand-off stay always visible) —
                           docs/tide-panel-research.md, Option C, decided 2026-09-16
     CURVE               — paintCurve() (36 h hairline in the readout), nightBands(),
                           sizeCurve(), pointer-drag-to-scrub on the curve
     INPUT               — drag, wheel, pinch, keys, buttons
     SOUND               — one slow tone following the place's height, off
                           by default (phase 12, optional: docs/tide-v2-plan.md)
     THE LOOP / ENTRY
   ========================================================================== */
'use strict';

const A = window.Astronomy;
const H = window.Harmonics;
const track = (window.Telemetry && window.Telemetry.track) || function () {};

/* --- TUNABLES ---------------------------------------------------------- */
const REDUCED    = matchMedia('(prefers-reduced-motion: reduce)').matches;
const DAY        = 86400e3;
const SCRUB_PAST = 3 * DAY, SCRUB_AHEAD = 15 * DAY;
const PLAY_RATE  = 3600;             // simulated seconds per real second (1 h/s)
const ZOOM_PLACE = 3.2;              // zoom when flying to a place
const ZOOM_MAX   = 14;
const EASE_BACK  = 4000;             // ms, drag offset returns to the moon's view
const INLAND_KM  = 25;               // beyond this: "N km from the sea"
const NOAA_KM    = 15;               // within this: official NOAA prediction
const CURVE_BEFORE = 6 * 3600e3, CURVE_AFTER = 30 * 3600e3;  // the readout curve's window
const TONE_HZ_LO = 160, TONE_HZ_HI = 320;   // phase 12: one octave, low and warm — heard, not noticed
const TONE_GAIN = 0.05;                     // quiet on purpose: ambient, never competes with anything
const TONE_GLIDE_S = 2.5;                   // "slow tone" — the pitch drifts, it never jumps
const LONGPRESS_MS   = 550;          // hold time to register a pick — matches Maps' own
const LONGPRESS_SLOP = 8;            // px of drift tolerated before it's a drag, not a hold
const SEA_L0 = 0.35, SEA_LA = 0.20;  // luminance: L = L0 + LA·tanh(|η/0.6|^0.65)

const LS_PLACE = 'tide.place';            // pre-phase-10 single-place key, migrated once (see `places` init)
const LS_PLACES = 'tide.places';          // phase 10: up to 3, most-recently-used first
const MAX_PLACES = 3;
const LS_UNITS = 'tide.units', LS_DATUM = 'tide.datum';
const FPS_CAP  = REDUCED ? 4 : 30;

/* --- STATE ------------------------------------------------------------- */
const state = {
  t: Date.now(), now0: Date.now(), mode: 'live', playFrom: 0,
  lat: NaN, lon: NaN, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, place: '',
  located: false, inlandKm: 0, coastLat: NaN, coastLon: NaN,
  series: null,           // { src, pts:[{t,v}], turns:[{t,v,type}], name, country, mllwOffset }
  airTemp: null,          // { t0, step, v[] } — hourly 2m air temp, independent of the tide source
  seaTemp: null,          // { t0, step, v[] } — hourly sea surface temp, ALSO independent of the tide
                          // source (Open-Meteo's marine model covers a NOAA-official coast too — a
                          // NOAA station's own predictions carry no water-temperature sensor reading)
  units: (() => { try { const u = localStorage.getItem(LS_UNITS); if (u === 'ft' || u === 'm') return u; } catch (_) {} return /-US$/i.test(navigator.language || '') ? 'ft' : 'm'; })(),
  datum: (() => { try { const d = localStorage.getItem(LS_DATUM); return d === 'mllw' || d === 'msl' ? d : null; } catch (_) { return null; } })(),   // null: not chosen, see datumNow()
};
const cam = { lat: 0, lon: 0, zoom: 1 };            // what is drawn
const view = { mode: 'moon', off: { lat: 0, lon: 0 }, pan: { lat: 0, lon: 0 }, zoom: 1,
               ease: null, fly: 0 };                // where it is going
let W = 0, Hh = 0, dpr = 1;
let R = 0, cx = 0, cy = 0;                          // globe radius/centre, CSS px
let land110 = null, land50 = null, stations = null;
let pendingPick = null;             // { lat, lon, x, y, name, country } — the tethered preview, if open
let geo110 = null, geo50 = null;                     // rings as unit vectors + a bounding cap
let field = null;                                   // { names, ampC[], ampS[], N, nlon, nlat, lon0, lat0 }
const eta = new Float32Array(360 * 180);

let etaAt = -Infinity;
let lastFrame = 0, dirty = true;

/* --- ELEMENTS ---------------------------------------------------------- */
const $ = id => document.getElementById(id);
const el = {
  canvas: $('globe'), moon: $('moon'), readout: $('readout'), rule: $('ro-rule'),
  roPlace: $('ro-place'), roState: $('ro-state'), roTemp: $('ro-temp'), roTurns: $('ro-turns'), roRange: $('ro-range'),
  roMoon: $('ro-moon'), roSun: $('ro-sun'), roSrc: $('ro-src'), roError: $('ro-error'),
  roCompare: $('ro-compare'), roHand: $('ro-handoff'),
  locate: $('locate'), input: $('place-input'), results: $('place-results'), msg: $('locate-msg'),
  useDevice: $('use-device'), justLook: $('just-look'),
  controls: $('controls'), btnNow: $('btn-now'), btnPlay: $('btn-play'), scrub: $('scrub'),
  clock: $('clock'), btnHide: $('btn-hide'), btnListen: $('btn-listen'), btnWhere: $('btn-where'), btnAbout: $('btn-about'),
  about: $('about'), aboutClose: $('about-close'), curve: $('curve'),
  roDetail: $('ro-detail'), btnDetail: $('btn-detail'),
  roWeek: $('ro-week'), btnWeek: $('btn-week'), roExtreme: $('ro-extreme'),
  btnDatum: $('btn-datum'), btnUnits: $('btn-units'),
  roDayLow: $('ro-day-low'), roDayHigh: $('ro-day-high'), btnCalendar: $('btn-calendar'),
  pick: $('pick-card'), pickName: $('pick-name'), pickUse: $('pick-use'),
};
const ctx = el.canvas.getContext('2d', { alpha: false });
const curveCtx = el.curve.getContext('2d');
let curveW = 0, curveH = 0;
const buf = document.createElement('canvas');       // low-res sea/land/light pass
const bctx = buf.getContext('2d', { willReadFrequently: true });
let bw = 0, bh = 0, bs = 0.5;                       // buffer size + scale (CSS px → buffer px)

/* --- SMALL MATH -------------------------------------------------------- */
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
const wrapLon = d => ((d + 540) % 360) - 180;
const easeOutCubic = u => 1 - Math.pow(1 - u, 3);
// atan2 / asin to ~1e-5 rad (a 6-term odd polynomial) — the per-pixel pass
// spends most of its time here, and Math.atan2 is 2–3× slower.
function fatan(x) { const x2 = x * x; return x * (0.99997726 + x2 * (-0.33262347 + x2 * (0.19354346 + x2 * (-0.11643287 + x2 * (0.05265332 - 0.01172120 * x2))))); }
function fatan2(y, x) {
  const ax = Math.abs(x), ay = Math.abs(y);
  const swap = ay > ax, r = swap ? ax / ay : (ax === 0 ? 0 : ay / ax);
  let a = fatan(r);
  if (swap) a = 1.5707963267948966 - a;
  if (x < 0) a = 3.141592653589793 - a;
  return y < 0 ? -a : a;
}
function fasin(v) { return fatan2(v, Math.sqrt(Math.max(0, 1 - v * v))); }
function kmBetween(lat1, lon1, lat2, lon2) {
  const x = wrapLon(lon2 - lon1) * Math.cos((lat1 + lat2) * 0.5 * D2R), y = lat2 - lat1;
  return Math.sqrt(x * x + y * y) * 111.2;
}

/* --- COLOUR ------------------------------------------------------------ */

// η (m) → sea luminance, precomputed at 1 cm from −8 m to +8 m
const ETA_LUT = new Float32Array(1601);
for (let i = 0; i <= 1600; i++) { const e = (i - 800) / 100; ETA_LUT[i] = SEA_L0 + SEA_LA * Math.tanh(Math.sign(e) * Math.pow(Math.abs(e) / 0.6, 0.65)); }

/* --- ASTRONOMY GLUE ---------------------------------------------------- */
// Sub-point (lat, lon deg) of a body: where it is straight overhead.
function subPoint(body, ms) {
  const time = A.MakeTime(new Date(ms));
  const vec = A.GeoVector(body, time, true);
  const eqd = A.RotateVector(A.Rotation_EQJ_EQD(time), vec);
  const eq = A.EquatorFromVector(eqd);
  const gst = A.SiderealTime(time);                       // hours
  return { lat: eq.dec, lon: wrapLon((eq.ra - gst) * 15), dist: eq.dist };
}
function moonInfo(ms) {
  const time = A.MakeTime(new Date(ms));
  const ill = A.Illumination(A.Body.Moon, time);
  return { phase: A.MoonPhase(time), frac: ill.phase_fraction };
}
function riseSet(body, lat, lon, dayStartMs) {
  const obs = new A.Observer(lat, lon, 0), t0 = A.MakeTime(new Date(dayStartMs));
  const r = A.SearchRiseSet(body, obs, +1, t0, 1), s = A.SearchRiseSet(body, obs, -1, t0, 1);
  return { rise: r ? r.date.getTime() : null, set: s ? s.date.getTime() : null };
}
// civil twilight (sun at −6°) — same shape as riseSet, one altitude
// different: SearchAltitude takes the boundary as a parameter instead of
// assuming the horizon. Null at high latitude in permanent twilight/dark.
function civilTwilight(lat, lon, dayStartMs) {
  const obs = new A.Observer(lat, lon, 0), t0 = A.MakeTime(new Date(dayStartMs));
  const dawn = A.SearchAltitude(A.Body.Sun, obs, +1, t0, 1, -6);
  const dusk = A.SearchAltitude(A.Body.Sun, obs, -1, t0, 1, -6);
  return { dawn: dawn ? dawn.date.getTime() : null, dusk: dusk ? dusk.date.getTime() : null };
}

/* --- DATA -------------------------------------------------------------- */
async function loadLand() {
  if (land110) return;
  const r = await fetch('data/land-110m.json'); const j = await r.json();
  land110 = j.rings.map(f => new Float32Array(f));
  geo110 = prepRings(land110);
  if (!land50) buildLandMask(land110);
  dirty = true;
}
function loadCoast() {
  if (land50) return;
  if (!loadCoast.pending) {
    loadCoast.pending = fetchCoast().finally(() => { loadCoast.pending = null; });
  }
  return loadCoast.pending;
}
async function fetchCoast() {
  try {
    const r = await fetch('data/land-50m.bin'); const ab = await r.arrayBuffer();
    const dv = new DataView(ab); let o = 8; const n = dv.getUint32(4, true); const rings = [];
    for (let k = 0; k < n; k++) {
      const m = dv.getUint32(o, true); o += 4;
      const ring = new Float32Array(m * 2);
      for (let i = 0; i < m; i++) { ring[i * 2] = dv.getInt16(o, true) / 100; ring[i * 2 + 1] = dv.getInt16(o + 2, true) / 100; o += 4; }
      rings.push(ring);
    }
    land50 = rings; geo50 = prepRings(rings); buildLandMask(land50); dirty = true;
  } catch (_) { /* Use the coarser local coastline when available. */ }
}
async function loadField() {
  fieldStatus='pending';
  atlasMode(layer);
  try {
    const meta = await (await fetch('data/tide-field.json')).json();
    const ab = await (await fetch('data/' + meta.file)).arrayBuffer();
    const nlon = meta.nlon, nlat = meta.nlat, N = nlon * nlat, names = meta.constituents;
    const ampC = [], ampS = []; let o = 0;
    for (let c = 0; c < names.length; c++) {
      const amp = new Uint16Array(ab, o, N); o += N * 2;
      const ph = new Uint8Array(ab, o, N); o += N;
      const C = new Float32Array(N), S = new Float32Array(N);
      for (let k = 0; k < N; k++) {
        const a = amp[k] * meta.ampScale, g = ph[k] * meta.phaseScale * D2R;
        C[k] = a * Math.cos(g); S[k] = a * Math.sin(g);
      }
      ampC.push(C); ampS.push(S);
    }
    field = { names, ampC, ampS, N, nlon, nlat, lon0: meta.lon0, lat0: meta.lat0 };
    etaAt=-Infinity;fieldStatus='ready';
  } catch (_) { fieldStatus='failed'; }
  atlasMode(layer);
}
async function loadStations() {
  if (stations) return stations;
  try { stations = await (await fetch('data/noaa-stations.json')).json(); } catch (_) { stations = []; }
  return stations;
}

/* --- FIELD ------------------------------------------------------------- */
// η per cell at time t. Recomputed when t moves by more than a minute.
function computeField(t) {
  if (!field || Math.abs(t - etaAt) < 60e3) return;
  etaAt = t;
  const args = H.args(t, field.names);
  eta.fill(0);
  for (let c = 0; c < field.names.length; c++) {
    const a = args[field.names[c]]; if (!a) continue;
    const fc = a.f * Math.cos(a.arg * D2R), fs = a.f * Math.sin(a.arg * D2R);
    const C = field.ampC[c], S = field.ampS[c];
    for (let k = 0; k < field.N; k++) eta[k] += C[k] * fc + S[k] * fs;
  }
}
// bilinear sample of η at (lat, lon) degrees
function sampleEta(lat, lon) {
  const nlon = field.nlon, nlat = field.nlat;
  let u = lon - field.lon0; u -= Math.floor(u / 360) * 360;
  let v = clamp(lat - field.lat0, 0, nlat - 1.0001);
  const i0 = Math.floor(u) % nlon, i1 = (i0 + 1) % nlon, fu = u - Math.floor(u);
  const j0 = Math.floor(v), j1 = Math.min(j0 + 1, nlat - 1), fv = v - j0;
  const a = eta[j0 * nlon + i0], b = eta[j0 * nlon + i1], c = eta[j1 * nlon + i0], d = eta[j1 * nlon + i1];
  return (a + (b - a) * fu) * (1 - fv) + (c + (d - c) * fu) * fv;
}

/* --- CAMERA ------------------------------------------------------------ */
let sub = { lat: 0, lon: 0 }, sunPt = { lat: 0, lon: 0 }, moonI = { phase: 0, frac: 0.5 };
function cameraTarget() {
  if (view.mode === 'place') return { lat: view.pan.lat, lon: view.pan.lon, zoom: view.zoom };
  let off = view.off;
  if (view.ease) {                       // easing back to the moon's view
    const u = clamp((performance.now() - view.ease.t0) / EASE_BACK, 0, 1);
    const k = 1 - easeOutCubic(u);
    off = { lat: view.ease.lat * k, lon: view.ease.lon * k };
    view.off = off;
    if (u >= 1) view.ease = null;
  }
  return { lat: clamp(sub.lat + off.lat, -89, 89), lon: wrapLon(sub.lon + off.lon), zoom: 1 };
}
function stepCamera(dtMs) {
  const tg = cameraTarget();
  if (REDUCED) {
    if(cam.lat!==tg.lat||cam.lon!==tg.lon||cam.zoom!==tg.zoom)dirty=true;
    cam.lat=tg.lat;cam.lon=tg.lon;cam.zoom=tg.zoom;view.fly=0;return;
  }
  const tau = view.fly ? 650 : 220;
  const k = 1 - Math.exp(-dtMs / tau);
  cam.lat += (tg.lat - cam.lat) * k;
  cam.lon = wrapLon(cam.lon + wrapLon(tg.lon - cam.lon) * k);
  cam.zoom += (tg.zoom - cam.zoom) * k;
  if (view.fly && Math.abs(tg.zoom - cam.zoom) < 0.01 && Math.abs(wrapLon(tg.lon - cam.lon)) < 0.05) view.fly = 0;
  const moving = Math.abs(tg.lat - cam.lat) > 0.01 || Math.abs(wrapLon(tg.lon - cam.lon)) > 0.01 || Math.abs(tg.zoom - cam.zoom) > 0.002;
  if (moving) dirty = true;
}
function flyToPlace() {
  view.mode = 'place'; view.pan = { lat: state.coastLat, lon: state.coastLon }; view.zoom = ZOOM_PLACE; view.fly = 1; view.ease = null;
  if (!TidePlanner.active) loadCoast();          // the planner draws no coastline: do not race the tide for it
  dirty = true;
}
function backToMoon() {
  view.mode='moon';view.off={lat:0,lon:0};view.ease=null;
  view.zoom=1;view.fly=1;dirty=true;
  track('moon');
}

/* --- PROJECTION -------------------------------------------------------- */
let sinP0 = 0, cosP0 = 1, lam0 = 0;
let sunCam = [0, 0, 1], moonCam = [0, 0, 1];
function toCam(lat, lon) {             // world unit vector → camera frame (x right, y up, z out)
  const p = lat * D2R, l = lon * D2R, cp = Math.cos(p);
  const v = [cp * Math.cos(l), cp * Math.sin(l), Math.sin(p)];
  const sl = Math.sin(lam0), cl = Math.cos(lam0);
  const right = [-sl, cl, 0], up = [-sinP0 * cl, -sinP0 * sl, cosP0], fwd = [cosP0 * cl, cosP0 * sl, sinP0];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return [dot(v, right), dot(v, up), dot(v, fwd)];
}
function frameConstants() {
  sinP0 = Math.sin(cam.lat * D2R); cosP0 = Math.cos(cam.lat * D2R); lam0 = cam.lon * D2R;
  sunCam = toCam(sunPt.lat, sunPt.lon);
  moonCam = toCam(sub.lat, sub.lon);
  const sl = Math.sin(lam0), cl = Math.cos(lam0);
  basis = { r: [-sl, cl, 0], u: [-sinP0 * cl, -sinP0 * sl, cosP0], f: [cosP0 * cl, cosP0 * sl, sinP0] };
}
// forward: returns [x, y, z] in unit-sphere camera coords
function project(lat, lon) {
  const p = lat * D2R, dl = lon * D2R - lam0, cp = Math.cos(p), sp = Math.sin(p), cdl = Math.cos(dl);
  return [cp * Math.sin(dl), cosP0 * sp - sinP0 * cp * cdl, sinP0 * sp + cosP0 * cp * cdl];
}
// inverse: screen px → {lat,lon} on the sphere, or null if the point misses the globe
function unproject(px, py) {
  const X = (px - cx) / R, Y = (cy - py) / R, r2 = X * X + Y * Y;
  if (r2 >= 1) return null;
  const Z = Math.sqrt(1 - r2);
  return { lat: fasin(clamp(Z * sinP0 + Y * cosP0, -1, 1)) * R2D, lon: wrapLon((lam0 + fatan2(X, Z * cosP0 - Y * sinP0)) * R2D) };
}

/* --- PAINT ------------------------------------------------------------- */
// Rings → unit vectors (x,y,z per vertex) + a bounding cap (centre vector,
// angular radius) so a frame can skip rings that cannot be on screen and
// project the rest with nine multiplies instead of four trig calls.
function prepRings(rings) {
  return rings.map(ring => {
    const n = ring.length >> 1, v = new Float32Array(n * 3);
    let sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < n; i++) {
      const p = ring[i * 2 + 1] * D2R, l = ring[i * 2] * D2R, cp = Math.cos(p);
      const x = cp * Math.cos(l), y = cp * Math.sin(l), z = Math.sin(p);
      v[i * 3] = x; v[i * 3 + 1] = y; v[i * 3 + 2] = z; sx += x; sy += y; sz += z;
    }
    const L = Math.hypot(sx, sy, sz) || 1; const c = [sx / L, sy / L, sz / L];
    let minDot = 1;
    for (let i = 0; i < n; i++) { const d = v[i * 3] * c[0] + v[i * 3 + 1] * c[1] + v[i * 3 + 2] * c[2]; if (d < minDot) minDot = d; }
    return { v, n, c, ang: Math.acos(clamp(minDot, -1, 1)) };
  });
}
let basis = { r: [0, 1, 0], u: [0, 0, 1], f: [1, 0, 0] };
// Land as an equirectangular raster (0.125°), rasterised once from the rings.
// Sampled per pixel by (lat, lon) — no limb clipping, no polar-ring trouble.
const MW = 2880, MH = 1440;
let landMask = null;
function buildLandMask(rings) {
  const c = document.createElement('canvas'); c.width = MW; c.height = MH;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.beginPath();
  for (const ring of rings) {
    const n = ring.length >> 1;
    for (let i = 0; i < n; i++) {
      const x = (ring[i * 2] + 180) / 360 * MW, y = (90 - ring[i * 2 + 1]) / 180 * MH;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
  }
  g.fill('evenodd');
  const d = g.getImageData(0, 0, MW, MH).data, m = new Uint8Array(MW * MH);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  landMask = m; dirty = true;
}
function currentGeo() { return (cam.zoom >= 2.2 && geo50) ? geo50 : geo110; }
// project the current ring set once per frame: [{ pts (unit-disc coords), n, front }]
let projected = [];
function projectRings() {
  const geo = currentGeo(); projected = [];
  if (!geo) return;
  const { r, u, f } = basis;
  // how much of the sphere can be on screen: the farthest viewport corner from the centre
  const far = Math.max(Math.hypot(cx, cy), Math.hypot(W - cx, cy), Math.hypot(cx, Hh - cy), Math.hypot(W - cx, Hh - cy));
  const half = far >= R ? Math.PI / 2 : Math.asin(far / R);
  for (const g of geo) {
    const cd = g.c[0] * f[0] + g.c[1] * f[1] + g.c[2] * f[2];
    if (Math.acos(clamp(cd, -1, 1)) - g.ang > half + 0.02) continue;      // entirely off the hemisphere in view
    // the ring's projection lies within a screen circle around its cap centre
    const gx = g.c[0] * r[0] + g.c[1] * r[1] + g.c[2] * r[2], gy = g.c[0] * u[0] + g.c[1] * u[1] + g.c[2] * u[2];
    const rr = R * Math.sin(Math.min(g.ang, Math.PI / 2)) + 2, px = cx + R * gx, py = cy - R * gy;
    if (px + rr < 0 || px - rr > W || py + rr < 0 || py - rr > Hh) continue;   // off the viewport
    const n = g.n, v = g.v, pts = new Float32Array(n * 2), zs = new Float32Array(n); let front = false;
    for (let i = 0; i < n; i++) {
      const vx = v[i * 3], vy = v[i * 3 + 1], vz = v[i * 3 + 2];
      let x = vx * r[0] + vy * r[1] + vz * r[2], y = vx * u[0] + vy * u[1] + vz * u[2];
      const z = vx * f[0] + vy * f[1] + vz * f[2];
      if (z < 0) { const L = Math.hypot(x, y) || 1; x /= L; y /= L; } else front = true;
      pts[i * 2] = x; pts[i * 2 + 1] = y; zs[i] = z;
    }
    if (front) projected.push({ pts, zs, n });
  }
}
function paintSea() {
  const img = bctx.createImageData(bw, bh), d = img.data;
  const bR = R * bs, bcx = cx * bs, bcy = cy * bs;
  const x0 = Math.max(0, Math.floor(bcx - bR - 2)), x1 = Math.min(bw, Math.ceil(bcx + bR + 2));
  const y0 = Math.max(0, Math.floor(bcy - bR - 2)), y1 = Math.min(bh, Math.ceil(bcy + bR + 2));
  const [sx, sy, sz] = sunCam;
  const edge=1.3/bR, haveField=!!field, sunny=layer==='sun';
  for (let py = y0; py < y1; py++) {
    const Y = (bcy - (py + 0.5)) / bR;
    for (let px = x0; px < x1; px++) {
      const X = (px + 0.5 - bcx) / bR;
      const r2 = X * X + Y * Y;
      if (r2 > (1 + edge) * (1 + edge)) continue;
      const rr = Math.sqrt(r2);
      const aEdge = rr > 1 ? clamp((1 + edge - rr) / edge, 0, 1) : 1;
      const Z = rr >= 1 ? 0 : Math.sqrt(1 - r2);
      const idx = (py * bw + px) * 4;
      const sp = Z * sinP0 + Y * cosP0;
      const lat = fasin(clamp(sp, -1, 1)) * R2D;
      let lon = (lam0 + fatan2(X, Z * cosP0 - Y * sinP0)) * R2D;
      lon -= Math.floor((lon + 180) / 360) * 360;                 // → [−180, 180)
      // land fraction: bilinear over the 0.125° raster → a soft, antialiased coast
      let landF = 0;
      if (landMask) {
        const fy = clamp((90 - lat) / 180 * MH - 0.5, 0, MH - 1.001), fx = (lon + 180) / 360 * MW - 0.5;
        const y0 = fy | 0, y1 = Math.min(y0 + 1, MH - 1), ty = fy - y0;
        const x0 = (Math.floor(fx) + MW) % MW, x1 = (x0 + 1) % MW, tx = fx - Math.floor(fx);
        const r0 = y0 * MW, r1 = y1 * MW;
        landF = (landMask[r0 + x0] * (1 - tx) + landMask[r0 + x1] * tx) * (1 - ty) + (landMask[r1 + x0] * (1 - tx) + landMask[r1 + x1] * tx) * ty;
      }
      const sun=X*sx+Y*sy+Z*sz;
      const lit=sunny?smooth(-.09,.12,sun):1;
      const shade=.82+.18*Z;
      const m=(!sunny&&haveField&&landF<1)?sampleEta(lat,lon):0;
      const i=clamp(Math.round(m*100)+800,0,1600)*3;
      const ice=smooth(64,77,Math.abs(lat));
      const leaf=clamp((lat+35)/90,0,1);
      const red=lerp(atlasSea[i],lerp(110+55*leaf,241,ice),landF);
      const green=lerp(atlasSea[i+1],lerp(198+21*leaf,245,ice),landF);
      const blue=lerp(atlasSea[i+2],lerp(128+5*leaf,219,ice),landF);
      const dusk=sunny?Math.max(0,1-Math.abs(sun-.02)*10):0;
      d[idx]=lerp(15+landF*36,red*shade,lit)+dusk*60;
      d[idx+1]=lerp(49+landF*51,green*shade,lit)+dusk*24;
      d[idx+2]=lerp(98+landF*12,blue*shade,lit);
      d[idx+3]=255*aEdge;
    }
  }
  bctx.putImageData(img, 0, 0);
}

// Globe explorer. Keep a fixed tide scale as the camera rotates or the day changes.
// Daylight is a separate presentation of the same geometry.
let layer = 'tides', fieldStatus='loading', portsVisible=true;
const ports = [
  ['Atlantic City',39.3567,-74.4181,'America/New_York','US'],
  ['Lisbon',38.69,-9.145,'Europe/Lisbon','PT'],
  ['Cape Town',-33.903,18.425,'Africa/Johannesburg','ZA'],
  ['Rio',-22.906,-43.167,'America/Sao_Paulo','BR'],
  ['San Francisco',37.8063,-122.4659,'America/Los_Angeles','US'],
  ['Reykjavík',64.15,-21.94,'Atlantic/Reykjavik','IS'],
  ['Sydney',-33.856,151.216,'Australia/Sydney','AU'],
  ['Tokyo',35.64,139.78,'Asia/Tokyo','JP'],
  ['Honolulu',21.307,-157.867,'Pacific/Honolulu','US'],
  ['Mumbai',18.94,72.84,'Asia/Kolkata','IN'],
  ['Singapore',1.266,103.85,'Asia/Singapore','SG'],
  ['Auckland',-36.84,174.77,'Pacific/Auckland','NZ'],
  ['Vancouver',49.29,-123.12,'America/Vancouver','CA'],
  ['Lima',-12.135,-77.037,'America/Lima','PE'],
  ['Dakar',14.68,-17.43,'Africa/Dakar','SN']
];
function atlasHome(snap=false){
  view.mode='place';view.zoom=1;view.ease=null;view.fly=1;
  view.pan=state.located&&Number.isFinite(state.coastLat)&&Number.isFinite(state.coastLon)?{lat:state.coastLat,lon:state.coastLon}:{lat:19,lon:-39};
  if(snap||REDUCED) Object.assign(cam,view.pan,{zoom:1});
  dirty=true;
}
function atlasMode(next){
  layer=next;
  $('at-tides').setAttribute('aria-pressed',String(layer==='tides'));
  $('at-sun').setAttribute('aria-pressed',String(layer==='sun'));
  const label=layer==='sun'?'Night to daylight':field?'Lower to higher model tide':fieldStatus!=='failed'?'Loading tide model…':'Tide model unavailable';
  $('at-scale').classList.toggle('sun',layer==='sun');
  $('at-scale').textContent=label;
  $('at-reload').hidden = layer !== 'tides' || fieldStatus !== 'failed';
  dirty=true;
}
function atlasSetup(){
  for(let i=0;i<ports.length;i++){
    const [name,lat,lon,tz,country]=ports[i];
    $('at-p'+i).onclick=()=>{
      cancelPick();
      if(!el.about.hidden)showAbout(false);
      if(textHidden)setTextHidden(false);
      setMode('live');state.t=Date.now();clockAt=0;
      enter({name,lat,lon,tz,country},'search');
    };
  }
  $('at-reload').onclick = () => loadField();
  $('at-forecast').onclick = () => {
    $('tp-back').click();
    if (!$('tp-forecast').hidden) {
      $('tp-chart').focus({preventScroll:true});
      $('tp-forecast').scrollIntoView({block:'start'});
    }
  };
  $('at-tides').onclick=()=>atlasMode('tides');
  $('at-sun').onclick=()=>atlasMode('sun');
  $('at-plus').onclick=()=>zoomBy(1.52,cx,cy);
  $('at-minus').onclick=()=>zoomBy(1/1.52,cx,cy);
  $('at-home').onclick=()=>atlasHome();
  $('at-close').onclick=()=>showLocate(false);
  $('at-coasts').onclick=()=>{
    portsVisible=!portsVisible;
    $('at-coasts').setAttribute('aria-pressed',String(portsVisible));dirty=true;
  };
  $('at-my').onclick=()=>{if(state.located){flyToPlace();setTextHidden(false);}};
  el.canvas.addEventListener('keydown',ev=>{
    const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[ev.key];
    if(!d)return;
    ev.preventDefault();atlasUnlock();
    view.pan.lon=wrapLon(view.pan.lon+d[0]*12/view.zoom);
    view.pan.lat=clamp(view.pan.lat+d[1]*12/view.zoom,-89,89);dirty=true;
  });
  atlasMode(layer);
}
function atlasUnlock(){
  if(view.mode==='place')return;
  view.mode='place';view.ease=null;view.fly=0;
  view.pan={lat:cam.lat,lon:cam.lon};view.zoom=cam.zoom;
}
function atlasLayout(){
  const phone=W<=760, compact=Hh<=570;
  const show=state.located&&!el.readout.hidden&&!textHidden;
  const gutter=show&&!phone?Math.min(380,W*.36):0;
  const top=compact?65:phone?(show?Math.min(331,128+Hh*.25):176):87;
  const bottom=compact?(phone?120:84):phone?(show?182:204):142;
  const room=Math.max(112,Hh-top-bottom);
  cx=(W+gutter)/2;
  cy=top+room/2;
  const base=Math.max(56,Math.min((W-gutter)*(phone ? .445 : .416),room*.489));
  R=base*cam.zoom;
}
function atlasLabels(){
  const show=state.located&&!el.readout.hidden&&!textHidden;
  const focus=!!pendingPick||!el.locate.hidden||!el.about.hidden;
  const maxY=Hh-(Hh<=570?120:W<=760?184:148);
  const used=[],phoneSpace=W<=760&&Hh>570;
  for(let i=0;i<ports.length;i++){
    const [,lat,lon]=ports[i],pin=$('at-p'+i);
    const [x,y,z]=project(lat,lon),px=cx+x*R,py=cy-y*R;
    const visible=portsVisible&&!focus&&z>.31&&px>60&&px<W-60&&py>(phoneSpace?212:114)&&py<maxY&&
      !(show&&(W<=760?py<Math.min(375,172+Hh*.25):px<420))&&!(px>W-130&&py>Hh*.31&&(!phoneSpace||show))&&
      (!state.located||kmBetween(state.coastLat,state.coastLon,lat,lon)>75)&&
      !used.some(pos=>Math.abs(pos[0]-px)<115&&Math.abs(pos[1]-py)<57);
    pin.hidden=!visible;
    if(visible){
      used.push([px,py]);
      pin.style.transform='translate3d('+Math.round(px)+'px,'+Math.round(py)+'px,0) translate(-50%,-100%)';
    }
  }
  $('at-help').hidden=show||focus;
  $('at-my').hidden=el.btnHide.hidden=el.btnListen.hidden=!state.located;
  $('at-tools').hidden=focus;
  $('at-legend').hidden=focus;
  $('at-phase').textContent=Math.round(moonI.frac*100)+'%';
  el.moon.setAttribute('aria-pressed',String(view.mode==='moon'));
}
// A hand-printed ocean palette. Negative and positive excursions share
// the harmonic engine's monotonic compression, symmetric about zero.
const atlasSea=new Uint8ClampedArray(1601*3);
for(let i=0;i<1601;i++){
  const t=(ETA_LUT[i]-SEA_L0)/SEA_LA;
  const end=t<0?[19,69,151]:[103,232,215];
  [5,152,191].forEach((v,c)=>atlasSea[3*i+c]=lerp(v,end[c],Math.abs(t)));
}
function atlasSky(){
  const sky=ctx.createRadialGradient(W*.44,Hh*.52,0,W*.46,Hh*.48,Math.max(W*.78,Hh*.89));
  sky.addColorStop(0,'#174d71');sky.addColorStop(.6,'#0b3055');sky.addColorStop(1,'#071c3a');
  ctx.fillStyle=sky;ctx.fillRect(0,0,W,Hh);
  let seed=2611;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  ctx.save();
  for(let i=0;i<Math.min(W*Hh/4800,360);i++){
    const x=random()*W,y=random()*Hh,k=random();
    const size=k>.936?3+4*random():.6+random()*1.2;
    ctx.fillStyle=i%4?'#bee9fc':'#ffda83';ctx.globalAlpha=k>.936 ? .87 : random()*.55+.16;
    if(Math.hypot(x-cx,y-cy)<R+12)continue;
    ctx.beginPath();
    if(k>.936){
      ctx.moveTo(x,y-size*1.4);
      for(let j=1;j<=4;j++)ctx.quadraticCurveTo(x,y,x+Math.sin(j*Math.PI/2)*size,y-Math.cos(j*Math.PI/2)*size*1.4);
    }else ctx.arc(x,y,size,0,Math.PI*2);
    ctx.fill();
  }
  ctx.restore();
  if(cam.zoom>1.15)return;
  ctx.save();ctx.globalAlpha=.28;ctx.lineWidth=1.1;ctx.strokeStyle='#bcefff';
  ctx.setLineDash([4,8]);ctx.beginPath();ctx.ellipse(cx,cy,R*1.36,R*.53,-.37,0,Math.PI*2);ctx.stroke();
  ctx.restore();
}
function atlasRim(){
  ctx.save();
  ctx.beginPath();ctx.arc(cx,cy,R,0,Math.PI*2);
  ctx.strokeStyle='#163e60';ctx.lineWidth=7;ctx.stroke();
  ctx.strokeStyle='#a5eeeb';ctx.lineWidth=2.4;ctx.stroke();
  ctx.restore();
}
function atlasCoasts(){
  ctx.save();ctx.beginPath();ctx.lineJoin='round';ctx.lineCap='round';
  for (const p of projected){
    let pen=false;
    for(let i=0;i<p.n;i++){
      if(p.zs[i]<.045){pen=false;continue;}
      const x=cx+R*p.pts[i*2],y=cy-R*p.pts[i*2+1];
      if(pen)ctx.lineTo(x,y);else ctx.moveTo(x,y);
      pen=true;
    }
  }
  ctx.strokeStyle='rgba(0,70,102,.38)';ctx.lineWidth=cam.zoom>2?3:2.3;ctx.stroke();
  ctx.strokeStyle=layer==='sun'?'rgba(255,239,180,.64)':'rgba(255,247,195,.94)';
  ctx.lineWidth=cam.zoom>2?1.65:1.18;ctx.stroke();
  ctx.restore();
}
function atlasWaves(){
  if(cam.zoom>2.2||layer!=='tides'||!landMask)return;
  ctx.save();ctx.strokeStyle='rgba(255,255,246,.58)';ctx.lineWidth=1.45;ctx.lineCap='round';
  ctx.beginPath();
  for(let i=0;i<128;i++){
    const lat=74-(i%13)*12+4*Math.sin(i*11.07),lon=wrapLon(i*137.50776);
    const [x,y,z]=project(lat,lon);
    if(z<.39)continue;
    const u=Math.floor((lon+180)*MW/360),v=Math.floor((90-lat)*MH/180);
    if(landMask[v*MW+u]||landMask[v*MW+u+16]||landMask[v*MW+u-16])continue;
    const a=cx+R*x,b=cy-R*y,k=(R<195?2.7:4)*z;
    ctx.moveTo(a-2*k,b);ctx.quadraticCurveTo(a-k,b+k*.78,a,b);ctx.quadraticCurveTo(a+k,b+k*.78,a+2*k,b);
  }
  ctx.stroke();ctx.restore();
}

function paintPlace() {
  if (!state.located) return;
  const [x, y, z] = project(state.coastLat, state.coastLon);
  if (z <= 0.01) return;
  const sx = cx + R * x, sy = cy - R * y;
  ctx.save();
  ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(sx,sy-30);
  ctx.lineWidth=3;ctx.strokeStyle='#103250';ctx.stroke();
  ctx.beginPath();ctx.moveTo(sx,sy-31);ctx.lineTo(sx+23,sy-24);ctx.lineTo(sx,sy-17);
  ctx.closePath();ctx.fillStyle='#ff5935';ctx.fill();ctx.strokeStyle='#fff8e5';ctx.lineWidth=2;ctx.stroke();
  ctx.beginPath();ctx.arc(sx,sy,5,0,Math.PI*2);ctx.fill();ctx.stroke();ctx.restore();
}
// The pending pick (docs/tide-tap-select-research.md): a lighter, dashed
// ring — deliberately distinct from paintPlace()'s committed marker above —
// tethered to #pick-card by a hairline, the same leader-line shape Tonight
// uses for its tap-to-select card. Positions from the live projection every
// frame, same as the moon marker, so it drifts correctly with the globe;
// if the point rotates past the limb the preview no longer means anything
// concrete, so it's dropped rather than left stranded off in space.
function paintPick() {
  if (!pendingPick) return;
  const [X, Y, Z] = project(pendingPick.lat, pendingPick.lon);
  if (Z <= 0.02) { cancelPick(); return; }
  const px = cx + R * X, py = cy - R * Y;
  ctx.save();
  ctx.strokeStyle = 'rgba(243,238,228,0.55)'; ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(243,238,228,0.85)';
  ctx.beginPath(); ctx.arc(px, py, 2, 0, Math.PI * 2); ctx.fill();
  const cw = el.pick.offsetWidth || 220, ch = el.pick.offsetHeight || 70;
  const m=14,topLimit=Hh<=570?70:W<=760?116:80;
  const bottomLimit = (el.controls.hidden ? Hh : el.controls.getBoundingClientRect().top) - m;
  const lx = clamp(px + 18, m, Math.max(m, W - cw - m));
  const ly = clamp(py + 16, topLimit, Math.max(topLimit, bottomLimit - ch));
  el.pick.style.left = lx + 'px'; el.pick.style.top = ly + 'px';
  const tx = clamp(px, lx, lx + cw), ty = clamp(py, ly, ly + ch);
  ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(tx, ty); ctx.stroke();
  ctx.restore();
}
// The Moon control follows the physical phase even when viewing a fixed coast.
function updateMoonBadge(){
  const P=moonI.phase, rx=Math.max(.01,14*Math.abs(Math.cos(P*D2R)));
  const sweep=Math.cos(P*D2R)>0?0:1;
  $('at-lit').setAttribute('d','M16 2A14 14 0 0 1 16 30A'+rx+' 14 0 0 '+sweep+' 16 2Z');
  $('at-lit').setAttribute('transform',P<180?'':'translate(32 0) scale(-1 1)');
}
let grainPat = null;
function bakeGrain() {
  const c = document.createElement('canvas'); c.width = c.height = 96;
  const g = c.getContext('2d'), im = g.createImageData(96, 96);
  let s = 0x9e3779b9;
  for (let i = 0; i < im.data.length; i += 4) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    const v = 128 + ((s >>> 0) % 97) - 48;
    im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  grainPat = ctx.createPattern(c, 'repeat');
}
function paintGrain() {
  if (!grainPat) return;
  ctx.save(); ctx.globalAlpha = 0.05; ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = grainPat; ctx.fillRect(0, 0, W, Hh); ctx.restore();
}

function paint() {
  if (!bw || !bh || !W || !Hh) { resize(); if (!bw || !bh) return; }
  atlasLayout(); frameConstants();
  // buffer resolution follows the globe's on-screen area (~160k px in the pass)
  const want = clamp(Math.sqrt((drag||state.mode==='play'||view.fly?115000:285000) / Math.max(1, Math.min(Math.PI * R * R, W * Hh))), 0.25, 1);
  if (Math.abs(want - bs) > 0.08) { bs = want; bw = Math.ceil(W * bs); bh = Math.ceil(Hh * bs); buf.width = bw; buf.height = bh; paint.sig = null; }
  // rings are projected only for the coast hairline (zoomed in), and only
  // when the camera has moved
  if (currentGeo()) {
    const sig = [cam.lat.toFixed(3), cam.lon.toFixed(3), cam.zoom.toFixed(3), cx | 0, cy | 0, currentGeo()===geo50].join(',');
    if (sig !== paint.sig) { projectRings(); paint.sig = sig; }
  }
  paintSea();
  atlasSky();
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(buf,0,0,bw,bh,0,0,W,Hh);
  atlasCoasts();atlasWaves();atlasRim();paintGrain();paintPlace();paintPick();
  atlasLabels();updateMoonBadge();
}
/* --- CANVAS SIZING ----------------------------------------------------- */
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; Hh = window.innerHeight;
  if (!W || !Hh) { dirty = true; return; }
  el.canvas.width = Math.round(W * dpr); el.canvas.height = Math.round(Hh * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bs = clamp(Math.sqrt(90000 / (W * Hh)), 0.25, 1);
  bw = Math.ceil(W * bs); bh = Math.ceil(Hh * bs); paint.sig = null;
  buf.width = bw; buf.height = bh;
  if (!grainPat) bakeGrain();
  dirty = true;
}

/* --- TIME MODEL -------------------------------------------------------- */
function scrubRange() { return { a: state.now0 - SCRUB_PAST, b: state.now0 + SCRUB_AHEAD }; }
function setScrubFromT() {
  const { a, b } = scrubRange();
  const u = clamp((state.t - a) / (b - a), 0, 1);
  el.scrub.value = Math.round(u * 1000);
  el.scrub.style.setProperty('--p', (u * 100).toFixed(2) + '%');
}
function setMode(mode) {
  state.mode = mode;
  el.btnPlay.textContent = mode === 'play' ? 'Pause' : 'Play';
  el.btnPlay.setAttribute('aria-pressed', mode === 'play' ? 'true' : 'false');
  if(mode==='play')state.playFrom=state.t>=scrubRange().b-60000?state.now0:state.t;
  dirty = true;
}
function stepTime(dtMs) {
  if (state.mode === 'live') { state.t = Date.now(); if (Date.now() - state.now0 > 6 * 3600e3) state.now0 = Date.now(); }
  else if (state.mode === 'play') {
    state.t += dtMs * PLAY_RATE;
    if (state.t > scrubRange().b) state.t = state.playFrom;
    dirty = true;
  }
}
const fmtCache = {};
function fmt(kind, tz) {
  const key = kind + '|' + tz;
  if (!fmtCache[key]) {
    const o = { timeZone: tz };
    if (kind === 'time') { o.hour = 'numeric'; o.minute = '2-digit'; }
    if (kind === 'day')  { o.weekday = 'short'; }
    if (kind === 'wday') { o.weekday = 'short'; o.day = 'numeric'; }
    if (kind === 'clock'){ o.weekday = 'short'; o.day = 'numeric'; o.hour = 'numeric'; o.minute = '2-digit'; }
    if (kind === 'date') { o.year = 'numeric'; o.month = '2-digit'; o.day = '2-digit'; }
    try { fmtCache[key] = new Intl.DateTimeFormat(undefined, o); } catch (_) { fmtCache[key] = new Intl.DateTimeFormat(undefined, { ...o, timeZone: undefined }); }
  }
  return fmtCache[key];
}
function localDayKey(ms) { return fmt('date', state.tz).format(new Date(ms)); }
let clockAt = 0;
function updateClock() {
  if (Math.abs(state.t - clockAt) < 30e3 && state.mode === 'live') return;
  clockAt = state.t;
  const live = state.mode === 'live';
  el.clock.textContent = live ? 'now · ' + fmt('time', state.tz).format(new Date(state.t)) : fmt('clock', state.tz).format(new Date(state.t));
  if(state.tz==='UTC')el.clock.textContent+=' UTC';
  el.clock.classList.toggle('now', live);
  el.scrub.setAttribute('aria-valuetext',el.clock.textContent);
  el.btnNow.setAttribute('aria-pressed',String(live));
  setScrubFromT();
}

/* --- PLACE + SERIES ---------------------------------------------------- */
function nearestCoast(lat, lon) {
  const rings = land50 || land110; if (!rings) return { km: 0, lat, lon };
  let best = Infinity, bl = lat, bo = lon;
  const cl = Math.cos(lat * D2R);
  for (const ring of rings) {
    const n = ring.length >> 1;
    for (let i = 0; i < n; i++) {
      const x = wrapLon(ring[i * 2] - lon) * cl, y = ring[i * 2 + 1] - lat, d = x * x + y * y;
      if (d < best) { best = d; bl = ring[i * 2 + 1]; bo = ring[i * 2]; }
    }
  }
  return { km: Math.sqrt(best) * 111.2, lat: bl, lon: bo };
}
function nearestStation(lat, lon, maxKm) {
  if (!stations || !stations.length) return null;
  let best = null, bd = Infinity;
  for (const s of stations) { const d = kmBetween(lat, lon, s[2], s[3]); if (d < bd) { bd = d; best = s; } }
  return best && bd <= (maxKm ?? NOAA_KM) ? { id: best[0], name: best[1], lat: best[2], lon: best[3], km: bd } : null;
}
function cacheGet(key, ttl) {
  try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && Date.now() - c.at < ttl) return c.v; if (c) return { stale: c.v }; } catch (_) {}
  return null;
}
function cacheSet(key, v) { try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), v })); } catch (_) {} }

function titleCase(s) { return s.toLowerCase().replace(/\b[a-z]/g, m => m.toUpperCase()); }
function ymd(ms) { const d = new Date(ms); return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0'); }

// phase 8 datum: attach the model path's estimated chart datum (MLLW)
// lazily and asynchronously, since it needs its own extra fetch. Keeps
// the series' own 6h cache in sync once resolved, so future loads within
// that window already carry it. NOAA stations don't need this call at
// all — see the mllwOffset comment in loadSeries below.
async function estimateMLLW(lat, lon) {
  const key = 'tide.mllw:' + lat.toFixed(2) + ',' + lon.toFixed(2);
  const cached = cacheGet(key, 30 * DAY);
  if (cached && !cached.stale) return cached.v;
  try {
    const url = 'https://marine-api.open-meteo.com/v1/marine?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
      + '&hourly=sea_level_height_msl&past_days=92&forecast_days=1&timeformat=unixtime&timezone=UTC';
    const j = await (await fetch(url)).json();
    const T = j.hourly.time, V = j.hourly.sea_level_height_msl;
    const vals = new Float64Array(V.length);
    for (let i = 0; i < V.length; i++) vals[i] = V[i] == null ? (i ? vals[i - 1] : 0) : V[i];
    const t0 = T[0] * 1000, step = (T[1] - T[0]) * 1000;
    // the mean of each day's LOWER low (not just any low) is the actual
    // definition of MLLW — a plain mean of all lows would be biased high
    // on mixed/semidiurnal coasts where the two daily lows differ.
    const byDay = new Map();
    for (const x of H.extrema(vals, t0, step)) {
      if (x.type !== 'L') continue;
      const dk = localDayKey(x.t);
      if (!byDay.has(dk) || x.v < byDay.get(dk)) byDay.set(dk, x.v);
    }
    const lows = [...byDay.values()];
    if (!lows.length) throw new Error('no lows');
    const mllw = lows.reduce((a, v) => a + v, 0) / lows.length;
    cacheSet(key, { v: mllw });
    return mllw;
  } catch (_) {
    return cached ? cached.stale.v : null;
  }
}
// phase 11 "model vs official": when the model path has a real NOAA
// station within reach (15-40 km — closer and loadSeries() would have
// used it directly) fetch just that station's turns, cached a day at a
// time, so the source line can show how far off the model's own next
// turn actually lands compared to the nearest official prediction.
async function loadModelComparison(lat, lon) {
  const st = nearestStation(lat, lon, 40);
  if (!st || st.km <= NOAA_KM) return null;
  const key = 'tide.cmp:' + st.id, name = titleCase(st.name), km = st.km;
  const cached = cacheGet(key, 24 * 3600e3);
  if (cached && !cached.stale) return { turns: cached.turns, name, km };
  try {
    const url = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&station=' + st.id
      + '&begin_date=' + ymd(Date.now() - 1 * DAY) + '&end_date=' + ymd(Date.now() + 2 * DAY)
      + '&datum=MLLW&units=metric&time_zone=gmt&interval=hilo&format=json';
    const j = await (await fetch(url)).json();
    if (!j.predictions || !j.predictions.length) throw new Error('cmp');
    const turns = j.predictions.map(p => ({ t: Date.parse(p.t.replace(' ', 'T') + 'Z'), type: p.type }));
    cacheSet(key, { turns });
    return { turns, name, km };
  } catch (_) {
    return cached ? { turns: cached.stale.turns, name, km } : null;
  }
}
// the comparison line itself: the model's own next turn vs. the nearest
// same-type turn from the comparison station within a 6h window (so a
// cache that's gone briefly stale can't pair up two unrelated cycles).
function modelComparisonLine(t) {
  const s = state.series;
  if (!s || s.src !== 'model' || !s.cmp || !s.cmp.turns.length) return '';
  const mine = s.turns.find(x => x.t > t);
  if (!mine) return '';
  let theirs = null, bestDiff = Infinity;
  for (const x of s.cmp.turns) {
    if (x.type !== mine.type) continue;
    const diff = Math.abs(x.t - mine.t);
    if (diff < bestDiff) { bestDiff = diff; theirs = x; }
  }
  if (!theirs || bestDiff > 6 * 3600e3) return '';
  const tf = fmt('time', state.tz), word = mine.type === 'H' ? 'high' : 'low';
  return `NOAA at ${s.cmp.name}, ${Math.round(s.cmp.km)} km: ${word} ${tf.format(new Date(theirs.t))}, ours ${tf.format(new Date(mine.t))}`;
}
function attachExtras(series, lat, lon, key) {
  if (series.src !== 'model') return;
  if (series.mllwOffset == null) {
    estimateMLLW(lat, lon).then(v => {
      if (v == null || state.series !== series) return;   // superseded by a newer place
      series.mllwOffset = v; cacheSet(key, series);
      syncUnitControls();
      if (datumNow() === 'mllw') updateReadout(true);
    });
  }
  if (!series.cmp) {
    loadModelComparison(lat, lon).then(cmp => {
      if (!cmp || state.series !== series) return;
      series.cmp = cmp; cacheSet(key, series);
      updateReadout(true);
    });
  }
}
// Same NOAA data as the five static starter pages. Never extrapolate.
const starterTables={
  '8534720':'atlantic-city-nj','8443970':'boston-ma','8724580':'key-west-fl',
  '9414290':'san-francisco-ca','9447130':'seattle-wa'
};
async function fetchJSON(url,timeout=9500){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try {
    const response=await fetch(url,{signal:controller.signal});
    if(!response.ok)throw Error('Provider unavailable');
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function stationTable(st){
  const slug=starterTables[st.id];
  if(!slug)return null;
  const response=await fetch('tide-times/'+slug+'/');
  if(!response.ok)return null;
  const body=await response.text();
  const tag=body.match(/<script type="application\/json" id="station">([^<]+)<\/script>/);
  if(!tag)return null;
  const data=JSON.parse(tag[1]);
  if(data.id!==st.id||!data.turns)return null;
  const [start,types,pairs]=data.turns;
  if(!Number.isInteger(start)||!/^[HL]+$/.test(types)||pairs.length!==2*types.length)return null;
  let minute=start;
  const raw=[], now=Date.now();
  for(let i=0;i<types.length;i++){
    minute+=pairs[2*i];
    const t=minute*60000,v=pairs[2*i+1]*0.0003048; // thousandths of a foot to metres
    if(!Number.isFinite(t)||!Number.isFinite(v)||(i&&pairs[2*i]<=0))return null;
    if(t>=now-4*DAY&&t<=now+16*DAY)raw.push({t,v,type:types[i]});
  }
  if(!raw.length||raw[0].t>now||raw.at(-1).t<now+7*DAY)return null;
  return {...stationSeries(st,raw),fromTable:true};
}
function stationSeries(st,raw){
  const mean=raw.reduce((sum,x)=>sum+x.v,0)/raw.length;
  const turns=raw.map(x=>({...x,v:x.v-mean}));
  return {src:'noaa',name:titleCase(st.name),turns,pts:null,mllwOffset:-mean};
}

let placeVersion = 0, seriesRequest = 0;
// The five starter coasts, copied from data/noaa-stations.json, so a first
// visit asks NOAA straight away instead of waiting for the whole index.
const starterStations=[
  ['8534720','Atlantic City (Ocean)',39.3567,-74.4181],['8443970','BOSTON',42.3539,-71.0503],
  ['8724580','KEY WEST',24.5557,-81.8079],['9414290','SAN FRANCISCO (Golden Gate)',37.8063,-122.4659],
  ['9447130','SEATTLE (Madison St.), Elliott Bay',47.6026,-122.3393]
];
function starterStation(lat,lon){
  const s=starterStations.find(x=>x[2]===lat&&x[3]===lon);
  return s?{id:s[0],name:s[1],lat:s[2],lon:s[3],km:0}:null;
}
async function stationNear(lat,lon){
  const s=starterStation(lat,lon);
  if(s)return s;
  await loadStations();
  return nearestStation(lat,lon);
}
async function loadSeries() {
  const version = placeVersion,request = ++seriesRequest;
  const lat = state.coastLat, lon = state.coastLon;
  const st = await stationNear(lat, lon);
  if (version !== placeVersion || request !== seriesRequest) return;
  // ':v2' bumps past any cached NOAA series from before mllwOffset existed
  // (unlike the model path, NOAA has no async step to backfill it lazily —
  // mean isn't recoverable from turns alone once it's already subtracted).
  // Kept on the model side too even though nothing here currently depends
  // on it — cheap insurance the next time this shape changes.
  const key = st ? 'tide.noaa:' + st.id + ':v2' : 'tide.om:' + lat.toFixed(2) + ',' + lon.toFixed(2) + ':v2';
  const cached = cacheGet(key, st ? 24 * 3600e3 : 6 * 3600e3);
  if (cached && !cached.stale && cached.turns?.[0]?.t <= Date.now() && cached.turns.at(-1)?.t > Date.now()) { state.series = cached; updateReadout(true); attachExtras(cached, lat, lon, key); return; }
  try {
    let series;
    if (st) {
      const url = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&station=' + st.id
        + '&begin_date=' + ymd(Date.now() - 4 * DAY) + '&end_date=' + ymd(Date.now() + 16 * DAY)
        + '&datum=MLLW&units=metric&time_zone=gmt&interval=hilo&format=json';
      const j = await fetchJSON(url, starterTables[st.id] ? 4500 : 9500);
      if (!j.predictions || !j.predictions.length) throw new Error('noaa');
      // MLLW → about mean tide level: subtract the mean of the highs and lows
      // (subordinate stations have no MSL datum; MTL ≈ MSL to a few cm)
      const raw = j.predictions.map(p => ({ t: Date.parse(p.t.replace(' ', 'T') + 'Z'), v: Number(p.v), type: p.type }));
      series = stationSeries(st,raw);
    } else {
      const url = 'https://marine-api.open-meteo.com/v1/marine?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
        + '&minutely_15=sea_level_height_msl&past_days=3&forecast_days=15&timeformat=unixtime&timezone=UTC';
      const j = await fetchJSON(url);
      const T = j.minutely_15.time, V = j.minutely_15.sea_level_height_msl;
      const vals = new Float64Array(V.length);
      for (let i = 0; i < V.length; i++) vals[i] = V[i] == null ? (i ? vals[i - 1] : 0) : V[i];
      const t0 = T[0] * 1000, step = (T[1] - T[0]) * 1000;
      const turns = H.extrema(vals, t0, step).map(x => ({ t: x.t, v: x.v, type: x.type }));
      series = { src: 'model', name: '', turns, pts: { t0, step, v: Array.from(vals) } };
    }
    if (version !== placeVersion || request !== seriesRequest) return;
    if (!series.turns.some(x => x.t <= Date.now()) || !series.turns.some(x => x.t > Date.now()) ||
        series.turns.some(x => !Number.isFinite(x.v) || !Number.isFinite(x.t))) throw Error('No usable forecast');
    state.series = series; cacheSet(key, series);
    attachExtras(series, lat, lon, key);
    track('series', { src: series.src, ok: 1 });
  } catch (_) {
    if (version !== placeVersion || request !== seriesRequest) return;
    const backup = st ? await stationTable(st).catch(() => null) : null;
    if (version !== placeVersion || request !== seriesRequest) return;
    state.series = backup || (cached?.stale?.turns?.length ? { ...cached.stale, expired: true } : null);
    if (!backup) TidePlanner.fail();
    track('series', { ok: 0 });
  }
  updateReadout(true);
}
function heightAt(t) {
  const s = state.series; if (!s) return null;
  if (s.pts) {
    const i = (t - s.pts.t0) / s.pts.step;
    if (i < 0 || i >= s.pts.v.length - 1) return null;
    const i0 = Math.floor(i), u = i - i0; return s.pts.v[i0] * (1 - u) + s.pts.v[i0 + 1] * u;
  }
  const T = s.turns; let k = -1;
  for (let i = 0; i < T.length - 1; i++) if (T[i].t <= t && t < T[i + 1].t) { k = i; break; }
  if (k < 0) return null;
  const a = T[k], b = T[k + 1], u = (t - a.t) / (b.t - a.t);
  return a.v + (b.v - a.v) * (1 - Math.cos(u * Math.PI)) / 2;
}
// phase 8 datum toggle: every absolute height reading on the page routes
// through heightNum (fmtHeight/fmtHeightPlain both call it), so shifting
// the reference here is the one place that needs to know about it.
// Until someone chooses, NOAA stations read from MLLW: it is what US tide
// tables print and what every /tide-times/ page shows. The first seaside build
// said -11.0 ft for a Seattle low its own place page called -3.9 (2026-12-24).
// The model has no official datum, so it stays on mean sea level.
function datumNow() {
  return state.datum || (state.series && state.series.src === 'noaa' ? 'mllw' : 'msl');
}
function displayHeight(m) {
  const s = state.series;
  return (datumNow() === 'mllw' && s && s.mllwOffset != null) ? m - s.mllwOffset : m;
}
function heightNum(m) {
  const v = state.units === 'ft' ? displayHeight(m) * 3.28084 : displayHeight(m);
  return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1);
}
function fmtHeight(m) {
  return `<span class="n">${heightNum(m)}</span><span class="u">${state.units}</span>`;
}
function fmtHeightPlain(m) { return heightNum(m) + state.units; }   // for canvas text
function fmtTemp(c) {
  return state.units === 'ft' ? { n: Math.round(c * 9 / 5 + 32), u: '°F' } : { n: Math.round(c), u: '°C' };
}
// air + sea temperature: two plain forecasts, both independent of the
// tide-height source. Originally sea temp rode along with the model
// path's own marine-data call (it's the same API), which meant a NOAA-
// official coast — Wildwood, Atlantic City, anywhere NOAA covers well —
// never got one at all, since NOAA's own predictions carry no water-
// temperature sensor reading. Open-Meteo's marine model covers those
// coasts too, so both are now their own fetch, their own short cache
// (3h — weather goes stale faster than a tide prediction), called for
// every place regardless of src. Same nearest-hour, no-forward-fill
// honesty in both lookups: a stale reading shown as current would mislead.
async function loadAirTemp(lat, lon) {
  const key = 'tide.air:' + lat.toFixed(2) + ',' + lon.toFixed(2);
  const cached = cacheGet(key, 3 * 3600e3);
  if (cached && !cached.stale) return cached;
  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
      + '&hourly=temperature_2m&past_days=2&forecast_days=7&timeformat=unixtime&timezone=UTC';
    const j = await (await fetch(url)).json();
    const data = { t0: j.hourly.time[0] * 1000, step: (j.hourly.time[1] - j.hourly.time[0]) * 1000, v: j.hourly.temperature_2m };
    cacheSet(key, data);
    return data;
  } catch (_) {
    return cached ? cached.stale : null;
  }
}
async function loadWaterTemp(lat, lon) {
  const key = 'tide.water:' + lat.toFixed(2) + ',' + lon.toFixed(2);
  const cached = cacheGet(key, 3 * 3600e3);
  if (cached && !cached.stale) return cached;
  try {
    const url = 'https://marine-api.open-meteo.com/v1/marine?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3)
      + '&hourly=sea_surface_temperature&past_days=2&forecast_days=7&timeformat=unixtime&timezone=UTC';
    const j = await (await fetch(url)).json();
    const data = { t0: j.hourly.time[0] * 1000, step: (j.hourly.time[1] - j.hourly.time[0]) * 1000, v: j.hourly.sea_surface_temperature };
    cacheSet(key, data);
    return data;
  } catch (_) {
    return cached ? cached.stale : null;
  }
}
function airTempAt(t) { return tempAt(state.airTemp, t); }
function seaTempAt(t) { return tempAt(state.seaTemp, t); }
function tempAt(series, t) {
  if (!series) return null;
  const i = Math.round((t - series.t0) / series.step);
  return (i < 0 || i >= series.v.length || series.v[i] == null) ? null : series.v[i];
}
// a difference (rate, range), not an absolute reading — unit conversion
// only, never a datum shift (a constant offset cancels in a subtraction),
// and no sign glyph since it's always paired with a rising/falling word.
function fmtDelta(m) {
  const v = state.units === 'ft' ? Math.abs(m) * 3.28084 : Math.abs(m);
  return `<span class="n">${v.toFixed(1)}</span><span class="u">${state.units}</span>`;
}
// phase 8 rate: height at t+1h minus height at t, the same finite
// difference the plan specifies. "fastest part of the tide" compares
// that to the same 1h delta taken at the current half-cycle's midpoint
// (its steepest point), so both numbers come from the identical method.
function tideRate(t) {
  const s = state.series; if (!s || !s.turns || !s.turns.length) return null;
  const T = s.turns, k = T.findIndex(x => x.t > t);
  if (k <= 0) return null;
  const prev = T[k - 1], next = T[k];
  const h0 = heightAt(t), h1 = heightAt(t + 3600e3);
  if (h0 == null || h1 == null) return null;
  const rate = h1 - h0;
  const mid = (prev.t + next.t) / 2;
  const hm0 = heightAt(mid - 1800e3), hm1 = heightAt(mid + 1800e3);
  const maxRate = (hm0 != null && hm1 != null) ? Math.abs(hm1 - hm0) : null;
  return { rate, fastest: maxRate != null && maxRate > 0 && Math.abs(rate) >= 0.9 * maxRate };
}
function rateSuffix(t) {
  const r = tideRate(t);
  if (!r) return '';
  return ` · ${fmtDelta(r.rate)} in the next hour` + (r.fastest ? ' · fastest part of the tide' : '');
}
function fmtDur(ms) {
  const m = Math.round(ms / 60e3);
  if (m < 60) return `<span class="n">${m}</span> min`;
  const h = Math.floor(m / 60), mm = m % 60;
  return `<span class="n">${h}</span> h${mm ? ` <span class="n">${String(mm).padStart(2, '0')}</span>` : ''}`;
}
function springNeap(phase) {
  const p = phase % 180, d = Math.min(p, 180 - p);
  if (d < 22) return 'springs';
  if (Math.abs(p - 90) < 22) return 'neaps';
  return p < 90 ? 'easing toward neaps' : 'building toward springs';
}

/* --- CURVE --------------------------------------------------------------
   A 36 h hairline in the readout (−6 h … +30 h around the shown moment):
   no axes, no gridlines, no fill — a line, a night wash, the turning
   points labelled, and an accent mark at "now". Draggable as a shortcut
   into the nearby hours; the <input type=range> scrub is the keyboard-
   accessible way to move in time, so this canvas stays aria-hidden. */
function sizeCurve() {
  const r = el.curve.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
  if (w < 4 || h < 4) return false;
  if (w !== curveW || h !== curveH) {
    curveW = w; curveH = h;
    el.curve.width = Math.round(w * dpr); el.curve.height = Math.round(h * dpr);
  }
  return true;
}
// Night intervals (sun below the horizon) across [lo, hi], from the sunrise/
// sunset pairs of every local day the window touches.
function nightBands(lo, hi) {
  const events = [];
  for (let dayStart = lo - DAY, i = 0; i < 4 && dayStart < hi; i++, dayStart += DAY) {
    const r = riseSet(A.Body.Sun, state.lat, state.lon, dayStart);
    if (r.rise != null) events.push({ t: r.rise, on: true });
    if (r.set != null) events.push({ t: r.set, on: false });
  }
  events.sort((a, b) => a.t - b.t);
  const bands = [];
  let start = events.length && events[0].on ? lo : null;
  for (const e of events) {
    if (e.on) { if (start != null) bands.push([Math.max(start, lo), Math.min(e.t, hi)]); start = null; }
    else if (start == null) start = e.t;
  }
  if (start != null) bands.push([Math.max(start, lo), hi]);
  return bands.filter(b => b[1] > b[0]);
}
// win: optional { lo, hi } to freeze the window during a drag; otherwise
// it recentres on state.t every call.
function paintCurve(win) {
  if (el.curve.hidden || !sizeCurve()) return;
  curveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  curveCtx.clearRect(0, 0, curveW, curveH);
  const s = state.series;
  if (!s) return;
  const t = state.t, lo = win ? win.lo : t - CURVE_BEFORE, hi = win ? win.hi : t + CURVE_AFTER;
  const N = 144, pts = [];
  for (let i = 0; i <= N; i++) {
    const tt = lo + (hi - lo) * i / N, v = heightAt(tt);
    if (v != null) pts.push([tt, v]);
  }
  if (pts.length < 2) return;
  let vmin = Infinity, vmax = -Infinity;
  for (const [, v] of pts) { if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
  if (vmax - vmin < 0.2) { const mid = (vmax + vmin) / 2; vmin = mid - 0.1; vmax = mid + 0.1; }
  const topPad = 15, botPad = 17;
  const xOf = tt => (tt - lo) / (hi - lo) * curveW;
  const yOf = v => topPad + (vmax - v) / (vmax - vmin) * (curveH - topPad - botPad);

  curveCtx.fillStyle = 'rgba(4,8,16,0.30)';
  let bands = [];
  try { bands = nightBands(lo, hi); } catch (_) {}
  for (const [a, b] of bands) curveCtx.fillRect(xOf(a), 0, Math.max(0.5, xOf(b) - xOf(a)), curveH);

  curveCtx.strokeStyle = 'rgba(243,238,228,0.82)';
  curveCtx.lineWidth = 1;
  curveCtx.beginPath();
  pts.forEach(([tt, v], i) => { const X = xOf(tt), Y = yOf(v); i ? curveCtx.lineTo(X, Y) : curveCtx.moveTo(X, Y); });
  curveCtx.stroke();

  curveCtx.font = "10.5px 'Space Grotesk', ui-serif, Georgia, serif";
  curveCtx.textBaseline = 'alphabetic';
  const tf = fmt('time', state.tz);
  // labels sit on two independent rows (above highs, below lows); a label
  // that would overlap the previous one on its own row is dropped — its
  // dot still marks the turn on the line — rather than let text collide.
  let lastRightHigh = -Infinity, lastRightLow = -Infinity;
  for (const x of (s.turns || [])) {
    if (x.t < lo || x.t > hi) continue;
    const X = xOf(x.t), Y = yOf(x.v), high = x.type === 'H';
    curveCtx.fillStyle = 'rgba(243,238,228,0.92)';
    curveCtx.beginPath(); curveCtx.arc(X, Y, 1.6, 0, Math.PI * 2); curveCtx.fill();
    const label = tf.format(new Date(x.t)) + '  ' + fmtHeightPlain(x.v);
    const align = X < 32 ? 'left' : X > curveW - 32 ? 'right' : 'center';
    const w = curveCtx.measureText(label).width;
    const left = align === 'left' ? X : align === 'right' ? X - w : X - w / 2;
    if (left < (high ? lastRightHigh : lastRightLow) + 6) continue;   // would collide — dot only
    if (high) lastRightHigh = left + w; else lastRightLow = left + w;
    curveCtx.textAlign = align;
    curveCtx.fillStyle = 'rgba(243,238,228,0.78)';
    curveCtx.fillText(label, X, high ? Y - 6 : Y + 15);
  }

  const X0 = xOf(t);
  if (X0 >= -1 && X0 <= curveW + 1) {
    curveCtx.strokeStyle = 'rgb(214,190,150)';
    curveCtx.globalAlpha = 0.85;
    curveCtx.beginPath(); curveCtx.moveTo(X0, 0); curveCtx.lineTo(X0, curveH); curveCtx.stroke();
    curveCtx.globalAlpha = 1;
    const nowV = heightAt(t);
    if (nowV != null) {
      curveCtx.fillStyle = 'rgb(214,190,150)';
      curveCtx.beginPath(); curveCtx.arc(X0, yOf(nowV), 2.2, 0, Math.PI * 2); curveCtx.fill();
    }
  }
}
// A light-weight refresh used while dragging the curve: reposition the
// state line and the curve itself without touching the turns list, the
// moon/sun rise-set calls, or the source line (those catch up on release).
function updateReadoutLite(win) {
  const t = state.t, s = state.series, h = heightAt(t);
  if (s && s.turns.length) {
    const k = s.turns.findIndex(x => x.t > t);
    if (k > 0) {
      const next = s.turns[k], rising = next.type === 'H';
      el.roState.innerHTML = `${rising ? 'Rising' : 'Falling'} · ${rising ? 'high' : 'low'} in ${fmtDur(next.t - t)}` + (h == null ? '' : ` · ${fmtHeight(h)}`) + rateSuffix(t);
      el.rule.className = 'ro-rule ' + (rising ? 'rising' : 'falling');
    }
  }
  updateClock();
  paintCurve(win);
}
let curveDrag = null;
function curveTimeFromX(clientX, win) {
  const r = el.curve.getBoundingClientRect();
  const u = clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
  return win.lo + u * (win.hi - win.lo);
}
el.curve.addEventListener('pointerdown', e => {
  if (!state.series || el.curve.hidden) return;
  el.curve.setPointerCapture(e.pointerId);
  curveDrag = { lo: state.t - CURVE_BEFORE, hi: state.t + CURVE_AFTER };
  setMode('hold');
  state.t = curveTimeFromX(e.clientX, curveDrag);
  updateReadoutLite(curveDrag);
});
el.curve.addEventListener('pointermove', e => {
  if (!curveDrag) return;
  state.t = curveTimeFromX(e.clientX, curveDrag);
  updateReadoutLite(curveDrag);
});
function endCurveDrag() {
  if (!curveDrag) return;
  curveDrag = null;
  updateReadout(true);
  track('curve-scrub');
}
el.curve.addEventListener('pointerup', endCurveDrag);
el.curve.addEventListener('pointercancel', endCurveDrag);

/* --- READOUT ----------------------------------------------------------- */
// phase 11: official tide tables by country (docs/tide-v2-plan.md) — every
// URL below was checked live before it went in, not guessed. IN uses
// INCOIS (the body that actually runs a public tide-prediction service)
// rather than the plan's literal "Survey of India" suggestion, which
// doesn't operate one; the goal ("a real link, not a name") wins.
const OFFICIAL_TIDES = {
  US: ['NOAA Tides & Currents', 'https://tidesandcurrents.noaa.gov/'],
  GB: ['UKHO EasyTide', 'https://easytide.admiralty.co.uk/'],
  AU: ['Bureau of Meteorology', 'https://www.bom.gov.au/australia/tides/'],
  CA: ['Canadian Hydrographic Service', 'https://www.tides.gc.ca/'],
  NZ: ['LINZ tide predictions', 'https://www.linz.govt.nz/products-services/tides-and-tidal-streams/tide-predictions'],
  IE: ['Irish Tides (Marine Institute)', 'https://www.irishtides.ie/'],
  FR: ['SHOM Marées', 'https://maree.shom.fr/'],
  ES: ['IHM Previsión de Mareas', 'https://armada.defensa.gob.es/ihm/Aplicaciones/Mareas/index-mareas.html'],
  PT: ['Instituto Hidrográfico', 'https://www.hidrografico.pt/paginas-genericas/dt/doc/previsao-oceanografica/'],
  DE: ['BSH Gezeiten', 'https://gezeiten.bsh.de/en'],
  NL: ['Rijkswaterstaat Waterinfo', 'https://waterinfo.rws.nl/'],
  DK: ['DMI Tidal Predictions', 'https://ocean.dmi.dk/tides/tides_plots.html'],
  NO: ['Kartverket Se havnivå', 'https://www.kartverket.no/en/at-sea/se-havniva'],
  JP: ['JMA Tide Tables', 'https://www.data.jma.go.jp/kaiyou/db/tide/suisan/index.php'],
  ZA: ['SA Navy Hydrographic Office', 'http://sanho.co.za/Default.htm'],
  IN: ['INCOIS Tide Predictions', 'https://services.incois.gov.in/portal/osf/tide.jsp'],
  BR: ['Marinha do Brasil (CHM)', 'https://www.marinha.mil.br/chm/tabuas-de-mare'],
};
function officialLink(cc) {
  const o = OFFICIAL_TIDES[cc];
  return o ? `<a href="${o[1]}" rel="noopener">${o[0]}</a>` : null;
}
let readoutAt = 0;
function updateReadout(force) {
  if (!state.located) return;
  if (!force && Math.abs(state.t - readoutAt) < 60e3) return;
  readoutAt = state.t;
  const t = state.t, s = state.series, tz = state.tz;
  const tf = fmt('time', tz), df = fmt('day', tz);
  const mi = moonInfo(t);                       // at t, not at the last painted frame
  syncPlaceControl();
  // small text beside the big info: air/water temperature, in the glance
  // itself (user feedback: this reads as a real detail worth seeing at a
  // glance, not a minor fact worth burying behind Detail) — independent
  // of the moon/sun rise-set try/catch below and of whether a tide series
  // has loaded yet, since neither has any bearing on temperature.
  {
    const airT = airTempAt(t), airFt = airT == null ? null : fmtTemp(airT);
    const seaT = seaTempAt(t), seaFt = seaT == null ? null : fmtTemp(seaT);
    el.roTemp.innerHTML = [
      airFt == null ? '' : `Air <span class="n">${airFt.n}</span>${airFt.u}`,
      seaFt == null ? '' : `Sea <span class="n">${seaFt.n}</span>${seaFt.u}`,
    ].filter(Boolean).join(' · ');
  }
  const inland = state.inlandKm > INLAND_KM
    ? `You are about <span class="n">${Math.round(state.inlandKm)}</span> km from the sea. The nearest coast: ` : '';
  el.curve.hidden = !s || !s.turns.length;
  if (!s || !s.turns.length) {
    el.roState.innerHTML = inland + (navigator.onLine === false ? 'Offline, and nothing cached yet for this coast.' : 'Reading the sea…');
    el.roTurns.innerHTML = ''; el.roRange.textContent = ''; el.rule.className = 'ro-rule';
  } else {
    const T = s.turns; let k = T.findIndex(x => x.t > t);
    const h = heightAt(t);
    if (k <= 0) {
      el.roState.innerHTML = inland + (k === 0 ? 'Before the first prediction here.' : 'Past the last prediction here — press Now.');
      el.rule.className = 'ro-rule';
    } else {
      const prev = T[k - 1], next = T[k];
      const rising = next.type === 'H';
      const near = Math.min(t - prev.t, next.t - t) < 20 * 60e3;
      const word = near ? ((next.t - t < 20 * 60e3 ? next : prev).type === 'H' ? 'High water' : 'Low water') : (rising ? 'Rising' : 'Falling');
      el.roState.innerHTML = inland + `${word} · ${rising ? 'high' : 'low'} in ${fmtDur(next.t - t)}` + (h == null ? '' : ` · ${fmtHeight(h)}`) + (near ? '' : rateSuffix(t));
      el.rule.className = 'ro-rule ' + (rising ? 'rising' : 'falling');
    }
    const today = localDayKey(t);
    el.roTurns.innerHTML = T.slice(Math.max(k, 0), Math.max(k, 0) + 4).map((x, i) =>
      `<li class="${i === 0 ? 'next' : ''}"><span>${tf.format(new Date(x.t))}</span><span class="k">${x.type === 'H' ? 'high' : 'low'}</span><span>${fmtHeight(x.v)}${localDayKey(x.t) !== today ? `<span class="d">${df.format(new Date(x.t))}</span>` : ''}</span></li>`).join('');
    const dayT = T.filter(x => localDayKey(x.t) === today);
    const rng = dayT.length >= 2 ? Math.max(...dayT.map(x => x.v)) - Math.min(...dayT.map(x => x.v)) : null;
    el.roRange.innerHTML = (rng != null ? `Range today <span class="n">${(state.units === 'ft' ? rng * 3.28084 : rng).toFixed(1)}</span> ${state.units} · ` : '') + springNeap(mi.phase);
    paintCurve();
  }
  // moon + sun for the local day of t
  const dayStart = t - 12 * 3600e3;
  try {
    const mr = riseSet(A.Body.Moon, state.lat, state.lon, dayStart), sr = riseSet(A.Body.Sun, state.lat, state.lon, dayStart);
    const tt = ms => ms == null ? '—' : `<span class="n">${tf.format(new Date(ms))}</span>`;
    el.roMoon.innerHTML = `<a href="/moon/">Moon</a> <span class="n">${Math.round(mi.frac * 100)}</span>% · rises ${tt(mr.rise)} · sets ${tt(mr.set)}`;
    el.roSun.innerHTML = `Sun rises ${tt(sr.rise)} · sets ${tt(sr.set)}`;
  } catch (_) { el.roMoon.textContent = ''; el.roSun.textContent = ''; }
  if (s) {
    el.roSrc.textContent = (s.expired ? 'Old cached forecast · ' : '') + (s.src === 'noaa' ? ((s.fromTable?'Saved NOAA table':'NOAA prediction')+' · '+s.name) : 'Model estimate · Open-Meteo · heights about mean sea level');
    // phase 11 error note: the model path only, right on the source line
    // (not just tucked away in About) — the honesty about accuracy
    // belongs next to the numbers it qualifies.
    el.roError.textContent = s.src === 'model' ? 'Open-coast estimate; harbours and estuaries can differ by 20–40 cm and 20–30 min.' : '';
  } else { el.roSrc.textContent = ''; el.roError.textContent = ''; }
  let cc = (state.country || '').toUpperCase();
  if (!cc && s && s.src === 'noaa') cc = 'US';   // device location, no geocoded country — a nearby NOAA station is a fair stand-in
  const off = officialLink(cc) || 'your national tide tables';
  el.roHand.innerHTML = `Not for navigation or safety. Official: ${off}.`;
  if(!s&&TidePlanner.failed)el.roState.textContent='Forecast unavailable. Try another coast.';
  if(state.tz==='UTC')el.roHand.innerHTML='Times in UTC. '+el.roHand.innerHTML;
  $('at-forecast').hidden = !s;
  el.roCompare.textContent = modelComparisonLine(t);
  renderWeek();
  renderDaylight();
  syncUnitControls();
  TidePlanner.render();
  dirty = true;
}

/* --- DATUM + UNITS (phase 8) --------------------------------------------
   Two word controls on their own line in Detail: the datum cycles what
   "zero" means (mean sea level / chart datum), the units cycle m/ft.
   Both persist and both are read back by heightNum() (above), so every
   height on the page — state line, curve labels, turns, week — follows
   them without each call site knowing about the setting. */
function datumLabel(d, s) {
  if (d === 'msl') return 'above mean sea level';
  return 'above chart datum (MLLW)' + (s && s.src === 'model' ? ' — estimated' : '');
}
function syncUnitControls() {
  el.btnUnits.textContent = state.units;
  el.btnDatum.textContent = datumLabel(datumNow(), state.series);
}
function setUnits(u) {
  state.units = u;
  try { localStorage.setItem(LS_UNITS, u); } catch (_) {}
  updateReadout(true);
}
function setDatum(d) {
  state.datum = d;
  try { localStorage.setItem(LS_DATUM, d); } catch (_) {}
  updateReadout(true);
}
el.btnUnits.addEventListener('click', () => { setUnits(state.units === 'ft' ? 'm' : 'ft'); track('units', { u: state.units }); });
el.btnDatum.addEventListener('click', () => { setDatum(datumNow() === 'msl' ? 'mllw' : 'msl'); track('datum', { d: state.datum }); });

/* --- WEEK -----------------------------------------------------------------
   Phase 7 (docs/tide-v2-plan.md): the curve and the next-4-turns list only
   reach a day or so out — not far enough to plan a weekend low-tide walk.
   This groups the same turns already in state.series by calendar day, up
   to 7 days out, using the exact row grammar .ro-turns already renders
   (time / high-or-low / height) rather than inventing a second style. */
let weekOpen = false;
// state.series.turns grouped into calendar days, starting at the day
// containing t, up to 7 days — turns are already time-sorted, so this is
// one linear pass, no date-boundary arithmetic needed.
function weekRows(t) {
  const s = state.series;
  if (!s || !s.turns || !s.turns.length) return [];
  const today = localDayKey(t), df = fmt('day', state.tz);
  const days = []; let seenToday = false;
  for (const x of s.turns) {
    const key = localDayKey(x.t);
    if (!seenToday) { if (key !== today) continue; seenToday = true; }
    let day = days.length && days[days.length - 1].key === key ? days[days.length - 1] : null;
    if (!day) {
      if (days.length >= 7) break;
      day = { key, label: df.format(new Date(x.t)), turns: [] };
      days.push(day);
    }
    day.turns.push(x);
  }
  return days;
}
// the lowest low and highest high in [t, t+14d] — turning points are the
// extrema by construction, so no need to scan the interpolated curve.
function extremes14(t) {
  const s = state.series; if (!s || !s.turns) return null;
  let lo = null, hi = null;
  for (const x of s.turns) {
    if (x.t < t || x.t > t + 14 * DAY) continue;
    if (x.type === 'L' && (!lo || x.v < lo.v)) lo = x;
    if (x.type === 'H' && (!hi || x.v > hi.v)) hi = x;
  }
  return (lo || hi) ? { lo, hi } : null;
}
function fmtWhen(ms) { return fmt('wday', state.tz).format(new Date(ms)) + ', ' + fmt('time', state.tz).format(new Date(ms)); }
function renderWeek() {
  if (!state.located) return;
  const days = weekRows(state.t), tf = fmt('time', state.tz);
  if (!days.length) { el.roWeek.innerHTML = ''; el.btnWeek.hidden = true; el.roExtreme.textContent = ''; return; }
  el.roWeek.innerHTML = days.map((d, i) => `<div class="ro-week-day"${i >= 2 && !weekOpen ? ' hidden' : ''}>
      <p class="ro-week-label">${d.label}</p>
      <ol class="ro-turns">${d.turns.map(x =>
        `<li><span>${tf.format(new Date(x.t))}</span><span class="k">${x.type === 'H' ? 'high' : 'low'}</span><span>${fmtHeight(x.v)}</span></li>`).join('')}</ol>
    </div>`).join('');
  el.btnWeek.hidden = days.length <= 2;
  el.btnWeek.setAttribute('aria-expanded', weekOpen ? 'true' : 'false');
  el.btnWeek.textContent = weekOpen ? 'Less' : 'This week';
  const ex = extremes14(state.t), parts = [];
  if (ex) {
    if (ex.lo) parts.push(`Lowest ${fmtHeight(ex.lo.v)} ${fmtWhen(ex.lo.t)}`);
    if (ex.hi) parts.push(`Highest ${fmtHeight(ex.hi.v)} ${fmtWhen(ex.hi.t)}`);
  }
  el.roExtreme.innerHTML = parts.join(' · ');
}
el.btnWeek.addEventListener('click', () => {
  weekOpen = !weekOpen;
  renderWeek();
  sizeDetail();
  track('week', { open: weekOpen ? 1 : 0 });
});

/* --- DAYLIGHT + CALENDAR (phase 9) -----------------------------------------
   "Low/high water in daylight": the walker/angler question isn't just
   when the tide turns, it's when that turn is actually usable — i.e.
   between civil twilight, not just between sunrise/sunset. Cached per
   calendar day (twilightCache) since a week of turns usually shares only
   a handful of distinct days and SearchAltitude isn't free. */
const twilightCache = new Map();
function daylightWindow(dayStartMs) {
  const key = localDayKey(dayStartMs);
  if (twilightCache.has(key)) return twilightCache.get(key);
  let win;
  try { win = civilTwilight(state.lat, state.lon, dayStartMs); } catch (_) { win = { dawn: null, dusk: null }; }
  twilightCache.set(key, win);
  return win;
}
function isDaylight(t) {
  const w = daylightWindow(t - 12 * 3600e3);
  return w.dawn != null && w.dusk != null && t >= w.dawn && t <= w.dusk;
}
function daylightTurns(type, fromT, toT, n) {
  const s = state.series; if (!s || !s.turns) return [];
  const out = [];
  for (const x of s.turns) {
    if (x.t < fromT || x.t > toT || x.type !== type || !isDaylight(x.t)) continue;
    out.push(x);
    if (n != null && out.length >= n) break;
  }
  return out;
}
function renderDaylight() {
  if (!state.located) return;
  const has = !!(state.series && state.series.turns && state.series.turns.length);
  const end14 = state.t + 14 * DAY;
  if (has) {
    const lows = daylightTurns('L', state.t, end14, 3), highs = daylightTurns('H', state.t, end14, 3);
    el.roDayLow.innerHTML = lows.length ? 'Low water in daylight: ' + lows.map(x => `${fmtWhen(x.t)}, ${fmtHeight(x.v)}`).join(' · ') : '';
    el.roDayHigh.innerHTML = highs.length ? 'High water in daylight: ' + highs.map(x => `${fmtWhen(x.t)}, ${fmtHeight(x.v)}`).join(' · ') : '';
  } else {
    el.roDayLow.textContent = ''; el.roDayHigh.textContent = '';
  }
  el.btnCalendar.hidden = !has || !!state.series?.expired;
}
// .ics export: every turn in the next 14 days as a 0-minute event, plus
// one span event per day whose civil-twilight window contains a low —
// "the daylight-low windows" from the plan read as a calendar block a
// walker could actually hold onto, not a repeat of the instant above.
function icsStamp(ms) {
  const d = new Date(ms), p2 = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p2(d.getUTCMonth() + 1) + p2(d.getUTCDate()) + 'T' + p2(d.getUTCHours()) + p2(d.getUTCMinutes()) + p2(d.getUTCSeconds()) + 'Z';
}
function icsEscape(s) { return String(s).replace(/([,;])/g, '\\$1'); }
function buildICS() {
  const s = state.series; if (!s || !s.turns || !s.turns.length) return null;
  const now = Date.now(), from = state.t, to = from + 14 * DAY;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tide//tide.app//EN', 'CALSCALE:GREGORIAN'];
  let n = 0;
  const push = (dtStart, dtEnd, summary) => {
    lines.push('BEGIN:VEVENT', `UID:tide-${now}-${n++}@tide.app`, `DTSTAMP:${icsStamp(now)}`,
      `DTSTART:${icsStamp(dtStart)}`, `DTEND:${icsStamp(dtEnd)}`, `SUMMARY:${icsEscape(summary)}`, 'END:VEVENT');
  };
  for (const x of s.turns) {
    if (x.t < from || x.t > to) continue;
    push(x.t, x.t, (x.type === 'H' ? 'High tide ' : 'Low tide ') + fmtHeightPlain(x.v) + (state.place ? ' — ' + state.place : ''));
  }
  const byDay = new Map();
  for (const x of daylightTurns('L', from, to)) {
    const key = localDayKey(x.t);
    if (!byDay.has(key)) byDay.set(key, { dayStart: x.t - 12 * 3600e3, lows: [] });
    byDay.get(key).lows.push(x);
  }
  for (const { dayStart, lows } of byDay.values()) {
    const w = daylightWindow(dayStart);
    if (w.dawn == null || w.dusk == null) continue;
    const best = lows.reduce((a, b) => (b.v < a.v ? b : a));
    push(w.dawn, w.dusk, `Daylight low-tide window · ${fmtHeightPlain(best.v)} at ${fmt('time', state.tz).format(new Date(best.t))}` + (state.place ? ' — ' + state.place : ''));
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
el.btnCalendar.addEventListener('click', () => {
  const ics = buildICS();
  if (!ics) return;
  const blob = new Blob([ics], { type: 'text/calendar' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = (state.place || 'tide').replace(/[^\w\- ]/g, '') + '.ics';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  track('calendar');
});

/* --- DETAIL -------------------------------------------------------------
   The rest of the turns, range/springs, moon, sun — collapsed by default
   (docs/tide-panel-research.md, Option C, decided 2026-09-16). The
   glance (place + state + curve) already carries the one fact that
   matters; this is opt-in, so a short phone never has it forced open.
   Content is populated continuously by updateReadout() regardless of
   whether the panel is open — only its visibility and height live here. */
function sizeDetail() {
  if (el.roDetail.hidden) return;
  const top = el.roDetail.getBoundingClientRect().top;
  const controlsTop = el.controls.hidden ? Hh : el.controls.getBoundingClientRect().top;
  const avail = Math.max(120, controlsTop - top - 16);
  el.roDetail.style.maxHeight = Math.min(avail, Hh * 0.7) + 'px';
}
function setDetail(open) {
  el.roDetail.hidden = !open;
  el.btnDetail.setAttribute('aria-expanded', open ? 'true' : 'false');
  el.btnDetail.textContent = open ? 'Less' : 'Detail';
  if (open) sizeDetail(); else el.btnDetail.focus();   // never strand focus on close
  dirty = true;
}
el.btnDetail.addEventListener('click', () => {
  const open = el.roDetail.hidden;
  setDetail(open);
  track('detail', { open: open ? 1 : 0 });
});

/* --- LOCATION UI ------------------------------------------------------- */
// phase 10: up to MAX_PLACES saved, most-recently-used first. The array's
// own order IS the cycle order, so no separate "current index" to keep in
// sync — cycling just means "enter() the one currently in second place",
// and enter() re-promoting it to the front (via rememberPlace) does the
// rotation for free.
function savePlaces(list) { try { localStorage.setItem(LS_PLACES, JSON.stringify(list.slice(0, MAX_PLACES))); } catch (_) {} }
let places = (() => {
  try {
    const p = JSON.parse(localStorage.getItem(LS_PLACES) || 'null');
    if (Array.isArray(p)) return p.filter(x => x && Number.isFinite(x.lat) && Number.isFinite(x.lon));
  } catch (_) {}
  try {   // one-time migration from the pre-phase-10 single-place key
    const old = JSON.parse(localStorage.getItem(LS_PLACE) || 'null');
    if (old && Number.isFinite(old.lat) && Number.isFinite(old.lon)) { savePlaces([old]); return [old]; }
  } catch (_) {}
  return [];
})();
function loadPlace() { return TidePlanner.home() || places[0] || null; }
function rememberPlace() {
  const cur = TidePlanner.current();
  places = [cur, ...places.filter(p => kmBetween(p.lat, p.lon, cur.lat, cur.lon) > 1)].slice(0, MAX_PLACES);
  savePlaces(places);
}
function cyclePlace() {
  if (places.length <= 1) return;
  const next = places[1];
  enter({ ...next, name: next.place }, 'cycle');
}
function syncPlaceControl() {
  const cyclable = places.length > 1;
  el.roPlace.textContent = state.place;
  el.roPlace.style.cursor = cyclable ? 'pointer' : 'default';
  el.roPlace.setAttribute('aria-label', cyclable ? state.place + ' — switch to your other saved place' : state.place);
}
el.roPlace.addEventListener('click', () => { cyclePlace(); track('cycle-place'); });
function showLocate(show) {
  if (!show) { ++searchSeq; clearTimeout(el.input._t); }
  el.locate.hidden = !show;
  el.controls.hidden = show;                      // one thing at the bottom edge at a time
  el.justLook.hidden = !(show && !state.located);
  dirty=true;
  if (show) { el.input.value = ''; el.results.hidden = true; el.msg.hidden = true; el.input.focus(); }
}
function say(text) { el.msg.textContent = text; el.msg.hidden = !text; }
async function geocode(name) {
  const url = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name) + '&count=6&language=en&format=json';
  const j = await fetchJSON(url,6000);
  return (j.results || []).map(x => ({ id: x.id, lat: x.latitude, lon: x.longitude, tz: x.timezone || 'UTC', name: x.name, country: x.country_code,
                                       sub: [x.admin1, x.country].filter(Boolean).join(', ') }));
}
function renderResults(list) {
  el.results.innerHTML = '';
  if (!list.length) { el.results.hidden = true; return; }
  for (const item of list) {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.className = 'place-pick';
    b.innerHTML = '<span class="p-name"></span> <span class="p-sub"></span>';
    b.querySelector('.p-name').textContent = item.name; b.querySelector('.p-sub').textContent = item.sub;
    b.addEventListener('click', () => enter(item, 'search'));
    li.appendChild(b); el.results.appendChild(li);
  }
  el.results.hidden = false;
}
let searchSeq = 0;
el.input.addEventListener('input', () => {
  const q = el.input.value.trim(), mine = ++searchSeq;
  if (q.length < 2) { el.results.hidden = true; return; }
  clearTimeout(el.input._t);
  el.input._t = setTimeout(async () => {
    try { const list = await geocode(q); if (mine === searchSeq) renderResults(list); }
    catch (_) { if (mine === searchSeq) say('Search is offline — try "Use my location".'); }
  }, 250);
});
el.locate.addEventListener('submit', async e => {
  e.preventDefault();
  const q = el.input.value.trim(); if (!q) return;
  const mine = ++searchSeq;
  clearTimeout(el.input._t);
  try {
    const list = await geocode(q);
    if (mine !== searchSeq) return;
    if (list.length === 1) enter(list[0], 'search');
    else if (list.length) renderResults(list);
    else say('Nothing found by that name.');
  } catch (_) { if (mine === searchSeq) say('Search is offline. Try using your location.'); }
});
el.useDevice.addEventListener('click', () => {
  if (!navigator.geolocation) { say('This browser has no location.'); return; }
  const mine = ++searchSeq;
  say('Finding you…');
  navigator.geolocation.getCurrentPosition(
    p => mine === searchSeq && enter({ lat: p.coords.latitude, lon: p.coords.longitude, name: 'Where you are', tz: Intl.DateTimeFormat().resolvedOptions().timeZone, country: '' }, 'device'),
    () => mine === searchSeq && say('Location was refused — search by name instead.'),
    { enableHighAccuracy: false, timeout: 12000, maximumAge: 600e3 });
});
el.justLook.addEventListener('click', () => { showLocate(false); track('justlook'); });
el.btnWhere.addEventListener('click', () => showLocate(el.locate.hidden));

async function enter(item, how) {
  const version = ++placeVersion;
  TidePlanner.switching(how, item);
  state.airTemp = null; state.seaTemp = null;
  clockAt=0;state.lat = item.lat; state.lon = item.lon; state.place = item.name; state.tz = item.tz || 'UTC'; state.country = item.country || '';
  state.located = true; state.series = null; weekOpen = false; twilightCache.clear();
  state.coastLat=state.lat; state.coastLon=state.lon; state.inlandKm=0;
  if (TidePlanner.active) updateReadout(true);
  // A NOAA station within reach settles it: the place has a tide. Only without
  // one is the 250 KB coastline needed, to find the sea. This is faster, and
  // right for tidal rivers: Portland, Oregon used to be sent 83 km to the
  // open coast although a station stands in the town (2026-12-24).
  const direct = await stationNear(state.lat, state.lon);
  if (version !== placeVersion) return;
  if (!direct) {
    await loadCoast();
    if (version !== placeVersion) return;
  }
  const nc = direct ? { km: 0, lat: state.lat, lon: state.lon } : nearestCoast(state.lat, state.lon);
  state.inlandKm = nc.km;
  if (nc.km > INLAND_KM) { state.coastLat = nc.lat; state.coastLon = nc.lon; } else { state.coastLat = state.lat; state.coastLon = state.lon; }
  if (!['featured', 'shared', 'saved'].includes(how)) rememberPlace();
  showLocate(false);
  if (!TidePlanner.active && textHidden) setTextHidden(false);
  el.readout.hidden = false; el.controls.hidden = false;
  updateReadout(true);
  flyToPlace();
  const answered = loadSeries();
  const cLat = state.coastLat, cLon = state.coastLon;
  loadAirTemp(cLat, cLon).then(a => { if (version === placeVersion) { state.airTemp = a; updateReadout(true); } });
  loadWaterTemp(cLat, cLon).then(a => { if (version === placeVersion) { state.seaTemp = a; updateReadout(true); } });
  track('enter', { how, inland: nc.km > INLAND_KM ? 1 : 0 });
  return answered;
}

/* --- PICK -----------------------------------------------------------------
   Long-press the globe to set your place, instead of typing every time
   (docs/tide-tap-select-research.md). Deliberately not a toggle/mode: the
   gesture itself (a hold, not a tap or a drag) carries the intent every
   time, so there's no invisible state to forget. A preview only — nothing
   is saved until "Use this place". */
function cancelPick() {
  if (!pendingPick) return;
  pendingPick = null;
  el.pick.hidden = true;
  dirty = true;
}
// BigDataCloud's reverse-geocode-client (keyless, CORS-open — confirmed
// live in tide-tap-select-research.md). Open ocean and remote coasts often
// have no locality, just a description like "exclusive economic zone of
// the United States" — not a place name, so it's excluded in favour of
// falling back to the subdivision/country, and finally a plain label.
function pickName(j) {
  const loc = j.locality && !/^exclusive economic zone/i.test(j.locality) ? j.locality : (j.city || '');
  if (loc) return loc;
  if (j.principalSubdivision && j.countryName) return j.principalSubdivision + ', ' + j.countryName;
  return j.countryName || 'This coast';
}
// The time zone of a point picked by hand. US coasts are read off the nearest
// NOAA station's state, offline; elsewhere Open-Meteo is asked about the
// nearest land. Null when neither knows, and the times are then labelled UTC.
const STATE_TZ = { HI: 'Pacific/Honolulu', PR: 'America/Puerto_Rico', VI: 'America/Puerto_Rico' };
for (const s of ['AL', 'MS', 'LA', 'TX']) STATE_TZ[s] = 'America/Chicago';
for (const s of ['CA', 'OR', 'WA']) STATE_TZ[s] = 'America/Los_Angeles';
for (const s of ['ME', 'NH', 'MA', 'RI', 'CT', 'NY', 'NJ', 'PA', 'DE', 'MD', 'DC', 'VA', 'NC', 'SC', 'GA']) STATE_TZ[s] = 'America/New_York';
function usZone(lat, lon) {
  let best = null, bd = 40;                              // km
  for (const s of stations || []) if (s[5]) { const d = kmBetween(lat, lon, s[2], s[3]); if (d < bd) { bd = d; best = s[5]; } }
  if (best === 'FL') return lon < -85.5 || (lon < -85.39 && lat > 29.9) ? 'America/Chicago' : 'America/New_York';   // the Panhandle, west of Port St. Joe
  if (best === 'AK') return lat < 54 && (lon < -169.5 || lon > 0) ? 'America/Adak' : 'America/Anchorage';          // the western Aleutians
  return STATE_TZ[best] || null;
}
async function pickZone(lat, lon, country) {
  if (['US', 'PR', 'VI'].includes(country)) {
    await loadStations();
    const z = usZone(lat, lon);
    if (z) return z;
  }
  try {
    const nc = nearestCoast(lat, lon);
    const j = await fetchJSON('https://api.open-meteo.com/v1/forecast?latitude=' + nc.lat.toFixed(3) + '&longitude=' + nc.lon.toFixed(3) + '&forecast_days=1&timezone=auto', 5000);
    new Intl.DateTimeFormat('en-US', { timeZone: j.timezone });    // throws on a name this browser lacks
    return /^(GMT|UTC|Etc\/)/.test(j.timezone) ? null : j.timezone;
  } catch (_) { return null; }
}
async function startPick(px, py) {
  const u = unproject(px, py);
  if (!u) return;                                      // missed the globe
  const nc = nearestCoast(u.lat, u.lon);
  const lat = nc.km > INLAND_KM ? nc.lat : u.lat, lon = nc.km > INLAND_KM ? nc.lon : u.lon;
  const pick = pendingPick = { lat, lon, name: '', country: '', zone: null };
  el.pickName.textContent = 'Finding this place…';
  el.pick.hidden = false;
  dirty = true;
  if (navigator.vibrate) navigator.vibrate(12);
  track('longpress');
  let named;
  pick.zone = new Promise(done => { named = done; }).then(cc => pickZone(lat, lon, cc));
  try {
    const url = 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) + '&localityLanguage=en';
    const j = await fetchJSON(url, 6000);
    named(j.countryCode || '');
    if (!pendingPick || pendingPick.lat !== lat || pendingPick.lon !== lon) return;   // superseded by a newer pick
    pendingPick.name = pickName(j); pendingPick.country = j.countryCode || '';
    el.pickName.textContent = pendingPick.name;
  } catch (_) {
    named('');
    if (pendingPick && pendingPick.lat === lat && pendingPick.lon === lon) el.pickName.textContent = 'This coast';
  }
}
el.pickUse.addEventListener('click', async () => {
  const pick = pendingPick;
  if (!pick) return;
  let tz = null;
  if (pick.zone) {
    el.pickUse.disabled = true;
    try { tz = await pick.zone; } finally { el.pickUse.disabled = false; }
    if (pendingPick !== pick) return;                    // dismissed, or picked again, while waiting
  }
  const item = { lat: pick.lat, lon: pick.lon, name: pick.name || 'Selected coast', tz: tz || 'UTC', country: pick.country };
  cancelPick();
  enter(item, 'pick');
});

/* --- INPUT ------------------------------------------------------------- */
let drag = null;
el.canvas.addEventListener('pointerdown', e => {
  if (e.button !== undefined && e.button !== 0) return;
  if (pendingPick) cancelPick();                          // a fresh touch elsewhere dismisses the preview
  el.canvas.setPointerCapture(e.pointerId);
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, downX: e.clientX, downY: e.clientY, moved: false, vx: 0, vy: 0, at: performance.now() };
  el.canvas.classList.add('dragging');
  view.ease = null;
  const pid = e.pointerId;
  drag.pressTimer = setTimeout(() => {
    if (!drag || drag.id !== pid) return;                 // released, or superseded, before the hold completed
    const d = drag; drag = null;
    el.canvas.classList.remove('dragging');
    startPick(d.downX, d.downY);
  }, LONGPRESS_MS);
});
el.canvas.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (Math.abs(dx) + Math.abs(dy) > 0) drag.moved = true;
  if (drag.pressTimer && Math.hypot(e.clientX - drag.downX, e.clientY - drag.downY) > LONGPRESS_SLOP) {
    clearTimeout(drag.pressTimer); drag.pressTimer = null;   // drifted too far to be a hold — it's a drag now
  }
  if(drag.moved)atlasUnlock();
  const degPerPx = R2D / R;                              // radians per px at the centre
  const dLon = -dx * degPerPx / Math.max(0.2, Math.cos(cam.lat * D2R)), dLat = dy * degPerPx;
  if (view.mode === 'place') { view.pan.lat = clamp(view.pan.lat + dLat, -89, 89); view.pan.lon = wrapLon(view.pan.lon + dLon); }
  else { view.off.lat += dLat; view.off.lon += dLon; }
  const now = performance.now(), dt = Math.max(1, now - drag.at); drag.at = now;
  drag.vx = dLon / dt; drag.vy = dLat / dt;
  dirty = true;
});
function endDrag(e) {
  if (!drag || (e && e.pointerId !== drag.id)) return;
  if (drag.pressTimer) clearTimeout(drag.pressTimer);
  el.canvas.classList.remove('dragging');
  const d = drag; drag = null;
  if (view.mode === 'moon') {
    if (!REDUCED) { view.off.lon += d.vx * 260; view.off.lat += d.vy * 260; }   // a short glide
    view.ease = { t0: performance.now(), lat: view.off.lat, lon: view.off.lon };
  }
  if (!d.moved && view.mode === 'moon') track('tap');
  dirty = true;
}
el.canvas.addEventListener('pointerup', endDrag);
el.canvas.addEventListener('pointercancel', endDrag);
el.canvas.addEventListener('wheel', e => {
  e.preventDefault();
  zoomBy(Math.exp(-e.deltaY * 0.0012), e.clientX, e.clientY);
}, { passive: false });
function zoomBy(f, px, py) {
  const z = clamp((view.mode === 'place' ? view.zoom : 1) * f, 1, ZOOM_MAX);
  if (view.mode !== 'place') {
    if (z <= 1.02) return;
    // zoom toward the point under the pointer
    const u = unproject(px, py);
    view.mode = 'place'; view.pan = u || { lat: cam.lat, lon: cam.lon }; view.ease = null; loadCoast();
  }
  view.zoom = z;
  if(z<=1.02)view.zoom=1;
  dirty = true;
}
// pinch
const touches = new Map();
el.canvas.addEventListener('touchstart', e => { for (const t of e.changedTouches) touches.set(t.identifier, { x: t.clientX, y: t.clientY }); }, { passive: true });
el.canvas.addEventListener('touchmove', e => {
  if (e.touches.length !== 2) return;
  e.preventDefault();
  const a = e.touches[0], b = e.touches[1], pa = touches.get(a.identifier), pb = touches.get(b.identifier);
  if (!pa || !pb) return;
  const d0 = Math.hypot(pa.x - pb.x, pa.y - pb.y), d1 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  if (d0 > 0) zoomBy(d1 / d0, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  touches.set(a.identifier, { x: a.clientX, y: a.clientY }); touches.set(b.identifier, { x: b.clientX, y: b.clientY });
  if (drag) { if (drag.pressTimer) clearTimeout(drag.pressTimer); drag = null; el.canvas.classList.remove('dragging'); }
}, { passive: false });
el.canvas.addEventListener('touchend', e => { for (const t of e.changedTouches) touches.delete(t.identifier); }, { passive: true });
el.canvas.addEventListener('dblclick', e => { zoomBy(view.mode === 'place' ? 1.8 : ZOOM_PLACE, e.clientX, e.clientY); });

el.moon.addEventListener('click', backToMoon);
/* --- SOUND (phase 12, optional — docs/tide-v2-plan.md) -----------------
   One slow tone that follows the place's own height, off by default. A
   plain sine (the calmest timbre there is — nothing to parse, nothing
   that reads as an alert) glides toward the current height's pitch
   rather than jumping to it, so "slow" is a property of the sound
   itself, not just how often it's asked to move. Mapped against the
   PLACE'S OWN loaded range, not a fixed scale, so a few centimetres in
   the Mediterranean and several metres in the Bay of Fundy both use the
   full register instead of one barely moving and the other slamming
   the ends. Lazy AudioContext: created on first "Listen" click, never
   before, since autoplay policy requires a real user gesture anyway. */
let audioCtx = null, toneOsc = null, toneGain = null, listening = false;
function seriesHeightRange() {
  const s = state.series;
  if (!s || !s.turns || !s.turns.length) return [-1, 1];
  let lo = Infinity, hi = -Infinity;
  for (const x of s.turns) { if (x.v < lo) lo = x.v; if (x.v > hi) hi = x.v; }
  if (hi - lo < 0.1) { const mid = (hi + lo) / 2; lo = mid - 0.5; hi = mid + 0.5; }
  return [lo, hi];
}
function toneFrequency() {
  const h = heightAt(state.t);
  if (h == null) return (TONE_HZ_LO + TONE_HZ_HI) / 2;
  const [lo, hi] = seriesHeightRange();
  const u = clamp((h - lo) / Math.max(0.01, hi - lo), 0, 1);
  return TONE_HZ_LO + u * (TONE_HZ_HI - TONE_HZ_LO);
}
function ensureAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
function startTone() {
  const ctx = ensureAudio();
  toneOsc = ctx.createOscillator(); toneGain = ctx.createGain();
  toneOsc.type = 'sine';
  toneOsc.frequency.value = toneFrequency();
  toneGain.gain.value = 0;
  toneOsc.connect(toneGain); toneGain.connect(ctx.destination);
  toneOsc.start();
  toneGain.gain.linearRampToValueAtTime(TONE_GAIN, ctx.currentTime + 0.6);   // fade in — no click
}
function stopTone() {
  if (!toneOsc || !audioCtx) return;
  const ctx = audioCtx, osc = toneOsc, gain = toneGain;
  toneOsc = null; toneGain = null;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.4);              // fade out — no click
  setTimeout(() => { try { osc.stop(); osc.disconnect(); gain.disconnect(); } catch (_) {} }, 500);
}
function updateTone() {
  if (!listening || !toneOsc) return;
  toneOsc.frequency.setTargetAtTime(toneFrequency(), audioCtx.currentTime, TONE_GLIDE_S);
}
function setListening(on) {
  listening = on;
  if (on) startTone(); else stopTone();
  el.btnListen.textContent = on ? 'Quiet' : 'Listen';
  el.btnListen.setAttribute('aria-pressed', on ? 'true' : 'false');
}
el.btnListen.addEventListener('click', () => { setListening(!listening); track('listen', { on: listening ? 1 : 0 }); });

el.btnNow.addEventListener('click', () => { setMode('live'); state.now0 = Date.now(); state.t = Date.now(); updateClock(); updateReadout(true); track('now'); });
el.btnPlay.addEventListener('click', () => { setMode(state.mode === 'play' ? 'hold' : 'play'); track('play', { on: state.mode === 'play' ? 1 : 0 }); });
el.scrub.addEventListener('input', () => {
  setMode('hold');
  const { a, b } = scrubRange(); const u = Number(el.scrub.value) / 1000;
  state.t = a + u * (b - a); updateClock(); updateReadout(true);
});
el.scrub.addEventListener('change', () => track('scrub'));
function showAbout(show) {
  el.about.hidden = !show;
  el.btnAbout.setAttribute('aria-expanded', show ? 'true' : 'false');
  if (state.located) el.readout.hidden = show;          // one column of words at a time
  if (show) el.aboutClose.focus(); else el.btnAbout.focus();
  dirty = true;
}
el.btnAbout.addEventListener('click', () => showAbout(el.about.hidden));
// "an option for the text to completely go away" — just the field, on
// request. Uses its own class (not the `hidden` attribute showAbout()
// already borrows for "one column of words at a time") so opening and
// closing About can't silently undo it; see the CSS comment. Not
// persisted — a momentary "let me just look at this" toggle, not a
// setting, so a fresh visit always starts with the readout showing.
let textHidden = false;
function setTextHidden(hide) {
  textHidden = hide;
  el.readout.classList.toggle('force-hidden', hide);
  el.btnHide.textContent = hide ? 'Show' : 'Hide';
  el.btnHide.setAttribute('aria-pressed', hide ? 'true' : 'false');
  dirty = true;
}
el.btnHide.addEventListener('click', () => { setTextHidden(!textHidden); track('hide-text', { on: textHidden ? 1 : 0 }); });
el.aboutClose.addEventListener('click', () => showAbout(false));
window.addEventListener('keydown', e => {
  if (TidePlanner.active) return;
  if (e.key === 'Escape' && !el.locate.hidden) {
    showLocate(false);
    el.btnWhere.focus();
    return;
  }
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.key === 'Escape') {
    if (pendingPick) cancelPick();
    else if (!el.about.hidden) showAbout(false);
    else if (!el.roDetail.hidden) setDetail(false);
    else backToMoon();
  }
  if (e.key === ' ' && e.target === document.body) { e.preventDefault(); el.btnPlay.click(); }
  if (e.key === 'm' || e.key === 'M') backToMoon();
  if (e.key === '+' || e.key === '=') zoomBy(1.4, cx, cy);
  if (e.key === '-' || e.key === '_') zoomBy(1 / 1.4, cx, cy);
});
window.addEventListener('resize', () => { resize(); if (state.located) updateReadout(true); sizeDetail(); });
window.addEventListener('online', () => { if (state.located && (!state.series || state.series.expired || state.series.fromTable)) loadSeries(); });

/* --- THE LOOP ---------------------------------------------------------- */
let prevT = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, now - prevT);
  if (now - lastFrame < 1000 / FPS_CAP) return;
  prevT = now;
  stepTime(dt);
  if (TidePlanner.active) {
    // Keep the tide clock current without rendering a second, invisible globe.
    lastFrame = now;
    updateReadout(false);
    return;
  }
  const astroT = state.t;
  sub = subPoint(A.Body.Moon, astroT); sunPt = subPoint(A.Body.Sun, astroT); moonI = moonInfo(astroT);
  stepCamera(now - lastFrame);
  computeField(state.t);
  if (state.mode !== 'hold' || dirty || drag) {
    const fieldMoved = Math.abs(state.t - (frame.paintedT || -Infinity)) > 60e3;
    if (dirty || fieldMoved || drag || state.mode === 'play') { paint(); frame.paintedT = state.t; dirty = false; }
  }
  lastFrame = now;
  updateClock();
  updateReadout(false);
  updateTone();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { dirty = true; prevT = performance.now(); } });

/* --- ENTRY ------------------------------------------------------------- */
async function init() {
  atlasSetup();
  TidePlanner.start();
  resize();
  const saved = loadPlace();
  // The planner has its own search field.
  el.moon.hidden = false;
  requestAnimationFrame(frame);              // paint() is already safe with no land/field/series loaded
  const globe = new URLSearchParams(location.search).get('view') === 'globe';
  if (globe) TidePlanner.openGlobe();
  const version = placeVersion;
  const shared = !globe && await TidePlanner.readLink();
  if (version === placeVersion && (globe || TidePlanner.active)) {
    if (shared) await enter(shared, 'shared');
    else if (saved) await enter({ ...saved, name: saved.place }, 'saved');
    else if (!globe) await TidePlanner.initial();
  }
  await loadLand().catch(() => {});             // after the tide has answered: only the globe draws it
  track('load', { saved: saved ? 1 : 0, reduced: REDUCED ? 1 : 0 });
}
init();
