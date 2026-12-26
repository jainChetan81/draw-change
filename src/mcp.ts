import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { markdown, start, wait } from "./job.ts";
import { UserError } from "./git.ts";

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });

export async function serve(): Promise<void> {
  const server = new McpServer({ name: "draw-change", version: "1.0.0" });
  server.registerTool("guide", {
    title: "Reading guide for a code change",
    description:
      "Reading guide and picture (diagram) of a pull request, branch or commit range, for a person who reviews it: a short summary, up to five places to look first (path:line), and for big changes a picture with new, changed and removed parts, checked against git. " +
      "It is a map, not a code review. target: a GitHub PR link or owner/repo#12; or the snapshot name that the draw-change script pushed; or a repository path on the host of this tool (with range, such as main..HEAD). " +
      "Never pass a diff. Takes 1 to 5 minutes: if the state is running, call again with the same arguments. Show the result to the user as it is; never post it.",
    inputSchema: {
      target: z.string().max(500),
      range: z.string().max(200).optional().describe("Only with a path: base..head, or base alone. Default: from the default branch to HEAD."),
      plan: z.string().max(60_000).optional().describe("Optional plan or TRD: a path in the repository, a .md path on the host of this tool, or its text. The guide then lists differences."),
      wait_s: z.number().int().min(0).max(240).optional().describe("How long to wait. Default 240."),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ target, range, plan, wait_s }) => {
    try {
      const s = await wait(await start({ target, range, plan }), wait_s ?? 240);
      if (s.state === "done") return text(markdown(s.result));
      if (s.state === "failed") return text(`No guide: ${s.error}`, true);
      return text(`state: running for ${s.seconds} s (id ${s.id}). Call guide again with the same arguments.`);
    } catch (e) { return text(`No guide: ${e instanceof UserError ? e.message : "internal error"}`, true); }
  });
  await server.connect(new StdioServerTransport());
}
