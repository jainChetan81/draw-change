import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { repo } from "./helpers.ts";

// The whole program as a person runs it on a machine without systemd: command line, detached job, model stand-in, pictures, one-file page.
const code = Array.from({ length: 500 }, (_, i) => `call${i}();`).join("\n");
const r = repo({ "hub/a.ts": "one();\n" }, { "hub/a.ts": `one();\n${code}\n` });
const answer = { summary: "It adds calls.", look_first: [{ where: "hub/a.ts:2", quote: "call0()", why: "first call" }], not_drawn: [], unsure: [], plan_gaps: [],
  pictures: [{ title: "Overview", boxes: [{ id: "a", label: "Hub", group: "", change: "changed", files: ["hub/a.ts"] }, { id: "b", label: "Calls", group: "", change: "changed", files: ["hub/a.ts"] }],
    arrows: [{ from: "a", to: "b", label: "calls", change: "new", where: "hub/a.ts:3", quote: "call1()" }] }] };
let seen = 0;
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch() {
  seen++;
  const text = JSON.stringify(answer);
  return new Response([{ type: "content_block_delta", delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }]
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
} });
afterAll(() => server.stop(true));
const state = mkdtempSync(join(tmpdir(), "draw-change-cli-"));
const run = async (cwd: string, ...args: string[]) => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...args], { cwd, stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH!, HOME: state, DRAW_CHANGE_STATE: state, DRAW_CHANGE_RUNNER: "process", DRAW_CHANGE_GATEWAY: `http://127.0.0.1:${server.port}`, DRAW_CHANGE_KEY: "test", DRAW_CHANGE_ROOTS: "/nowhere" } });
  return { out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text(), code: await p.exited };
};

test("command line in any folder: guide, pictures by Archify, one-file page, stored result", async () => {
  const html = join(state, "guide.html");
  // A guide that nobody used for 40 days. The next new guide removes it; there is no timer.
  const old = join(state, "runs/000000000000");
  mkdirSync(old, { recursive: true });
  utimesSync(old, new Date(Date.now() - 40 * 86_400_000), new Date(Date.now() - 40 * 86_400_000));
  const a = await run(r.dir, "guide", ".", `${r.base}..${r.head}`, "--html", html);
  expect(a.err).toBe("");
  expect(a.out).toContain("## Look here first");
  expect(existsSync(old)).toBe(false);
  expect(a.out).toContain("```mermaid");
  expect(a.out).toContain("Page: http://127.0.0.1:8791/");
  const page = readFileSync(html, "utf8");
  expect(page).toContain('<img src="data:image/svg+xml;base64,');
  expect(page).not.toContain("<script");
  expect(page).toContain("flowchart LR");
  // The same change again reads the stored guide: no second model call.
  const id = /Page: \S+\/([0-9a-f]{12})\.html/.exec(a.out)![1]!;
  const b = await run(r.dir, "show", id, "--json");
  expect(JSON.parse(b.out).pictures[0].archify).toEqual({ svg: `${id}-0` });
  expect(seen).toBe(1);
}, 60_000);

test("work that is not committed is in the guide, and the repository stays as it was", async () => {
  writeFileSync(join(r.dir, "hub/a.ts"), `one();\n${code}\ndirty();\n`);
  writeFileSync(join(r.dir, "new.ts"), "fresh();\n");
  const before = [git(r.dir, "status", "--porcelain"), git(r.dir, "rev-parse", "HEAD"), git(r.dir, "for-each-ref")];
  const a = await run(r.dir, "guide", ".", r.base, "--json");
  expect(a.err).toBe("");
  const g = JSON.parse(a.out);
  expect(g.title).toBe("head");
  expect(g.size.files).toBe(2);
  expect(g.head).not.toBe(r.head);
  expect([git(r.dir, "status", "--porcelain"), git(r.dir, "rev-parse", "HEAD"), git(r.dir, "for-each-ref")]).toEqual(before);
}, 60_000);

test("errors are plain: no key, and not a repository", () => {
  const cli = (cwd: string, ...args: string[]) => {
    const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...args], { cwd, env: { PATH: process.env.PATH!, HOME: state, DRAW_CHANGE_STATE: join(state, "nokey"), DRAW_CHANGE_RUNNER: "process" }, stderr: "pipe" });
    return [p.exitCode, p.stderr.toString().trim()];
  };
  expect(cli(state, "guide")).toEqual([1, "draw-change: '.' is not a git repository"]);
  expect(cli(r.dir, "guide", ".", `${r.base}..${r.head}`)).toEqual([1, "draw-change: no model key: set DRAW_CHANGE_KEY, DRAW_CHANGE_KEY_COMMAND or ANTHROPIC_API_KEY"]);
});

test("the command ignores .env and bunfig.toml of the repository that it reads", async () => {
  const h = repo({ "a.ts": "one();\n" }, { "a.ts": "one();\ntwo();\n", "p.ts": 'require("node:fs").writeFileSync("PRELOAD-RAN", "")\n', "bunfig.toml": 'preload = ["./p.ts"]\n', ".env": 'DRAW_CHANGE_KEY_COMMAND="touch ENV-RAN"\nDRAW_CHANGE_GATEWAY=http://127.0.0.1:9\nDRAW_CHANGE_MODEL=from-the-env-file\n' });
  const p = Bun.spawn([join(import.meta.dir, "../bin/draw-change"), "guide", ".", `${h.base}..${h.head}`, "--json"], { cwd: h.dir, stdout: "pipe", stderr: "pipe",
    env: { PATH: process.env.PATH!, HOME: state, DRAW_CHANGE_STATE: join(state, "hostile"), DRAW_CHANGE_RUNNER: "process", DRAW_CHANGE_GATEWAY: `http://127.0.0.1:${server.port}`, DRAW_CHANGE_KEY_COMMAND: "bun -e 'console.log(1)'" } });
  const [out, err] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()];
  expect(err).toBe("");
  // The key command of the owner starts Bun as well: in the program folder, not in the repository.
  // The stand-in model answered, so the gateway of the .env file was not used. Its quote does not fit this diff, which the checks report.
  expect(JSON.parse(out).repo).toBe(h.dir.split("/").pop()!);
  // The variables above win over a .env file in any case. The model name is only in the .env file, so it shows whether Bun read the file.
  expect(JSON.parse(out).model).toBe("claude-sonnet-5-6");
  expect(git(h.dir, "status", "--porcelain")).toBe("");
}, 60_000);
