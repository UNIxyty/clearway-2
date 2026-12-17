// 2.5 Leon's real service list per operator (Flight Intake v2): the operator's own OPS checklist definitions, read
// from Leon at most once a day, kept in memory and in a small file under the intake store so a restart does not read
// again. Read-only. A failed read answers the last copy, marked stale.
import fs from "node:fs/promises";
import path from "node:path";
import { leonGraphql, leonOperator } from "../../leon-client.mjs";
import { intakeRoot } from "../../blobstore.mjs";
import { classify } from "./service-suggest.mjs";

const DAY = 24 * 3600_000;
const mem = new Map(); // oprId → { readAt, services }
const QUERY = `query{ checklist{ getAvailableDefinitions(groupId: OPS){ nid label shortLabel section isAutoAddToLeg enableForUse defaultStatus{ checklistStatusId } statuses{ checklistStatusId caption } } } }`;
const file = (opr) => path.join(intakeRoot(), "leon-catalogue", `${String(opr).replace(/[^a-z0-9-]/gi, "_")}.json`);

export function shapeDefinitions(defs) {
  return (defs ?? []).filter((d) => d.enableForUse !== false).map((d) => {
    const c = classify(d);
    return { nid: d.nid, label: String(d.label ?? "").trim(), shortLabel: d.shortLabel ?? null, section: d.section ?? null, where: c.where, permit: c.permit, autoAdd: !!d.isAutoAddToLeg,
      defaultStatus: d.defaultStatus?.checklistStatusId ?? null, statuses: (d.statuses ?? []).map((s) => ({ id: s.checklistStatusId, caption: String(s.caption ?? "").trim() })) };
  });
}

/** → { operator, readAt, stale, services }. `gql` and `opr` are for another operator's client (leon-operators.mjs) and tests. */
export async function serviceCatalogue({ refresh = false, gql = leonGraphql, opr = leonOperator(), now = Date.now() } = {}) {
  let cur = mem.get(opr);
  if (!cur) { try { cur = JSON.parse(await fs.readFile(file(opr), "utf8")); mem.set(opr, cur); } catch { /* none kept */ } }
  if (cur && !refresh && now - Date.parse(cur.readAt) < DAY) return { operator: opr, ...cur, stale: false };
  try {
    const r = await gql(QUERY);
    if (r.errors?.length || !r.data) throw new Error(String(r.errors?.[0]?.message ?? `HTTP ${r.httpStatus}`).slice(0, 120));
    const next = { readAt: new Date(now).toISOString(), services: shapeDefinitions(r.data.checklist?.getAvailableDefinitions) };
    mem.set(opr, next);
    await fs.mkdir(path.dirname(file(opr)), { recursive: true }).then(() => fs.writeFile(file(opr), JSON.stringify(next))).catch(() => {});
    return { operator: opr, ...next, stale: false };
  } catch (e) {
    if (cur) return { operator: opr, ...cur, stale: true, error: `Leon's service list could not be read (${e.message}). This is the copy of ${cur.readAt.slice(0, 16)}Z.` };
    throw Object.assign(new Error(`Leon's service list could not be read (${e.message}).`), { status: 503 });
  }
}
export function _clearCatalogue() { mem.clear(); }
