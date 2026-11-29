/**
 * Payload lookup eval: does an agent that follows the skill reach the file or
 * page that answers a need, and what does the route cost?
 *
 * tests/payloads.json holds realistic needs with the files or pages that
 * answer them, each written twice: `named` (the technique or folder is named,
 * as an agent that recognises the need types it) and `goal` (the need in the
 * agent's own words). The harness plays these steps against the built server
 * over stdio, so its sizes are what an agent reads:
 *
 *   get       payloads_get with the technique's name
 *   search    payloads_search with the need as written, limit 5
 *   map       payloads_topics with the need's longest telling word as filter
 *   drill     payloads_get with the folder the answer before it named
 *
 * An answer reaches the target when it names one of the expected paths. It
 * points at it when it names a folder the target lies in (its topic, or a
 * subfolder), and the drill-down into that folder is the next call: reaching
 * the target through a listing takes two calls, through a topic and its
 * subfolder three.
 *
 * The last route of each table is what the skill tells agents to do, and it
 * is the gate: it must reach the target for nearly every need, asked either
 * way. The step that names the technique assumes it names it as the
 * scenario's `named` form does; whether a live agent does is not something
 * this harness can see.
 *
 * Usage:
 *   npm run build && npm run eval:payloads       # tables
 *   npm run eval:payloads -- --misses            # what the skill's route does not reach; --misses=all, every route'
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDbReadonly, STOPWORDS } from "../src/db.js";
import { scratchCache } from "./scratch-cache.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES_PATH = path.join(PKG_ROOT, "tests", "payloads.json");
const K = 5;
/** The skill's route must reach the target for at least this share of needs, asked either way. */
const FLOOR = 0.9;
/** How many filter words the map step tries, longest first, stopping at a map that points at the target. */
const MAP_WORDS = 2;
/** Words that say what is wanted, not what it is about. */
const GENERIC = new Set("payload payload payloads list wordlist wordlists file files ready made with that when from into most common testing single".split(" "));

interface Scenario {
  id: string;
  area: string;
  /** Paths (or path prefixes, ending in a slash) that answer the need. The first is the best one. */
  expect: string[];
  /** The technique or folder is named. */
  named: string;
  /** The same need in the agent's own words. */
  goal: string;
}
type Ask = "named" | "goal";

/** What a step cost and how close it came: the target itself, or a folder it lies in. */
interface Outcome {
  /** The deepest folder of the target that the answer names: the path itself, or an ancestor of it; null for none. */
  at: string | null;
  calls: number;
  chars: number;
}
type Step = () => Promise<Outcome> | null;
interface Steps {
  get: Step;
  search: (ask: Ask) => Step;
  map: (ask: Ask) => Step;
  drill: (folder: string) => Step;
}
interface Route {
  label: string;
  play: (steps: Steps) => Step[];
}

const pct = (n: number, total: number) => `${((100 * n) / total).toFixed(0).padStart(3)}%`;
const asks: Ask[] = ["named", "goal"];

/** The deepest folder of the target an answer names: the target itself, else the longest ancestor it includes, else null. A target that ends in a slash is a folder, and naming it is naming the target. */
function pointsAt(text: string, expect: string[]): string | null {
  const hit = expect.find((target) => text.includes(target));
  if (hit) return hit;
  let best: string | null = null;
  for (const target of expect) {
    const parts = target.replace(/\/$/, "").split("/");
    const depth = parts.length;
    for (let level = 1; level <= depth; level++) {
      const folder = parts.slice(0, level).join("/");
      if (text.includes(folder) && (best === null || folder.length > best.length)) best = folder;
    }
  }
  return best;
}

const argv = process.argv.slice(2);
const db = openDbReadonly(path.join(PKG_ROOT, "data", "hacktricks.db"));
/** Whether a target, or a file under a target folder, is in the index. */
const exists = (target: string) =>
  db
    .prepare(
      `SELECT 1 FROM payload_files WHERE substr(path, 1, length(?)) = ?
       UNION ALL SELECT 1 FROM payload_pages WHERE substr(path, 1, length(?)) = ? LIMIT 1`,
    )
    .get(target, target, target, target) !== undefined;

// Upstream renames and moves files between syncs. A need whose targets are gone says nothing about lookup quality, so it is skipped rather than failed.
// --strict keeps only the best target of each need: how often a route surfaces that one file.
const keep = (targets: string[]) => (argv.includes("--strict") ? targets.slice(0, 1) : targets);
const all = (JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8")) as Scenario[]).map((s) => ({ ...s, expect: keep(s.expect) }));
const scenarios = all.filter((s) => s.expect.every(exists));

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(PKG_ROOT, "dist", "server.js")],
  stderr: "ignore",
  // The background index refresh stays off and the cache is a scratch folder: the report describes the bundled index.
  env: { ...process.env, HACKTRICKS_OFFLINE: "1", HACKTRICKS_CACHE_DIR: scratchCache("eval-payloads") } as Record<string, string>,
});
const client = new Client({ name: "eval-payloads", version: "0.0.1" });
await client.connect(transport);
// The tools are listed first, as a host lists them: the client validates a structured answer against its tool's output schema only for tools it has listed.
await client.listTools();

