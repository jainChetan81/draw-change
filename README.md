# draw-change

`draw-change` makes a reading guide for a code change. The guide tells a reviewer where to look first and shows what is new, changed or removed.

The guide is a map. It does not say that the change is correct.

It runs only when a person or an agent asks. It has no timer and watches nothing.

A guide has these parts:

- A short summary and up to 5 places to look first, each with `path:line`.
- For a big change, 1 to 6 pictures. Archify draws them for the page. Mermaid is the text version.
- A list of the changed files that no picture shows, with a reason.
- With a plan or spec: what the plan has and the diff lacks, and the reverse.

A model writes the guide. The program then checks each mark and each cited line against git. A check that still fails after one repair is shown as `CHECK FAILED`.

## Requirements

| Tool | Needed for |
| --- | --- |
| [Bun](https://bun.sh) 1.2 or later, and git | Everything |
| A model endpoint with the Anthropic Messages API | Everything. The Anthropic API, or a gateway such as 9Router or LiteLLM. |
| Node.js 20 or later | Archify pictures. Without it, the page shows Mermaid. |
| `gh`, logged in | Pull request links |
| systemd | Optional. Without it, a job runs as a detached process. |

## Install

```bash
git clone <this repository> draw-change
cd draw-change
bun install
bun run setup        # fetches Archify v3.4.0 at a pinned commit into vendor/
bun link             # puts the draw-change command on the PATH
export ANTHROPIC_API_KEY=...    # or the gateway settings below
```

Always start the program as `draw-change` (`bin/draw-change`). Bun reads `.env` and `bunfig.toml` from the folder that it starts in, and the command starts Bun in its own folder. `bun src/cli.ts` inside a repository that someone else made would load the files of that repository.

`bun run setup` deletes the Archify code that posts to pull requests. This program cannot post anywhere.

## Use it

### 1. Command line, in any repository

```bash
draw-change guide                         # this branch against the default branch, with work that is not committed
draw-change guide . main                  # against another base
draw-change guide . v1.2..v1.3            # a fixed range
draw-change guide ~/code/app main --plan docs/plan.md
draw-change guide owner/repo#12           # a GitHub pull request; also the full link
draw-change guide --html guide.html       # also write the page as one file
draw-change guide --json                  # the data, for another program
```

The command prints Markdown. It changes no file, branch or index of the repository. For work that is not committed, it writes one unreferenced commit object.

`--html` writes one file with the pictures inside. The file runs no script and needs no server. Send it, attach it, or open it from disk.

### 2. Tool for agents (MCP)

`draw-change mcp` is a stdio MCP server with one tool, `guide`. Add it to any MCP client:

```json
{
  "mcpServers": {
    "draw-change": {
      "command": "draw-change",
      "args": ["mcp"],
      "env": { "ANTHROPIC_API_KEY": "..." }
    }
  }
}
```

The tool reads only repositories and plan files below `DRAW_CHANGE_ROOTS`. An agent sends a path, a pull request or a snapshot name, never a diff.

### 3. Pages for a team or for other machines

```bash
DRAW_CHANGE_BIND=0.0.0.0 DRAW_CHANGE_PAGE_URL=http://myhost:8791 draw-change serve
```

Each guide then has a page at `<page URL>/<id>.html`. There is no login and no list: a page needs its id. Bind it to a private network only.

### 4. Library

```ts
import { build, toMarkdown, resolveTarget } from "draw-change";

const guide = await build(await resolveTarget("/path/to/repo", "main..HEAD", true), undefined);
console.log(toMarkdown(guide));
```

`build` uses no storage. `start`, `wait` and `read` use the job store and give a page.

### 5. Send work from another machine

A host that runs draw-change can read work from a machine that does not. The client pushes two refs with git; no agent carries the code.

```bash
git push -f ssh-host:.cache/draw-change/snapshots/myrepo.git HEAD:refs/review/head main:refs/review/base
ssh ssh-host draw-change guide myrepo
```

A snapshot name wins over a folder of the same name. For the folder, write `./myrepo`.

Create the bare repository on the host first: `git init --bare ~/.cache/draw-change/snapshots/myrepo.git`.

### 6. In the CI of another repository, on demand

Untested.

draw-change never starts by itself in another repository. To get a guide there, start a workflow by hand. The workflow below has only the manual trigger. Do not add a `pull_request` or `push` trigger to it.

```yaml
name: Reading guide
on:
  workflow_dispatch:
    inputs:
      base:
        description: Base branch
        default: main
permissions:
  contents: read
jobs:
  guide:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: oven-sh/setup-bun@v2
      - run: git clone --depth 1 https://github.com/jainChetan81/draw-change "$RUNNER_TEMP/draw-change"
      - run: cd "$RUNNER_TEMP/draw-change" && bun install --frozen-lockfile && bun run setup
      - run: |
          "$RUNNER_TEMP/draw-change/bin/draw-change" guide . "origin/$BASE" --html guide.html >> "$GITHUB_STEP_SUMMARY"
        env:
          BASE: ${{ inputs.base }}
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
      - uses: actions/upload-artifact@v7
        with:
          name: guide
          path: guide.html
```

Start it on the branch that you want a guide for: `gh workflow run "Reading guide" --ref my-branch`.

The key is a secret of the repository that runs the workflow. This repository holds no secret. The program never comments on the pull request.

## Checks of this repository

`.github/workflows/ci.yml` checks the code of this repository. It runs `bun run typecheck` and `bun test` once for each commit of a pull request, and for each push to `main`. A change to only `README.md` or `AGENTS.md` starts no run. The workflow uses no secret and draws nothing.

## Settings

All settings are environment variables. None is required with `ANTHROPIC_API_KEY`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DRAW_CHANGE_GATEWAY` | `https://api.anthropic.com/v1` | Base URL of the Messages API |
| `DRAW_CHANGE_KEY` | `ANTHROPIC_API_KEY` | The key |
| `DRAW_CHANGE_KEY_COMMAND` | none | A command that prints the key. It wins over `ANTHROPIC_API_KEY`. |
| `DRAW_CHANGE_MODEL` | `claude-sonnet-5-6` | Model name |
| `DRAW_CHANGE_EFFORT` | `medium` | Effort level |
| `DRAW_CHANGE_STATE` | `~/.local/state/draw-change` | Guides and pages. Each new guide deletes the ones that nobody used for 30 days. |
| `DRAW_CHANGE_PAGE_URL` | `http://127.0.0.1:8791` | The address that readers open |
| `DRAW_CHANGE_BIND`, `DRAW_CHANGE_PORT` | `127.0.0.1`, `8791` | Where `serve` listens |
| `DRAW_CHANGE_ROOTS` | home folder and `/tmp` | Folders that the MCP tool can read, with `:` between them |
| `DRAW_CHANGE_SNAPSHOTS` | `~/.cache/draw-change/snapshots` | Pushed snapshots |
| `DRAW_CHANGE_CLONES` | `~/.cache/draw-change/repos` | Clones for pull requests |
| `DRAW_CHANGE_RUNNER` | `systemd` on Linux with systemd, else `process` | How a job runs |
| `DRAW_CHANGE_NODE` | `node` on the PATH | Node.js for Archify |

The prompt is `prompt.md`. The size limits are in `src/config.ts`.

## What the program checks

- A part marked "new" has only new files. A removed part has only deleted files.
- A "new" arrow cites an added line that did not exist before. A "removed" arrow cites a deleted line.
- Each cited file and line exists, holds the quoted text, and belongs to one of the two parts.
- Each changed code file is in a picture or in the list of files that are left out.
- The Mermaid parser accepts the text. Archify checks each cited line again.

The checks do not prove that an arrow label is true.

## Privacy

- The diff goes to the model endpoint and nowhere else. Nothing is posted to a pull request or a chat.
- Files that are named as secrets are never sent: `.env`, keys, credentials, `*.tfvars`, `.pgpass` and similar names. The list is `PRIVATE` in `src/git.ts`.
- In other files, quoted passwords and `KEY=value` lines with secret names are masked. This is best effort: a secret under an ordinary name in an ordinary file reaches the model endpoint. Put a redacting gateway in front for more.
- The command line trusts a repository as git does: `git add` for the snapshot runs the clean filters of that repository. The MCP tool makes no snapshot and switches off the hooks, the file monitor, signature checks and lazy fetches of the repository that it reads. This is a guard, not a sandbox: set `DRAW_CHANGE_ROOTS` to folders with repositories that you trust.
- Logs hold sizes, times and error names. They never hold the diff, the answer or a key.
- Archify runs in a process of its own with no token, no `gh` and a temporary home folder.

## Verify an installation

```bash
bun run typecheck
bun test                     # about 10 s; uses a stand-in for the model
draw-change guide --html /tmp/guide.html     # one real guide; open the file
```

`test/cli.test.ts` runs the whole program as a person does: command line, job, pictures and the one-file page.

## Layout

| Path | Content |
| --- | --- |
| `src/git.ts` | Targets, diff, file kinds, size |
| `src/model.ts`, `prompt.md` | The model call |
| `src/check.ts` | The checks against git |
| `src/render.ts`, `src/archify.ts` | Markdown, page, Mermaid and Archify from the same picture data |
| `src/job.ts` | Job store, runner, clean-up |
| `src/cli.ts`, `src/mcp.ts`, `src/serve.ts`, `src/index.ts` | The ways in |
| `vendor-archify.sh` | Fetches the pinned Archify. `vendor/` is not in git. |
| `deploy/` | Example launcher and the systemd unit of the page service |
