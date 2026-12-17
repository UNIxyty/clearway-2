// The one NOTAM card, in React (design "NOTAM Cards", 2026-11-10): a thin wrapper around shared/notam-card.mjs, the
// same HTML the portal's airport page draws. Keyword colours (the console's rule groups for trigger words, ops' weather
// keywords: shared/wx-keywords.mjs) run over the field text through the card's `highlight` hook; the raw ruler and header line are not in the card at all.
import { useMemo } from 'react';
import { notamCardHtml } from '../../../shared/notam-card.mjs';
import { parseNotam } from '../../../shared/notam-parse.mjs';
import '../../../shared/notam-card.css';
import '../../../shared/wx-keywords.css';
import { wxHtml, compileTriggerGroups } from '../../../shared/wx-keywords.mjs';

/** Loaded once per page: the card's stylesheet. */
export function NotamCardStyles() { return null; } // the stylesheet comes with this module's import

/**
 * @param notam    an annotated NOTAM (wall: fields, matches, status, inWindow) or a stored item (fields are parsed here)
 * @param groups   the console's rule groups, raw ({ color, terms, patterns }) or compiled (buildHighlightGroups) — optional:
 *                 with none, the shipped alert categories colour the trigger words. Weather words (SN, FG, TS, CB…) take
 *                 ops' keyword colours either way (shared/wx-keywords.mjs, 2026-12-13). Until then a compiled list was
 *                 compiled a second time here and came out empty, so the check page marked no trigger word.
 * @param muted    drawn quietly (outside today's window, or not flagged while "show all" is on)
 */
export default function NotamCard({ notam, groups = [], muted = false, flagged = null }) {
  const compiled = useMemo(() => (groups?.length ? compileTriggerGroups(groups) : undefined), [groups]);
  const html = useMemo(() => {
    const fields = notam.fields?.id !== undefined ? notam.fields : parseNotam(notam);
    const hits = (notam.matches || []).map((m) => ({ group: String(m.group || '').toUpperCase(), color: m.color }));
    const isFlagged = flagged ?? (hits.length > 0 && notam.inWindow !== false);
    return notamCardHtml(fields, { flagged: isFlagged, flagText: isFlagged ? 'Flagged' : '', groups: hits, muted, highlight: (text) => wxHtml(text, { kind: 'notam', groups: compiled }) });
  }, [notam, compiled, muted, flagged]);
  return <div className="cw-nc-wrap" data-notam-card="" dangerouslySetInnerHTML={{ __html: html }} />;
}
