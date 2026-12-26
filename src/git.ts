import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BIG_FILES, BIG_FOLDERS, BIG_LINES, CLONES, CONTEXT, DIFF_BUDGET, FILE_BUDGET, HOME, ROOTS, SNAPSHOTS, WIDE_CONTEXT } from "./config.ts";

/** An error whose text is safe and useful for the caller. */
export class UserError extends Error {}

export function git(dir: string, ...args: string[]): string { return gitEnv(dir, {}, ...args); }
function gitEnv(dir: string, env: Record<string, string>, ...args: string[]): string {
  // A repository that someone else made must not start programs through its own settings: no file monitor, no hooks, no pager.
  const p = Bun.spawnSync(["git", "-C", dir, "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.pager=cat", "-c", "log.showSignature=false", ...args], {
    stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", ...env },
  });
  if (p.exitCode !== 0) throw new UserError(`git ${args[0]} failed: ${p.stderr.toString().trim().slice(0, 300)}`);
  return p.stdout.toString();
}

export type Kind = "code" | "test" | "docs" | "generated" | "binary" | "private";
export interface ChangedFile {
  path: string;
  old?: string; // path before a rename
  status: "A" | "M" | "D" | "R";
  added: number;
  deleted: number;
  kind: Kind;
  retyped?: boolean; // for example a file that became a link; git prints it as a deletion and an addition
}
export interface Range { dir: string; base: string; head: string }
export interface Target extends Range { repo: string; title: string; url?: string }

const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|uv\.lock|poetry\.lock|go\.sum|Package\.resolved|Gemfile\.lock|composer\.lock)$/;
const GENERATED = /(^|\/)(dist|build|vendor|node_modules|generated|__generated__|__snapshots__)\/|\.(snap|map|min\.js|min\.css)$|(^|\/)drizzle\/meta\/|(^|\/)[^/]*[.-]?generated\.[^/]+$/i;
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|icns|pdf|woff2?|ttf|otf|zip|gz|mp[34]|mov|wasm|sqlite|db)$/i;
const PRIVATE = /(^|\/)secrets?\/|(^|\/)\.docker\/config\.json$|(^|\/)\.aws\/[^/]+$|(^|\/)(\.env([-_.][^/]*)?|[^/]*\.(pem|key|p12|pfx|keystore|jks|kdbx|tfvars|tfstate)(\.[^/]*)?|id_(rsa|ed25519|ecdsa|dsa)[^/]*|[^/]*\.env|env\.[^/]*|\.envrc|[^/]*service[-_]?account[^/]*\.json|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|kubeconfig|[^/]*credentials?[^/]*|[^/]*secrets?\.[^/]*|(token|passwords?|passwd)(\.(txt|json|ya?ml|toml|env|csv))?|tokens(\.(txt|env|csv))?)$/i;

export function kindOf(path: string, binary = false): Kind {
  // Source code that is named after secrets (credentials.ts) is code. Data files with such names are private.
  if (PRIVATE.test(path) && !/\.(example|sample|template|dist)$/.test(path) && !/(credential|secret|token|password)[^/]*\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rs|go|java|kt|scala|swift|dart|ex|exs|rb|php|cs|c|cc|cpp|h|proto|graphql|sql)$/i.test(path)) return "private";
  if (binary || BINARY.test(path)) return "binary";
  if (LOCK.test(path) || GENERATED.test(path)) return "generated";
  if (/(^|\/)(tests?|__tests__|e2e|spec|fixtures|[^/]*Tests)\/|\.(test|spec)\.[^/]+$|_test\.\w+$|(^|\/)test_[^/]+\.py$/.test(path)) return "test";
  if (/\.(md|mdx|txt|rst|svg)$/i.test(path) || /(^|\/)(docs?|LICENSE[^/]*)(\/|$)/.test(path)) return "docs";
  return "code";
}

