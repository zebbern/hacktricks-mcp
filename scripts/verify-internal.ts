/**
 * Read every page of Internal All The Things through the tools, whole, as
 * its outline, as its code blocks, by its title and by its path, and every
 * folder by its name, and compare with the index
 * (scripts/internal-exhaustive.ts). The smoke test reads a sample; this
 * reads all of it, for a check after a release. Prints counts and the paths
 * of what differs, never page text.
 *
 * Usage: npm run build && npm run verify:internal
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDbReadonly } from "../src/db.js";
import { readInternalEverything } from "./internal-exhaustive.js";
import { scratchCache } from "./scratch-cache.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(PKG_ROOT, "dist", "server.js")],
  stderr: "ignore",
  env: { ...process.env, HACKTRICKS_OFFLINE: "1", HACKTRICKS_CACHE_DIR: scratchCache("verify-internal") } as Record<string, string>,
});
const client = new Client({ name: "verify-internal", version: "0.0.1" });
await client.connect(transport);
// The tools are listed first, as a host lists them: the client validates a structured answer against its tool's output schema only for tools it has listed.
await client.listTools();
const db = openDbReadonly(path.join(PKG_ROOT, "data", "hacktricks.db"));
const all = await readInternalEverything(client, db);
await client.close();
db.close();

console.log(
  `Read ${all.pages} pages (whole, as code and as their outline), ${all.titles} titles and ${all.folders} folder names through the tools: ${(all.chars / 1e6).toFixed(1)} million characters.`,
);
if (all.problems.length > 0) {
  console.error(`${all.problems.length} differ from the index; the first 20:`);
  for (const problem of all.problems.slice(0, 20)) console.error(`  ${problem}`);
  process.exit(1);
}
console.log("Everything reads back as the index holds it.");
process.exit(0);
