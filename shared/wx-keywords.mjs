// Keyword colours for weather and NOTAM text (ops' December list, 2026-12-13): ONE module for the desktop and the phone.
// It cuts a METAR, a TAF or a NOTAM text into pieces that rebuild the text exactly; a piece is plain (key null) or
// carries one of six keys, each a fixed colour:
//
//   orange  #FF5500   BKN001, OVC001, SHSN, VV (vertical visibility, any height)
//   salmon  #FF8080   BKN002, OVC002, FU
//   cb      #0000FF   CB, alone or on a cloud group (OVC015CB); cbDark #8C9BFF on a dark ground
//   red     #FF0000   FG, FZ** (FZRA, FZDZ, FZFG…), HZ, TS, TSRA, WS
//   gust    #007F80   a wind group with a gust, the whole group (03012G25KT); gustDark #3CC6C7 on a dark ground
//   snow    #00AAFF   SN (also -SN, RASN, BLSN, DRSN…)
//
// The look is the design's ("Ops Changes Dec" / "Mobile Wall - Phone v4", 2026-12): a 20% tint of the colour BEHIND the
// word and a 2 px underline in the full colour; the text keeps its reading colour. Only the matched word is marked.
//
// Whole weather tokens only. A METAR/TAF token counts as weather when ALL of it is an intensity sign and two-letter
// weather codes (so SN in SNR, NOSIG or a station name never matches). In a NOTAM the text is prose, so only whole words
// are read, and fewer of them (see NOTAM_WX): "SN" and "SNOW" as words, never the letters inside another word.
// NOTAM trigger words (the alert categories: shared/notam-groups.mjs, or ops' live rule groups where the page has them)
// keep their category's colour: such a piece has key null and a `color`.
// No imports but the default groups: the wall app, the portal, the wall server and node tests all load this file.
import { DEFAULT_NOTAM_GROUPS } from './notam-groups.mjs';

export const WX_KEYWORD_COLOURS = Object.freeze({
  orange: '#FF5500',
  salmon: '#FF8080',
  cb: '#0000FF',
  cbDark: '#8C9BFF', // the design's dark-theme CB: the underline stays visible on a dark ground
  red: '#FF0000',
  gust: '#007F80',
  gustDark: '#3CC6C7', // the design's dark-theme teal
  snow: '#00AAFF',
});
export const WX_KEYS = Object.freeze(['orange', 'salmon', 'cb', 'red', 'gust', 'snow']);

/** The colour of a key; `dark` gives CB and the gust teal their lighter tints. */
export function wxColour(key, dark = false) {
  if (!key) return null;
  if (key === 'cb' && dark) return WX_KEYWORD_COLOURS.cbDark;
  if (key === 'gust' && dark) return WX_KEYWORD_COLOURS.gustDark;
  return WX_KEYWORD_COLOURS[key] ?? null;
}

// ICAO weather codes (Annex 3, table 4678): descriptors, then phenomena
const CODES = new Set(['MI', 'PR', 'BC', 'DR', 'BL', 'SH', 'TS', 'FZ', 'DZ', 'RA', 'SN', 'SG', 'IC', 'PL', 'GR', 'GS', 'UP', 'BR', 'FG', 'FU', 'VA', 'DU', 'SA', 'HZ', 'PY', 'PO', 'SQ', 'FC', 'SS', 'DS']);
const WIND = /^(?:\d{3}|VRB|\/\/\/)(?:\d{2,3}|\/\/)G\d{2,3}(?:KT|MPS|KMH)$/;
const CLOUD = /^(FEW|SCT|BKN|OVC|\/\/\/)(\d{3}|\/\/\/)(CB|TCU|\/\/\/)?$/;

