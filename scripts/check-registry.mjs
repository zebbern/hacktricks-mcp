/**
 * Check server.json, the listing of the MCP registry, against what the
 * registry validates. Its own validator runs in the release workflow after
 * the package is already on npm, so a refusal there leaves the listing behind
 * (0.4.0: a description of 131 characters against a limit of 100). This runs
 * before, in CI. It checks the rules that are plain to check; the registry's
 * remains the judge.
 *
 * Usage: node scripts/check-registry.mjs   (exit 1 on a problem)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = JSON.parse(fs.readFileSync(path.join(ROOT, "server.json"), "utf8"));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

/** What the registry's schema says of each field: [minimum, maximum] length, and whether it must be present. */
const LENGTHS = { name: [3, 240], description: [1, 100] };

const problems = [];
for (const [field, [min, max]] of Object.entries(LENGTHS)) {
  const value = server[field];
  if (typeof value !== "string" || value.length < min) problems.push(`${field} is missing or shorter than ${min} characters`);
  else if (value.length > max) problems.push(`${field} is ${value.length} characters; the registry allows at most ${max}`);
}
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+\/[a-z0-9._-]+$/.test(server.name ?? "")) problems.push("name must be a reverse-domain name and a repository name in lower case");
if (server.repository?.source !== "github") problems.push("repository.source must be github");
if (!String(server.repository?.url ?? "").startsWith("https://github.com/")) problems.push("repository.url must be an https GitHub address");
for (const entry of server.packages ?? []) {
  if (entry.registryType !== "npm" || entry.identifier !== pkg.name) problems.push(`package ${entry.identifier} is not ${pkg.name} on npm`);
  if (entry.version !== pkg.version) problems.push(`package version ${entry.version} is not package.json's ${pkg.version}`);
  if (entry.transport?.type !== "stdio") problems.push("package transport must be stdio");
}

if (problems.length > 0) {
  console.error(`server.json would be refused by the MCP registry:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `server.json passes the registry's plain rules: name ${server.name}, description ${server.description.length} of 100 characters, package ${pkg.name}@${pkg.version}`,
);
