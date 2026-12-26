// The Flights lists' range (Client Access Bug Report 2, 2026-12-26). The phone's Week and All showed about a day: every
// read of the wall's flights was cut to the ops wall's visibility window. On the rig: the wall's mock Leon is told to
// move three invented flights 3, 10 and 40 days ahead (its rig control), the rig wall syncs once, and the list read
// (list=true) is asked for a day, a week and 60 days. The timeline's own read must stay as it was.
//   node rig/wall/list-range-check.mjs
const WALL = process.env.RIG_WALL_URL || "http://127.0.0.1:5199";
const LEON = process.env.RIG_WALL_LEON_URL || "http://127.0.0.1:3985";
const OPR = "cwy-cwy";
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(WALL) || !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(LEON)) { console.error("Refused: the rig's own wall and mock Leon only."); process.exit(2); }
let failures = 0, passes = 0;
const ok = (c, n, d = "") => { if (c) { passes += 1; console.log(`PASS  ${n}`); } else { failures += 1; console.log(`FAIL  ${n}${d ? `  · ${d}` : ""}`); } };
const D = 864e5; const iso = (ms) => new Date(ms).toISOString();
const move = async (o) => (await fetch(`${LEON}/${OPR}/rig/flight-time`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o) })).ok;
const read = async ({ days, list = true, refresh = false }) => {
  const now = new Date(); const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1); const to = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days + 1);
  const j = await (await fetch(`${WALL}/api/timeline/flights?allOperators=true&refresh=${refresh}&from=${iso(from)}&to=${iso(to)}${list ? "&list=true" : ""}`)).json().catch(() => ({}));
  return (j.aircraft ?? []).flatMap((a) => a.flights ?? []).map((f) => f.flightNo);
};
const FAR = { TST103: 3, TST401: 10, TST302: 40 };
try {
  for (const no of Object.keys(FAR)) await move({ flightNo: no, reset: true });
  const board0 = await read({ days: 3, list: false, refresh: true });
  ok(Object.keys(FAR).every((n) => board0.includes(n)), "the three invented flights are on the rig wall before anything moves", `${board0.length} flights`);
  for (const [no, d] of Object.entries(FAR)) ok(await move({ flightNo: no, stdShiftMin: d * 1440 }), `${no} moved ${d} days ahead in the mock Leon`);
  await read({ days: 3, list: false, refresh: true });   // one sync
  const board = await read({ days: 60, list: false });
  ok(Object.keys(FAR).every((n) => !board.includes(n)), "the timeline's read keeps the wall's window: none of the three far flights in it", board.filter((n) => FAR[n]).join(","));
  const day = await read({ days: 1 }), week = await read({ days: 7 }), all = await read({ days: 60 });
  ok(!day.includes("TST103") && !day.includes("TST401") && !day.includes("TST302"), "Day: none of the far flights", day.filter((n) => FAR[n]).join(","));
  ok(week.includes("TST103") && !week.includes("TST401") && !week.includes("TST302"), "Week: the flight 3 days ahead, not the ones 10 and 40 days ahead", week.filter((n) => FAR[n]).join(","));
  ok(["TST103", "TST401", "TST302"].every((n) => all.includes(n)), "All: the flights 3, 10 and 40 days ahead are all there", all.filter((n) => FAR[n]).join(","));
  ok(all.length >= board.length, "All holds at least everything the timeline holds", `${all.length} vs ${board.length}`);
  const today = board0.filter((n) => !FAR[n]);
  ok(today.every((n) => day.includes(n)), "Day: today's flights, also the ones the wall's window already dropped or has not reached", `${today.filter((n) => !day.includes(n)).join(",")}`);
} catch (e) { ok(false, "the check ran to its end", String(e.message).slice(0, 200)); }
finally { for (const no of Object.keys(FAR)) await move({ flightNo: no, reset: true }).catch(() => {}); await read({ days: 3, list: false, refresh: true }).catch(() => {}); }
console.log(`\n${failures ? `${failures} FAILED` : "ALL PASSED"} · ${passes} pass`);
process.exit(failures ? 1 : 0);
