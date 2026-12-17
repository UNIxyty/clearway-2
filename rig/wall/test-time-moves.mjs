// A flight's time MOVES in Leon (Bug Report 9, 2026-12-13: VPC003's ETD went an hour earlier and the wall stood at the
// old time; ELI30B the same; one flight disappeared after its time moved earlier). No rig needed: the pill's time
// rule (shared/wall-facts.mjs), the wall's window test and the window pull (digital-wall/leon-sync.mjs) with Leon
// stubbed. Earlier and later moves, a move across the window's edge, a move across midnight UTC — and never a flight
// gone because its time moved.   node rig/wall/test-time-moves.mjs
import { flightTimes, EARLY_ETD_LEFTOVER_MS } from "../../shared/wall-facts.mjs";
import { LeonTimelineService, flightVisibleInWindow, mapLeonFlight } from "../../digital-wall/leon-sync.mjs";

let failures = 0, passes = 0;
const ok = (cond, name, detail = "") => { if (cond) { passes += 1; console.log(`PASS  ${name}`); } else { failures += 1; console.log(`FAIL  ${name}${detail ? `  · ${detail}` : ""}`); } };
const H = 3600_000, M = 60_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const D = Date.parse("2026-12-01T00:00:00Z");
const raw = ({ nid = 1, no = "RIG001", std, sta, fw = {}, reg = "LY-TST" }) => ({ flightNid: nid, flightNo: no, status: "CONFIRMED", isConfirmed: true, trip: { tripStatus: "confirmed", tripNumber: "12-2026/01" }, isCnl: false, isActive: true, flightType: "COMMERCIAL", startTimeUTC: iso(std), endTimeUTC: iso(sta), startAirport: { code: { icao: "EVRA" } }, endAirport: { code: { icao: "EYVI" } }, acft: { aircraftNid: 7, registration: reg }, flightWatch: fw });

