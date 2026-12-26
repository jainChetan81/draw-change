import { describe, expect, test } from "bun:test";
import { check, type Guide, mermaidError } from "../src/check.ts";
import { Diff } from "../src/git.ts";
import { toData, toMermaid } from "../src/render.ts";
import { repo } from "./helpers.ts";

const range = repo(
  { "hub/api.ts": "export function onFrame() {\n  readView();\n}\n", "hub/schema.ts": "export const schema = 1;\n", "mac/tab.ts": "send('view.open');\n", "old/gone.ts": "callOld(service);\n", "store/db.ts": "query();\n" },
  { "hub/api.ts": "export function onFrame() {\n  readView();\n  store.saveMark(mark);\n}\n", "hub/schema.ts": "export const schema = 2;\n", "hub/keys.json": "{}\n", "mac/tab.ts": "send('view.open');\nshow(reply);\n", "old/gone.ts": null, "news/score.ts": "export const score = embed(story);\n", "docs/a.md": "hi\n" },
);
const diff = new Diff(range);
type Box = Guide["pictures"][number]["boxes"][number];
type Arrow = Guide["pictures"][number]["arrows"][number];
const box = (id: string, change: Box["change"], files: string[]): Box => ({ id, label: id, group: "", change, files });
const arrow = (o: Partial<Arrow>): Arrow => ({ from: "tab", to: "api", label: "opens view", change: "same", where: "mac/tab.ts:1", quote: "send('view.open')", ...o });
const good: Box[] = [box("tab", "changed", ["mac/tab.ts"]), box("api", "changed", ["hub/api.ts", "hub/schema.ts", "hub/keys.json"]), box("score", "new", ["news/score.ts"]), box("gone", "removed", ["old/gone.ts"]), box("store", "same", [])];
const guide = (boxes: Box[], arrows: Arrow[] = [], more: Partial<Guide> = {}): Guide => ({ summary: "s", look_first: [], pictures: [{ title: "t", boxes, arrows }], not_drawn: [], unsure: [], plan_gaps: [], ...more });
const problems = (g: Guide) => check(g, diff, true).problems.map((p) => p.text);

test("a true picture has no problems", () => {
  expect(problems(guide(good, [arrow({}), arrow({ from: "api", to: "store", label: "saves mark", change: "new", where: "hub/api.ts:3", quote: "store.saveMark(mark)" })]))).toEqual([]);
});

describe("the two wrong marks of the trial", () => {
  test("handler marked new, but its file existed", () => {
    const [p, ...rest] = problems(guide([box("newshandler", "new", ["hub/api.ts"]), ...good.map((b) => (b.id === "api" ? box("api", "changed", ["hub/schema.ts", "hub/keys.json"]) : b))]));
    expect(p).toContain("'newshandler': marked new, but these files existed before: hub/api.ts");
    expect(rest).toEqual([]);
  });
  test("schema marked new, with one new file and one old file", () => {
    const [p] = problems(guide([box("schema", "new", ["hub/schema.ts", "hub/keys.json"]), ...good.map((b) => (b.id === "api" ? box("api", "changed", ["hub/api.ts"]) : b))]));
    expect(p).toContain("'schema': marked new, but these files existed before: hub/schema.ts");
  });
});

test("arrow marks are compared with the diff", () => {
  const one = (a: Partial<Arrow>) => problems(guide(good, [arrow(a)])).join();
  expect(one({ change: "new" })).toContain("mac/tab.ts:1 is not an added line"); // trial arrow 1
  expect(one({ where: "mac/tab.ts:2", quote: "show(reply)" })).toContain("marked same, but mac/tab.ts:2 is an added line");
  expect(one({ change: "removed" })).toContain("is not a deleted line");
  expect(one({ from: "gone", to: "store", change: "removed", where: "old/gone.ts:old 1", quote: "callOld(service)" })).toBe("");
  expect(one({ from: "gone", to: "store" })).toContain("mac/tab.ts belongs to neither part");
  expect(one({ to: "nobody" })).toContain("unknown part 'nobody'");
});

