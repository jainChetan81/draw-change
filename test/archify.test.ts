import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./helpers.ts";
import { drawArchify, toArchify } from "../src/archify.ts";
import { changedFiles } from "../src/git.ts";
import { type DrawnPicture, type Result, toHtml, toMarkdown, toMermaid } from "../src/render.ts";

const range = repo({ "hub/a.ts": "one();\n", "hub/old.ts": "gone();\n", "mac/v.ts": "v();\n" }, { "hub/a.ts": "one();\nsend();\n", "hub/old.ts": null, "hub/new.ts": "fresh();\n" });
const files = changedFiles(range);
const box = (id: string, change: "new" | "changed" | "removed" | "same", f: string[], o = {}) => ({ id, label: `Part ${id}`, group: "Hub", change, files: f, failed: false, ...o });
const data = {
  title: "Overview",
  boxes: [box("a b", "changed", ["hub/a.ts"]), box("n", "new", ["hub/new.ts"]), box("o", "removed", ["hub/old.ts"]), box("v", "same", [], { group: "" })],
  arrows: [
    { from: "a b", to: "n", label: "sends <b>", change: "new" as const, where: "hub/a.ts:2", failed: false },
    { from: "o", to: "a b", label: "called", change: "removed" as const, where: "hub/old.ts:1", failed: false },
    { from: "a b", to: "v", label: "shows", change: "same" as const, where: "hub/a.ts:99", failed: true },
  ],
};
const opts = { ...range, url: "https://github.com/me/demo", web: true, files, grouped: true };
const guide = (p: DrawnPicture[]) => ({ id: "0123456789ab", repo: "me/demo", title: "t", ...range, size: { files: 3, codeFiles: 3, codeLines: 3 }, summary: "s", look_first: [], unsure: [], plan_gaps: [], problems: [], left: {}, unread: [], pictures: p }) as unknown as Result;

test("conversion: every part, arrow, mark and citation arrives", () => {
  const j = toArchify(data, opts);
  expect(j.components.map((c) => [c.id, c.label, c.change, c.sources?.[0]?.path])).toEqual([
    ["n0", "Part a b", "modified", "hub/a.ts"], ["n1", "Part n", "added", "hub/new.ts"], ["n2", "Part o", "removed", "hub/old.ts"], ["n3", "Part v", "unchanged", undefined]]);
  expect(j.connections.map((c) => [c.from, c.to, c.change, c.citations?.[0]])).toEqual([
    ["n0", "n1", "added", { path: "hub/a.ts", line: 2 }], ["n2", "n0", "removed", { path: "hub/old.ts", line: 1 }], ["n0", "n3", "unchanged", undefined]]);
  expect(j.connections[2]!.label).toBe("shows - CHECK FAILED");
  expect(j.boundaries).toEqual([{ kind: "region", label: "Hub", wraps: ["n0", "n1", "n2"] }]);
  expect(toArchify(data, { ...opts, grouped: false }).components[0]!.sublabel).toBe("Hub - 1 file");
});

test("a removed line in a renamed file is cited by the old name, where the base commit has it", () => {
  const arrows = [{ from: "a b", to: "n", label: "gone", change: "removed" as const, where: "hub/moved.ts:4", failed: false }];
  const j = toArchify({ ...data, arrows }, { ...opts, files: [{ path: "hub/moved.ts", status: "R", old: "hub/before.ts" }] });
  expect(j.connections[0]!.citations).toEqual([{ path: "hub/before.ts", line: 4 }]);
});

test("a picture with no room for texts gets the number of each arrow, and the page says so", () => {
  const j = toArchify(data, { ...opts, numbered: true });
  expect(j.connections.map((c) => c.label)).toEqual(["1", "2", "3 FAILED"]);
  const html = toHtml(guide([{ ...data, mermaid: toMermaid(data), archify: { svg: "0123456789ab-0", numbered: true } }]));
  expect(html).toContain("Each arrow shows its number in the list below.");
  expect(html).toContain('<details class="fold" open>');
  expect(html.match(/<ol><li>Part a b → Part n: sends/)).not.toBeNull();
});

test("the real renderer accepts it, with a GitHub link and with a local repository", async () => {
  for (const d of await Promise.all([drawArchify(data, range, "me/demo", "https://github.com/me/demo/pull/1", files), drawArchify(data, range, "my repo", undefined, files)])) {
    if ("error" in d) throw new Error(d.error);
    for (const t of ["Part a b", "Part n", "Part o", "Part v", "CHECK FAILED"]) expect(d.light).toContain(t);
    expect(d.light).not.toMatch(/<script|<b>/);
    expect(d.dark).not.toBe(d.light);
  }
}, 40_000);

test("a refused picture falls back to Mermaid and the page says why", async () => {
  // Archify's own citation check refuses a line that does not exist.
  const bad = { ...data, arrows: [{ ...data.arrows[0]!, where: "hub/a.ts:999" }] };
  const d = await drawArchify(bad, range, "me/demo", undefined, files);
  if (!("error" in d)) throw new Error("not refused");
  const html = toHtml(guide([{ ...bad, mermaid: toMermaid(bad), archify: d }]));
  expect(html).toContain("Archify did not draw this picture (");
  expect(html).toContain('<pre class="mermaid">flowchart LR');
  expect(html).not.toContain("<img");
}, 40_000);

test("page: first picture open, the rest folded and counted, Mermaid and all files kept", () => {
  const p = { ...data, mermaid: toMermaid(data), archify: { svg: "0123456789ab-0" } };
  const many = { ...p, title: "Detail", boxes: [box("a b", "changed", ["f1", "f2", "f3", "f4", "f5"]), ...data.boxes.slice(1)] };
  const html = toHtml(guide([p, many]));
  expect(html.indexOf("Look here first")).toBeLessThan(html.indexOf("<img"));
  expect(html).toContain("1 detail picture folded below.");
  expect(html).toContain('<details class="view"><summary>Detail (4 parts, 3 arrows, CHECK FAILED)');
  expect(html.match(/<pre class="mermaid">/g)).toHaveLength(2);
  expect(html).toContain("<code>f5</code>");
  expect(html).toContain("sends &#60;b&#62;");
  expect(toMarkdown(guide([p])).match(/```mermaid/g)).toHaveLength(1);
});

test("the code that posts to a pull request is not here", () => {
  const root = join(import.meta.dir, "../vendor/archify");
  expect(existsSync(join(root, "pr/build.mjs"))).toBe(true);
  const all = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".mjs"));
  expect(all.filter((f) => /attach(-common|-gitlab)?\.mjs$|^pr\/cli\.mjs$/.test(f))).toEqual([]);
  expect(all.filter((f) => /spawn(Sync)?\(\s*['"](gh|glab)['"]/.test(readFileSync(join(root, f), "utf8")))).toEqual([]);
});
