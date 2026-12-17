// Weather and NOTAM text with ops' keyword colours (shared/wx-keywords.mjs, 2026-12-13): the portal's piece, the same
// cut as the wall app's opsboard-react/src/components/WxText.jsx. The look comes from shared/wx-keywords.css (a 20%
// tint behind the word and a 2 px underline; CB and the gust teal lighter in the dark theme), so the page follows the
// theme by itself.
import { useMemo } from "react";
import { wxTokens } from "@/shared/wx-keywords.mjs";
import "@/shared/wx-keywords.css";

type Piece = { text: string; key: string | null; color?: string };
type Group = { group?: string; color: string; terms?: string[]; patterns?: string[] };

export default function WxText({ text, kind = "metar", groups, className }: { text: string | null | undefined; kind?: "metar" | "taf" | "notam"; groups?: Group[]; className?: string }) {
  const pieces = useMemo(() => wxTokens(text ?? "", { kind, groups }) as Piece[], [text, kind, groups]);
  return (
    <span className={className} data-wx-text={kind}>
      {pieces.map((p, i) => {
        if (p.key) return <span key={i} data-wx={p.key} className={`cw-wx cw-wx-${p.key}`}>{p.text}</span>;
        if (p.color) return <mark key={i} data-wx-trigger="" className="cw-wx" style={{ ["--wx" as string]: p.color }}>{p.text}</mark>;
        return p.text;
      })}
    </span>
  );
}

/** METAR, TAF or anything else a weather source labels its text with. */
export const wxKindOf = (label: string): "metar" | "taf" => (/TAF/i.test(label) ? "taf" : "metar");
