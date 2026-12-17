// The one switch for every NEW write to Leon of Flight Intake v2 (docs/intake-v2-api.md). Default OFF: on only when the
// variable is exactly "true". Off, the send works as before 2026-12-13. Nothing here is on in production until the
// sandbox proof (scripts/leon-sandbox-proof.mjs) has passed and a person has checked it.
import { isLocalSupabase } from "../../../../../lib/rig-guard.mjs";
export const V2_FLAG = "INTAKE_V2_LEON_WRITES";
/** A process on the rig's local database may write only to a loopback Leon (the mock) or Leon's sandbox: with any other
 *  Leon address the flag counts as off, whatever the environment says. */
export function rigLeonIsSafe(env = process.env) {
  if (!isLocalSupabase(env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL)) return true;   // not the rig
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(String(env.LEON_API_BASE || "")) || (!env.LEON_API_BASE && env.LEON_SANDBOX === "true");
}
export const v2Writes = () => process.env[V2_FLAG] === "true" && rigLeonIsSafe();
export const v2Sandbox = () => process.env.LEON_SANDBOX === "true";
export const FLAG_OFF_WORDS = "This is not switched on yet. Nothing was sent to Leon.";
export function requireV2Writes() { if (!v2Writes()) throw Object.assign(new Error(FLAG_OFF_WORDS), { status: 409, flag: false }); }
