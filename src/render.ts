import type { Picture, Problem } from "./check.ts";
import { split } from "./check.ts";
import type { Size } from "./git.ts";

/** The checked picture as data. Renderers read only this; `mermaid` is the text of the built-in one. */
export interface DrawnPicture {
  title: string;
  boxes: { id: string; label: string; group: string; change: Mark; files: string[]; failed: boolean }[];
  arrows: { from: string; to: string; label: string; change: Mark; where: string; failed: boolean }[];
  mermaid: string;
  error?: string; // the Mermaid parser refused the text
  archify?: { svg: string; numbered?: boolean } | { error: string }; // file name start of the light and dark SVG (numbered: the arrows show numbers), or why Archify refused
}
type Mark = Picture["boxes"][number]["change"];

export function toData(p: Picture, picture: number, problems: Problem[]): Omit<DrawnPicture, "mermaid"> {
  const mine = problems.filter((x) => x.picture === picture);
  return {
    title: p.title,
    boxes: p.boxes.map((b) => ({ ...b, failed: mine.some((x) => x.box === b.id) })),
    arrows: p.arrows.map(({ quote: _, ...a }, i) => ({ ...a, failed: mine.some((x) => x.arrow === i) })),
  };
}

export interface Result {
  id: string; repo: string; title: string; base: string; head: string; url?: string; plan: boolean;
  size: Size; added: number; deleted: number; model: string; seconds: number; tokens: { calls: number; input: number; output: number };
  summary: string; look_first: { where: string; why: string }[]; unsure: string[]; plan_gaps: string[];
  pictures: DrawnPicture[];
  problems: string[]; left: Record<string, string[]>; unread: string[]; repaired: boolean;
}

export const NOTE = "A model drew this from the diff. It shows where to look. It does not say that the change is correct.";

