/**
 * Internal lookup eval: does an agent that follows the skill reach the page
 * that answers a need, and what does the route cost?
 *
 * tests/internal.json holds realistic needs with the pages that answer them,
 * each written twice: `named` (the name of the page or words its title has,
 * as an agent that recognises the need types it) and `goal` (the need in the
 * agent's own words). The harness plays these steps against the built server
 * over stdio, so its sizes are what an agent reads:
 *
 *   get       internal_get with the name
 *   search    internal_search with the need as written, limit 5
 *
 * A need is reached when the answer is the page, or names it among its
 * results or in a listing (the agent's next call then reads it). The last
 * route of each table is what the skill tells agents to do, and it is the
 * gate: it must reach the page for nearly every need, asked either way. A
 * lookup by name reads the page whole, so it costs a page; a search names
 * the pages. The step that names the page assumes the agent names it as the
 * scenario's `named` form does; whether a live agent does is not something
 * this harness can see.
 *
 * Usage:
 *   npm run build && npm run eval:internal         # tables
 *   npm run eval:internal -- --misses              # what the skill's route does not reach
 *   npm run eval:internal -- --misses=all          # what every route does not reach
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDbReadonly } from "../src/db.js";
import { scratchCache } from "./scratch-cache.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES_PATH = path.join(PKG_ROOT, "tests", "internal.json");
const K = 5;
/** The skill's route must reach the page for at least this share of needs, asked either way. */
const FLOOR = 0.9;

interface Scenario {
  id: string;
  area: string;
  /** Paths of the pages that answer the need. The first is the best one. */
  expect: string[];
  /** The page's name, or words its title has. */
  named: string;
  /** The same need in the agent's own words. */
  goal: string;
}
type Ask = "named" | "goal";

/** What a step cost and whether it reached the page. */
interface Outcome {
  found: boolean;
  /** Search steps only: the first result is an expected page. */
  first?: boolean;
  calls: number;
  chars: number;
}
type Step = () => Promise<Outcome>;
type Steps = { get: Step; search: (ask: Ask) => Step };
interface Route {
  label: string;
  play: (steps: Steps) => Step[];
}

const pct = (n: number, total: number) => `${((100 * n) / total).toFixed(0).padStart(3)}%`;
const asks: Ask[] = ["named", "goal"];

const argv = process.argv.slice(2);
const db = openDbReadonly(path.join(PKG_ROOT, "data", "hacktricks.db"));
const exists = (pagePath: string) => db.prepare("SELECT 1 FROM internal_pages WHERE lower(path) = lower(?)").get(pagePath) !== undefined;

// Upstream renames and moves pages between syncs. A need whose pages are gone says nothing about lookup quality, so it is skipped rather than failed.
const all = JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8")) as Scenario[];
const scenarios = all.filter((s) => s.expect.every(exists));

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(PKG_ROOT, "dist", "server.js")],
  stderr: "ignore",
  // The background index refresh stays off and the cache is a scratch folder: the report describes the bundled index.
  env: { ...process.env, HACKTRICKS_OFFLINE: "1", HACKTRICKS_CACHE_DIR: scratchCache("eval-internal") } as Record<string, string>,
});
const client = new Client({ name: "eval-internal", version: "0.0.1" });
await client.connect(transport);
// The tools are listed first, as a host lists them: the client validates a structured answer against its tool's output schema only for tools it has listed.
await client.listTools();

