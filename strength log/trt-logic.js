/* ======================================================================
   TRT LOGIC  (no UI)  ·  trt-logic.js
   Calculator + injection log + schedule/adherence + site rotation +
   estimated-levels model + lab results + storage.

   Everything is user-entered. The calculator is plain arithmetic and the
   levels curve is a simple pharmacokinetic MODEL (not a lab value).
   Nothing here recommends a dose.

   Usage (browser): load this file with a script tag  ->  window.TRT
   Storage: localStorage key "wt-trt-v1" (separate from the main app data).
   ====================================================================== */
(function (root) {
  "use strict";

  const KEY = "wt-trt-v1";
  const DAY = 86400000, HOUR = 3600000, LN2 = Math.LN2;

  /* ---------------- reference tables (editable) ---------------- */
  const SYRINGES = {
    "3ml":    { label: "3 mL",    capMl: 3, resolutionMl: 0.1  },  // typical 3 mL barrel marks every 0.1 mL
    "1ml":    { label: "1 mL",    capMl: 1, resolutionMl: 0.01 },
    "insulin":{ label: "Insulin", capMl: 1, resolutionMl: 0.01, unitsPerMl: 100 }, // 100 units = 1 mL
  };
  // Approximate, user-adjustable defaults. Half-lives are "apparent" values for the model only.
  const ESTERS = {
    cypionate:  { label: "Cypionate",  halfLifeDays: 8.0, absorptionHalfLifeDays: 1.0, tFraction: 0.69 },
    enanthate:  { label: "Enanthate",  halfLifeDays: 4.5, absorptionHalfLifeDays: 0.8, tFraction: 0.72 },
    propionate: { label: "Propionate", halfLifeDays: 0.8, absorptionHalfLifeDays: 0.3, tFraction: 0.83 },
  };
  const SITES = ["Left glute", "Right glute", "Left quad", "Right quad", "Left delt", "Right delt"];
  const LAB_TYPES = {
    total_t:    { label: "Total testosterone", unit: "ng/dL" },
    free_t:     { label: "Free testosterone",  unit: "pg/mL" },
    estradiol:  { label: "Estradiol",          unit: "pg/mL" },
    shbg:       { label: "SHBG",               unit: "nmol/L" },
    hematocrit: { label: "Hematocrit",         unit: "%" },
    hemoglobin: { label: "Hemoglobin",         unit: "g/dL" },
    psa:        { label: "PSA",                unit: "ng/mL" },
  };
  const DEFAULT_DAYS = { 1: [1], 2: [1, 4], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6], 7: [0, 1, 2, 3, 4, 5, 6] }; // 0 = Sunday

  /* ---------------- helpers ---------------- */
  const num = v => (typeof v === "number" ? v : parseFloat(v));
  const round = (x, d) => { const p = Math.pow(10, d); return Math.round(x * p + 1e-9) / p; };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const toMs = t => (t instanceof Date ? t.getTime() : typeof t === "number" ? t : Date.parse(t));
  const startOfDay = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const dayKey = ms => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  function slotMs(dayStartMs, time) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(time || "08:00") || [0, 8, 0];
    const d = new Date(dayStartMs); d.setHours(+m[1], +m[2], 0, 0); return d.getTime();
  }
  function defaultDays(perWeek) { return (DEFAULT_DAYS[Math.max(1, Math.min(7, Math.round(perWeek)))] || [1]).slice(); }

  /* ---------------- state ---------------- */
  function freshState() {
    return {
      version: 1,
      regimen: {
        weeklyMg: 150, perWeek: 2, concentration: 200, syringe: "3ml",
        ester: "cypionate", halfLifeDays: null, absorptionHalfLifeDays: null,
        days: defaultDays(2), time: "08:00", sites: SITES.slice(),
      },
      injections: [],   // { id, ts, mg, ml, site, note }
      labs: [],         // { id, date, type, value, unit, note }
    };
  }
  let state = freshState();
  let persistEnabled = true;
  const listeners = [];
  function emit() { listeners.forEach(fn => { try { fn(state); } catch (e) {} }); }
  function persist() {
    if (!persistEnabled) return;
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch (e) { if (!root._trtSaveWarned) { root._trtSaveWarned = true; try { alert("Could not save TRT data: storage is full or blocked. Export it now."); } catch (_) {} } }
  }
  function commit() { persist(); emit(); }

  function sanitize(raw) {
    const s = freshState();
    if (!raw || typeof raw !== "object") return s;
    const r = raw.regimen || {};
    const R = s.regimen;
    if (num(r.weeklyMg) > 0) R.weeklyMg = num(r.weeklyMg);
    if (num(r.perWeek) >= 1 && num(r.perWeek) <= 14) R.perWeek = Math.round(num(r.perWeek));
    if (num(r.concentration) > 0) R.concentration = num(r.concentration);
    if (SYRINGES[r.syringe]) R.syringe = r.syringe;
    if (ESTERS[r.ester]) R.ester = r.ester;
    if (num(r.halfLifeDays) > 0) R.halfLifeDays = num(r.halfLifeDays);
    if (num(r.absorptionHalfLifeDays) > 0) R.absorptionHalfLifeDays = num(r.absorptionHalfLifeDays);
    R.days = Array.isArray(r.days) && r.days.length && r.days.every(d => d >= 0 && d <= 6) ? [...new Set(r.days.map(Number))].sort() : defaultDays(R.perWeek);
    if (/^\d{1,2}:\d{2}$/.test(r.time || "")) R.time = r.time;
    if (Array.isArray(r.sites) && r.sites.length) R.sites = r.sites.map(String);
    s.injections = (Array.isArray(raw.injections) ? raw.injections : []).filter(i => i && isFinite(toMs(i.ts)) && num(i.mg) > 0)
      .map(i => ({ id: String(i.id || uid()), ts: toMs(i.ts), mg: num(i.mg), ml: isFinite(num(i.ml)) ? num(i.ml) : null, site: i.site ? String(i.site) : "", note: i.note ? String(i.note) : "" }));
    s.labs = (Array.isArray(raw.labs) ? raw.labs : []).filter(l => l && LAB_TYPES[l.type] && isFinite(num(l.value)) && isFinite(toMs(l.date)))
      .map(l => ({ id: String(l.id || uid()), date: toMs(l.date), type: l.type, value: num(l.value), unit: l.unit || LAB_TYPES[l.type].unit, note: l.note ? String(l.note) : "" }));
    return s;
  }
  function load() {
    try { const raw = localStorage.getItem(KEY); state = sanitize(raw ? JSON.parse(raw) : null); }
    catch (e) { state = freshState(); }
    emit();
  }

  /* ---------------- calculator ---------------- */
  // weeklyMg / perWeek -> mg per injection -> mL (mg / concentration) -> insulin units (100 units = 1 mL)
  function calcDose(o) {
    const weeklyMg = num(o.weeklyMg), perWeek = num(o.perWeek), conc = num(o.concentration);
    const syr = SYRINGES[o.syringe] || SYRINGES["3ml"];
    if (!(weeklyMg > 0)) return { error: "Enter a weekly dose above 0." };
    if (!(perWeek >= 1 && perWeek <= 14)) return { error: "Injections per week must be between 1 and 14." };
    if (!(conc > 0)) return { error: "Enter the vial concentration in mg/mL." };
    const mg = weeklyMg / perWeek;
    const mlExact = mg / conc;
    const drawMl = round(Math.round(mlExact / syr.resolutionMl + 1e-9) * syr.resolutionMl, 3); // what you can actually read on this syringe
    const drawMg = drawMl * conc;
    const warnings = [];
    if (mlExact > syr.capMl) warnings.push(`Volume exceeds a ${syr.label} syringe (${syr.capMl} mL).`);
    if (mlExact < syr.resolutionMl * 2) warnings.push("Very small volume: hard to measure precisely on this syringe.");
    const diffPct = mg ? ((drawMg - mg) / mg) * 100 : 0;
    if (Math.abs(diffPct) >= 5) warnings.push(`Syringe markings round this to ${drawMl} mL (${round(drawMg, 1)} mg, ${diffPct > 0 ? "+" : ""}${round(diffPct, 1)}%).`);
    return {
      mgPerInjection: round(mg, 2),
      mlExact,
      ml: round(mlExact, 2),                         // display value, e.g. 0.38
      units: Math.round(mlExact * 100 + 1e-9),       // insulin syringe units, e.g. 38
      syringe: o.syringe in SYRINGES ? o.syringe : "3ml",
      capMl: syr.capMl,
      fits: mlExact <= syr.capMl,
      fillFraction: Math.min(1, mlExact / syr.capMl), // for drawing the plunger fill
      drawMl, drawMg: round(drawMg, 2), drawDiffPct: round(diffPct, 1),
      ticks: syringeTicks(o.syringe),
      warnings,
    };
  }
  function syringeTicks(key) {
    const s = SYRINGES[key] || SYRINGES["3ml"];
    if (s.unitsPerMl) return [0, 25, 50, 75, 100].map(u => ({ value: u / 100, label: String(u) + " u" }));
    const step = s.capMl > 1 ? 0.5 : 0.25, out = [];
    for (let v = 0; v <= s.capMl + 1e-9; v += step) out.push({ value: round(v, 2), label: String(round(v, 2)) });
    return out;
  }
  function currentDose() { return calcDose(state.regimen); }

  /* ---------------- regimen ---------------- */
  function getRegimen() { return JSON.parse(JSON.stringify(state.regimen)); }
  function setRegimen(patch) {
    const before = state.regimen, p = patch || {};
    const merged = Object.assign({}, before, p);
    if (p.perWeek !== undefined && p.days === undefined) merged.days = defaultDays(num(p.perWeek));
    const clean = sanitize({ regimen: merged }).regimen;
    // allow explicit null overrides for model parameters
    if (p.halfLifeDays === null) clean.halfLifeDays = null;
    if (p.absorptionHalfLifeDays === null) clean.absorptionHalfLifeDays = null;
    state.regimen = clean; commit(); return getRegimen();
  }

  /* ---------------- injections ---------------- */
  function logInjection(o) {
    o = o || {};
    const d = currentDose();
    const mg = num(o.mg) > 0 ? num(o.mg) : (d.error ? NaN : d.mgPerInjection);
    if (!(mg > 0)) return { error: "No dose to log. Set a regimen or enter mg." };
    const ml = isFinite(num(o.ml)) ? num(o.ml) : (d.error ? null : round(mg / state.regimen.concentration, 2));
    const entry = { id: uid(), ts: o.ts !== undefined ? toMs(o.ts) : Date.now(), mg, ml, site: o.site ? String(o.site) : suggestSite(), note: o.note ? String(o.note) : "" };
    if (!isFinite(entry.ts)) return { error: "Invalid date." };
    state.injections.push(entry); state.injections.sort((a, b) => a.ts - b.ts); commit(); return entry;
  }
  function updateInjection(id, patch) {
    const i = state.injections.find(x => x.id === id); if (!i) return null;
    if (patch.ts !== undefined && isFinite(toMs(patch.ts))) i.ts = toMs(patch.ts);
    if (num(patch.mg) > 0) i.mg = num(patch.mg);
    if (patch.ml !== undefined) i.ml = isFinite(num(patch.ml)) ? num(patch.ml) : null;
    if (patch.site !== undefined) i.site = String(patch.site);
    if (patch.note !== undefined) i.note = String(patch.note);
    state.injections.sort((a, b) => a.ts - b.ts); commit(); return i;
  }
  function deleteInjection(id) { const n = state.injections.length; state.injections = state.injections.filter(x => x.id !== id); if (state.injections.length !== n) commit(); return state.injections.length !== n; }
  function listInjections(f) { f = f || {}; return state.injections.filter(i => (!f.site || i.site === f.site) && (!f.from || i.ts >= toMs(f.from)) && (!f.to || i.ts <= toMs(f.to))).slice().sort((a, b) => b.ts - a.ts); }

  /* ---------------- schedule / next dose / adherence ---------------- */
  function slotsBetween(fromMs, toMs_) {
    const r = state.regimen, out = [];
    for (let d = startOfDay(fromMs); d <= toMs_; d += DAY) {
      const dt = new Date(d); // DST-safe: re-derive each day
      const day = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getDay();
      if (r.days.includes(day)) { const ts = slotMs(startOfDay(d + 12 * HOUR), r.time); if (ts >= fromMs && ts <= toMs_) out.push(ts); }
    }
    return out;
  }
  function injectionDays() { return new Set(state.injections.map(i => dayKey(i.ts))); }
  function nextInjection(now) {
    now = now === undefined ? Date.now() : toMs(now);
    const taken = injectionDays();
    const slots = slotsBetween(startOfDay(now), now + 15 * DAY);
    const d = currentDose();
    for (const ts of slots) {
      if (taken.has(dayKey(ts))) continue;
      return { ts, overdue: ts < now, inMs: ts - now, inDays: round((ts - now) / DAY, 2), mg: d.error ? null : d.mgPerInjection, ml: d.error ? null : d.ml, units: d.error ? null : d.units, site: suggestSite() };
    }
    return null;
  }
  // One entry per day for the last `days` days (+ `ahead` upcoming): taken | missed | due | upcoming | extra | none
  function adherence(days, now, ahead) {
    days = days || 14; ahead = ahead || 0; now = now === undefined ? Date.now() : toMs(now);
    const r = state.regimen, taken = injectionDays(), today = startOfDay(now), out = [];
    const first = state.injections.length ? startOfDay(Math.min(...state.injections.map(i => i.ts))) : null; // days before the first logged injection are not "missed"
    for (let i = -(days - 1); i <= ahead; i++) {
      const base = startOfDay(today + i * DAY + 12 * HOUR);
      const dow = new Date(base).getDay(), key = dayKey(base);
      const scheduled = r.days.includes(dow), did = taken.has(key);
      let status;
      if (scheduled) status = did ? "taken" : base < today ? (first !== null && base >= first ? "missed" : "before") : base === today ? (slotMs(base, r.time) < now ? "due" : "upcoming") : "upcoming";
      else status = did ? "extra" : "none";
      out.push({ date: key, ts: base, scheduled: scheduled && status !== "before", status });
    }
    // streak: consecutive scheduled days taken, counting back from the latest scheduled day that is not still open
    let streak = 0;
    for (let i = out.length - 1; i >= 0; i--) {
      const e = out[i]; if (e.ts > today || !e.scheduled) continue;
      if (e.status === "upcoming" || e.status === "due") continue;
      if (e.status === "taken") streak++; else break;
    }
    const past = out.filter(e => e.scheduled && e.ts <= today && e.status !== "upcoming" && e.status !== "due");
    const pct = past.length ? Math.round(past.filter(e => e.status === "taken").length / past.length * 100) : null;
    return { days: out, streak, onSchedulePct: pct };
  }
  const lastInjection = () => (state.injections.length ? state.injections[state.injections.length - 1] : null);

  /* ---------------- injection-site rotation ---------------- */
  function siteStats(now) {
    now = now === undefined ? Date.now() : toMs(now);
    const sites = state.regimen.sites.slice();
    state.injections.forEach(i => { if (i.site && !sites.includes(i.site)) sites.push(i.site); });
    return sites.map(site => {
      const mine = state.injections.filter(i => i.site === site);
      const last = mine.length ? mine[mine.length - 1].ts : null;
      return { site, count: mine.length, lastTs: last, daysAgo: last === null ? null : Math.floor((now - last) / DAY) };
    });
  }
  // The site that has rested longest (never-used sites first, in list order).
  function suggestSite(now) {
    const stats = siteStats(now).filter(s => state.regimen.sites.includes(s.site));
    if (!stats.length) return "";
    let best = stats[0];
    for (const s of stats) { const a = s.lastTs === null ? -Infinity : s.lastTs, b = best.lastTs === null ? -Infinity : best.lastTs; if (a < b) best = s; }
    return best.site;
  }

  /* ---------------- estimated levels (model) ---------------- */
  function modelParams() {
    const r = state.regimen, es = ESTERS[r.ester] || ESTERS.cypionate;
    const hl = r.halfLifeDays || es.halfLifeDays, ahl = r.absorptionHalfLifeDays || es.absorptionHalfLifeDays;
    const ke = LN2 / hl; let ka = LN2 / ahl; if (ka <= ke * 1.05) ka = ke * 1.05 + 1e-6; // Bateman needs ka != ke
    return { hl, ahl, ke, ka, tFraction: es.tFraction };
  }
  const bateman = (mg, dtDays, p) => (dtDays < 0 ? 0 : mg * p.ka / (p.ka - p.ke) * (Math.exp(-p.ke * dtDays) - Math.exp(-p.ka * dtDays)));
  function levelAt(doses, tMs, p) { let s = 0; for (const d of doses) s += bateman(d.mg, (tMs - d.t) / DAY, p); return s; }

  // Amount of the injected compound estimated to be in the body (mg), over time.
  // opts: { now, fromDays (negative), toDays, stepHours, includePlanned, tOnly }
  function estimatedLevels(opts) {
    opts = opts || {};
    const now = opts.now === undefined ? Date.now() : toMs(opts.now);
    const from = now + (opts.fromDays === undefined ? -28 : opts.fromDays) * DAY, to = now + (opts.toDays === undefined ? 28 : opts.toDays) * DAY;
    const step = (opts.stepHours || 6) * HOUR, p = modelParams(), mult = opts.tOnly ? p.tFraction : 1;
    const doses = state.injections.map(i => ({ t: i.ts, mg: i.mg * mult }));
    if (opts.includePlanned !== false) {
      const d = currentDose();
      if (!d.error) {
        const logged = injectionDays();
        slotsBetween(startOfDay(now), to).forEach(ts => { if (ts > now && !logged.has(dayKey(ts))) doses.push({ t: ts, mg: d.mgPerInjection * mult, planned: true }); });
      }
    }
    const pts = []; let peak = 0;
    for (let t = from; t <= to; t += step) { const mg = levelAt(doses, t, p); if (mg > peak) peak = mg; pts.push({ t, mg: round(mg, 3), planned: t > now }); }
    pts.forEach(q => { q.rel = peak ? round(q.mg / peak, 4) : 0; });
    return { points: pts, peakMg: round(peak, 2), currentMg: round(levelAt(doses, now, p), 2), params: { halfLifeDays: p.hl, absorptionHalfLifeDays: p.ahl }, note: "Estimated from a modeled half-life; individual response varies. Not a lab value." };
  }
  // Steady-state summary for the current regimen (no logged data needed).
  function steadyState() {
    const d = currentDose(); if (d.error) return { error: d.error };
    const p = modelParams(), r = state.regimen, start = Date.UTC(2024, 0, 1), spanDays = Math.max(60, p.hl * 14);
    const doses = [];
    for (let day = 0; day <= spanDays; day++) { const ms = start + day * DAY; if (r.days.includes(new Date(ms).getUTCDay())) doses.push({ t: ms + 8 * HOUR, mg: d.mgPerInjection }); }
    const end = start + spanDays * DAY, win0 = end - 14 * DAY;
    let min = Infinity, max = 0, sum = 0, n = 0;
    for (let t = win0; t <= end; t += 3 * HOUR) { const v = levelAt(doses, t, p); if (v < min) min = v; if (v > max) max = v; sum += v; n++; }
    return { avgMg: round(sum / n, 1), peakMg: round(max, 1), troughMg: round(min, 1), troughPctOfPeak: max ? Math.round(min / max * 100) : null, weeksToSteadyState: Math.ceil(5 * p.hl / 7), halfLifeDays: p.hl };
  }

  /* ---------------- labs ---------------- */
  function addLab(o) {
    if (!o || !LAB_TYPES[o.type]) return { error: "Unknown lab type." };
    if (!isFinite(num(o.value))) return { error: "Enter a number." };
    const date = o.date !== undefined ? toMs(o.date) : Date.now(); if (!isFinite(date)) return { error: "Invalid date." };
    const e = { id: uid(), date, type: o.type, value: num(o.value), unit: o.unit || LAB_TYPES[o.type].unit, note: o.note ? String(o.note) : "" };
    state.labs.push(e); state.labs.sort((a, b) => a.date - b.date); commit(); return e;
  }
  function deleteLab(id) { const n = state.labs.length; state.labs = state.labs.filter(l => l.id !== id); if (state.labs.length !== n) commit(); return state.labs.length !== n; }
  const labSeries = type => state.labs.filter(l => l.type === type);
  function labSummary(type) {
    const s = labSeries(type); if (!s.length) return null;
    const latest = s[s.length - 1], prev = s.length > 1 ? s[s.length - 2] : null;
    return { type, label: LAB_TYPES[type].label, unit: latest.unit, latest, previous: prev, delta: prev ? round(latest.value - prev.value, 2) : null, count: s.length };
  }

  /* ---------------- export / import ---------------- */
  function exportState() { return JSON.parse(JSON.stringify({ trt: true, exportedAt: new Date().toISOString(), state })); }
  // merge=true keeps existing entries and adds new ones by id; merge=false replaces everything.
  function importState(obj, opts) {
    const merge = !opts || opts.merge !== false;
    const inc = sanitize(obj && obj.state ? obj.state : obj);
    if (!merge) state = inc;
    else {
      const ids = new Set(state.injections.map(i => i.id)), lids = new Set(state.labs.map(l => l.id));
      inc.injections.forEach(i => { if (!ids.has(i.id)) state.injections.push(i); });
      inc.labs.forEach(l => { if (!lids.has(l.id)) state.labs.push(l); });
      state.injections.sort((a, b) => a.ts - b.ts); state.labs.sort((a, b) => a.date - b.date);
    }
    commit(); return { injections: state.injections.length, labs: state.labs.length };
  }
  function reset() { state = freshState(); commit(); }
  function onChange(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }

  /* ---------------- self test ---------------- */
  function selfTest() {
    const results = [], saved = state, savedPersist = persistEnabled;
    persistEnabled = false;
    const ok = (name, cond, extra) => results.push({ name, pass: !!cond, ...(cond ? {} : { got: extra }) });
    try {
      // calculator: the 75 mg @ 200 mg/mL example
      let c = calcDose({ weeklyMg: 150, perWeek: 2, concentration: 200, syringe: "3ml" });
      ok("calc 150mg/2 @200 -> 75 mg", c.mgPerInjection === 75, c.mgPerInjection);
      ok("calc 0.375 -> 0.38 mL", c.ml === 0.38, c.ml);
      ok("calc 38 insulin units", c.units === 38, c.units);
      ok("3 mL syringe rounds to 0.4 mL", c.drawMl === 0.4 && c.warnings.length >= 1, [c.drawMl, c.warnings]);
      c = calcDose({ weeklyMg: 200, perWeek: 1, concentration: 200, syringe: "1ml" });
      ok("1 mL: 200mg @200 = 1 mL fits", c.ml === 1 && c.fits, c);
      c = calcDose({ weeklyMg: 500, perWeek: 1, concentration: 100, syringe: "3ml" });
      ok("5 mL does not fit 3 mL", !c.fits && c.warnings.some(w => /exceeds/.test(w)), c.warnings);
      ok("bad input returns error", !!calcDose({ weeklyMg: 0, perWeek: 2, concentration: 200 }).error);

      // schedule: Mon & Thu 08:00, "now" = a known Wednesday 10:00
      state = freshState(); state.regimen.days = [1, 4]; state.regimen.time = "08:00";
      const wed = new Date(2025, 5, 11, 10, 0).getTime(); // Wed 11 Jun 2025
      let nx = nextInjection(wed);
      ok("next injection after Wed is Thu", nx && new Date(nx.ts).getDay() === 4 && !nx.overdue, nx);
      const mon = new Date(2025, 5, 9, 9, 0).getTime(); // Mon 9 Jun 09:00 (slot 08:00 already passed)
      nx = nextInjection(mon);
      ok("unlogged slot earlier today is overdue", nx && nx.overdue, nx);
      state.injections.push({ id: "a", ts: new Date(2025, 5, 9, 8, 5).getTime(), mg: 75, ml: 0.38, site: "Left glute", note: "" });
      nx = nextInjection(mon);
      ok("after logging Monday, next is Thursday", nx && new Date(nx.ts).getDay() === 4, nx);

      // adherence + streak
      state.injections = [new Date(2025, 5, 2, 8).getTime(), new Date(2025, 5, 5, 8).getTime(), new Date(2025, 5, 9, 8).getTime()]
        .map((ts, i) => ({ id: "x" + i, ts, mg: 75, ml: 0.38, site: SITES[i], note: "" }));
      let ad = adherence(14, new Date(2025, 5, 11, 12).getTime());
      ok("streak counts 3 taken scheduled days", ad.streak === 3, ad.streak);
      state.injections.pop(); // miss Mon 9th
      ad = adherence(14, new Date(2025, 5, 11, 12).getTime());
      ok("a missed day breaks streak", ad.streak === 0 && ad.days.some(d => d.status === "missed"), ad.streak);

      // site rotation: oldest-used first, never-used first
      state.injections = [];
      ok("fresh rotation starts at first site", suggestSite() === SITES[0], suggestSite());
      state.injections = [
        { id: "s1", ts: 1000, mg: 75, site: "Left glute" }, { id: "s2", ts: 2000, mg: 75, site: "Right glute" },
        { id: "s3", ts: 3000, mg: 75, site: "Left quad" }, { id: "s4", ts: 4000, mg: 75, site: "Right quad" },
        { id: "s5", ts: 5000, mg: 75, site: "Left delt" }, { id: "s6", ts: 6000, mg: 75, site: "Right delt" },
      ];
      ok("all used -> longest-rested is Left glute", suggestSite(7000) === "Left glute", suggestSite(7000));

      // levels: steady state trough should be a sane fraction of peak; peaks after dose
      state = freshState();
      const ss = steadyState();
      ok("steady-state trough 0-100% of peak", ss.troughPctOfPeak > 0 && ss.troughPctOfPeak < 100, ss);
      ok("weeks to steady state ~ 5 half-lives", ss.weeksToSteadyState === Math.ceil(5 * 8 / 7), ss.weeksToSteadyState);
      state.injections = [{ id: "l1", ts: Date.now() - 2 * DAY, mg: 100, ml: 0.5, site: "", note: "" }];
      const lv = estimatedLevels({ includePlanned: false, fromDays: -3, toDays: 10, stepHours: 12 });
      const i0 = lv.points.findIndex(q => q.mg > 0), mx = lv.points.reduce((a, q) => (q.mg > a.mg ? q : a), lv.points[0]);
      ok("level is 0 before first dose, rises, then decays", i0 > 0 && mx.mg > 0 && lv.points[lv.points.length - 1].mg < mx.mg, [i0, mx.mg]);
      ok("rel peaks at 1", Math.max(...lv.points.map(q => q.rel)) === 1);

      // labs
      state = freshState();
      addLabNoPersist();
      function addLabNoPersist() {
        const a = addLab({ type: "total_t", value: 450, date: Date.UTC(2025, 0, 1) }), b = addLab({ type: "total_t", value: 620, date: Date.UTC(2025, 3, 1) });
        const s = labSummary("total_t");
        ok("lab summary latest/delta", s.latest.value === 620 && s.delta === 170 && s.count === 2, s);
        ok("unknown lab rejected", !!addLab({ type: "nope", value: 1 }).error);
      }

      // export / import merge
      state = freshState(); logInjection({ mg: 75, site: "Left glute", ts: 5000 });
      const exp = exportState();
      state = freshState(); const r1 = importState(exp, { merge: true }), r2 = importState(exp, { merge: true });
      ok("import merges by id without duplicates", r1.injections === 1 && r2.injections === 1, [r1, r2]);
      ok("garbage import is sanitized", (() => { state = freshState(); importState({ state: { injections: [{ ts: "x", mg: -1 }, null, { ts: 1, mg: 5 }] } }, { merge: false }); return state.injections.length === 1; })());
    } catch (e) { results.push({ name: "EXCEPTION", pass: false, got: String(e && e.stack || e) }); }
    state = saved; persistEnabled = savedPersist;
    return { passed: results.filter(r => r.pass).length, failed: results.filter(r => !r.pass), total: results.length, results };
  }

  load();

  const API = {
    // reference data
    SYRINGES, ESTERS, SITES, LAB_TYPES,
    // calculator
    calcDose, currentDose,
    // regimen
    getRegimen, setRegimen,
    // injections
    logInjection, updateInjection, deleteInjection, listInjections, lastInjection,
    // schedule / adherence / sites
    nextInjection, adherence, slotsBetween, siteStats, suggestSite,
    // levels
    estimatedLevels, steadyState,
    // labs
    addLab, deleteLab, labSeries, labSummary,
    // storage
    exportState, importState, reset, onChange, load,
    _getState: () => state, _selfTest: selfTest,
  };
  root.TRT = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);
