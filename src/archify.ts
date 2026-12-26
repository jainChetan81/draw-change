import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { split } from "./check.ts";
import { type ChangedFile, git, type Range } from "./git.ts";
import type { DrawnPicture } from "./render.ts";

const NODE = process.env.DRAW_CHANGE_NODE ?? Bun.which("node");
const RUNNER = join(import.meta.dir, "archify-run.mjs"), VENDOR = join(import.meta.dir, "../vendor/archify/pr/build.mjs");
const MARK = { new: "added", changed: "modified", removed: "removed", same: "unchanged" } as const;
type Data = Pick<DrawnPicture, "title" | "boxes" | "arrows">;
interface Source { path: string; line?: number }

/** Checked picture data to Archify's architecture JSON. No model call. `grouped` draws groups as frames; else the name goes under the part. `numbered` puts the number of each arrow in place of its text, for a picture with no room for the text. */
export function toArchify(p: Data, o: Range & { url: string; web: boolean; files: Pick<ChangedFile, "path" | "status" | "old">[]; grouped: boolean; numbered?: boolean }) {
  const id = new Map(p.boxes.map((b, i) => [b.id, `n${i}`]));
  const status = new Map(o.files.map((f) => [f.path, f.status]));
  const old = new Map(o.files.map((f) => [f.path, f.old]));
  const text = (s: string) => s.replace(/\s+/g, " ").trim() || "unnamed";
  // Archify reads a removed element at the base commit and every other one at the head. It accepts 3 sources; the page lists all files.
  const sources = (files: string[], removed: boolean): Source[] => files.filter((f) => (status.get(f) === "D") === removed && f.length <= 240).slice(0, 3).map((path) => ({ path }));
  const groups = [...new Set(p.boxes.map((b) => b.group.trim()).filter(Boolean))];
  return {
    schema_version: 1,
    diagram_type: "architecture",
    meta: {
      title: text(p.title), output: "view.html", feedback_links: false,
      repository: { url: o.url, link_mode: o.web ? "web" : "local-only", revision: o.head, base_revision: o.base },
    },
    layout: { mode: "auto" },
    components: p.boxes.map((b) => {
      const s = sources(b.files, b.change === "removed");
      const under = [o.grouped ? "" : b.group.trim(), b.files.length ? `${b.files.length} file${b.files.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" - ");
      return { id: id.get(b.id)!, type: "backend", icon: "none", label: text(b.label), change: MARK[b.change],
        ...(under ? { sublabel: under } : {}), ...(b.failed ? { tag: "CHECK FAILED", emphasis: true } : {}), ...(s.length ? { sources: s } : {}) };
    }),
    ...(o.grouped && groups.length ? { boundaries: groups.map((g) => ({ kind: "region", label: text(g), wraps: p.boxes.filter((b) => b.group.trim() === g).map((b) => id.get(b.id)!) })) } : {}),
    connections: p.arrows.map((a, n) => ({ a, n })).filter(({ a }) => id.has(a.from) && id.has(a.to)).map(({ a, n }, i) => {
      const [path, line] = split(a.where);
      return { id: `e${i}`, from: id.get(a.from)!, to: id.get(a.to)!, label: o.numbered ? `${n + 1}${a.failed ? " FAILED" : ""}` : `${text(a.label)}${a.failed ? " - CHECK FAILED" : ""}`, change: MARK[a.change],
        // A failed arrow can cite a line that does not exist.
        // Archify reads a removed line at the base commit, where a renamed file has its old name.
        ...(a.failed || !line ? {} : { citations: [{ path: a.change === "removed" ? (old.get(path) ?? path) : path, line }] }) };
    }),
  };
}

export type Drawing = { light: string; dark: string; numbered: boolean } | { error: string };

/** Draw one picture. Returns the two SVG texts, or the reason why Archify refused. */
export async function drawArchify(p: Data, range: Range, repo: string, url: string | undefined, files: Pick<ChangedFile, "path" | "status" | "old">[]): Promise<Drawing> {
  if (!NODE) return { error: "Node.js is not installed" };
  if (!existsSync(VENDOR)) return { error: "Archify is not installed; run `bun run setup`" };
  if (p.arrows.some((a) => a.from === a.to)) return { error: "a part has an arrow to itself" };
  const dir = mkdtempSync(join(tmpdir(), "draw-archify-"));
  try {
    // A throwaway repository that borrows the objects: no foreign git config, and a remote that matches the citations.
    const shell = join(dir, "repo");
    mkdirSync(shell);
    git(shell, "init", "-q");
    const objects = git(range.dir, "rev-parse", "--path-format=absolute", "--git-path", "objects").trim();
    writeFileSync(join(shell, ".git/objects/info/alternates"), `${objects}\n`);
    const remote = url ? `https://github.com/${repo}` : `https://local.invalid/local/${repo.replace(/[^A-Za-z0-9._-]/g, "-")}`;
    git(shell, "remote", "add", "origin", remote);
    let last = "";
    // Archify refuses a layout where a text touches a part. Try with frames, without frames, then with numbers for the arrow texts.
    const frames = p.boxes.some((b) => b.group.trim());
    for (const [grouped, numbered] of [...(frames ? [[true, false]] : []), [false, false], ...(frames ? [[true, true]] : []), [false, true]] as [boolean, boolean][]) {
      writeFileSync(join(dir, "view.json"), JSON.stringify(toArchify(p, { ...range, url: remote, web: !!url, files, grouped, numbered })));
      writeFileSync(join(dir, "pack.json"), JSON.stringify({ schema_version: 1, kind: "pr-pack", title: "Reading guide", baseSha: range.base, headSha: range.head,
        platform: "github", theme: "both", views: [{ id: "view", title: "view", type: "architecture", input: "view.json" }] }));
      const proc = Bun.spawn(["nice", "-n", "10", NODE, RUNNER, join(dir, "pack.json"), shell, join(dir, "out")], {
        cwd: dir, stdout: "pipe", stderr: "ignore", timeout: 60_000,
        // No token, no gh, no home folder.
        env: { PATH: "/usr/bin:/bin", HOME: dir, TMPDIR: dir, ARCHIFY_UPDATE_CHECK_DISABLED: "1", GIT_CONFIG_NOSYSTEM: "1" },
      });
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      let r: { ok: boolean; svgs?: { light: string; dark: string }; code?: string; message?: string };
      try { r = JSON.parse(out); } catch { last = "the renderer stopped"; continue; }
      if (r.ok && r.svgs) return { light: await Bun.file(r.svgs.light).text(), dark: await Bun.file(r.svgs.dark).text(), numbered };
      last = `${r.code}: ${r.message}`;
    }
    return { error: last };
  } catch (e) { return { error: (e as Error).message.slice(0, 200) }; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