type Answer = { text: string; paths: string[] };
const call = async (name: string, args: Record<string, unknown>): Promise<Answer> => {
  const res = (await client.callTool({ name, arguments: args })) as {
    content: { text?: string }[];
    structuredContent?: { results?: { path: string }[]; map?: string };
  };
  // The text of an answer names the paths it found; the structured results repeat them.
  return { text: (res.content ?? []).map((c) => c.text ?? "").join("\n"), paths: (res.structuredContent?.results ?? []).map((r) => r.path) };
};
const outcome = async (answer: Answer, expect: string[], calls: number): Promise<Outcome> => ({ at: pointsAt(answer.text, expect), calls, chars: answer.text.length });

/** The need's telling words, longest first. */
const filterWords = (ask: string): string[] =>
  [...new Set(ask.toLowerCase().split(/\s+/).map((t) => t.replace(/[^\w.-]/g, "")))]
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !GENERIC.has(w))
    .sort((a, b) => b.length - a.length)
    .slice(0, MAP_WORDS);

/** The calls the routes may make for one need. Each runs once, and only if a route reaches it. */
function stepsFor(s: Scenario): Steps {
  const cache = new Map<string, Promise<Outcome>>();
  const once = (key: string, run: () => Promise<Outcome>) => {
    if (!cache.has(key)) cache.set(key, run());
    return cache.get(key)!;
  };
  const get: Step = () =>
    once("get", async () => outcome(await call("payloads_get", { target: s.named }), s.expect, 1));
  const search =
    (ask: Ask): Step =>
    () =>
      once(`search:${ask}`, async () => outcome(await call("payloads_search", { query: s[ask], limit: K }), s.expect, 1));
  const map =
    (ask: Ask): Step =>
    () => {
      const words = filterWords(s[ask]);
      if (words.length === 0) return null;
      return once(`map:${ask}`, async () => {
        let calls = 0;
        let chars = 0;
        for (const word of words) {
          const answer = await call("payloads_topics", { filter: word });
          calls++;
          chars += answer.text.length;
          // An empty map sends the agent on to the next word; one that points somewhere is read once.
          if (pointsAt(answer.text, s.expect)) return { at: pointsAt(answer.text, s.expect), calls, chars };
        }
        return { at: null, calls, chars };
      });
    };
  const drill =
    (folder: string): Step =>
    () =>
      once(`drill:${folder}`, async () => outcome(await call("payloads_get", { target: folder }), s.expect, 1));
  return { get, search, map, drill };
}

const ROUTES: Record<Ask, Route[]> = {
  named: [
    { label: "search with the name", play: (c) => [c.search("named")] },
    { label: "get by name", play: (c) => [c.get] },
    { label: "skill: get by name, then search with the name", play: (c) => [c.get, c.search("named")] },
  ],
  goal: [
    { label: "search as typed", play: (c) => [c.search("goal")] },
    { label: "map with a telling word", play: (c) => [c.map("goal")] },
    { label: "skill: search as typed, name it and get it, then the map", play: (c) => [c.search("goal"), c.get, c.map("goal")] },
  ],
};

/** An answer that points at a folder sends the agent into it, and so on into a deeper folder it names, until the target is named; at most three folders deep. */
async function drillDown(s: Scenario, steps: Steps, at: string): Promise<Outcome | null> {
  let calls = 0;
  let chars = 0;
  let folder = at;
  for (let hop = 0; hop < 3; hop++) {
    const next = await steps.drill(folder)();
    if (!next) return null;
    calls += next.calls;
    chars += next.chars;
    if (next.at && s.expect.some((target) => target === next.at)) return { at: next.at, calls, chars };
    if (!next.at || next.at.length <= folder.length) return null;
    folder = next.at;
  }
  return null;
}

/** Run a route for one need: stop at the step that reaches the target and add up what was read. */
async function play(route: Route, s: Scenario, steps: Steps): Promise<Outcome & { reached: boolean }> {
  let calls = 0;
  let chars = 0;
  for (const run of route.play(steps)) {
    const pending = run();
    if (!pending) continue;
    const outcome = await pending;
    calls += outcome.calls;
    chars += outcome.chars;
    if (outcome.at && s.expect.some((target) => target === outcome.at)) return { ...outcome, calls, chars, reached: true };
    // An answer that points at a folder sends the agent into it, which is the next call.
    const drilled = outcome.at ? await drillDown(s, steps, outcome.at) : null;
    if (drilled) return { ...drilled, calls: calls + drilled.calls, chars: chars + drilled.chars, reached: true };
  }
  return { at: null, calls, chars, reached: false };
}

