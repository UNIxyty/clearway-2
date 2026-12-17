// Leon trip numbers for intake (2026-12-13): the read is best-effort, cached, and a failure never throws and never
// shows the internal id. A local stand-in answers as Leon does (flight → trip → tripNumber). Invented numbers.
//   node rig/intake/test-trip-number.mjs
import http from "node:http";
let failures = 0; const ok = (c, what, d = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${what}${d ? `  · ${d}` : ""}`); if (!c) failures += 1; };
let asked = 0, mode = "ok";
const srv = http.createServer(async (req, res) => {
  let b = ""; for await (const c of req) b += c;
  if (req.url.startsWith("/access_token/refresh")) { res.writeHead(200); return res.end("rig-stand-in-token"); }
  asked += 1; const { variables = {}, query = "" } = JSON.parse(b || "{}");
  if (mode === "down") { res.writeHead(503); return res.end("{}"); }
  if (mode === "refuse") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: null, errors: [{ message: "Cannot query field" }] })); }
  const known = { 9001: "12-2026/43", 9002: "12-2026/43" };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ data: { flight: /trip\{ tripNumber \}/.test(query) && known[variables.n] ? { flightNid: variables.n, trip: { tripNumber: known[variables.n] } } : null } }));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
process.env.LEON_API_BASE = `http://127.0.0.1:${srv.address().port}`; process.env.LEON_REFRESH_TOKEN = "rig-stand-in-refresh";
const { tripNumberOf, tripNumbersOf, rememberTripNumber, _clearTripNumbers } = await import("../../agent/lib/intake/trip-number.mjs");

ok(await tripNumberOf(9001) === "12-2026/43", "a flight's trip number is read from Leon");
const before = asked; await tripNumberOf("9001");
ok(asked === before, "…and read once: the second ask is answered from memory");
const m = await tripNumbersOf([9001, 9002, 9999, null, "x"]);
ok(m.get("9001") === "12-2026/43" && m.get("9002") === "12-2026/43" && m.get("9999") === null && m.size === 3, "several flights at once; an unknown flight is null, a non-id is left out");
const b2 = asked; await tripNumberOf(9999);
ok(asked === b2, "a flight Leon gave no number for is not asked again within the minute (the page polls)");
_clearTripNumbers(); mode = "down";
ok(await tripNumberOf(9001) === null, "Leon down: null, no throw");
_clearTripNumbers(); mode = "refuse";
ok(await tripNumberOf(9001) === null, "Leon refuses the query: null, no throw");
rememberTripNumber(9001, "12-2026/43"); const b3 = asked;
ok(await tripNumberOf(9001) === "12-2026/43" && asked === b3, "a number learnt elsewhere (the duplicate check, the cancel read) needs no read");
srv.close();
console.log(`\n${failures ? `${failures} FAILED` : "ALL PASSED"}`);
process.exit(failures ? 1 : 0);
