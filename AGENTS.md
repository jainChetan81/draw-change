# draw-change

Read `README.md` first.

- Bun and TypeScript. Checks: `bun run typecheck` and `bun test`. Run `bun run setup` one time before the tests.
- The model never writes Mermaid or Archify data. `src/render.ts` and `src/archify.ts` build both from the checked picture data.
- `vendor/archify` is untrusted code at a pinned commit. Call only `pr/build.mjs` through `src/archify-run.mjs`. Never add code that posts to a pull request.
- Never log a diff, a model answer or a key.
- Each new setting is an environment variable in `src/config.ts` and a row in the README table.
- The VPS runs this folder live (`~/.local/bin/draw-change`, units in `deploy/`). After a change, run `systemctl --user restart draw-change.service`.
