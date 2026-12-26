import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE } from "./config.ts";
import { prune, save, start } from "./job.ts";
import { kindOf, sizeOf, UserError } from "./git.ts";

const QUERY = `{viewer{pullRequests(first:20,orderBy:{field:CREATED_AT,direction:DESC}){nodes{url createdAt state changedFiles files(first:100){nodes{path additions deletions}}}}}}`;
export interface Pr { url: string; createdAt: string; state: string; changedFiles: number; files: { nodes: { path: string; additions: number; deletions: number }[] } | null }

/** New open pull requests that are big. `since` is the creation time of the newest one already handled. */
export function pick(prs: Pr[], since: string): Pr[] {
  // GitHub lists 100 files at most here. A pull request with more files is taken as big.
  return prs.filter((p) => p.createdAt > since && p.state === "OPEN" && ((!!p.files && p.changedFiles > p.files.nodes.length) ||
    sizeOf((p.files?.nodes ?? []).map((f) => ({ path: f.path, added: f.additions, deleted: f.deletions, kind: kindOf(f.path) }))).big));
}

/** One pass: ask GitHub for the owner's newest pull requests. It runs beside the PR, so it cannot delay or fail it. */
export async function watch(): Promise<void> {
  const file = join(STATE, "watch.json");
  const p = Bun.spawnSync(["gh", "api", "graphql", "-f", `query=${QUERY}`], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  if (p.exitCode !== 0) { console.log("watch: GitHub did not answer; next pass tries again"); return; }
  const prs: Pr[] = JSON.parse(p.stdout.toString()).data.viewer.pullRequests.nodes;
  // The first pass only sets the start point, so old pull requests stay quiet.
  const since: string = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).since : (prs[0]?.createdAt ?? new Date().toISOString());
  for (const pr of pick(prs, since)) {
    try { console.log(`watch: started ${await start({ target: pr.url, notify: true })}`); }
    catch (e) { console.log(`watch: could not start: ${e instanceof UserError ? e.message : (e as Error).name}`); }
  }
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  const next = prs.reduce((m, x) => (x.createdAt > m ? x.createdAt : m), since);
  save(file, JSON.stringify({ since: next }));
  prune();
}