/** An answer: the page it read, the pages a listing named, and its size. */
type Answer = { paths: string[]; listed: string[]; chars: number };
const get = async (target: string): Promise<Answer> => {
  const res = (await client.callTool({ name: "internal_get", arguments: { target } })) as {
    content: { text?: string }[];
    isError?: boolean;
    structuredContent?: { kind?: string; path?: string; pages?: { path: string }[] };
  };
  const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
  if (res.structuredContent?.kind === "page") return { paths: [res.structuredContent.path ?? ""], listed: [], chars: text.length };
  if (res.structuredContent?.kind === "folder") return { paths: [], listed: (res.structuredContent.pages ?? []).map((p) => p.path), chars: text.length };
  // An answer that refuses to guess names the candidates' paths in brackets.
  return { paths: [], listed: [...text.matchAll(/\[([^\]\n]+\.md)\]/g)].map((m) => m[1]), chars: text.length };
};
const search = async (query: string): Promise<Answer & { first: string }> => {
  const res = (await client.callTool({ name: "internal_search", arguments: { query, limit: K } })) as {
    content: { text?: string }[];
    structuredContent?: { results?: { path: string }[] };
  };
  const paths = (res.structuredContent?.results ?? []).map((r) => r.path);
  return { paths, listed: [], first: paths[0] ?? "", chars: (res.content ?? []).map((c) => c.text ?? "").join("\n").length };
};
const reached = (paths: string[], expect: string[]) => paths.some((p) => expect.includes(p));

/** The calls the routes may make for one need. Each runs once, and only if a route reaches it. */
function stepsFor(s: Scenario): Steps {
  const cache = new Map<string, Promise<Outcome>>();
  const once = (key: string, run: () => Promise<Outcome>) => {
    if (!cache.has(key)) cache.set(key, run());
    return cache.get(key)!;
  };
  return {
    get: () =>
      once("get", async () => {
        const r = await get(s.named);
        if (reached(r.paths, s.expect)) return { found: true, calls: 1, chars: r.chars };
        // A listing that names the page sends the agent into it: the next call.
        const listed = r.listed.find((p) => s.expect.includes(p));
        if (listed === undefined) return { found: false, calls: 1, chars: r.chars };
        const read = await get(listed);
        return { found: reached(read.paths, s.expect), calls: 2, chars: r.chars + read.chars };
      }),
    search:
      (ask: Ask): Step =>
      () =>
        once(`search:${ask}`, async () => {
          const r = await search(s[ask]);
          return { found: reached(r.paths, s.expect), first: s.expect.includes(r.first), calls: 1, chars: r.chars };
        }),
  };
}

const ROUTES: Record<Ask, Route[]> = {
  named: [
    { label: "get by name (reads the page whole)", play: (c) => [c.get] },
    { label: "get by name, then search with the name", play: (c) => [c.get, c.search("named")] },
    { label: "skill: search with the name, then read the page", play: (c) => [c.search("named")] },
  ],
  goal: [
    { label: "recognise the page's name and get it", play: (c) => [c.get] },
    { label: "skill: search as typed, then read the best title", play: (c) => [c.search("goal")] },
  ],
};

/** Run a route for one need: stop at the step that reaches the page and add up what was read. */
async function play(route: Route, steps: Steps): Promise<Outcome> {
  let calls = 0;
  let chars = 0;
  let first: boolean | undefined;
  for (const run of route.play(steps)) {
    const outcome = await run();
    calls += outcome.calls;
    chars += outcome.chars;
    first ??= outcome.first;
    if (outcome.found) return { found: true, calls, chars, first };
  }
  return { found: false, calls, chars, first };
}

// Rows follow scenario order, which is what the per-area table relies on.
const results = new Map<string, Outcome[]>();
for (const s of scenarios) {
  const steps = stepsFor(s);
  for (const ask of asks) {
    for (const route of ROUTES[ask]) {
      const key = `${ask}|${route.label}`;
      if (!results.has(key)) results.set(key, []);
      results.get(key)!.push(await play(route, steps));
    }
  }
}
await client.close();
db.close();

