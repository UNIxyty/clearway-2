// Keyword colours (shared/wx-keywords.mjs): whole weather tokens of METARs and TAFs, the gust of a wind group, and
// NOTAM trigger words in their alert category's colour. Real-shaped reports; invented stations where it matters.
//   node rig/wx-keywords-test.mjs
import { wxTokens, wxHtml, wxColour, WX_KEYWORD_COLOURS, WX_KEYS } from "../shared/wx-keywords.mjs";
import { DEFAULT_NOTAM_GROUPS } from "../shared/notam-groups.mjs";

let pass = 0, fail = 0;
const ok = (c, name, detail = "") => { if (c) pass += 1; else { fail += 1; console.log(`FAIL  ${name}${detail ? `  · ${detail}` : ""}`); } };
const keyed = (text, opts) => wxTokens(text, opts).filter((p) => p.key).map((p) => `${p.text}:${p.key}`).join(" ");
const same = (text, opts, want, name) => { const got = keyed(text, opts); ok(got === want, name ?? text.slice(0, 50), `got "${got}" want "${want}"`); };
const whole = (text, opts) => ok(wxTokens(text, opts).map((p) => p.text).join("") === text, `rebuilds exactly: ${text.slice(0, 40)}`);

// the colours are the list's
ok(WX_KEYWORD_COLOURS.orange === "#FF5500" && WX_KEYWORD_COLOURS.salmon === "#FF8080" && WX_KEYWORD_COLOURS.cb === "#0000FF" && WX_KEYWORD_COLOURS.red === "#FF0000" && WX_KEYWORD_COLOURS.gust === "#007F80" && WX_KEYWORD_COLOURS.snow === "#00AAFF", "the six colours of the list");
ok(wxColour("cb") === "#0000FF" && wxColour("cb", true) === WX_KEYWORD_COLOURS.cbDark && wxColour("cb", true) !== "#0000FF" && wxColour("cb", true) === "#8C9BFF" && wxColour("gust", true) === "#3CC6C7" && wxColour("gust") === "#007F80" && wxColour("red", true) === "#FF0000" && wxColour("snow", true) === "#00AAFF" && wxColour(null) === null, "CB and the gust teal have the design's lighter tints on dark; the other four stay");
ok(WX_KEYS.join() === "orange,salmon,cb,red,gust,snow", "the six keys");

// METARs
const M1 = "METAR EVRA 131250Z 25025G38KT 0800 R18/1200N -SN BKN002 OVC001 M02/M03 Q0998 R18/590293 TEMPO 0400 +SHSN VV001=";
same(M1, {}, "25025G38KT:gust -SN:snow BKN002:salmon OVC001:orange +SHSN:orange VV001:orange", "gust, snow, low layers, SHSN, VV");
whole(M1, {});
same("EETN 130620Z 19012KT 0300 R08/0550 FZFG VV002 M04/M04 Q1021 NOSIG", {}, "FZFG:red VV002:orange", "FZFG is red; VV at any height; NOSIG is not weather");
same("UUEE 131200Z 14007MPS 2100 -SHSN BKN005CB OVC010 M08/M10 Q1002 R24L/490540 TEMPO 0500 +SHSN BKN003CB", {}, "-SHSN:orange BKN005CB:cb +SHSN:orange BKN003CB:cb", "CB on a cloud group marks the whole group");
same("LSGG 131420Z 22008KT 9999 FEW030CB SCT050 BKN001CB 12/08 Q1009", {}, "FEW030CB:cb BKN001:orange CB:cb", "BKN001CB: the layer orange, CB beside it");
same("EGLL 131450Z 24015G27KT 210V280 4000 TSRA FEW018CB BKN030 14/12 Q1002 RETS WS R27L", {}, "24015G27KT:gust TSRA:red FEW018CB:cb RETS:red WS:red", "TSRA, recent TS and WS red");
same("OMDB 131200Z 33012KT 3000 HZ FU NSC 38/12 Q1002", {}, "HZ:red FU:salmon", "HZ red, FU salmon");
same("KJFK 131451Z 31022G35KT 10SM FEW040 M01/M12 A3012 RMK AO2 PK WND 32041/1432 SLP198", {}, "31022G35KT:gust", "only the wind group in a US report");
same("EFHK 130950Z 02006KT 9999 -FZDZ BR OVC003 M01/M02 Q1012 TEMPO FZRA", {}, "-FZDZ:red FZRA:red", "FZ** is red; BR and OVC003 plain");
same("ENGM 131020Z VRB02KT 0200 R01L/0450 FG VV001 M03/M03 Q1030", {}, "FG:red VV001:orange", "FG red");
same("EVRA 131250Z 18004KT CAVOK 21/09 Q1018 NOSIG", {}, "", "a fair-weather METAR has no colours");
same("BKN010 OVC020 SCT001 FEW002 BKN0010 XBKN001", {}, "", "only BKN/OVC at 001 and 002; not SCT001, not a longer token");
// not letters inside other words
same("SNR SNOW SNSN1 RASNX TSUNAMI FGX CBS GUST G38X HZZ WSW", {}, "", "no keyword inside another word");
same("RASN BLSN DRSN SNRA VCTS VCSH", {}, "RASN:snow BLSN:snow DRSN:snow SNRA:snow VCTS:red", "snow inside a weather group counts: the group is weather");
same("250° 25kt G38", {}, "G38:gust", "the decoded wind row's gust");
same("WS015/27045KT", {}, "WS015/27045KT:red", "a TAF's low-level wind shear group");

