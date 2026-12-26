import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLONES, EFFORT, KEEP_DAYS, MODEL, PAGE_URL, PAGES, RUNS, STATE, THEME_FILES } from "./config.ts";
import { check, type Checked, mermaidError, split } from "./check.ts";
import { ask, firstMessage, PROMPT, repairMessage, type Usage } from "./model.ts";
import { drawArchify } from "./archify.ts";
import { changedFiles, Diff, git, readPlan, resolveTarget, sizeOf, subjects, type Target, UserError } from "./git.ts";
import { type Result, toData, toHtml, toMarkdown, toMermaid } from "./render.ts";

export type { Result };

interface Meta { id: string; target: Target; started: number; plan: boolean; notify: boolean }
export type State = { state: "running"; id: string; seconds: number } | { state: "done"; id: string; result: Result } | { state: "failed"; id: string; error: string };

/** A failure is returned as it is for this long. After that, the same request tries again. */
const RETRY_MS = 10 * 60_000;
/** A job folder with no data is a start in progress for this long. After that, it is a start that broke off. */
const START_MS = 30_000;
/** Take a finished job folder away in one step, so that of two callers only one removes it. */
function discard(dir: string): void {
  const away = `${dir}.old.${process.pid}`;
  try { renameSync(dir, away); rmSync(away, { recursive: true, force: true }); } catch { /* another caller took it */ }
}
/** The longest time of one job, in seconds. */
const MAX_S = 1500;
/** Bun reads .env and bunfig.toml from the folder that it starts in: a job starts in the folder of this program. */
const HERE = join(import.meta.dir, "..");

const save = (file: string, text: string) => { const t = `${file}.${process.pid}.tmp`; writeFileSync(t, text, { mode: 0o600 }); renameSync(t, file); };
const unit = (id: string) => `draw-change-${id}`;
/** Where a job runs: a systemd unit of its own, or a detached process where systemd is absent (macOS, containers). */
const SYSTEMD = (process.env.DRAW_CHANGE_RUNNER ?? (process.platform === "linux" && process.env.XDG_RUNTIME_DIR && Bun.which("systemd-run") ? "systemd" : "process")) === "systemd";
function active(id: string): boolean {
  const pid = join(RUNS, id, "pid");
  // A pid file means that the job runs as a process.
  if (existsSync(pid)) { try { process.kill(Number(readFileSync(pid, "utf8")), 0); return true; } catch { return false; } }
  return SYSTEMD && Bun.spawnSync(["systemctl", "--user", "is-active", "--quiet", unit(id)]).exitCode === 0;
}

/** The whole job, without storage. */
export async function build(target: Target, plan: string | undefined, id = "test"): Promise<Result> {
  const t0 = Date.now();
  const diff = new Diff(target);
  if (!diff.files.length) throw new UserError("empty diff: nothing changed between base and head");
  const size = sizeOf(diff.files);
  if (!diff.files.some((f) => ["code", "test", "docs"].includes(f.kind))) throw new UserError("only binary, generated or private files changed; there is no text to read");
  const pictures = size.big;
  const usage: Usage = { calls: 0, input: 0, output: 0 };
  const first = firstMessage({ title: target.title, subjects: subjects(target), diff, pictures, themes: size.codeFiles >= THEME_FILES, plan });
  const a = await ask([{ role: "user", content: first.text }], usage);
  let checked: Checked = check(a.guide, diff, pictures), repaired = false;
  if (checked.problems.length) {
    repaired = true;
    // A repair that fails leaves the first answer, with its failed checks shown.
    const b = await ask([{ role: "user", content: first.text }, { role: "assistant", content: a.raw }, { role: "user", content: repairMessage(checked.problems) }], usage).catch(() => null);
    const again = b && check(b.guide, diff, pictures);
    // The repair is a new answer. Keep it only when it is not worse.
    if (again && again.problems.length <= checked.problems.length) checked = again;
  }
  const { guide, problems, left } = checked;
  const drawn: Result["pictures"] = [];
  for (const [i, p] of guide.pictures.entries()) {
    const data = toData(p, i, problems);
    // A removed line was in the file under its old name. Cite that name: the base commit has no other.
    for (const a of data.arrows) {
      const [path, line] = split(a.where), old = a.change === "removed" ? diff.files.find((f) => f.path === path)?.old : undefined;
      if (old && line) a.where = `${old}:${line}`;
    }
    const mermaid = toMermaid(data);
    const error = await mermaidError(mermaid);
    drawn.push({ ...data, mermaid, ...(error ? { error } : {}) });
  }
  return {
    id, repo: target.repo, title: target.title, base: target.base, head: target.head, url: target.url, plan: !!plan, size,
    added: diff.files.reduce((n, f) => n + f.added, 0), deleted: diff.files.reduce((n, f) => n + f.deleted, 0),
    model: MODEL, seconds: Math.round((Date.now() - t0) / 1000), tokens: usage,
    summary: guide.summary, look_first: guide.look_first.map(({ where, why }) => ({ where, why })), unsure: guide.unsure, plan_gaps: plan ? guide.plan_gaps : [],
    pictures: drawn, problems: problems.map((p) => p.text), left, unread: first.unread, repaired,
  };
}