// ── 1. the pill's time: an earlier ETD shows like a later one ──
{
  const std = D + 16 * H, sta = D + 18.5 * H;
  // the reported case: STD 16:00, ETD moved to 15:00 (Leon keeps the schedule and writes flightWatch.etd)
  let t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 60 * M), eta: iso(sta - 60 * M) } })));
  ok(t.depKind === "ETD" && t.depHm === "15:00" && t.depDeltaMin === -60, "ETD an hour earlier: the pill reads ETD 15:00 −60 (was STD 16:00)", `${t.depKind} ${t.depHm} ${t.depDeltaMin}`);
  ok(t.arrHm === "17:30" && t.startUtcMs === std - 60 * M && t.delayedStartUtcMs === std - 60 * M, "…and the bar starts and ends an hour earlier", `${t.arrHm}`);
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 20 * M) } })));
  ok(t.depKind === "ETD" && t.depHm === "15:40" && t.depDeltaMin === -20, "ETD 20 min earlier: shown (as before)");
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std + 60 * M) } })));
  ok(t.depKind === "ETD" && t.depHm === "17:00" && t.depDeltaMin === 60 && t.arrHm === "19:30", "ETD an hour later: ETD 17:00 +60, the arrival follows", `${t.depHm} ${t.arrHm}`);
  // moved earlier, then later again: each answer stands on its own
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std) } })));
  ok(t.depKind === "STD" && t.depHm === "16:00" && t.depDeltaMin === 0, "ETD back on the schedule: STD 16:00");
  // CTOT and an earlier ETD: the later of the two, as the rule says
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 60 * M), ctotIso: iso(std - 30 * M) } })));
  ok(t.depKind === "CTOT" && t.depHm === "15:30", "an earlier ETD with a CTOT: the later of the two (CTOT 15:30)", `${t.depKind} ${t.depHm}`);
  // take-off still wins
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 60 * M), toIso: iso(std - 56 * M), atd: iso(std - 56 * M) } })));
  ok(t.depKind === "T/O" && t.depHm === "15:04", "a take-off beats every estimate");
  // the leftover bound: over 12 h before the schedule is still ignored, up to it is shown
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - EARLY_ETD_LEFTOVER_MS - M) } })));
  ok(t.depKind === "STD" && t.depDeltaMin === 0, "an ETD over 12 h before the schedule is a leftover: STD stays");
  t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 11 * H) } })));
  ok(t.depKind === "ETD" && t.depDeltaMin === -660, "an ETD 11 h before the schedule is shown");
}
// ── 2. across midnight UTC ──
{
  const std = D + 24 * H + 30 * M, sta = D + 26 * H;   // 2 Dec 00:30 → 02:00
  let t = flightTimes(mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 60 * M) } })));
  ok(t.depKind === "ETD" && t.depHm === "23:30" && t.depMs === D + 23.5 * H && t.depDeltaMin === -60, "earlier across midnight: STD 00:30 → ETD 23:30 the day before", `${t.depHm} ${iso(t.depMs)}`);
  const std2 = D + 23.5 * H, sta2 = D + 25 * H;        // 1 Dec 23:30 → 2 Dec 01:00
  t = flightTimes(mapLeonFlight(raw({ std: std2, sta: sta2, fw: { etd: iso(std2 + 60 * M) } })));
  ok(t.depKind === "ETD" && t.depHm === "00:30" && t.depMs === D + 24.5 * H && t.arrHm === "02:00", "later across midnight: STD 23:30 → ETD 00:30 the next day", `${t.depHm} ${t.arrHm}`);
}
// ── 3. the wall's window: never gone on an estimate ──
{
  const vis = { upcomingHorizonHours: 17, postLandingHours: 2 };
  const std = D + 16 * H, sta = D + 17 * H;
  // ETD/ETA moved 4 h earlier, the flight has not departed: at 15:01 (early ETA + 2 h 01) it was GONE, an hour before its STD
  const early = mapLeonFlight(raw({ std, sta, fw: { etd: iso(std - 4 * H), eta: iso(sta - 4 * H) } }));
  ok(flightVisibleInWindow(early, D + 15 * H + M, vis), "not departed, ETA moved 4 h earlier: still on the wall 2 h after the early ETA");
  ok(flightVisibleInWindow(early, sta + 2 * H - M, vis) && !flightVisibleInWindow(early, sta + 2 * H + M, vis), "…and it leaves 2 h after its STA, like a flight nobody touched");
  // the real arrival is a fact: it leaves 2 h after the ATA, even an early one
  const landed = mapLeonFlight(raw({ std, sta, fw: { atd: iso(std - 4 * H), ata: iso(sta - 4 * H) } }));
  ok(!flightVisibleInWindow(landed, sta - 4 * H + 2 * H + M, vis), "landed early (ATA): leaves 2 h after the real arrival");
  // ETD moved later, past the horizon: it stays, because its schedule is inside
  const late = mapLeonFlight(raw({ std, sta, fw: { etd: iso(std + 3 * H), eta: iso(sta + 3 * H) } }));
  ok(flightVisibleInWindow(late, std - 17 * H + M, vis), "ETD moved 3 h later, beyond the horizon: still shown from its schedule");
  ok(flightVisibleInWindow(late, sta + 3 * H + 2 * H - M, vis) && !flightVisibleInWindow(late, sta + 3 * H + 2 * H + M, vis), "…and it stays until 2 h after the later ETA");
  // nobody touched it: the window is as it was
  const plain = mapLeonFlight(raw({ std, sta }));
  ok(!flightVisibleInWindow(plain, std - 17 * H - M, vis) && flightVisibleInWindow(plain, std - 17 * H + M, vis) && flightVisibleInWindow(plain, sta + 2 * H - M, vis) && !flightVisibleInWindow(plain, sta + 2 * H + M, vis), "an untouched flight: the window's two edges are where they were");
}
// ── 4. the window pull: a flight absent from the list is asked for by its id before anything is evicted ──
{
  const now = Date.now();
  const mk = () => {
    const svc = new LeonTimelineService({});
    svc.resolveFlightSelection = async () => "flightNid";
    svc.ensureChecklistDefs = async () => null;
    svc.persistLocalCache = async () => {};
    return svc;
  };
  const flights = () => [1, 2, 3, 4, 5, 6].map((n) => raw({ nid: n, no: `RIG00${n}`, std: now + n * H, sta: now + (n + 1) * H }));
  const seed = (svc, list) => { for (const r of list) { const f = mapLeonFlight(r); f.oprId = "rig"; svc.flightsByNid.set(`rig:${r.flightNid}`, f); svc.aircraftByFlightNid.set(`rig:${r.flightNid}`, { oprId: "rig", aircraftNid: 7, registration: "LY-TST" }); } };
  const leon = (svc, { list, byId }) => { const asked = []; svc.graphqlRequest = async (query) => { const one = /flight\(flightNid:\s*(\d+)\)/.exec(query); if (one) { asked.push(Number(one[1])); const v = byId(Number(one[1])); if (v instanceof Error) throw v; return { flight: v }; } return { flightList: list }; }; return asked; };
  const from = new Date(now - 24 * H), to = new Date(now + 29 * H);

  // (a) the time moved OUT of the pulled days (the schedule itself, +3 days): the list no longer has it, Leon still does
  let svc = mk(); let all = flights(); seed(svc, all);
  const moved = raw({ nid: 3, no: "RIG003", std: now + 75 * H, sta: now + 76 * H });
  let asked = leon(svc, { list: all.filter((r) => r.flightNid !== 3), byId: (n) => (n === 3 ? moved : null) });
  let r = await svc.windowPull("rig", from, to);
  ok(svc.flightsByNid.has("rig:3") && Date.parse(svc.flightsByNid.get("rig:3").startTimeUTC) === Date.parse(iso(now + 75 * H)) && r.stats.deleted === 0, "a flight moved beyond the pulled window is KEPT, with Leon's new time", `asked ${asked} deleted ${r.stats.deleted}`);
  ok(asked.length === 1 && asked[0] === 3 && r.stats.updated >= 1, "…after one read of that flight by its id");
  // (b) the list left it out though nothing moved (an incomplete answer): kept as it is
  svc = mk(); all = flights(); seed(svc, all);
  asked = leon(svc, { list: all.filter((x) => x.flightNid !== 2), byId: (n) => all.find((x) => x.flightNid === n) ?? null });
  r = await svc.windowPull("rig", from, to);
  ok(svc.flightsByNid.has("rig:2") && r.stats.deleted === 0, "a flight the list left out, still in Leon: kept");
  // (c) Leon no longer holds it: it goes
  svc = mk(); all = flights(); seed(svc, all);
  asked = leon(svc, { list: all.filter((x) => x.flightNid !== 4), byId: () => null });
  r = await svc.windowPull("rig", from, to);
  ok(!svc.flightsByNid.has("rig:4") && !svc.aircraftByFlightNid.has("rig:4") && r.stats.deleted === 1, "a flight Leon no longer holds: evicted");
  // (d) it became cancelled: it goes
  svc = mk(); all = flights(); seed(svc, all);
  asked = leon(svc, { list: all.filter((x) => x.flightNid !== 5), byId: (n) => ({ ...all.find((x) => x.flightNid === n), isCnl: true }) });
  r = await svc.windowPull("rig", from, to);
  ok(!svc.flightsByNid.has("rig:5") && r.stats.deleted === 1, "a flight that became cancelled: evicted");
  // (e) the read of the one flight fails: it stays for the next cycle
  svc = mk(); all = flights(); seed(svc, all);
  asked = leon(svc, { list: all.filter((x) => x.flightNid !== 6), byId: () => new Error("Leon 503") });
  const warn = console.warn; console.warn = () => {};
  r = await svc.windowPull("rig", from, to);
  console.warn = warn;
  ok(svc.flightsByNid.has("rig:6") && r.stats.deleted === 0, "the flight's own read fails: it stays (never evicted on a failure)");
  // (f) a time moved EARLIER inside the window comes with the pull itself
  svc = mk(); all = flights(); seed(svc, all);
  const earlier = all.map((x) => (x.flightNid === 5 ? { ...x, flightWatch: { etd: iso(now + 4 * H), eta: iso(now + 5 * H) } } : x));
  asked = leon(svc, { list: earlier, byId: () => null });
  r = await svc.windowPull("rig", from, to);
  ok(Date.parse(svc.flightsByNid.get("rig:5").etd) === Date.parse(iso(now + 4 * H)) && asked.length === 0 && r.stats.updated === 1 && svc.flightsByNid.size === 6, "an ETD moved an hour earlier arrives with the pull: one record changed, none gone");
  // (g) the schedule itself moved earlier, across the window's start edge
  svc = mk(); all = flights(); seed(svc, all);
  const past = raw({ nid: 1, no: "RIG001", std: now - 30 * H, sta: now - 29 * H });
  asked = leon(svc, { list: all.filter((x) => x.flightNid !== 1), byId: (n) => (n === 1 ? past : null) });
  r = await svc.windowPull("rig", from, to);
  ok(Date.parse(svc.flightsByNid.get("rig:1")?.startTimeUTC) === Date.parse(iso(now - 30 * H)) && r.stats.deleted === 0, "a schedule moved earlier past the window's start: the record follows Leon, not deleted");
  // (h) an empty answer still evicts nothing and asks nothing
  svc = mk(); all = flights(); seed(svc, all);
  asked = leon(svc, { list: [], byId: () => null });
  r = await svc.windowPull("rig", from, to);
  ok(svc.flightsByNid.size === 6 && asked.length === 0, "an empty list: nothing evicted, nothing asked (as before)");
}
console.log(`\n${failures ? `${failures} FAILED` : "ALL PASSED"} · ${passes} pass`);
process.exit(failures ? 1 : 0);
