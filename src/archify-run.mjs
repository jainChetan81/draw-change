// Runs in its own Node process with no token and no gh. Draws one view: validate, then build. Nothing else of Archify is loaded.
import { buildPrPack, validatePrPack } from "../vendor/archify/pr/build.mjs";

const [manifest, repoRoot, outDir] = process.argv.slice(2);
try {
  validatePrPack(manifest, { repoRoot });
  const r = await buildPrPack(manifest, { repoRoot, outDir, html: false });
  process.stdout.write(JSON.stringify({ ok: true, svgs: r.views[0].svgs }));
} catch (e) {
  const d = e.diagnostics?.[0];
  process.stdout.write(JSON.stringify({ ok: false, code: d?.code ?? e.code ?? e.name, message: String(d?.message ?? e.message).slice(0, 300) }));
}
