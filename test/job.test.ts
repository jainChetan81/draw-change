import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { repo } from "./helpers.ts";

const stream = (text: string, end = true) => new Response([
  { type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 2 } } },
  ...(text.match(/[^]{1,50}/g) ?? []).map((t) => ({ type: "content_block_delta", delta: { type: "text_delta", text: t } })),
  ...(end ? [{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } }] : []),
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));

// A stand-in for the gateway. Each test sets the replies.
let replies: (Response | object)[] = [], seen: string[] = [];
const server = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  async fetch(req) {
    seen.push(await req.text());
    const r = replies.length > 1 ? replies.shift()! : replies[0]!;
    return r instanceof Response ? r.clone() : stream(JSON.stringify(r));
  },
});
process.env.DRAW_CHANGE_GATEWAY = `http://127.0.0.1:${server.port}`;
process.env.DRAW_CHANGE_KEY = "test";
const { build } = await import("../src/job.ts");
const { toHtml, toMarkdown } = await import("../src/render.ts");
// The second try comes 5 s after a failure. The tests count the tries; they do not wait.
const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
afterAll(() => { server.stop(true); sleep.mockRestore(); });
beforeEach(() => { seen = []; sleep.mockClear(); });

const small = repo({ "a.ts": "one();\n" }, { "a.ts": "one();\ntwo(<b>);\n" });
const code = Array.from({ length: 500 }, (_, i) => `call${i}();`).join("\n");
const large = repo({ "hub/a.ts": "one();\n" }, { "hub/a.ts": `one();\n${code}\n` });
const target = (r: typeof small) => ({ ...r, repo: "me/demo", title: "demo" });
const empty = { summary: "It calls two().", look_first: [{ where: "a.ts:2", quote: "two(<b>)", why: "<script>alert(1)</script>" }], pictures: [], not_drawn: [], unsure: [], plan_gaps: ["not seen in the diff: x"] };
const big = (change: string) => ({ ...empty, look_first: [], pictures: [{ title: "Overview", arrows: [], boxes: [{ id: "a", label: "Hub", group: "", change, files: ["hub/a.ts"] }] }] });

test("small change: text only, one call, escaped page", async () => {
  replies = [empty];
  const r = await build(target(small), undefined);
  expect(r).toMatchObject({ pictures: [], problems: [], plan_gaps: [], tokens: { calls: 1, input: 7, output: 7 } });
  expect(toMarkdown(r)).toContain("1. `a.ts:2`:");
  expect(toHtml(r)).not.toContain("<script>alert");
});

test("plan: its text reaches the model and the gaps are shown", async () => {
  replies = [empty];
  const md = toMarkdown(await build(target(small), "Build x with care"));
  expect(seen[0]).toContain("Build x with care");
  expect(md).toContain("## Plan against diff");
});

test("one repair fixes a wrong mark", async () => {
  replies = [big("new"), big("changed")];
  const r = await build(target(large), undefined);
  expect(r).toMatchObject({ repaired: true, problems: [], tokens: { calls: 2 } });
  expect(seen[1]).toContain("marked new, but these files existed before: hub/a.ts");
});

test("a mark that stays wrong is shown as a failure, after one repair only", async () => {
  replies = [big("new")];
  const r = await build(target(large), undefined);
  expect(r.tokens.calls).toBe(2);
  const md = toMarkdown(r);
  expect(md).toContain("1 check failed after one repair");
  expect(md).toContain("Hub - new - CHECK FAILED");
});

test("an answer in a code fence, with the text [DONE] inside, is read whole", async () => {
  const text = `\`\`\`json\n${JSON.stringify({ ...empty, summary: "It prints [DONE]." })}\n\`\`\`\n`;
  replies = [new Response([{ type: "content_block_delta", delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }]
    .map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n")];
  const r = await build(target(small), undefined);
  expect(r).toMatchObject({ summary: "It prints [DONE].", tokens: { calls: 1 } });
});

test("empty diff and binary-only diff stop before the model", async () => {
  expect(build(target({ ...small, base: small.head }), undefined)).rejects.toThrow("empty diff");
  expect(build(target(repo({}, { "a.png": new Uint8Array([0, 1]) })), undefined)).rejects.toThrow("no text to read");
  expect(seen).toHaveLength(0);
});

test("model down: a clear error that never repeats the reply", async () => {
  replies = [new Response("the diff said hunter2", { status: 400 })];
  const e = await build(target(small), undefined).catch((x) => String(x.message));
  expect(e).toBe("model unavailable: HTTP 400 from claude-sonnet-5-6");
});

test("a busy gateway gets one retry", async () => {
  replies = [new Response("", { status: 503 }), empty];
  expect((await build(target(small), undefined)).summary).toBe("It calls two().");
  expect(sleep.mock.calls).toEqual([[5000]]);
});

test("an answer that breaks off is asked again, then reported", async () => {
  replies = [stream('{"summary":"half', false)];
  const e = await build(target(small), undefined).catch((x) => String(x.message));
  expect(e).toBe("model unavailable: the answer broke off");
  expect(seen).toHaveLength(2);
});

test("a wrong format is named in the second try", async () => {
  replies = [{ ...empty, unsure: "text" }, empty];
  expect((await build(target(small), undefined)).tokens.calls).toBe(2);
  expect(seen[0]).toContain("JSON Schema");
  expect(seen[1]).toContain("An earlier answer was refused: unsure");
});

test("a repair that fails keeps the first answer and shows its failed checks", async () => {
  replies = [big("new"), new Response("", { status: 400 })];
  const r = await build(target(large), undefined);
  expect(r.problems).toHaveLength(1);
  expect(toMarkdown(r)).toContain("CHECK FAILED");
});
