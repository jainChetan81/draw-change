import { z } from "zod";
import { type Diff, type Kind, norm } from "./git.ts";

export const Change = z.enum(["new", "changed", "removed", "same"]);
const Box = z.object({ id: z.string(), label: z.string(), group: z.string(), change: Change, files: z.array(z.string()) });
const Arrow = z.object({ from: z.string(), to: z.string(), label: z.string(), change: Change, where: z.string(), quote: z.string() });
export const Picture = z.object({ title: z.string(), boxes: z.array(Box), arrows: z.array(Arrow) });
export const Guide = z.object({
  summary: z.string(),
  look_first: z.array(z.object({ where: z.string(), quote: z.string(), why: z.string() })),
  pictures: z.array(Picture),
  not_drawn: z.array(z.object({ files: z.array(z.string()), reason: z.string() })),
  unsure: z.array(z.string()),
  plan_gaps: z.array(z.string()),
});
export type Guide = z.infer<typeof Guide>;
export type Picture = z.infer<typeof Picture>;

export interface Problem { text: string; picture?: number; box?: string; arrow?: number; look?: number }
export interface Checked { guide: Guide; problems: Problem[]; left: Record<string, string[]> }

const MAX_BOXES = 12;

/** Find a quoted line. Fixes a wrong line number when the quote is in the file; null when the citation is false. */
function locate(lines: string[] | null, line: number, quote: string): number | null {
  if (!lines || !Number.isInteger(line) || line < 1) return null;
  const q = norm(quote);
  if (q.length < 3) return null;
  // The gateway hides secrets from the model, so a quote can hold a placeholder. The text around it must match.
  const parts = q.split(/\{\{pii:[^}]*\}\}/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const has = (n: number) => {
    const text = norm(lines[n - 1] ?? "");
    let at = 0;
    return parts.every((s) => { const i = text.indexOf(s, at); at = i + s.length; return i >= 0; });
  };
  if (has(line)) return line;
  let best: number | null = null;
  for (let n = 1; n <= lines.length; n++) if (has(n) && (best === null || Math.abs(n - line) < Math.abs(best - line))) best = n;
  return best;
}

export const split = (where: string): [string, number] => {
  const m = /^(.*?):(?:old\s*)?(\d+)(?:-\d+)?$/.exec(where.trim());
  return m ? [m[1]!, Number(m[2])] : [where.trim(), NaN];
};