const rowsOf = (ask: Ask, label: string) => results.get(`${ask}|${label}`) ?? [];
const stats = (ask: Ask, label: string) => {
  const rows = rowsOf(ask, label);
  const reachedRows = rows.filter((r) => r.found);
  return {
    reached: reachedRows.length,
    calls: (reachedRows.reduce((n, r) => n + r.calls, 0) / (reachedRows.length || 1)).toFixed(2),
    chars: Math.round(reachedRows.reduce((n, r) => n + r.chars, 0) / (reachedRows.length || 1)),
  };
};
const printRoutes = (ask: Ask) => {
  console.log(`\n=== the need ${ask === "named" ? "names the page" : "is described in the agent's words"} (${scenarios.length}) ===`);
  console.log(`${"route".padEnd(50)}${"reached".padStart(9)}${"calls".padStart(7)}${"chars".padStart(8)}`);
  for (const route of ROUTES[ask]) {
    const st = stats(ask, route.label);
    console.log(`${route.label.padEnd(50)}${`${st.reached}/${scenarios.length}`.padStart(9)}${st.calls.padStart(7)}${st.chars.toLocaleString("en-US").padStart(8)}`);
  }
};
const skillRoute = (ask: Ask) => ROUTES[ask][ROUTES[ask].length - 1].label;

const meta = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "data", "meta.json"), "utf8"));
const revision = String((meta.collections ?? meta.payloads ?? {})["internal-all-the-things"] ?? "").slice(0, 7);
console.log(`\nInternal lookup eval: ${scenarios.length} needs, each asked two ways, top ${K} results, index at upstream ${revision}`);
if (scenarios.length < all.length) console.log(`skipped ${all.length - scenarios.length} need(s) whose pages are no longer in the index`);

printRoutes("named");
printRoutes("goal");

// How often the first of the five results is already the page, since the skill asks agents to read the titles before choosing.
for (const ask of asks) {
  const first = rowsOf(ask, skillRoute(ask)).filter((r) => r.first).length;
  console.log(`\nThe first of the ${K} results is an expected page for ${pct(first, scenarios.length).trim()} of the needs when searched as ${ask === "named" ? "the name" : "typed"}.`);
}

console.log("\n=== reached by the skill's route, by area ===");
console.log(`${"area".padEnd(19)}${"needs".padStart(9)}${"names it".padStart(10)}${"describes it".padStart(14)}`);
for (const area of [...new Set(scenarios.map((s) => s.area))]) {
  const inArea = scenarios.map((s) => s.area === area);
  const found = (ask: Ask) => rowsOf(ask, skillRoute(ask)).filter((r, i) => inArea[i] && r.found).length;
  const n = inArea.filter(Boolean).length;
  console.log(`${area.padEnd(19)}${String(n).padStart(9)}${`${found("named")}/${n}`.padStart(10)}${`${found("goal")}/${n}`.padStart(14)}`);
}

if (argv.includes("--misses") || argv.includes("--misses=all")) {
  const routes = (ask: Ask): [string, Outcome[]][] =>
    argv.includes("--misses=all") ? ROUTES[ask].map((route) => [route.label, rowsOf(ask, route.label)] as [string, Outcome[]]) : [[skillRoute(ask), rowsOf(ask, skillRoute(ask))] as [string, Outcome[]]];
  console.log("\n=== not reached ===");
  for (const ask of asks) {
    for (const [label, rows] of routes(ask)) {
      const missed = scenarios.filter((_, i) => !rows[i].found);
      if (missed.length === 0) continue;
      console.log(`${ask.padEnd(6)} ${label}`);
      for (const s of missed) console.log(`       ${s.id.padEnd(18)} "${s[ask]}"  wants ${s.expect[0]}`);
    }
  }
}

const worst = Math.min(...asks.map((ask) => rowsOf(ask, skillRoute(ask)).filter((r) => r.found).length / scenarios.length));
console.log(
  `\nGate: the skill's route reaches the page for ${pct(Math.round(worst * scenarios.length), scenarios.length).trim()} of the needs at worst, asked either way; it must stay at or above ${FLOOR * 100}%.`,
);
process.exit(worst >= FLOOR ? 0 : 1);
