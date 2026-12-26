import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Diff, git, kindOf, mask, readPlan, resolveTarget, sizeOf } from "../src/git.ts";
import { pick, type Pr } from "../src/watch.ts";
import { repo } from "./helpers.ts";

test("kinds", () => {
  const kinds = { "src/a.ts": "code", "src/a.test.ts": "test", "tests/x.py": "test", "README.md": "docs", "bun.lock": "generated", "a/Generated.swift": "generated", "x.png": "binary", "drizzle/meta/0010_snapshot.json": "generated", ".env": "private", "app/.env.local": "private", ".env.example": "code", "certs/tls.key": "private" };
  for (const [p, k] of Object.entries(kinds)) expect([p, kindOf(p)]).toEqual([p, k as never]);
});

test("size: tests, docs and lock files do not make a change big", () => {
  const f = (path: string, added: number) => ({ path, added, deleted: 0, kind: kindOf(path) });
  expect(sizeOf([f("src/a.ts", 400), f("bun.lock", 9000), f("tests/a.ts", 5000)]).big).toBe(false);
  expect(sizeOf([f("src/a.ts", 401)]).big).toBe(true);
  const spread = Array.from({ length: 11 }, (_, i) => f(`${["a", "b", "c"][i % 3]}/${i}.ts`, 1));
  expect(sizeOf(spread).big).toBe(true);
  expect(sizeOf(spread.slice(1)).big).toBe(false);
  expect(sizeOf(spread.map((x) => ({ ...x, path: `src/${x.path}` }))).big).toBe(false);
});

test("diff: line numbers, renames, spaces in names, binary and private files", () => {
  const body = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
  const d = new Diff(repo(
    { "a b.ts": "one\ntwo\n", "old.ts": body, "bin.dat": new Uint8Array([0, 1, 2]) },
    { "a b.ts": "one\n++three\ntwo\n", "old.ts": null, "new.ts": `${body}\nmore`, "bin.dat": new Uint8Array([0, 9, 2]), ".env": "KEY=topsecretvalue\n" }));
  expect(d.byPath.get("new.ts")).toMatchObject({ status: "R", old: "old.ts", added: 2 });
  expect([...d.added.get("a b.ts")!]).toEqual([2]);
  expect(d.text.get("a b.ts")).toContain("2 +++three");
  expect(d.byPath.get("bin.dat")!.kind).toBe("binary");
  expect(d.forModel().text).not.toContain("topsecretvalue");
});

test("a huge file is cut and named", () => {
  const d = new Diff(repo({}, { "big.ts": "const someValue = 12345;\n".repeat(20_000), "small.ts": "x\n" }));
  const m = d.forModel();
  expect(m.text.length).toBeLessThan(90_000);
  expect(m.unread).toEqual(["big.ts (first part only)"]);
  expect(m.text).toContain("small.ts");
});

test("the model sees code well above an edit; a diff that is too long goes with less", () => {
  const file = (last: string, line: string, n: number) => `const guard = 1;\n${line.repeat(n)}${last}\n`;
  const near = new Diff(repo({ "a.ts": file("old", "x\n", 50) }, { "a.ts": file("new", "x\n", 50) }));
  expect(near.forModel().text).toContain("1  const guard = 1;");
  expect([...near.added.get("a.ts")!]).toEqual([52]);
  const long = "y".repeat(2000) + "\n";
  const far = new Diff(repo({ "a.ts": file("old", long, 50) }, { "a.ts": file("new", long, 50) }));
  expect(far.forModel().text).not.toContain("const guard");
  expect(far.forModel().unread).toEqual([]);
  expect(far.text.get("a.ts")!.split("\n")).toHaveLength(9); // header, 6 lines of context, 2 edits
});

test("targets: ranges work, options and foreign paths are refused", async () => {
  const r = repo({ "a.ts": "1\n" }, { "a.ts": "2\n" });
  expect(await resolveTarget(r.dir, "HEAD~1..HEAD")).toMatchObject({ base: r.base, head: r.head, title: "head" });
  expect(await resolveTarget(r.dir, "HEAD~1")).toMatchObject({ base: r.base, head: r.head });
  for (const [t, g] of [[r.dir, "--output=/tmp/x..HEAD"], [r.dir, "nope..HEAD"], ["/etc", undefined], ["no-such-snapshot", undefined]] as const)
    expect(resolveTarget(t, g)).rejects.toThrow();
});

test("watcher: only new, open and big pull requests", () => {
  const pr = (o: Partial<Pr>, lines = 900): Pr => ({ url: "u", createdAt: "2026-12-24T10:00:00Z", state: "OPEN", changedFiles: 1, files: { nodes: [{ path: "a.ts", additions: lines, deletions: 0 }] }, ...o });
  const since = "2026-12-24T09:00:00Z";
  expect(pick([pr({}), pr({}, 20), pr({ state: "MERGED" }), pr({ createdAt: since }), pr({ files: null })], since)).toHaveLength(1);
  // The list of files stops at 100. The rest can hold the big part.
  expect(pick([pr({ changedFiles: 101 }, 20)], since)).toHaveLength(1);
});