test("moved code is not new", () => {
  const r = repo({ "a.ts": "startTheEngine(now);\nx\n" }, { "a.ts": "x\n", "b.ts": "startTheEngine(now);\n" });
  const g = guide([box("a", "changed", ["a.ts"]), box("b", "new", ["b.ts"])], [arrow({ from: "b", to: "a", change: "new", where: "b.ts:1", quote: "startTheEngine(now)" })]);
  expect(check(g, new Diff(r), true).problems.map((p) => p.text).join()).toContain("the same line was in the code before");
});

test("citations: a wrong line is corrected, a false quote or file is reported", () => {
  const look = (where: string, quote: string) => check(guide(good, [], { look_first: [{ where, quote, why: "w" }] }), diff, true);
  expect(look("hub/api.ts:1", "store.saveMark(mark)").guide.look_first[0]!.where).toBe("hub/api.ts:3");
  expect(look("hub/api.ts:3", "store.dropMark(mark)").problems).toHaveLength(1);
  expect(look("hub/none.ts:3", "store.saveMark(mark)").problems).toHaveLength(1);
  expect(look("../../etc/passwd:1", "root").problems).toHaveLength(1);
});

test("files outside the picture are listed; code without a reason is a problem", () => {
  const c = check(guide(good.filter((b) => b.id !== "score")), diff, true);
  expect(c.left).toEqual({ docs: ["docs/a.md"], "no reason given": ["news/score.ts"] });
  expect(c.problems[0]!.text).toContain("news/score.ts");
  const d = check(guide(good.filter((b) => b.id !== "score"), [], { not_drawn: [{ files: ["news/score.ts"], reason: "cleanup" }] }), diff, true);
  expect(d.left.cleanup).toEqual(["news/score.ts"]);
  expect(d.problems).toEqual([]);
  expect(problems(guide([...good, box("x", "changed", ["not/there.ts"])])).join()).toContain("not a changed file: not/there.ts");
});

test("Mermaid: hostile labels stay valid, failed parts are marked, bad source is caught", async () => {
  const g = guide([box('a"] --> x["', "changed", ["mac/tab.ts"]), box("end", "new", ["hub/api.ts"])], [arrow({ from: 'a"] --> x["', to: "end", label: 'x"| y; <b>`+ - z' })]);
  const c = check(g, diff, true);
  const m = toMermaid(toData(c.guide.pictures[0]!, 0, c.problems));
  expect(await mermaidError(m)).toBeNull();
  expect(m).toContain("CHECK FAILED");
  expect(m).not.toContain("<b>");
  expect(await mermaidError("flowchart LR\n a[ -->")).toContain("Parse error");
});

test("a placeholder in a quote does not excuse the text around it", () => {
  const look = (quote: string) => check(guide(good, [], { look_first: [{ where: "hub/api.ts:3", quote, why: "w" }] }), diff, true).problems.length;
  expect(look("store.{{pii:x#1}}(mark)")).toBe(0);
  expect(look("other.{{pii:x#1}}(mark)")).toBe(1);
  expect(look("{{pii:x#1}}")).toBe(1);
});

test("renamed files: a deleted line is found by the new and the old path; moved calls are not removed", () => {
  const body = Array.from({ length: 20 }, (_, i) => `line${i}();`).join("\n");
  const d = new Diff(repo({ "old.ts": `callTheService(a);\nmoveThisCall(b);\n${body}`, "x.ts": "x\n" }, { "old.ts": null, "new.ts": body, "x.ts": "x\nmoveThisCall(b);\n" }));
  const boxes = [box("n", "changed", ["new.ts"]), box("x", "changed", ["x.ts"])];
  const one = (where: string, quote: string) => check(guide(boxes, [arrow({ from: "n", to: "x", change: "removed", where, quote })]), d, true).problems.map((p) => p.text).join();
  expect(one("new.ts:1", "callTheService(a)")).toBe("");
  expect(one("old.ts:1", "callTheService(a)")).toBe("");
  expect(one("old.ts:2", "moveThisCall(b)")).toContain("the same line was added again");
});