/** All checks that need no model. Returns the guide with corrected line numbers. */
export function check(input: Guide, diff: Diff, wantPictures: boolean): Checked {
  const guide = structuredClone(input);
  const problems: Problem[] = [];
  const { byPath } = diff;

  guide.look_first = guide.look_first.slice(0, 5);
  guide.look_first.forEach((l, look) => {
    const [path, line] = split(l.where);
    const at = locate(diff.lines("head", path), line, l.quote);
    if (at !== null) { l.where = `${path}:${at}`; return; }
    const old = locate(diff.lines("base", byPath.get(path)?.old ?? path), line, l.quote);
    if (old !== null) l.where = `${path}:${old} (old file)`;
    else problems.push({ look, text: `look_first ${look + 1}: '${l.where}' does not exist or does not hold the quoted text` });
  });

  if (!wantPictures) { guide.pictures = []; guide.not_drawn = []; }
  else if (!guide.pictures.length) problems.push({ text: "no picture was returned" });

  const drawn = new Set<string>();
  guide.pictures.forEach((p, picture) => {
    const at = `picture ${picture + 1}`;
    if (p.boxes.length > MAX_BOXES) problems.push({ picture, text: `${at}: ${p.boxes.length} boxes; the limit is ${MAX_BOXES}` });
    const boxes = new Map(p.boxes.map((b) => [b.id, b]));
    if (boxes.size !== p.boxes.length) problems.push({ picture, text: `${at}: two boxes share an id` });
    for (const b of p.boxes) {
      const bad = (text: string) => problems.push({ picture, box: b.id, text: `${at}, part '${b.label}': ${text}` });
      const known = b.files.filter((f) => byPath.has(f));
      const unknown = b.files.filter((f) => !byPath.has(f));
      known.forEach((f) => drawn.add(f));
      if (unknown.length) bad(`not a changed file: ${unknown.join(", ")}`);
      const existed = known.filter((f) => byPath.get(f)!.status !== "A");
      const kept = known.filter((f) => byPath.get(f)!.status !== "D");
      if (b.change === "new" && existed.length) bad(`marked new, but these files existed before: ${existed.join(", ")}`);
      if (b.change === "new" && !known.length) bad("marked new, but it has no new file");
      if (b.change === "removed" && (kept.length || !known.length)) bad(`marked removed, but ${kept.length ? `these files still exist: ${kept.join(", ")}` : "it has no deleted file"}`);
      if (b.change === "changed" && !known.length) bad("marked changed, but it has no changed file");
      if (b.change === "same" && known.length) bad(`marked same, but these files changed: ${known.join(", ")}`);
    }
    p.arrows.forEach((a, arrow) => {
      const bad = (text: string) => problems.push({ picture, arrow, text: `${at}, arrow ${a.from} to ${a.to} '${a.label}': ${text}` });
      const from = boxes.get(a.from), to = boxes.get(a.to);
      if (!from || !to) return bad(`unknown part '${from ? a.to : a.from}'`);
      const [path, line] = split(a.where);
      const removed = a.change === "removed";
      const before = byPath.get(path)?.old ?? path;
      const lines = diff.lines(removed ? "base" : "head", removed ? before : path);
      const n = locate(lines, line, a.quote);
      if (n === null) return bad(`'${a.where}' does not exist or does not hold the quoted text`);
      a.where = `${path}:${n}`;
      const inDiff = (removed ? diff.deleted.get(before) : diff.added.get(path))?.has(n) ?? false;
      if (a.change === "new") {
        const text = norm(lines![n - 1]!);
        if (!inDiff) bad(`marked new, but ${a.where} is not an added line`);
        // Brackets and other short lines repeat everywhere and prove nothing.
        else if (text.length > 12 && (diff.removedText.has(text) || diff.lines("base", before)?.some((l) => norm(l) === text)))
          bad(`marked new, but the same line was in the code before: ${a.where}`);
      }
      if (removed && !inDiff) bad(`marked removed, but ${a.where} is not a deleted line`);
      else if (removed && norm(lines![n - 1]!).length > 12 && diff.addedText.has(norm(lines![n - 1]!))) bad(`marked removed, but the same line was added again: ${a.where}`);
      if (a.change === "same" && inDiff) bad(`marked same, but ${a.where} is an added line`);
      if (a.change === "changed" && !byPath.has(path)) bad(`marked changed, but ${path} did not change`);
      const owners = [...from.files, ...to.files].flatMap((f) => [f, byPath.get(f)?.old]);
      const known = byPath.has(path) || diff.files.some((f) => f.old === path);
      if (known && !owners.includes(path)) bad(`${path} belongs to neither part`);
    });
  });

  // Coverage: every changed file is in a picture, or listed with a reason.
  const left: Record<string, string[]> = {};
  if (wantPictures) {
    const reason = new Map<string, string>();
    for (const n of guide.not_drawn) for (const f of n.files) if (byPath.has(f)) reason.set(f, n.reason);
    const words: Record<Kind, string> = { code: "no reason given", test: "tests", docs: "docs", generated: "generated and lock files", binary: "binary files", private: "private files, not sent to the model" };
    for (const f of diff.files) if (!drawn.has(f.path)) (left[f.kind === "code" ? (reason.get(f.path) ?? words.code) : words[f.kind]] ??= []).push(f.path);
    if (left[words.code]) problems.push({ text: `changed files that the pictures leave out without a reason: ${left[words.code]!.join(", ")}` });
  }
  return { guide, problems, left };
}

/** Parse with the real Mermaid parser. Returns the error, or null. */
export async function mermaidError(source: string): Promise<string | null> {
  const { Window } = await import("happy-dom");
  const g = globalThis as Record<string, unknown>;
  if (!g.window) {
    const w = new Window();
    Object.assign(g, { window: w, document: w.document });
    for (const k of ["Element", "DocumentFragment", "HTMLTemplateElement", "Node", "NodeFilter", "NamedNodeMap", "HTMLFormElement", "DOMParser"]) g[k] = (w as unknown as Record<string, unknown>)[k];
  }
  const { default: mermaid } = await import("mermaid");
  try { await mermaid.parse(source); return null; } catch (e) { return String((e as Error).message).slice(0, 300); }
}