/** The key of a weather group made of codes (FZRA, +TSRA, -SHSN, RESN, VCTS), or null; undefined when it is no weather group. */
function weatherKey(body) {
  let rest = body;
  if (rest.startsWith('RE') && rest.length > 2) rest = rest.slice(2); // recent weather
  rest = rest.replace(/^[-+]/, '');
  if (rest.startsWith('VC')) rest = rest.slice(2);
  if (!rest || rest.length % 2) return undefined;
  const codes = [];
  for (let i = 0; i < rest.length; i += 2) { const c = rest.slice(i, i + 2); if (!CODES.has(c)) return undefined; codes.push(c); }
  const has = (c) => codes.includes(c);
  if (has('FZ') || has('TS') || has('FG') || has('HZ')) return 'red';
  if (has('SH') && has('SN')) return 'orange';
  if (has('FU')) return 'salmon';
  if (has('SN')) return 'snow';
  return null;
}

/** One METAR/TAF token (no spaces) → pieces. */
function metarToken(tok) {
  // a closing "=" and a leading/trailing bracket or comma are not part of the group
  const m = /^([([]*)(.*?)([=,.;)\]]*)$/.exec(tok);
  const pre = m[1], body = m[2], post = m[3];
  const wrap = (pieces) => [...(pre ? [{ text: pre, key: null }] : []), ...pieces, ...(post ? [{ text: post, key: null }] : [])];
  if (!body) return [{ text: tok, key: null }];
  let x;
  if (WIND.test(body)) return wrap([{ text: body, key: 'gust' }]); // the whole group, as the design marks it
  if (/^G\d{2,3}$/.test(body)) return wrap([{ text: body, key: 'gust' }]); // the decoded wind rows write "250° 25kt G38"
  if (/^VV(\d{3}|\/\/\/)?$/.test(body)) return wrap([{ text: body, key: 'orange' }]);
  if (body === 'WS' || /^WS\d{3}\/\d{5}(KT|MPS)$/.test(body)) return wrap([{ text: body, key: 'red' }]);
  if (body === 'CB') return wrap([{ text: body, key: 'cb' }]);
  if ((x = CLOUD.exec(body))) {
    const layer = (x[1] === 'BKN' || x[1] === 'OVC') && x[2] === '001' ? 'orange' : (x[1] === 'BKN' || x[1] === 'OVC') && x[2] === '002' ? 'salmon' : null;
    // CB on a layer: the whole group is CB's (OVC015CB), but a 001/002 layer keeps its own colour beside it (BKN001CB)
    if (x[3] === 'CB') return wrap(layer ? [{ text: x[1] + x[2], key: layer }, { text: 'CB', key: 'cb' }] : [{ text: body, key: 'cb' }]);
    return wrap([{ text: body, key: layer }]);
  }
  const k = weatherKey(body);
  return wrap([{ text: body, key: k ?? null }]);
}

// In a NOTAM the text is prose: whole words only, and only the ones that cannot mean something else there
// (HZ is hertz and FU, WS, VV are not weather in a NOTAM, so they are left alone).
const NOTAM_WX = [
  [/^(?:SN|SNOW|[-+]SN|BLSN|DRSN)$/, 'snow'],
  [/^SHSN$/, 'orange'],
  [/^(?:FG|FZ(?:RA|DZ|FG)|TS|TSRA|\+TSRA|-TSRA)$/, 'red'],
  [/^CB$/, 'cb'],
];