export interface Size { files: number; codeFiles: number; codeLines: number; folders: number; big: boolean }
export function sizeOf(files: Pick<ChangedFile, "path" | "added" | "deleted" | "kind">[]): Size {
  const code = files.filter((f) => f.kind === "code");
  const codeLines = code.reduce((n, f) => n + f.added + f.deleted, 0);
  const folders = new Set(code.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "."))).size;
  const big = codeLines > BIG_LINES || (code.length > BIG_FILES && folders >= BIG_FOLDERS);
  return { files: files.length, codeFiles: code.length, codeLines, folders, big };
}

export function changedFiles({ dir, base, head }: Range): ChangedFile[] {
  const flags = ["--no-ext-diff", "--no-textconv", "-M", "-z"];
  const files = new Map<string, ChangedFile>();
  const names = git(dir, "diff", "--name-status", ...flags, base, head).split("\0");
  for (let i = 0; i < names.length - 1; ) {
    const s = names[i++]![0]!;
    const first = names[i++]!;
    const renamed = s === "R" || s === "C";
    const path = renamed ? names[i++]! : first;
    const status = s === "A" || s === "C" ? "A" : s === "D" ? "D" : s === "R" ? "R" : "M";
    files.set(path, { path, ...(s === "R" ? { old: first } : {}), status, added: 0, deleted: 0, kind: kindOf(path), ...(s === "T" ? { retyped: true } : {}) });
    // A private file stays private under its new name.
    if (s === "R" && kindOf(first) === "private") files.get(path)!.kind = "private";
  }
  const stats = git(dir, "diff", "--numstat", ...flags, base, head).split("\0");
  for (let i = 0; i < stats.length - 1; ) {
    const [a, d, p] = stats[i++]!.split("\t");
    let path = p!;
    if (path === "") { i++; path = stats[i++]!; } // rename: old and new follow
    const f = files.get(path);
    if (!f) continue;
    if (a === "-") f.kind = f.kind === "private" ? "private" : "binary";
    else { f.added = Number(a); f.deleted = Number(d); }
  }
  return [...files.values()];
}

/** What the checks need: the exact added and deleted lines, and both versions of any file. */
export class Diff {
  readonly files: ChangedFile[];
  readonly byPath: Map<string, ChangedFile>;
  readonly added = new Map<string, Set<number>>(); // new-side line numbers
  readonly deleted = new Map<string, Set<number>>(); // old-side line numbers, by old path
  readonly removedText = new Set<string>(); // text of every deleted line, to spot moved code
  readonly addedText = new Set<string>();
  /** Diff per file, with the line number in front of each line. */
  readonly text = new Map<string, string>();
  #cache = new Map<string, string[] | null>();

  constructor(readonly range: Range) {
    this.files = changedFiles(range);
    this.byPath = new Map(this.files.map((f) => [f.path, f]));
    this.#load(WIDE_CONTEXT);
    // The guard that makes a change safe is often some lines above it. A diff that is too long with them goes with less.
    const sent = this.files.filter((f) => f.kind === "code" || f.kind === "test" || f.kind === "docs").map((f) => ({ f, size: this.text.get(f.path)?.length ?? 0 }));
    if (sent.reduce((n, x) => n + x.size, 0) > DIFF_BUDGET || sent.some((x) => x.f.kind === "code" && x.size > FILE_BUDGET)) this.#load(CONTEXT);
  }

