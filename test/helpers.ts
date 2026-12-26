import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git, type Range } from "../src/git.ts";

type Tree = Record<string, string | Uint8Array | null>;
/** A small repository with two commits. null deletes a file. */
export function repo(before: Tree, after: Tree): Range {
  const dir = mkdtempSync(join(tmpdir(), "draw-change-"));
  git(dir, "init", "-q", "-b", "main");
  const commit = (t: Tree, msg: string) => {
    for (const [p, v] of Object.entries(t)) {
      if (v === null) { rmSync(join(dir, p)); continue; }
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), v);
    }
    git(dir, "add", "-A", "-f");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", msg, "--allow-empty");
    return git(dir, "rev-parse", "HEAD").trim();
  };
  const base = commit(before, "base");
  return { dir, base, head: commit(after, "head") };
}