// Rows follow scenario order, which is what the per-area table relies on.
const results = new Map<string, Outcome[]>();
const reachedBy = new Map<string, boolean[]>();
for (const s of scenarios) {
  const steps = stepsFor(s);
  for (const ask of asks) {
    for (const route of ROUTES[ask]) {
      const key = `${ask}|${route.label}`;
      if (!results.has(key)) results.set(key, []);
      const outcome = await play(route, s, steps);
      results.get(key)!.push(outcome);
      if (!reachedBy.has(key)) reachedBy.set(key, []);
      reachedBy.get(key)!.push(outcome.reached);
    }
  }
}
await client.close();
db.close();

const rowsOf = (ask: Ask, label: string) => results.get(`${ask}|${label}`) ?? [];
const hitsOf = (ask: Ask, label: string) => reachedBy.get(`${ask}|${label}`) ?? [];
const stats = (ask: Ask, label: string) => {
  const rows = rowsOf(ask, label);
  const hits = hitsOf(ask, label);
  const reached = rows.filter((_, i) => hits[i]);
  return {
    reached: reached.length,
    calls: (reached.reduce((n, r) => n + r.calls, 0) / (reached.length || 1)).toFixed(2),
    chars: Math.round(reached.reduce((n, r) => n + r.chars, 0) / (reached.length || 1)),
  };
};
const printRoutes = (ask: Ask) => {
  console.log(`\n=== the need ${ask === "named" ? "names the technique or folder" : "is described in the agent's words"} (${scenarios.length}) ===`);
  console.log(`${"route".padEnd(58)}${"reached".padStart(9)}${"calls".padStart(7)}${"chars".padStart(8)}`);
  for (const route of ROUTES[ask]) {
    const st = stats(ask, route.label);
    console.log(`${route.label.padEnd(58)}${`${st.reached}/${scenarios.length}`.padStart(9)}${st.calls.padStart(7)}${st.chars.toLocaleString("en-US").padStart(8)}`);
  }
};
const skillRoute = (ask: Ask) => ROUTES[ask][ROUTES[ask].length - 1].label;

const meta = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "data", "meta.json"), "utf8"));
const revision = Object.values(meta.collections ?? meta.payloads ?? {})
  .map((sha) => String(sha).slice(0, 7))
  .join(" and ");
console.log(
  `\nPayload lookup eval: ${scenarios.length} needs, each asked two ways, top ${K} results, index at upstream ${revision}`,
);
if (scenarios.length < all.length) console.log(`skipped ${all.length - scenarios.length} need(s) whose targets are no longer in the index`);

printRoutes("named");
printRoutes("goal");

console.log("\n=== reached by the skill's route, by area ===");
console.log(`${"area".padEnd(13)}${"needs".padStart(9)}${"names it".padStart(10)}${"describes it".padStart(14)}`);
for (const area of [...new Set(scenarios.map((s) => s.area))]) {
  const inArea = scenarios.map((s) => s.area === area);
  const reached = (ask: Ask) => hitsOf(ask, skillRoute(ask)).filter((hit, i) => inArea[i] && hit).length;
  const n = inArea.filter(Boolean).length;
  console.log(`${area.padEnd(13)}${String(n).padStart(9)}${`${reached("named")}/${n}`.padStart(10)}${`${reached("goal")}/${n}`.padStart(14)}`);
}

// --misses lists what the skill's route misses; --misses=all what every route does.
if (argv.includes("--misses") || argv.includes("--misses=all")) {
  const routes = (ask: Ask): [string, boolean[]][] =>
    argv.includes("--misses=all")
      ? ROUTES[ask].map((route) => [route.label, hitsOf(ask, route.label)] as [string, boolean[]])
      : [[skillRoute(ask), hitsOf(ask, skillRoute(ask))] as [string, boolean[]]];
  console.log("\n=== not reached ===");
  for (const ask of asks) {
    for (const [label, hits] of routes(ask)) {
      const missed = scenarios.filter((_, i) => !hits[i]);
      if (missed.length === 0) continue;
      console.log(`${ask.padEnd(6)} ${label}`);
      for (const s of missed) console.log(`       ${s.area.padEnd(12)} ${s.id.padEnd(24)} "${s[ask]}"`);
    }
  }
}

const worst = Math.min(...asks.map((ask) => hitsOf(ask, skillRoute(ask)).filter(Boolean).length / scenarios.length));
console.log(
  `\nGate: the skill's route reaches the target for ${pct(Math.round(worst * scenarios.length), scenarios.length).trim()} of the needs at worst, asked either way; it must stay at or above ${FLOOR * 100}%.`,
);
process.exit(worst >= FLOOR ? 0 : 1);
