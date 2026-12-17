// A flight's time moves in Leon and the wall follows within ONE sync (Bug Report 9, 2026-12-13). On the rig: the wall's
// mock Leon (:3985) is told to move one invented flight's times (its rig control, POST /<opr>/rig/flight-time), the rig
// wall (:5199) is asked for its flights with refresh=true (one sync cycle), and the answer is read the way the display,
// the phone and the client pages read it (shared/wall-facts.mjs flightTimes). Earlier, later, far earlier with the ETA
// already past, the list leaving the flight out, the schedule moved beyond the window and back. A flight is never gone
// because its time moved. Everything is put back at the end, also when a check fails.
//   node rig/wall/etd-move-check.mjs
import { flightTimes } from "../../shared/wall-facts.mjs";

const WALL = process.env.RIG_WALL_URL || "http://127.0.0.1:5199";
const LEON = process.env.RIG_WALL_LEON_URL || "http://127.0.0.1:3985";
const OPR = "cwy-cwy";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(WALL) || !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(LEON)) { console.error("Refused: the rig's own wall and mock Leon only."); process.exit(2); }
let failures = 0, passes = 0;
const ok = (cond, name, detail = "") => { if (cond) { passes += 1; console.log(`PASS  ${name}`); } else { failures += 1; console.log(`FAIL  ${name}${detail ? `  · ${detail}` : ""}`); } };
const M = 60_000;
const day = (off) => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
const move = async (order) => { const r = await fetch(`${LEON}/${OPR}/rig/flight-time`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) }); return r.ok ? r.json() : { ok: false, status: r.status }; };
const wall = async ({ refresh = true } = {}) => {
  const r = await fetch(`${WALL}/api/timeline/flights?allOperators=true&refresh=${refresh}&from=${day(-1)}&to=${day(4)}`);
  const j = await r.json().catch(() => ({}));
  return (j.aircraft ?? []).flatMap((a) => a.flights ?? []);
};
const find = (list, no) => list.find((f) => f.flightNo === no) ?? null;
const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
const NOS = ["TST103", "TST401", "TST302"];

try {
  for (const no of NOS) await move({ flightNo: no, reset: true });
  let list = await wall();
  const a0 = find(list, "TST103"), b0 = find(list, "TST401"), c0 = find(list, "TST302");
  ok(Boolean(a0 && b0 && c0), "the three invented flights are on the rig wall before anything moves", `${list.length} flights`);
  if (!a0 || !b0 || !c0) throw new Error("the rig wall does not show the mock's flights: is the rig up (rig/up.sh)?");
  const std = Date.parse(a0.startTimeUTC), n0 = list.length;
  ok(flightTimes(a0).depKind === "STD", "TST103 starts on its schedule (STD)");

  // 1. an hour EARLIER (the reported case)
  await move({ flightNo: "TST103", etdMin: -60, etaMin: -60 });
  list = await wall(); let f = find(list, "TST103"); let t = f && flightTimes(f);
  ok(f && Date.parse(f.etd) === std - 60 * M, "ETD moved an hour earlier in Leon: the wall's feed carries it after one sync", f?.etd);
  ok(t && t.depKind === "ETD" && t.depDeltaMin === -60 && t.depHm === hm(std - 60 * M), "…and the pill reads ETD, an hour earlier (−60), not the old STD", t ? `${t.depKind} ${t.depHm} ${t.depDeltaMin}` : "gone");
  ok(list.length === n0, "no flight is gone", `${list.length} of ${n0}`);
  // 2. then LATER
  await move({ flightNo: "TST103", etdMin: 90, etaMin: 90 });
  list = await wall(); f = find(list, "TST103"); t = f && flightTimes(f);
  ok(t && t.depKind === "ETD" && t.depDeltaMin === 90 && list.length === n0, "ETD moved 90 min later: the pill reads ETD +90, nothing gone", t ? `${t.depKind} ${t.depDeltaMin}` : "gone");
  // 3. back on the schedule
  await move({ flightNo: "TST103", etdMin: null, etaMin: null });
  list = await wall(); f = find(list, "TST103"); t = f && flightTimes(f);
  ok(t && t.depKind === "STD" && t.depDeltaMin === 0, "the estimate removed: STD again");

  // 4. far earlier, the early ETA already hours past, the flight not departed: it must stay until its own schedule
  await move({ flightNo: "TST401", etdMin: -360, etaMin: -360 });
  list = await wall(); f = find(list, "TST401"); t = f && flightTimes(f);
  ok(Boolean(f), "not departed, ETD and ETA moved 6 h earlier (the ETA 3 h past): the flight is still on the wall");
  ok(t && t.depKind === "ETD" && t.depDeltaMin === -360, "…shown at the moved time (ETD −360)", t ? `${t.depKind} ${t.depDeltaMin}` : "gone");
  await move({ flightNo: "TST401", reset: true });

  // 5. Leon's list leaves a flight out though it still holds it: the wall asks for that one flight and keeps it
  await move({ flightNo: "TST302", omitFromList: true });
  list = await wall(); f = find(list, "TST302");
  ok(Boolean(f) && list.length === n0, "a flight Leon's list left out but still holds: kept on the wall", `${list.length} of ${n0}`);
  list = await wall(); ok(Boolean(find(list, "TST302")), "…and still there after a second sync");
  await move({ flightNo: "TST302", omitFromList: false });

  // 6. the schedule itself moves beyond the window, then back: out of the window is not shown, back is shown at once
  await move({ flightNo: "TST302", stdShiftMin: 6 * 24 * 60 });
  list = await wall(); ok(!find(list, "TST302") && list.length === n0 - 1, "the schedule moved six days on: not in today's window (and only that flight)", `${list.length} of ${n0}`);
  await move({ flightNo: "TST302", stdShiftMin: 0 });
  list = await wall(); f = find(list, "TST302");
  ok(f && Date.parse(f.startTimeUTC) === Date.parse(c0.startTimeUTC) && list.length === n0, "moved back: on the wall again after one sync, at its time");
  // 7. the schedule moved an hour EARLIER (startTimeUTC itself)
  await move({ flightNo: "TST302", stdShiftMin: -60 });
  list = await wall(); f = find(list, "TST302");
  ok(f && Date.parse(f.startTimeUTC) === Date.parse(c0.startTimeUTC) - 60 * M && list.length === n0, "the schedule itself moved an hour earlier: the wall has the new time, nothing gone", f?.startTimeUTC);
} catch (error) {
  ok(false, "the check ran to its end", String(error?.message ?? error).slice(0, 200));
} finally {
  for (const no of NOS) await move({ flightNo: no, reset: true }).catch(() => {});
  await wall().catch(() => {});
  await fetch("http://127.0.0.1:5198/api/timeline/flights?allOperators=true&refresh=true").catch(() => {});   // the sign-in-on wall reads the same mock
}
console.log(`\n${failures ? `${failures} FAILED` : "ALL PASSED"} · ${passes} pass`);
process.exit(failures ? 1 : 0);