/** Draw each picture with Archify and write the page. No model call. A refused picture keeps its Mermaid version. */
export async function paint(r: Result, target: Target): Promise<void> {
  mkdirSync(PAGES, { recursive: true, mode: 0o700 });
  const lib = join(PAGES, "mermaid.min.js");
  if (!existsSync(lib)) copyFileSync(join(import.meta.dir, "../node_modules/mermaid/dist/mermaid.min.js"), lib);
  const list = r.pictures.length ? changedFiles(target) : [];
  await Promise.all(r.pictures.map(async (p, i) => {
    if (!p.boxes) return;
    const d = await drawArchify(p, target, r.repo, r.url, list);
    if ("error" in d) { p.archify = d; return; }
    const svg = `${r.id}-${i}`;
    for (const mode of ["light", "dark"] as const) save(join(PAGES, `${svg}-${mode}.svg`), d[mode]);
    p.archify = { svg, ...(d.numbered ? { numbered: true } : {}) };
  }));
  save(join(PAGES, `${r.id}.html`), toHtml(r));
}

/** Draw a stored guide again, without the model. */
export async function redraw(id: string): Promise<string> {
  const s = read(id);
  if (s.state !== "done") throw new UserError("only a finished guide can be drawn again");
  const { target }: Meta = JSON.parse(readFileSync(join(RUNS, id, "meta.json"), "utf8"));
  try { git(target.dir, "cat-file", "-e", `${s.result.head}^{commit}`); } catch { throw new UserError("the commits of this guide are gone; ask for the guide again"); }
  await paint(s.result, target);
  save(join(RUNS, id, "result.json"), JSON.stringify(s.result));
  return pageUrl(id);
}

/** Start a job, or join the job that already has the same change, plan, prompt and model. */
export async function start(o: { target: string; range?: string; plan?: string; notify?: boolean; local?: boolean }): Promise<string> {
  const target = await resolveTarget(o.target, o.range, o.local);
  const plan = o.plan?.trim() ? readPlan(o.plan.trim(), target, o.local) : undefined;
  const id = new Bun.CryptoHasher("sha256").update(JSON.stringify([target.repo, target.base, target.head, plan ?? "", PROMPT, MODEL, EFFORT])).digest("hex").slice(0, 12);
  const dir = join(RUNS, id);
  if (existsSync(join(dir, "meta.json"))) {
    const s = read(id);
    if (s.state !== "failed" || Date.now() - statSync(join(dir, "meta.json")).mtimeMs < RETRY_MS) return id;
    discard(dir);
  } else if (existsSync(dir) && Date.now() - statSync(dir).mtimeMs > START_MS) discard(dir); // a start that broke off
  mkdirSync(RUNS, { recursive: true, mode: 0o700 });
  chmodSync(STATE, 0o700);
  // The folder is the claim on the id: of two callers at the same moment, one starts the job and the other joins it.
  try { mkdirSync(dir, { mode: 0o700 }); } catch { return id; }
  if (plan) save(join(dir, "plan.txt"), plan);
  save(join(dir, "meta.json"), JSON.stringify({ id, target, started: Date.now(), plan: !!plan, notify: !!o.notify } satisfies Meta));
  // A unit of its own, so a restart of the caller (an MCP gateway, a terminal) does not stop the job.
  const job = [process.execPath, join(import.meta.dir, "cli.ts"), "job", id];
  const detach = () => {
    const child = Bun.spawn(["nice", "-n", "10", ...job], { cwd: HERE, env: Object.fromEntries(Object.entries(process.env).filter(([k, v]) => k !== "DRAW_CHANGE_CWD" && v !== undefined)) as Record<string, string>, detached: true, stdin: "ignore", stdout: Bun.file(join(dir, "log")), stderr: "ignore" });
    save(join(dir, "pid"), String(child.pid));
    child.unref();
  };
  if (!SYSTEMD) { detach(); return id; }
  const env = Object.entries(process.env).filter(([k]) => k.startsWith("DRAW_CHANGE_") || k === "ANTHROPIC_API_KEY" || k === "PATH").map(([k]) => `--setenv=${k}`); // the name alone: systemd-run copies the value, and no value is in a command line
  const p = Bun.spawnSync(["systemd-run", "--user", "--quiet", "--collect", `--unit=${unit(id)}`, "-p", "MemoryMax=1G", "-p", "Nice=10", "-p", `RuntimeMaxSec=${MAX_S}`, `--working-directory=${HERE}`, ...env,
    ...job], { stderr: "pipe" });
  // systemd is there but refuses (no user session, a container): run the job as a process.
  if (p.exitCode !== 0 && !active(id)) detach();
  return id;
}

