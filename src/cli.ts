#!/usr/bin/env bun
import { UserError } from "./git.ts";

const USAGE = `Reading guide and picture of a code change.
  draw-change guide [TARGET] [RANGE] [--plan FILE|-] [--json] [--html FILE]
        TARGET: repository path (default: here, with work that is not committed), PR link, owner/repo#12 or snapshot name
        RANGE:  base, or base..head. Default: from the default branch.  --html: also write the page as one file
  draw-change size PATH BASE HEAD                             "big" or "small", with the counts
  draw-change show ID [--json] [--html FILE]                  a stored guide
  draw-change redraw ID                                       draw a stored guide again, without the model
  draw-change mcp | serve | watch | job ID                    used by MCPHub, the page service, the timer and the job unit`;

// bin/draw-change starts Bun in the folder of this program and gives the folder of the caller here.
// A job never goes there: it works with full paths and stays in the program folder.
if (process.env.DRAW_CHANGE_CWD && process.argv[2] !== "job") process.chdir(process.env.DRAW_CHANGE_CWD);
delete process.env.DRAW_CHANGE_CWD;

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const option = (name: string) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };

try {
  const json = flag("--json"), planArg = option("--plan"), html = option("--html");
  const print = async (r: import("./job.ts").Result) => {
    const { markdown, standalone } = await import("./job.ts");
    if (html) await Bun.write(html, standalone(r));
    console.log(json ? JSON.stringify(r, null, 1) : markdown(r));
  };
  const [cmd, a, b, c] = args;
  if (cmd === "guide") {
    const { start, wait } = await import("./job.ts");
    const plan = planArg === "-" ? await Bun.stdin.text() : planArg && (await Bun.file(planArg).exists()) ? await Bun.file(planArg).text() : planArg;
    const s = await wait(await start({ target: a ?? ".", range: b, plan, local: true }), 1500);
    if (s.state !== "done") throw new UserError(s.state === "failed" ? s.error : "still running");
    await print(s.result);
  } else if (cmd === "size" && a && b && c) {
    const { changedFiles, sizeOf, resolveTarget } = await import("./git.ts");
    const s = sizeOf(changedFiles(await resolveTarget(a, `${b}..${c}`, true)));
    console.log(`${s.big ? "big" : "small"} codeFiles=${s.codeFiles} codeLines=${s.codeLines} folders=${s.folders}`);
  } else if (cmd === "show" && a) {
    const { read } = await import("./job.ts");
    const s = read(a);
    if (s.state !== "done") throw new UserError(s.state === "failed" ? s.error : "still running");
    await print(s.result);
  } else if (cmd === "redraw" && a) console.log(await (await import("./job.ts")).redraw(a));
  else if (cmd === "job" && a) { await (await import("./job.ts")).runJob(a); process.exit(0); }
  else if (cmd === "watch") await (await import("./watch.ts")).watch();
  else if (cmd === "serve") (await import("./serve.ts")).servePages();
  else if (cmd === "mcp") await (await import("./mcp.ts")).serve();
  else { console.error(USAGE); process.exit(2); }
} catch (e) {
  console.error(e instanceof UserError ? `draw-change: ${e.message}` : e);
  process.exit(1);
}