// the design's own sample (Ops Changes Dec): every mark it shows
same("METAR UAAA 141400Z 03012G25KT 1500 -SHSN BR BKN002 OVC015CB M04/M06 Q1021\n  TEMPO 0600 FZFG VV001", {}, "03012G25KT:gust -SHSN:orange BKN002:salmon OVC015CB:cb FZFG:red VV001:orange", "the design's METAR");
same("TAF UAAA 141100Z 1412/1512 03010G22KT 3000 -SN BKN008\n  TEMPO 1412/1418 0800 SHSN BKN001\n  PROB30 TEMPO 1418/1424 TSRA CB\n  BECMG 1500/1502 4000 HZ FU WS", { kind: "taf" }, "03010G22KT:gust -SN:snow SHSN:orange BKN001:orange TSRA:red CB:cb HZ:red FU:salmon WS:red", "the design's TAF");

// TAFs
const T1 = "TAF EVRA 131100Z 1312/1412 24012KT 9999 SCT030 TEMPO 1312/1318 25018G30KT 4000 SHSN BKN012CB BECMG 1320/1322 0800 SN VV002 PROB30 TEMPO 1402/1406 0300 FZFG BKN001 FM140800 20008KT 6000 BR OVC002=";
same(T1, { kind: "taf" }, "25018G30KT:gust SHSN:orange BKN012CB:cb SN:snow VV002:orange FZFG:red BKN001:orange OVC002:salmon", "a TAF with every keyword");
whole(T1, { kind: "taf" });
same("TAF KORD 131130Z 1312/1418 27015G25KT P6SM BKN040\n  FM132000 30020G32KT 3SM -SN OVC015\n  TEMPO 1322/1402 1SM SN BLSN VV008", { kind: "taf" }, "27015G25KT:gust 30020G32KT:gust -SN:snow SN:snow BLSN:snow VV008:orange", "a multi-line TAF keeps its line breaks");
whole("TAF KORD 131130Z 1312/1418 27015G25KT P6SM BKN040\n  FM132000 30020G32KT 3SM -SN OVC015", { kind: "taf" });
same("TAF AMD LFPG 130800Z 1308/1412 20010KT CAVOK PROB40 1314/1318 TS FEW040CB", { kind: "taf" }, "TS:red FEW040CB:cb", "TS alone");

// NOTAMs: trigger words in the alert categories' colours, weather words only whole
const closure = DEFAULT_NOTAM_GROUPS.find((g) => /Closure/.test(g.group)).color, restr = DEFAULT_NOTAM_GROUPS.find((g) => /Restriction/.test(g.group)).color;
const N1 = "RWY 18/36 CLSD DUE TO SNOW REMOVAL. PPR REQUIRED FOR ALL FLT. SNR EQUIPMENT U/S.";
const n1 = wxTokens(N1, { kind: "notam" });
ok(n1.map((p) => p.text).join("") === N1, "a NOTAM rebuilds exactly");
ok(n1.some((p) => /RWY 18\/36 CLSD/.test(p.text) && p.color === closure && p.key === null), "RWY … CLSD in the closure category's colour", JSON.stringify(n1.filter((p) => p.color)));
ok(n1.some((p) => p.text === "PPR" && p.color === restr), "PPR in the restriction category's colour");
ok(n1.some((p) => p.text === "SNOW" && p.key === "snow") && !n1.some((p) => p.key && /SNR/.test(p.text)), "SNOW as a word is snow; SNR is not");
ok(n1.some((p) => p.text === "U/S" && p.color === closure), "U/S is a trigger word");
const n2 = wxTokens("TWR FREQ 118.100 MHZ CHANGED. 50 HZ POWER SUPPLY. CB AND TS FORECAST, FG PATCHES, WSW OF AD.", { kind: "notam", groups: [] });
ok(n2.filter((p) => p.key).map((p) => `${p.text}:${p.key}`).join(" ") === "CB:cb TS:red FG:red" && !n2.some((p) => p.color), "in a NOTAM: CB, TS, FG as words; HZ (hertz) and WSW are left alone; groups [] colours no trigger word");
const live = [{ group: "Mine", color: "#123456", terms: ["BIRD"], patterns: [] }];
const n3 = wxTokens("BIRD ACTIVITY. RWY 09 CLSD.", { kind: "notam", groups: live });
ok(n3.some((p) => p.text === "BIRD" && p.color === "#123456") && !n3.some((p) => p.color === closure), "ops' live groups replace the defaults when given");
const compiled = [{ color: "#abcdef", regexes: [/(?<![A-Z0-9])BIRD(?![A-Z0-9])/gi] }];
ok(wxTokens("BIRDS BIRD", { kind: "notam", groups: compiled }).filter((p) => p.color).map((p) => p.text).join() === "BIRD", "compiled groups are taken as they are; BIRDS is another word");

// HTML for the string-drawn card
const h = wxHtml("RWY 09 CLSD <b> SN & CB", { kind: "notam" });
ok(h.includes('<span class="cw-wx cw-wx-snow">SN</span>') && h.includes('<span class="cw-wx cw-wx-cb">CB</span>') && h.includes("&lt;b&gt;") && h.includes("&amp;") && /<mark class="cw-nc-mark" style="--chip:#[0-9a-f]{6}">RWY 09 CLSD<\/mark>/i.test(h), "wxHtml escapes, and marks keywords and trigger words", h);
ok(wxHtml("25025G38KT 9999", {}) === '<span class="cw-wx cw-wx-gust">25025G38KT</span> 9999', "wxHtml of a wind group");
ok(wxTokens("", {}).length === 0 && wxTokens(null, {}).length === 0, "empty text gives no pieces");

console.log(`\n${pass} pass, ${fail} fail :: ${fail ? `${fail} FAILED` : "ALL PASSED"}`);
process.exit(fail ? 1 : 0);