export function read(id: string): State {
  const dir = join(RUNS, id);
  if (!/^[0-9a-f]{12}$/.test(id) || !existsSync(dir)) throw new UserError(`no guide '${id}'`);
  if (!existsSync(join(dir, "meta.json"))) {
    // Another caller starts it at this moment, or its start broke off.
    return Date.now() - statSync(dir).mtimeMs < START_MS ? { state: "running", id, seconds: 0 } : { state: "failed", id, error: "the job did not start; ask again" };
  }
  const look = (): State | null => {
    if (existsSync(join(dir, "result.json"))) return { state: "done", id, result: JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) };
    if (existsSync(join(dir, "error"))) return { state: "failed", id, error: readFileSync(join(dir, "error"), "utf8") };
    return null;
  };
  const meta: Meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  // Look again after the unit check: the job can finish between the two.
  // The time limit also covers a process id that another program got after a restart.
  return look() ?? (Date.now() - meta.started < 5000 || (active(id) && Date.now() - meta.started < (MAX_S + 60) * 1000) ? { state: "running", id, seconds: Math.round((Date.now() - meta.started) / 1000) } : (look() ?? { state: "failed", id, error: "the job stopped without a result" }));
}

export async function wait(id: string, seconds: number): Promise<State> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const s = read(id);
    if (s.state !== "running" || Date.now() >= end) return s;
    await Bun.sleep(1000);
  }
}

export const pageUrl = (id: string) => `${PAGE_URL}/${id}.html`;

/** Runs inside the job unit. */
export async function runJob(id: string): Promise<void> {
  const dir = join(RUNS, id);
  const meta: Meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  // A unit has this limit from systemd. A job that runs as a process sets it for itself.
  setTimeout(() => { save(join(dir, "error"), "the job took too long"); process.exit(1); }, MAX_S * 1000).unref();
  try {
    const plan = meta.plan ? readFileSync(join(dir, "plan.txt"), "utf8") : undefined;
    const result = await build(meta.target, plan, id);
    await paint(result, meta.target);
    save(join(dir, "result.json"), JSON.stringify(result));
    // Sizes and times only. Never the diff, the answer or a key.
    console.log(JSON.stringify({ id, state: "done", files: result.size.files, codeLines: result.size.codeLines, seconds: result.seconds, ...result.tokens, repaired: result.repaired, failedChecks: result.problems.length, archify: result.pictures.map((p) => (p.archify && "svg" in p.archify ? "ok" : "mermaid")) }));
    if (meta.notify) tell(meta.target, `Reading guide: ${meta.target.repo} ${meta.target.title}`, `${result.look_first.length} places to look first, ${result.pictures.length} pictures${result.problems.length ? `, ${result.problems.length} checks failed` : ""}`, pageUrl(id));
  } catch (e) {
    const error = e instanceof UserError ? e.message : `internal error (${(e as Error).name}): ${(e as Error).message.slice(0, 200)}`;
    save(join(dir, "error"), error);
    console.log(JSON.stringify({ id, state: "failed", error }));
    if (meta.notify) tell(meta.target, `Reading guide failed: ${meta.target.repo} ${meta.target.title}`, error, meta.target.url);
  } finally { rmSync(join(dir, "plan.txt"), { force: true }); }
}

/** Optional: DRAW_CHANGE_NOTIFY names a program of the owner. It gets the project, a summary, a body and a link as four arguments. */
function tell(t: Target, summary: string, body: string, url?: string): void {
  const bin = process.env.DRAW_CHANGE_NOTIFY;
  if (!bin) return;
  try { Bun.spawnSync([bin, t.repo.split("/").pop()!, summary.slice(0, 180), body.slice(0, 300), url ?? ""], { timeout: 10_000 }); } catch { /* a missing notifier must not fail the guide */ }
}

export const markdown = (r: Result) => toMarkdown(r, pageUrl(r.id));

/** One HTML file that needs no server and runs no script: the pictures are inside it. */
export function standalone(r: Result): string {
  const uri = (name: string) => { const f = join(PAGES, name); return existsSync(f) ? `data:image/svg+xml;base64,${readFileSync(f).toString("base64")}` : undefined; };
  return toHtml(r, uri);
}

/** Delete guides, pages and clones that nobody touched for KEEP_DAYS. */
export function prune(now = Date.now()): number {
  let n = 0;
  for (const root of [RUNS, PAGES, CLONES]) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      if (name === "mermaid.min.js") continue;
      const p = join(root, name);
      const probe = root === CLONES && existsSync(join(p, "FETCH_HEAD")) ? join(p, "FETCH_HEAD") : p;
      if (now - statSync(probe).mtimeMs > KEEP_DAYS * 86_400_000) { rmSync(p, { recursive: true, force: true }); n++; }
    }
  }
  return n;
}
