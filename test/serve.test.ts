import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("pages: only guide files, only for known hosts", async () => {
  const state = mkdtempSync(join(tmpdir(), "draw-change-pages-"));
  mkdirSync(join(state, "pages"));
  writeFileSync(join(state, "pages/0123456789ab.html"), "guide");
  writeFileSync(join(state, "pages/0123456789ab-0-light.svg"), "<svg/>");
  writeFileSync(join(state, "watch.json"), "{}");
  // A child process, because the folder is fixed when the module loads.
  const code = `const s=(await import("${join(import.meta.dir, "../src/serve.ts")}")).servePages(0);const u="http://127.0.0.1:"+s.port;
    const g=async(p,h={})=>(await fetch(u+p,{headers:h})).status;
    console.log(JSON.stringify([await g("/0123456789ab.html"),await g("/"),await g("/..%2fwatch.json"),await g("/ffffffffffff.html"),await g("/0123456789ab.html",{host:"evil.example"}),await g("/0123456789ab-0-light.svg"),await g("/0123456789ab-0-other.svg")]));process.exit(0)`;
  const p = Bun.spawnSync([process.execPath, "-e", code], { env: { ...process.env, DRAW_CHANGE_STATE: state } });
  expect(JSON.parse(p.stdout.toString())).toEqual([200, 404, 404, 404, 403, 200, 404]);
});