/** Rule groups ({ color, terms[], patterns[] } or already compiled { color, regexes[] }) → [{ color, regexes }]. */
export function compileTriggerGroups(groups) {
  const out = [];
  for (const g of groups || []) {
    if (Array.isArray(g?.regexes)) { if (g.regexes.length) out.push({ color: g.color, regexes: g.regexes }); continue; }
    const regexes = [];
    for (const term of g?.terms || []) {
      const escaped = String(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      try { regexes.push(new RegExp(`(?<![A-Z0-9])${escaped}(?![A-Z0-9])`, 'gi')); } catch { /* skip */ }
    }
    for (const source of g?.patterns || []) { try { regexes.push(new RegExp(source, 'gi')); } catch { /* skip */ } }
    if (regexes.length) out.push({ color: g.color, regexes });
  }
  return out;
}
let defaultCompiled = null;
const defaultGroups = () => (defaultCompiled ??= compileTriggerGroups(DEFAULT_NOTAM_GROUPS));

function triggerRanges(value, compiled) {
  const ranges = [];
  for (const group of compiled) for (const regex of group.regexes) {
    regex.lastIndex = 0; let m;
    while ((m = regex.exec(value)) !== null) { if (!m[0].length) { regex.lastIndex += 1; continue; } ranges.push({ start: m.index, end: m.index + m[0].length, color: group.color }); }
  }
  // the earlier start wins; on a tie the longer match; overlaps are dropped
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = []; let cursor = 0;
  for (const r of ranges) { if (r.start < cursor) continue; kept.push(r); cursor = r.end; }
  return kept;
}

function plainNotam(text) {
  const out = [];
  for (const part of text.split(/([A-Za-z+-][A-Za-z+-]*)/)) {
    if (!part) continue;
    const hit = /^[A-Za-z+-]+$/.test(part) ? NOTAM_WX.find(([re]) => re.test(part)) : null;
    out.push({ text: part, key: hit ? hit[1] : null });
  }
  return out;
}

const merge = (pieces) => {
  const out = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && last.key === p.key && (last.color ?? null) === (p.color ?? null)) last.text += p.text; else out.push({ ...p });
  }
  return out;
};

/**
 * @param {string | null | undefined} text  a METAR, a TAF, a decoded weather value, or a NOTAM text
 * @param {{ kind?: string, groups?: any[] }} [opts]  kind: 'metar' | 'taf' | 'notam'. For 'notam': `groups` = the trigger groups to colour (ops' live rule
 *              groups, raw or compiled); left out, the shipped alert categories; `groups: []` colours no trigger words.
 * @returns {Array<{ text: string, key: string | null, color?: string }>} [{ text, key }] that joins back to `text` exactly; key is null or one of WX_KEYS. A NOTAM trigger word is
 *          { text, key: null, color } with its category's colour.
 */
export function wxTokens(text, { kind = 'metar', groups } = {}) {
  const value = String(text ?? '');
  if (!value) return [];
  if (kind === 'notam') {
    const compiled = groups === undefined ? defaultGroups() : compileTriggerGroups(groups);
    const pieces = []; let cursor = 0;
    for (const r of triggerRanges(value, compiled)) {
      if (r.start > cursor) pieces.push(...plainNotam(value.slice(cursor, r.start)));
      pieces.push({ text: value.slice(r.start, r.end), key: null, color: r.color });
      cursor = r.end;
    }
    if (cursor < value.length) pieces.push(...plainNotam(value.slice(cursor)));
    return merge(pieces);
  }
  const pieces = [];
  for (const part of value.split(/(\s+)/)) {
    if (!part) continue;
    if (/^\s+$/.test(part)) pieces.push({ text: part, key: null }); else pieces.push(...metarToken(part));
  }
  return merge(pieces);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * The same as escaped HTML, for the pages that draw strings (the shared NOTAM card): a weather keyword is
 * <span class="cw-wx cw-wx-<key>"> (shared/wx-keywords.css: tint and underline, CB and teal lighter in the dark theme),
 * a NOTAM trigger word the card's own <mark class="cw-nc-mark"> in its category's colour, drawn the same way.
 */
/** @param {string | null | undefined} text  @param {{ kind?: string, groups?: any[] }} [opts]  @returns {string} */
export function wxHtml(text, opts = {}) {
  return wxTokens(text, opts).map((p) => {
    if (p.key) return `<span class="cw-wx cw-wx-${p.key}">${esc(p.text)}</span>`;
    if (p.color) return `<mark class="cw-nc-mark" style="--chip:${esc(p.color)}">${esc(p.text)}</mark>`;
    return esc(p.text);
  }).join('');
}