const WORD = { new: "new", changed: "changed", removed: "removed", same: "" } as const;
const COLOR = { new: "#1f7a3a", changed: "#b7791f", removed: "#9b2c2c", same: "#718096", failed: "#c026d3" } as const;
/** Mermaid label text: only characters that cannot end a label or start markup. */
const clean = (s: string) => s.replace(/[`"<>{}[\]|\\#;]/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) || "unnamed";

/** Mermaid is built here, never by the model. Parts and arrows that failed a check are marked in the picture. */
export function toMermaid(p: Omit<DrawnPicture, "mermaid">): string {
  const id = new Map(p.boxes.map((b, i) => [b.id, `n${i}`]));
  const cls = (b: DrawnPicture["boxes"][number]) => (b.failed ? "failed" : b.change);
  const node = (b: DrawnPicture["boxes"][number]) =>
    `${id.get(b.id)}["${clean(b.label)}${WORD[b.change] ? ` - ${WORD[b.change]}` : ""}${b.failed ? " - CHECK FAILED" : ""}"]:::${cls(b)}`;
  const out = ["flowchart LR"];
  const groups = [...new Set(p.boxes.map((b) => b.group.trim()).filter(Boolean))];
  groups.forEach((g, i) => {
    out.push(`  subgraph g${i}["${clean(g)}"]`);
    for (const b of p.boxes) if (b.group.trim() === g) out.push(`    ${node(b)}`);
    out.push("  end");
  });
  for (const b of p.boxes) if (!b.group.trim()) out.push(`  ${node(b)}`);
  const styles: string[] = [];
  p.arrows.forEach((a) => {
    const f = id.get(a.from), t = id.get(a.to);
    if (!f || !t) return;
    const bad = a.failed;
    out.push(`  ${f} ${a.change === "removed" ? "-.->" : "-->"}|"${WORD[a.change] ? `${WORD[a.change]}: ` : ""}${clean(a.label)}${bad ? " - CHECK FAILED" : ""}"| ${t}`);
    styles.push(`  linkStyle ${styles.length} stroke:${COLOR[bad ? "failed" : a.change]},stroke-width:${a.change === "same" && !bad ? 1 : 2}px`);
  });
  out.push(...styles);
  for (const c of ["new", "changed", "removed", "same", "failed"] as const)
    if (p.boxes.some((b) => cls(b) === c)) out.push(`  classDef ${c} fill:${COLOR[c]},stroke:#1a202c,color:#fff${c === "removed" || c === "failed" ? ",stroke-dasharray:5 5" : ""}`);
  return out.join("\n");
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** A removed line is at the base commit. */
const link = (r: Result, where: string, removed = false) => {
  const [path, line] = split(where);
  return r.url && line ? `https://github.com/${r.repo}/blob/${removed ? r.base : r.head}/${path.split("/").map(encodeURIComponent).join("/")}#L${line}` : undefined;
};
const n = (c: number, one: string) => `${c} ${one}${c === 1 ? "" : "s"}`;
const facts = (r: Result) => `${r.repo} ${r.base.slice(0, 8)}..${r.head.slice(0, 8)} · ${n(r.size.files, "file")}, +${r.added} -${r.deleted} · ${n(r.size.codeFiles, "code file")}, ${n(r.size.codeLines, "code line")} · ${r.model}, ${r.seconds} s`;
const files = (l: string[], max: number) => l.slice(0, max).join(", ") + (l.length > max ? ` and ${l.length - max} more` : "");

export function toMarkdown(r: Result, pageUrl?: string): string {
  const o = [`# Reading guide: ${oneLine(r.title)}`, "", facts(r), "", `_${NOTE}_`, ""];
  if (r.problems.length) o.push(`**${r.problems.length} check${r.problems.length > 1 ? "s" : ""} failed after one repair. Do not trust the marked parts:**`, ...r.problems.map((p) => `- ${oneLine(p)}`), "");
  o.push(oneLine(r.summary), "", "## Look here first", "");
  if (!r.look_first.length) o.push("Nothing stands out.");
  r.look_first.forEach((l, i) => { const u = link(r, l.where); o.push(`${i + 1}. ${u ? `[\`${l.where}\`](${u})` : `\`${l.where}\``}: ${oneLine(l.why)}`); });
  for (const p of r.pictures) o.push("", `## ${oneLine(p.title)}`, "", ...(p.error ? [`The picture is invalid Mermaid and is not shown: ${oneLine(p.error)}`] : ["```mermaid", p.mermaid, "```"]));
  if (!r.pictures.length) o.push("", "No picture: the change is small enough to read directly.");
  if (r.plan) o.push("", "## Plan against diff", "", ...(r.plan_gaps.length ? r.plan_gaps.map((g) => `- ${oneLine(g)}`) : ["- No difference found."]));
  if (r.unread.length) o.push("", "## Not read by the model (too large)", "", ...r.unread.map((f) => `- ${f}`));
  const left = Object.entries(r.left);
  if (left.length) o.push("", "## Changed files not in a picture", "", ...left.map(([why, l]) => `- ${oneLine(why)} (${l.length}): ${files(l, 12)}`));
  if (r.unsure.length) o.push("", "## Not certain", "", ...r.unsure.map((u) => `- ${oneLine(u)}`));
  if (pageUrl) o.push("", `Page: ${pageUrl}`);
  return `${o.join("\n")}\n`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Mermaid measures text, so a picture in a closed fold is drawn when the fold opens. */
const DRAW = `const draw=()=>mermaid.run({nodes:[...document.querySelectorAll("pre.mermaid:not([data-processed])")].filter(e=>e.checkVisibility())});draw();document.addEventListener("toggle",draw,true)`;

/** The first picture is open. The others are folded, and the page says so. */
function pictures(r: Result, file?: Inline): string {
  const view = (p: DrawnPicture) => {
    const mermaid = p.error ? `<p>The picture is invalid Mermaid and is not shown: ${esc(p.error)}</p>`
      : file ? `<pre class="text">${esc(p.mermaid)}</pre>` : `<div class="pic"><pre class="mermaid">${esc(p.mermaid)}</pre></div>`;
    const a = p.archify;
    const src = (mode: string) => (a && "svg" in a ? (file ? file(`${a.svg}-${mode}.svg`) : `${a.svg}-${mode}.svg`) : undefined);
    const light = src("light"), dark = src("dark") ?? light;
    const drawn = light
      ? `<div class="pic"><picture><source srcset="${esc(dark!)}" media="(prefers-color-scheme:dark)"><img src="${esc(light)}" alt="${esc(p.title)}. All parts and arrows are in the list below."></picture></div><details class="fold"><summary>Same picture in Mermaid</summary>${mermaid}</details>`
      : `${a && "error" in a ? `<p class="note">Archify did not draw this picture (${esc(a.error)}). This is the Mermaid version.</p>` : ""}${mermaid}`;
    return `${drawn}${parts(r, p)}`;
  };
  const [first, ...rest] = r.pictures;
  if (!first) return "";
  return `<h2>${esc(first.title)}</h2>${view(first)}${rest.length ? `<p><strong>${n(rest.length, "detail picture")} folded below.</strong> Open one to see its parts and arrows.</p>` : ""}
${rest.map((p) => `<details class="view"><summary>${esc(p.title)} (${p.boxes ? `${n(p.boxes.length, "part")}, ${n(p.arrows.length, "arrow")}` : "older guide"}${[...(p.boxes ?? []), ...(p.arrows ?? [])].some((x) => x.failed) ? ", CHECK FAILED" : ""})</summary>${view(p)}</details>`).join("\n")}`;
}

/** Every part, file and arrow of a picture. A drawing can shorten text or show only a count of files. */
function parts(r: Result, p: DrawnPicture): string {
  if (!p.boxes) return ""; // a guide from before the parts were stored
  const mark = (x: { change: Mark; failed: boolean }) => `${WORD[x.change] || "not changed"}${x.failed ? ", CHECK FAILED" : ""}`;
  const name = new Map(p.boxes.map((b) => [b.id, b.label]));
  const cite = (w: string, removed: boolean) => { const u = link(r, w, removed); return `<code>${u ? `<a href="${esc(u)}">${esc(w)}</a>` : esc(w)}</code>`; };
  return `${p.archify && "numbered" in p.archify && p.archify.numbered ? `<p class="note">This picture has no room for the arrow texts. Each arrow shows its number in the list below.</p>` : ""}<details class="fold"${p.archify && "numbered" in p.archify && p.archify.numbered ? " open" : ""}><summary>All parts, files and arrows</summary><ul>${p.boxes.map((b) => `<li>${esc(b.label)} (${mark(b)})${b.group.trim() ? `, in ${esc(b.group)}` : ""}${b.files.length ? `: <code>${b.files.map(esc).join("</code>, <code>")}</code>` : ""}</li>`).join("")}</ul><ol>${p.arrows.map((a) => `<li>${esc(name.get(a.from) ?? a.from)} → ${esc(name.get(a.to) ?? a.to)}: ${esc(a.label)} (${mark(a)}) ${cite(a.where, a.change === "removed")}</li>`).join("")}</ol></details>`;
}

/** For a page in one file: gives the data URI of a stored picture file. The page then has no script, and Mermaid stays as text. */
type Inline = (name: string) => string | undefined;

export function toHtml(r: Result, file?: Inline): string {
  const list = (l: string[]) => `<ul>${l.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  const part = (title: string, l: string[]) => (l.length ? `<h2>${title}</h2>${list(l)}` : "");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${file ? "" : "script-src 'self' 'unsafe-inline'; "}style-src 'unsafe-inline'; img-src 'self' data:">
<title>${esc(r.title)}</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:1100px;margin:0 auto;padding:16px;overflow-wrap:anywhere}
h1{font-size:1.5rem}h2{font-size:1.15rem;margin-top:2rem}.facts,.note{opacity:.75;font-size:.9rem}.failed{border-left:4px solid #c026d3;padding-left:12px}
.pic{overflow-x:auto}.pic svg{min-width:700px}.pic img{display:block;max-width:100%;min-width:700px;height:auto}details{margin:.6rem 0}summary{cursor:pointer}.view>summary{font-size:1.15rem;font-weight:600}.fold{font-size:.9rem}pre.text{overflow-x:auto;font-size:.8rem}li{margin:.4rem 0}code{font-size:.9em}</style>
<h1>${r.url ? `<a href="${esc(r.url)}">${esc(r.title)}</a>` : esc(r.title)}</h1><p class="facts">${esc(facts(r))}</p><p class="note">${NOTE}</p>
${r.problems.length ? `<div class="failed"><strong>${r.problems.length} checks failed after one repair. Do not trust the marked parts.</strong>${list(r.problems)}</div>` : ""}
<p>${esc(r.summary)}</p><h2>Look here first</h2><ol>${r.look_first.map((l) => { const u = link(r, l.where); const c = `<code>${esc(l.where)}</code>`; return `<li>${u ? `<a href="${esc(u)}">${c}</a>` : c}<br>${esc(l.why)}</li>`; }).join("")}</ol>
${pictures(r, file)}
${r.plan ? part("Plan against diff", r.plan_gaps.length ? r.plan_gaps : ["No difference found."]) : ""}${part("Not read by the model (too large)", r.unread)}
${part("Changed files not in a picture", Object.entries(r.left).map(([why, l]) => `${why} (${l.length}): ${files(l, 40)}`))}${part("Not certain", r.unsure)}
${file ? "" : `<script src="mermaid.min.js"></script><script>mermaid.initialize({startOnLoad:false,securityLevel:"strict",theme:matchMedia("(prefers-color-scheme:dark)").matches?"dark":"default"});${DRAW}</script>`}</html>`;
}
