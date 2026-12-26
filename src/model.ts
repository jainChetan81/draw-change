import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { EFFORT, gateway, MODEL, MODEL_TIMEOUT_MS, PLAN_BUDGET } from "./config.ts";
import { Guide, type Problem } from "./check.ts";
import { type Diff, STATUS, UserError } from "./git.ts";

export const PROMPT = readFileSync(join(import.meta.dir, "../prompt.md"), "utf8");
interface Msg { role: "user" | "assistant"; content: string }
export interface Usage { calls: number; input: number; output: number }

export function firstMessage(o: { title: string; subjects: string; diff: Diff; themes: boolean; pictures: boolean; plan?: string }): { text: string; unread: string[] } {
  const { text, unread } = o.diff.forModel();
  const ask = !o.pictures
    ? "Pictures: none for this change."
    : o.themes
      ? "Pictures: first one overview of the main flows (at most 10 boxes), then 2 to 5 theme pictures (at most 8 boxes each). A theme is one behaviour that a reviewer reads in one go, such as a learning loop, a hold and release path, a migration or a client flow. Themes show the flows that the overview must hide. Do not repeat the overview."
      : "Pictures: one overview (at most 12 boxes). If the change is inside one part, draw the steps inside that part as boxes.";
  const list = o.diff.files.map((f) => `${f.path} | ${STATUS[f.status]} | +${f.added} -${f.deleted} | ${f.kind}`).join("\n");
  return {
    unread,
    text: [ask, `Change: ${o.title}`, `Commits:\n${o.subjects || "(uncommitted work)"}`,
      ...(o.plan ? [`<plan>\n${o.plan.slice(0, PLAN_BUDGET)}\n</plan>`] : ["No plan is given."]),
      `<changed-files>\n${list}\n</changed-files>`,
      ...(unread.length ? [`These files are too large and are cut or missing below. Do not guess about them:\n${unread.join("\n")}`] : []),
      `<diff>\n${text}\n</diff>`].join("\n\n"),
  };
}

export const repairMessage = (problems: Problem[]) =>
  `A program checked your answer against git. These points are wrong:\n${problems.map((p) => `- ${p.text}`).join("\n")}\n\nReturn the full answer again with these points corrected. Look at the diff again for each one: correct the mark, the citation or the part, or drop the arrow. Do not change a mark only to pass the check, and do not change what is right.`;

const SCHEMA = JSON.stringify(z.toJSONSchema(Guide));

let key: string | undefined;
/** The key: DRAW_CHANGE_KEY, or the output of DRAW_CHANGE_KEY_COMMAND, or ANTHROPIC_API_KEY. */
function token(): string {
  const env = process.env, cmd = env.DRAW_CHANGE_KEY_COMMAND;
  key ??= env.DRAW_CHANGE_KEY ?? (cmd ? Bun.spawnSync(["sh", "-c", cmd], { stderr: "ignore" }).stdout.toString().trim() : env.ANTHROPIC_API_KEY) ?? "";
  if (!key) throw new UserError("no model key: set DRAW_CHANGE_KEY, DRAW_CHANGE_KEY_COMMAND or ANTHROPIC_API_KEY");
  return key;
}

/** Join a Messages API event stream. `stop` stays empty when the stream broke off. */
function readStream(body: string): { text: string; stop: string; error: string; input: number; output: number } {
  const r = { text: "", stop: "", error: "", input: 0, output: 0 };
  for (const line of body.split("\n")) {
    // Some gateways end the stream with "data: [DONE]". The same text inside an answer is content.
    if (!line.startsWith("data:") || line.slice(5).trim() === "[DONE]") continue;
    const e = JSON.parse(line.slice(5));
    const u = e.message?.usage ?? e.usage;
    if (u) {
      r.input = Math.max(r.input, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
      r.output = Math.max(r.output, u.output_tokens ?? 0);
    }
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta") r.text += e.delta.text;
    if (e.type === "message_delta") r.stop = e.delta?.stop_reason ?? r.stop;
    if (e.type === "error") r.error = String(e.error?.type ?? "error");
  }
  return r;
}

/** One guide from the model. A busy gateway gets one retry. */
export async function ask(messages: Msg[], usage: Usage): Promise<{ guide: Guide; raw: string }> {
  const request = (wrong: string) => JSON.stringify({
    // Streamed: the gateway ends a call that sends no byte for 120 s.
    model: MODEL, stream: true, max_tokens: 32_000, thinking: { type: "adaptive" },
    output_config: { effort: EFFORT },
    // The gateway drops structured-output schemas, so the shape is part of the instructions.
    system: [{ type: "text", text: `${PROMPT}\n## Answer\nReturn one JSON object and nothing else, no code fence. All fields are required. It must match this JSON Schema:\n${SCHEMA}${wrong}` }],
    // The cache mark makes the repair call read the diff from the cache.
    messages: messages.map((m, i) => ({ role: m.role, content: [{ type: "text", text: m.content, ...(i === 0 ? { cache_control: { type: "ephemeral" } } : {}) }] })),
  });
  const key = token(); // before the loop: a missing key is the caller's error, not a gateway failure
  let last = "", wrong = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await Bun.sleep(5000);
    let res: Response, text: string;
    try {
      res = await fetch(`${gateway()}/messages`, {
        method: "POST", body: request(wrong), signal: AbortSignal.timeout(MODEL_TIMEOUT_MS), timeout: false,
        // Gateways read the key from either header. The Anthropic API takes only x-api-key.
        headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", "x-api-key": key, ...(gateway().includes("api.anthropic.com") ? {} : { authorization: `Bearer ${key}` }) },
      } as RequestInit);
      text = await res.text();
    } catch (e) { last = `no answer from the gateway (${(e as Error).name})`; continue; }
    usage.calls++;
    if (!res.ok) {
      // Never keep the body: it can repeat parts of the request.
      last = `HTTP ${res.status} from ${MODEL}`;
      if (res.status === 429 || res.status >= 500) continue;
      break;
    }
    try {
      const r = readStream(text);
      usage.input += r.input;
      usage.output += r.output;
      if (r.stop === "refusal" || r.stop === "max_tokens") { last = `the model stopped early (${r.stop})`; break; }
      if (r.error || !r.stop) { last = `the answer broke off${r.error ? ` (${r.error})` : ""}`; continue; }
      const raw = r.text;
      return { raw, guide: Guide.parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))) };
    } catch (e) {
      last = "the model answer was not in the agreed format";
      wrong = `\nAn earlier answer was refused: ${e instanceof z.ZodError ? e.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : "not valid JSON"}.`;
    }
  }
  throw new UserError(`model unavailable: ${last}`);
}
