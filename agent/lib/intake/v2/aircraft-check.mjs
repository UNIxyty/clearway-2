// 2.4 Aircraft type and MTOW against Leon (Flight Intake v2). Ops call this check crucial: a wrong type or weight
// in Leon drives wrong handling and permit requests. Pure: Leon's fleet arrives as a list.
//
// - The request gives no type: it is taken from Leon's fleet by registration, marked "From Leon fleet", and the flight's
//   remarks get `RMK/TYPE FROM LEON, NOT GIVEN IN REQUEST` when sending.
// - The request's type or MTOW differs from Leon's for that registration: a red check with both values, and
//   "Create in Leon" is BLOCKED until the person confirms which is right.

export const TYPE_FROM_LEON_REMARK = "RMK/TYPE FROM LEON, NOT GIVEN IN REQUEST";
const reg = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const type = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "") || null;

/** A weight in kilograms from a number or text ("17 962 kg", "17.9 t", "39,600 lb"); null when it is not one. */
export function mtowKg(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  const s = String(v).trim().toLowerCase(); const m = s.match(/([\d][\d\s.,']*)\s*(kg|kgs|t|tons?|tonnes?|lbs?|pounds?)?/); if (!m) return null;
  const unit = m[2] ?? "kg"; let digits = m[1].trim();
  let n;
  if (/^t|^ton/.test(unit)) n = Number(digits.replace(/\s|'/g, "").replace(",", ".")) * 1000;
  else { digits = digits.replace(/[\s']/g, ""); n = Number(/^\d{1,3}([.,]\d{3})+$/.test(digits) ? digits.replace(/[.,]/g, "") : digits.replace(",", ".")); if (/^lb|^pound/.test(unit)) n *= 0.45359237; }
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
/** Two weights are one weight within `tolKg` (rounding in the request: 17.9 t for 17 962 kg). */
export const sameMtow = (a, b, tolKg = 100) => a != null && b != null && Math.abs(a - b) <= tolKg;

/**
 * @param request  { registration, type, mtow }                      what the request says (type/mtow may be missing)
 * @param fleet    [{ registration, type, mtowKg }]                  Leon's fleet for the operator
 * @param confirmed { type?: "request"|"leon", mtow?: "request"|"leon" }  what the person has confirmed so far
 * → { known, type: { value, source, check }, mtow: { value, source, check }, checks, blocking, remarks }
 *   source: "request" | "leon_fleet" | "none";  a check: { field, request, leon, state: "open"|"confirmed", chosen }
 *   blocking: true while any check is open → "Create in Leon" stays off.
 */
export function checkAircraft(request, fleet, confirmed = {}) {
  const r = reg(request?.registration);
  const ac = r ? (fleet ?? []).find((a) => reg(a.registration) === r) ?? null : null;
  const reqType = type(request?.type), leonType = type(ac?.type);
  const reqMtow = mtowKg(request?.mtow), leonMtow = mtowKg(ac?.mtowKg);
  const checks = []; const remarks = [];
  const pick = (field, mine, theirs, differs, fmt) => {
    if (mine == null && theirs == null) return { value: null, source: "none", check: null };
    if (mine == null) return { value: theirs, source: "leon_fleet", check: null };
    if (theirs == null || !differs) return { value: mine, source: "request", check: null };
    const chosen = confirmed?.[field] === "request" || confirmed?.[field] === "leon" ? confirmed[field] : null;
    const check = { field, request: fmt(mine), leon: fmt(theirs), state: chosen ? "confirmed" : "open", chosen };
    checks.push(check);
    return { value: chosen === "leon" ? theirs : mine, source: chosen === "leon" ? "leon_fleet" : "request", check };
  };
  const t = pick("type", reqType, leonType, reqType !== leonType, (v) => v);
  const m = pick("mtow", reqMtow, leonMtow, !sameMtow(reqMtow, leonMtow), (v) => `${v} kg`);
  if (t.source === "leon_fleet" && reqType == null) { t.label = "From Leon fleet"; remarks.push(TYPE_FROM_LEON_REMARK); }
  if (m.source === "leon_fleet" && reqMtow == null) m.label = "From Leon fleet";
  return { known: !!ac, registration: ac?.registration ?? request?.registration ?? null, type: t, mtow: m, checks, blocking: checks.some((c) => c.state === "open"), remarks };
}
