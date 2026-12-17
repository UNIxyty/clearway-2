// Weather and NOTAM text with ops' keyword colours (shared/wx-keywords.mjs, 2026-12-13): the one way the wall app
// draws a METAR, a TAF, a decoded weather value or a NOTAM text. The look is the design's: a 20% tint behind the
// matched word and a 2 px underline in ops' colour, the text in its reading colour (shared/wx-keywords.css; no portal
// token in it, so the wall display may load it). A page with a theme follows it by itself; `dark` forces the dark
// tints of CB and the gust teal for the surfaces that are always dark (the wall display and its overlay).
//   <WxText text={metar} />   <WxText text={taf} kind="taf" dark />   <WxText text={e} kind="notam" groups={ruleGroups} />
// For kind "notam", `groups` are ops' live rule groups (raw or compiled); left out, the shipped alert categories.
import { useMemo } from 'react';
import { wxTokens } from '../../../shared/wx-keywords.mjs';
import '../../../shared/wx-keywords.css';

export default function WxText({ text, kind = 'metar', dark = false, groups, style, className }) {
  const pieces = useMemo(() => wxTokens(text, { kind, groups }), [text, kind, groups]);
  return (
    <span style={style} className={className} data-wx-text={kind}>
      {pieces.map((p, i) => {
        if (p.key) return <span key={i} data-wx={p.key} className={`cw-wx cw-wx-${p.key}${dark ? ' is-dark' : ''}`}>{p.text}</span>;
        if (p.color) return <mark key={i} data-wx-trigger="" className="cw-wx" style={{ '--wx': p.color }}>{p.text}</mark>;
        return p.text;
      })}
    </span>
  );
}
