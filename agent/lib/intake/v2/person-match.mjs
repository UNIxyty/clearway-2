// 2.6 Crew and passengers: match before adding (Flight Intake v2). Before anyone is added to Leon, Leon's existing
// crew and passengers of the operator are searched. Pure: the candidates (what Leon's name search returned, with their
// details read) arrive as a list. Nothing here logs: every value is personal data.
//
// Rules (ops, 2026-12):
// - Names first. Then date of birth, passport number and expiry, and nationality are compared.
// - ONE name match that agrees on date of birth and passport number: pre-selected as the same person.
// - Several matches, or details that differ: the person picks one, or "Add as new". Nothing is pre-selected.
// - No match: added as new (for crew, adding new is allowed but optional).
// - A duplicate person is NEVER created automatically. Leon already holds duplicates: all of them are candidates.

const up = (v) => String(v ?? "").toUpperCase();
const words = (n) => up(n).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z ]+/g, " ").split(/\s+/).filter(Boolean);
export const personNameKey = (p) => [...words(p?.given ?? p?.name ?? ""), ...words(p?.surname ?? "")].sort().join(" ");
const passportKey = (n) => up(n).replace(/[^A-Z0-9]/g, "") || null;
const day = (d) => (d ? String(d).slice(0, 10) : null);

/** Same name: the same set of name words, or one side's words all inside the other's (a middle name one side omits)
 *  with at least two words in common. Leon's own search matches names only, so this decides who is a candidate. */
export function sameName(a, b) {
  const x = personNameKey(a).split(" ").filter(Boolean), y = personNameKey(b).split(" ").filter(Boolean);
  if (!x.length || !y.length) return false;
  if (x.join(" ") === y.join(" ")) return true;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  return small.length >= 2 && small.every((w) => big.includes(w));
}

/** One detail of two people: "same", "differs", or "unknown" (a side does not have it). */
const cmp = (a, b) => (a == null || b == null ? "unknown" : a === b ? "same" : "differs");

/** A candidate's passports against the person's passport: the best one (same number first). */
function passportCompare(person, cand) {
  const mine = passportKey(person?.passport?.number), mineExp = day(person?.passport?.expiry);
  const list = cand?.passports ?? [];
  if (!mine) return { number: "unknown", expiry: "unknown", passportId: null };
  const hit = list.find((p) => passportKey(p.number) === mine);
  if (hit) return { number: "same", expiry: cmp(mineExp, day(hit.expiry)), passportId: hit.id ?? null };
  return { number: list.some((p) => passportKey(p.number)) ? "differs" : "unknown", expiry: "unknown", passportId: null };
}

/**
 * @param person     { kind: "pax"|"crew", given, surname, dateOfBirth, nationality, passport: { number, expiry } }
 * @param candidates [{ id, given|name, surname, dateOfBirth, nationality, passports: [{ id, number, expiry }] }]
 * → { decision: "same_person" | "choose" | "add_new",
 *     selected: id | null            pre-selected candidate (only for "same_person"),
 *     candidates: [{ id, agrees: { dateOfBirth, passportNumber, passportExpiry, nationality }, passportId, strong, conflicts }],
 *     addNew: { allowed: true, optional: boolean },   never automatic when a candidate exists
 *     reason }
 *   A candidate is "strong" when its date of birth AND passport number both agree.
 */
export function matchPerson(person, candidates) {
  const named = (candidates ?? []).filter((c) => sameName(person, c));
  const rows = named.map((c) => {
    const pp = passportCompare(person, c);
    const agrees = { dateOfBirth: cmp(day(person?.dateOfBirth), day(c.dateOfBirth)), passportNumber: pp.number, passportExpiry: pp.expiry, nationality: cmp(up(person?.nationality) || null, up(c.nationality) || null) };
    const conflicts = Object.entries(agrees).filter(([, v]) => v === "differs").map(([k]) => k);
    return { id: c.id, agrees, passportId: pp.passportId, strong: agrees.dateOfBirth === "same" && agrees.passportNumber === "same", conflicts };
  });
  // the candidates a person is most likely to mean come first; the order never selects anyone by itself
  rows.sort((a, b) => Number(b.strong) - Number(a.strong) || a.conflicts.length - b.conflicts.length);
  const optional = person?.kind === "crew";
  const addNew = { allowed: true, optional };
  if (!rows.length) return { decision: "add_new", selected: null, candidates: [], addNew, reason: "No one in Leon has this name." };
  if (rows.length === 1 && rows[0].strong) return { decision: "same_person", selected: rows[0].id, candidates: rows, addNew, reason: "One person in Leon has this name, date of birth and passport number." };
  const reason = rows.length > 1 ? `${rows.length} people in Leon have this name. Choose one, or add as new.` : "One person in Leon has this name, but the details do not all agree. Choose that person, or add as new.";
  return { decision: "choose", selected: null, candidates: rows, addNew, reason };
}

/** Everyone on a leg at once. `blocking`: someone still needs the person's choice (crew may be skipped: adding crew is optional). */
export function matchPeople(people, candidatesFor) {
  const out = (people ?? []).map((p, i) => ({ index: i, kind: p.kind, ...matchPerson(p, candidatesFor(p, i) ?? []) }));
  return { people: out, toChoose: out.filter((o) => o.decision === "choose").length, blocking: out.some((o) => o.decision === "choose" && o.kind !== "crew") };
}
