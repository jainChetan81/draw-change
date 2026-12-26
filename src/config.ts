import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;
export const HOME = homedir();
export const STATE = env.DRAW_CHANGE_STATE ?? join(HOME, ".local/state/draw-change");
export const RUNS = join(STATE, "runs");
export const PAGES = join(STATE, "pages");
/** Bare clones for pull requests. Only this program writes here. */
export const CLONES = env.DRAW_CHANGE_CLONES ?? join(HOME, ".cache/draw-change/repos");
/** Snapshots that clients push with git, as <name>.git with refs/review/base and refs/review/head. */
export const SNAPSHOTS = env.DRAW_CHANGE_SNAPSHOTS ?? join(HOME, ".cache/draw-change/snapshots");
/** Folders that a caller of the MCP tool can name. The command line reads any path. */
export const ROOTS = (env.DRAW_CHANGE_ROOTS ?? `${HOME}:/tmp`).split(":").filter(Boolean);
export const PAGE_PORT = Number(env.DRAW_CHANGE_PORT ?? 8791);
export const PAGE_BIND = env.DRAW_CHANGE_BIND ?? "127.0.0.1";
export const PAGE_URL = (env.DRAW_CHANGE_PAGE_URL ?? `http://127.0.0.1:${PAGE_PORT}`).replace(/\/$/, "");

/** Read at each call, so the tests can use a local stand-in. */
export const gateway = () => (env.DRAW_CHANGE_GATEWAY ?? "https://api.anthropic.com/v1").replace(/\/$/, "");
export const MODEL = env.DRAW_CHANGE_MODEL ?? "claude-sonnet-5-6";
export const EFFORT = env.DRAW_CHANGE_EFFORT ?? "medium";
export const MODEL_TIMEOUT_MS = 8 * 60_000;

/** Counts leave out tests, docs, lock files and generated files. */
export const BIG_LINES = 400;
export const BIG_FILES = 10;
export const BIG_FOLDERS = 3;
/** From this many code files on, an overview alone hides whole flows. */
export const THEME_FILES = 30;
/** Unchanged lines around each edit that the model reads. The wide one is used when the whole diff then fits the budgets. */
export const WIDE_CONTEXT = 60;
export const CONTEXT = 6;
/** Characters of diff that the model reads (about 150k tokens). Files over the budget are listed as not read. */
export const DIFF_BUDGET = 500_000;
export const FILE_BUDGET = 80_000;
export const PLAN_BUDGET = 60_000;
export const KEEP_DAYS = 30;