  #load(context: number): void {
    const { range } = this;
    this.text.clear();
    const raw = this.files.length
      ? git(range.dir, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", `-U${context}`, "--src-prefix=a/", "--dst-prefix=b/", range.base, range.head)
      : "";
    // One "diff --git" block per file, in the same order as --name-status.
    // Split only after a real line end: file content can hold "\rdiff --git".
    const blocks = raw.split(/(?<=\n)(?=diff --git )/).filter(Boolean);
    let i = 0;
    for (const f of this.files) { this.#read(f, blocks[i++] ?? ""); if (f.retyped) this.#read(f, blocks[i++] ?? ""); }
    if (i !== blocks.length) throw new UserError("git printed the diff in an unexpected form; no guide was made");
  }

  #read(f: ChangedFile, block: string): void {
    const add = this.added.get(f.path) ?? new Set<number>(), del = this.deleted.get(f.old ?? f.path) ?? new Set<number>();
    const out: string[] = this.text.has(f.path) ? [this.text.get(f.path)!] : [];
    let o = 0, n = 0, on = false;
    for (const line of block.split("\n")) {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line);
      if (h) { o = Number(h[1]); n = Number(h[2]); on = true; out.push(`@@${h[3]}`); continue; }
      if (!on) continue;
      if (line[0] === "+") { add.add(n); this.addedText.add(norm(line.slice(1))); out.push(`${n++} +${line.slice(1)}`); }
      else if (line[0] === "-") { del.add(o); this.removedText.add(norm(line.slice(1))); out.push(`old ${o++} -${line.slice(1)}`); }
      else if (line[0] === " ") { out.push(`${n++}  ${line.slice(1)}`); o++; }
    }
    this.added.set(f.path, add);
    this.deleted.set(f.old ?? f.path, del);
    this.text.set(f.path, out.join("\n"));
  }

  /** Lines of a file at one side, or null when it does not exist there. */
  lines(side: "base" | "head", path: string): string[] | null {
    const key = `${side}:${path}`;
    if (!this.#cache.has(key)) {
      let v: string[] | null = null;
      if (path && !path.startsWith("/") && !path.split("/").includes("..")) {
        try { v = git(this.range.dir, "cat-file", "blob", `${this.range[side]}:${path}`).split("\n"); } catch { v = null; }
      }
      this.#cache.set(key, v);
    }
    return this.#cache.get(key)!;
  }

  /** The diff text for the model, code first, within the budget. `unread` names what did not fit. */
  forModel(): { text: string; unread: string[] } {
    const rank: Record<Kind, number> = { code: 0, test: 1, docs: 2, generated: 9, binary: 9, private: 9 };
    const parts: string[] = [], unread: string[] = [];
    let left = DIFF_BUDGET;
    for (const f of [...this.files].sort((a, b) => rank[a.kind] - rank[b.kind])) {
      if (rank[f.kind] === 9) continue; // never sent: no use to the reader, or private
      const cap = f.kind === "code" ? FILE_BUDGET : FILE_BUDGET / 8;
      let t = this.text.get(f.path) ?? "";
      const cut = t.length > cap;
      if (cut) t = t.slice(0, Math.max(0, t.lastIndexOf("\n", cap))) + "\n[cut]";
      t = mask(t);
      if (t.length > left) { if (f.kind === "code") unread.push(f.path); continue; }
      if (cut && f.kind === "code") unread.push(`${f.path} (first part only)`);
      left -= t.length;
      parts.push(`=== ${f.path} (${STATUS[f.status]}${f.old ? ` from ${f.old}` : ""})\n${t}`);
    }
    return { text: parts.join("\n\n"), unread };
  }
}
export const STATUS = { A: "new file", M: "existing file", D: "deleted file", R: "renamed file" } as const;
/** Quoted values of password-like names. The gateway hides known secret formats; this covers plain passwords. */
// Best effort: a quoted value of 8 or more characters after a name that tells of a secret, and KEY=value lines of environment files.
// The counts have an upper limit, so a very long line costs little time.
const ASSIGNED = /((?:pass(?:word|wd|phrase)?|pwd|\bpw|secret|token|api_?key|private_?key|credential|auth_?key)\w{0,40}["']?\s{0,8}(?::|=|=>)\s{0,8}["'`])([^"'`\s]{8,})(?=["'`])/gi;
// A line of the diff text can start with its line number and a + or - sign.
const ENV_LINE = /^((?:\d{1,7} )?[+\- ]?[ \t]{0,40}(?:export[ \t]+)?[A-Z0-9_]{0,40}(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|CREDENTIALS?)[A-Z0-9_]{0,40}=)(?!\{\{)[^\s"'`()]{6,}$/gim;
export const mask = (s: string) => s.replace(ASSIGNED, "$1{{pii:hidden}}").replace(ENV_LINE, "$1{{pii:hidden}}");
export const norm = (s: string) => s.replace(/\s+/g, " ").trim();

// ---- targets -------------------------------------------------------------

const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const PR = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9_][A-Za-z0-9._-]*)\/([A-Za-z0-9_][A-Za-z0-9._-]*)(?:\/pull\/|#)(\d+)(?:[/?#].*)?$/;

const commit = (dir: string, ref: string) => {
  if (!ref || ref.startsWith("-")) throw new UserError(`bad ref '${ref}'`);
  try { return git(dir, "rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`).trim(); }
  catch { throw new UserError(`'${ref}' is not a commit in this repository`); }
};

/** Compare from the point where head left base, as a pull request does. */
function fromFork(dir: string, base: string, head: string): Range {
  const b = commit(dir, base), h = commit(dir, head);
  try { return { dir, base: git(dir, "merge-base", b, h).trim(), head: h }; }
  catch { return { dir, base: b, head: h }; }
}

async function gh(...args: string[]): Promise<string> {
  const p = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = [await new Response(p.stdout).text(), await new Response(p.stderr).text(), await p.exited];
  if (code !== 0) throw new UserError(`gh failed: ${err.trim().slice(0, 300)}`);
  return out;
}

async function pullRequest(owner: string, name: string, n: string): Promise<Target> {
  const pr = JSON.parse(await gh("api", `repos/${owner}/${name}/pulls/${n}`));
  const dir = join(CLONES, `${owner}__${name}.git`);
  if (!existsSync(dir)) { mkdirSync(dir, { recursive: true, mode: 0o700 }); git(dir, "init", "-q", "--bare"); }
  git(dir, "-c", "credential.helper=!gh auth git-credential", "fetch", "-q", "--no-tags", `https://github.com/${owner}/${name}.git`,
    `+${pr.base.sha}:refs/draw/${n}/base`, `+refs/pull/${n}/head:refs/draw/${n}/head`);
  return { ...fromFork(dir, `refs/draw/${n}/base`, `refs/draw/${n}/head`), repo: `${owner}/${name}`, title: `#${n} ${pr.title}`, url: pr.html_url };
}

/**
 * target: a pull request (URL or owner/repo#12), a snapshot name that a client pushed, or a repository path on this host.
 * range: "base..head" is taken as written. "base" alone means from the fork point to HEAD. Only used with a path.
 * local: the caller is the person at the command line. Any path is allowed, and work that is not committed is included.
 */
export async function resolveTarget(target: string, range?: string, local = false): Promise<Target> {
  const pr = PR.exec(target);
  if (pr) return pullRequest(pr[1]!, pr[2]!, pr[3]!);
  // A pushed snapshot wins over a folder of the same name. Write ./name for the folder.
  if (NAME.test(target) && (existsSync(join(SNAPSHOTS, `${target}.git`)) || !(local && existsSync(target)))) {
    const dir = join(SNAPSHOTS, `${target}.git`);
    if (!existsSync(dir)) throw new UserError(`no snapshot named '${target}'. Push it first; see the README, \"Send work from another machine\".`);
    const r = fromFork(dir, "refs/review/base", "refs/review/head");
    return { ...r, repo: target, title: subject(r) };
  }
  const path = resolve(target.replace(/^~(?=\/|$)/, HOME));
  if (!existsSync(path)) throw new UserError(`'${target}' is not a pull request, a snapshot name or a path on this host`);
  const real = realpathSync(path);
  const allowed = (p: string) => ROOTS.some((r) => existsSync(r) && `${p}/`.startsWith(`${realpathSync(r)}/`));
  let store: string[];
  try { store = git(real, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir").trim().split("\n"); } catch { throw new UserError(`'${target}' is not a git repository`); }
  // A .git file can point to a repository in another place. For the tool, that place must be allowed too.
  if (!local && !store.every((p) => existsSync(p) && allowed(realpathSync(p)))) throw new UserError("the repository data is outside the allowed folders (DRAW_CHANGE_ROOTS)");
  if (!local && !allowed(real)) throw new UserError("the path is outside the allowed folders (DRAW_CHANGE_ROOTS)");
  const dots = /^(.+?)\.\.\.?(.+)$/.exec(range ?? "");
  const three = range?.includes("...");
  const r: Range = dots
    ? three ? fromFork(real, dots[1]!, dots[2]!) : { dir: real, base: commit(real, dots[1]!), head: commit(real, dots[2]!) }
    : fromFork(real, range || defaultBranch(real), local ? snapshot(real) : "HEAD");
  const top = git(real, "rev-parse", "--absolute-git-dir").trim().replace(/\/\.git(\/.*)?$/, "");
  return { ...r, repo: top.split("/").pop()!.replace(/\.git$/, ""), title: subject(r) };
}

/** A commit of the work tree as it is now, made with a copy of the index. The branch, the index and the files stay as they are. */
function snapshot(dir: string): string {
  if (git(dir, "rev-parse", "--is-inside-work-tree").trim() !== "true") return "HEAD";
  const tmp = mkdtempSync(join(tmpdir(), "draw-index-"));
  try {
    const index = join(tmp, "index"), real = resolve(dir, git(dir, "rev-parse", "--git-path", "index").trim());
    // cp -p: git compares the time of the index with the file times.
    if (existsSync(real)) Bun.spawnSync(["cp", "-p", real, index]);
    const top = git(dir, "rev-parse", "--show-toplevel").trim();
    // An embedded repository with no commit makes git add stop. The other files are still added.
    try { gitEnv(top, { GIT_INDEX_FILE: index }, "add", "-A", "--ignore-errors"); } catch { /* the snapshot has all files that git can add */ }
    const tree = gitEnv(top, { GIT_INDEX_FILE: index }, "write-tree").trim();
    if (tree === git(dir, "rev-parse", "HEAD^{tree}").trim()) return "HEAD";
    // Fixed dates and names: the same work gives the same commit, and so the stored guide.
    const who = { GIT_AUTHOR_NAME: "draw-change", GIT_AUTHOR_EMAIL: "draw-change@localhost", GIT_COMMITTER_NAME: "draw-change", GIT_COMMITTER_EMAIL: "draw-change@localhost", GIT_AUTHOR_DATE: "@0 +0000", GIT_COMMITTER_DATE: "@0 +0000" };
    return gitEnv(top, who, "commit-tree", "-p", "HEAD", "-m", "review-snapshot", tree).trim();
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

function defaultBranch(dir: string): string {
  for (const b of ["origin/HEAD", "origin/main", "main", "origin/master", "master"]) {
    try { return commit(dir, b); } catch { /* try the next */ }
  }
  throw new UserError("no default branch found; give a range such as main..HEAD");
}
const subjects = (r: Range) => git(r.dir, "log", "--no-merges", "--format=%s", "-n", "60", `${r.base}..${r.head}`).trim();
const subject = (r: Range) => { const s = subjects(r).split("\n").filter((x) => x !== "review-snapshot"); return s.length > 1 ? `${s.length} commits: ${s[0]}` : (s[0] || "uncommitted work"); };
export { subjects };

/** Plan text: inline, a path in the repository at head, or a Markdown or text file in the allowed folders (DRAW_CHANGE_ROOTS) of this host. */
export function readPlan(plan: string, r: Range, local = false): string {
  if (plan.length > 400 || plan.includes("\n")) return plan;
  if (/\.(md|txt)$/i.test(plan)) {
    const abs = resolve(plan.replace(/^~(?=\/)/, HOME));
    if (/^[~/]/.test(plan) && existsSync(abs) && (local || ROOTS.some((root) => existsSync(root) && realpathSync(abs).startsWith(`${realpathSync(root)}/`)))) return readFileSync(abs, "utf8");
    try { return git(r.dir, "cat-file", "blob", `${r.head}:${plan}`); } catch { /* fall through */ }
    throw new UserError(`plan '${plan}' is not in the change and not a .md or .txt file in the allowed folders of this host; send its text instead`);
  }
  return plan;
}