test("plain passwords in code are hidden from the model", () => {
  expect(mask('const dbPassword = "hunter2hunter2";')).toBe('const dbPassword = "{{pii:hidden}}";');
  expect(mask(`{"api_key": 'abc123def456'}`)).toBe(`{"api_key": '{{pii:hidden}}'}`);
  for (const s of ['const token = readToken("x");', 'password: "too short"', "tokenKind = other"]) expect(mask(s)).toBe(s);
  expect(mask('password = "correcthorse"')).toBe('password = "{{pii:hidden}}"');
  expect(mask('const pw = "Tr0ub4dor&3";')).toBe('const pw = "{{pii:hidden}}";');
  expect(mask("+DB_PASSWORD=s3cretvalue\n+PORT=8080\n export API_KEY=abcdef123")).toBe("+DB_PASSWORD={{pii:hidden}}\n+PORT=8080\n export API_KEY={{pii:hidden}}");
});

test("a private file that is renamed stays private", () => {
  const env = Array.from({ length: 12 }, (_, i) => `NAME_${i}=value${i}`).join("\n");
  const d = new Diff(repo({ ".env": env }, { ".env": null, "env.bak": `${env}\nmore=1` }));
  expect(d.byPath.get("env.bak")).toMatchObject({ status: "R", old: ".env", kind: "private" });
  expect(d.forModel().text).toBe("");
});

test("diff blocks stay with their file: links, and content that looks like a diff header", () => {
  const r = repo({ "a.ts": "one\n", "b.ts": "b\n", "c.ts": "c\n" }, { "b.ts": "b\nfoo\rdiff --git a/x b/x\n", "c.ts": "c\nlast\n" });
  unlinkSync(join(r.dir, "a.ts"));
  symlinkSync("b.ts", join(r.dir, "a.ts"));
  git(r.dir, "add", "-A");
  git(r.dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "link");
  const d = new Diff({ ...r, head: git(r.dir, "rev-parse", "HEAD").trim() });
  expect(d.text.get("a.ts")).toContain("+b.ts");
  expect(d.text.get("b.ts")).toContain("foo");
  expect(d.text.get("c.ts")).toContain("2 +last");
  expect([...d.added.get("c.ts")!]).toEqual([2]);
});

test("files named as secrets are private; code named after secrets is code", () => {
  for (const p of ["credentials.yaml", ".pgpass", ".git-credentials", "terraform/terraform.tfvars", "deploy/server.key.bak", "auth/token.txt", "config/password.txt", "aws/credentials", "k8s/app-secrets.yaml", "id_ed25519.pub"])
    expect([p, kindOf(p)]).toEqual([p, "private"]);
  for (const p of [".env-production", ".aws/config", "ops/credentials.md", "google/token.json", "env.production", "gcp/service_account.json", ".docker/config.json", "secrets/prod.yaml", "config/prod.env"]) expect([p, kindOf(p)]).toEqual([p, "private"]);
  // The sample value is built here, so that no tool on the way rewrites it.
  const v = "x".repeat(12);
  expect(mask(`3 +db_password=${v}\n4 +token=compute(1234)`)).toBe("3 +db_password={{pii:hidden}}\n4 +token=compute(1234)");
  expect(mask(`12 +DB_PASSWORD=${v}\n13  API_TOKEN=${v}\n14 +PORT=8080`)).toBe("12 +DB_PASSWORD={{pii:hidden}}\n13  API_TOKEN={{pii:hidden}}\n14 +PORT=8080");
  const t0 = Date.now();
  mask(`TOKEN_${"A".repeat(200_000)}\n${"token".repeat(40_000)}`);
  expect(Date.now() - t0).toBeLessThan(2000);
  for (const p of ["design/tokens.json", "api/secret.proto", "src/credentials.ts", "web/CredentialsForm.vue", "lib/token_store.py", "src/tokenizer.rs", "config/secrets.yaml.example"]) expect([p, kindOf(p)]).not.toEqual([p, "private"]);
});

test("a plan file outside the allowed folders is refused for the tool and read for the command line", () => {
  const r = repo({ "a.ts": "1\n" }, { "a.ts": "2\n" });
  const out = join(mkdtempSync(join(realpathSync("/var/tmp"), "draw-plan-")), "plan.md");
  writeFileSync(out, "the plan");
  expect(() => readPlan(out, r)).toThrow("not in the change");
  expect(readPlan(out, r, true)).toBe("the plan");
});

test("the command line reads a repository outside the allowed folders; the tool does not", async () => {
  const r = repo({ "a.ts": "1\n" }, { "a.ts": "2\n" });
  const out = mkdtempSync(join(realpathSync("/var/tmp"), "draw-any-"));
  git(out, "clone", "-q", r.dir, "copy");
  expect((await resolveTarget(join(out, "copy"), `${r.base}..${r.head}`, true)).head).toBe(r.head);
  expect(resolveTarget(join(out, "copy"), `${r.base}..${r.head}`)).rejects.toThrow("outside the allowed folders");
});

test("the tool refuses a folder whose .git file points outside the allowed folders", async () => {
  const r = repo({ "a.ts": "1\n" }, { "a.ts": "2\n" });
  const out = mkdtempSync(join(realpathSync("/var/tmp"), "draw-far-"));
  git(out, "clone", "-q", r.dir, "far");
  const door = mkdtempSync(join(realpathSync("/tmp"), "draw-door-"));
  writeFileSync(join(door, ".git"), `gitdir: ${join(out, "far/.git")}\n`);
  expect(resolveTarget(door, `${r.base}..${r.head}`)).rejects.toThrow("outside the allowed folders");
  expect((await resolveTarget(r.dir, `${r.base}..${r.head}`)).head).toBe(r.head);
});
