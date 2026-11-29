/**
 * End-to-end tests of the internal tools over stdio: the map, a page by its
 * title, by words of it, by a link and by its path, a folder by its name,
 * names that fit several pages or none, the reads of a page and its slices,
 * both ways to search, inputs from outside the happy path, an index without
 * the collection, and every page of the collection read back and compared
 * with the index (scripts/internal-exhaustive.ts). The rules are in
 * docs/tools.md.
 *
 * Every check runs even after one fails, and the test fails if any did. What
 * a check prints when it fails is cut short, the first lines of an answer at
 * most: antivirus software flags a file that holds a reverse shell.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FLAGGED_BLOCKS, flaggedIn } from "../src/antivirus.js";
import { createDb, openDbReadonly } from "../src/db.js";
import { SLICE } from "../src/reading.js";
import { readInternalEverything } from "./internal-exhaustive.js";
import { scratchCache } from "./scratch-cache.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(PKG_ROOT, "dist", "server.js");
const cache = scratchCache("smoke-internal");
const G = "internal_get";
const S = "internal_search";
/** What a call gives back that the test looks at. */
type Answer = { isError?: boolean; structuredContent?: Record<string, any>; content: { text?: string }[] };
const text = (result: Answer): string => (result.content ?? []).map((c) => c.text ?? "").join("\n");
const paths = (result: Answer): string[] => (result.structuredContent?.results ?? []).map((r: any) => r.path as string);

/** Fail the check with what came back. */
function expect(ok: boolean, what: string, got: unknown): void {
  if (!ok) throw new Error(`${what}:\n${String(typeof got === "string" ? got : JSON.stringify(got)).replace(/\s+/g, " ").slice(0, 240)}`);
}

const failed: string[] = [];
async function check(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    const note = await run();
    console.log(`${label} OK${note ? ` (${note})` : ""}`);
  } catch (err) {
    failed.push(label);
    console.error(`${label} FAILED:\n${String((err as Error).message).slice(0, 400)}\n`);
  }
}

/** A server started with `env` added to this process's environment, on a scratch cache. */
async function start(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    stderr: "ignore",
    env: { ...process.env, HACKTRICKS_OFFLINE: "1", HACKTRICKS_CACHE_DIR: cache, ...env } as Record<string, string>,
  });
  const client = new Client({ name: "smoke-internal", version: "0.0.1" });
  await client.connect(transport);
  return client;
}

/** internal_get with its slices joined as the tool says to; the structured content is that of the first slice. */
async function readJoined(client: Client, args: Record<string, unknown>): Promise<{ content: string; structured: Record<string, any>; slices: number }> {
  let structured: Record<string, any> = {};
  let content = "";
  let slices = 0;
  for (; slices < 40; slices++) {
    const offset = (args.offset as number | undefined) ?? 0;
    const res = (await client.callTool({ name: G, arguments: args })) as Answer;
    const p = res.structuredContent ?? {};
    if (slices === 0) structured = p;
    content += p.content.slice(0, (p.nextOffset ?? offset + p.content.length) - offset);
    if (p.truncated !== true) break;
    args = { target: args.target, offset: p.nextOffset };
  }
  return { content, structured, slices: slices + 1 };
}

async function main() {
  const client = await start({});
  // The tools are listed first, as a host lists them: the client validates a structured answer against its tool's output schema only for tools it has listed.
  await client.listTools();
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Answer;
  const db = openDbReadonly(path.join(PKG_ROOT, "data", "hacktricks.db"));
  const row = (sql: string, ...params: (string | number)[]) => db.prepare(sql).get(...params) as Record<string, any> | undefined;
  const count = (sql: string, ...params: (string | number)[]) => (row(sql, ...params)?.n as number) ?? 0;
  const pages = count("SELECT count(*) AS n FROM internal_pages");

  await check("the map lists every area with its folders and pages by title, and no path to copy", async () => {
    const res = await call(G, {});
    const map = text(res);
    const s = res.structuredContent ?? {};
    expect(s.kind === "map" && /^Internal All The Things at [0-9a-f]{7}: \d+ pages in \d+ areas\./.test(map), "the first line", map.slice(0, 200));
    expect(/^active-directory: \d+ pages$/m.test(map) && /^  aws: \d+ pages$/m.test(map) && map.includes("- Reverse Shell Cheat Sheet ("), "areas, folders and pages", map.slice(0, 300));
    expect(!map.includes(".md)"), "no path in the map", map.includes(".md)"));
    expect(s.pages.length === pages && s.folders.length > 10, "structured pages and folders", `${s.pages?.length} of ${pages}; ${s.folders?.length} folders`);
    return `${map.length.toLocaleString("en-US")} characters, ${s.pages.length} pages`;
  });

  await check("a page is found by its title, by words of its title, by a link and by its path", async () => {
    const page = async (target: string, file: string) => {
      const res = await call(G, { target });
      expect(res.structuredContent?.kind === "page" && res.structuredContent.path === file, `"${target}"`, text(res).slice(0, 160));
    };
    await page("Reverse Shell Cheat Sheet", "cheatsheets/shell-reverse-cheatsheet.md");
    await page("reverse shell", "cheatsheets/shell-reverse-cheatsheet.md");
    await page("amsi bypass", "redteam/evasion/windows-amsi-bypass.md");
    await page("esc8", "active-directory/ad-adcs-esc08.md");
    await page("S3 Buckets", "cloud/aws/aws-s3-bucket.md");
    await page("rodc", "active-directory/ad-adds-rodc.md");
    await page("cheatsheets/shell-bind-cheatsheet.md", "cheatsheets/shell-bind-cheatsheet.md");
    await page("https://swisskyrepo.github.io/InternalAllTheThings/cloud/aws/aws-iam/", "cloud/aws/aws-iam.md");
    const first = await call(G, { target: "Cobalt Strike" });
    const s = first.structuredContent ?? {};
    expect(text(first).startsWith("# Cobalt Strike\nhttps://swisskyrepo.github.io/InternalAllTheThings/command-control/cobalt-strike/\n\n"), "the first lines name the page and where a human reads it", text(first).slice(0, 160));
    expect(String(s.sourceUrl).includes("/blob/") && String(s.sourceUrl).endsWith("/docs/command-control/cobalt-strike.md"), "the source link at the commit", s.sourceUrl);
  });

  await check("a folder or an area by its name lists its pages; a folder comes before the titles that contain its word", async () => {
    const aws = await call(G, { target: "aws" });
    expect(aws.structuredContent?.kind === "folder" && aws.structuredContent?.path === "cloud/aws" && aws.structuredContent?.pages?.some((p: any) => p.path === "cloud/aws/aws-s3-bucket.md"), "aws is the folder", text(aws).slice(0, 200));
    const devops = await call(G, { target: "devops" });
    expect(devops.structuredContent?.path === "devops" && devops.structuredContent?.pages?.length === count("SELECT count(*) AS n FROM internal_pages WHERE folder = 'devops'"), "devops is the folder of CI/CD pages, not the Azure DevOps page", text(devops).slice(0, 200));
    const docker = await call(G, { target: "docker" });
    expect(docker.structuredContent?.kind === "page", "an exact title is a page", text(docker).slice(0, 120));
    // An area that holds only subfolders is listed by its name, with the pages under it counted.
    for (const area of ["cloud", "redteam"]) {
      const listed = await call(G, { target: area });
      const subfolders = count("SELECT count(DISTINCT folder) AS n FROM internal_pages WHERE folder LIKE ? AND folder != ?", `${area}/%`, area);
      const under = count("SELECT count(*) AS n FROM internal_pages WHERE area = ?", area);
      expect(
        listed.structuredContent?.kind === "folder" && listed.structuredContent?.path === area && listed.structuredContent?.folders?.length === subfolders && text(listed).includes(`: ${under.toLocaleString("en-US")} pages of`),
        `"${area}" lists its ${subfolders} subfolders`,
        text(listed).slice(0, 200),
      );
    }
    const path2 = await call(G, { target: "redteam/evasion" });
    expect(path2.structuredContent?.path === "redteam/evasion" && path2.structuredContent?.pages?.length === count("SELECT count(*) AS n FROM internal_pages WHERE folder = 'redteam/evasion'"), "a folder by its path", text(path2).slice(0, 200));
  });

  await check("a name several pages fit lists them, by title or by file name; a name none has points at the pages that hold its words", async () => {
    const several = await call(G, { target: "linux" });
    expect(several.isError === true && text(several).includes("fits 4 pages") && text(several).includes("Linux - Evasion") && text(several).includes("[redteam/evasion/linux-evasion.md]"), "four pages fit 'linux'", text(several).slice(0, 240));
    const none = await call(G, { target: "gpo" });
    expect(none.isError === true && text(none).startsWith('No page or folder of Internal All The Things is named "gpo"') && text(none).includes("active-directory/ad-adds-group-policy-objects.md"), "'gpo' points at the Group Policy Objects page", text(none).slice(0, 240));
    const nothing = await call(G, { target: "zqxjkwqz" });
    expect(text(nothing).includes("and none holds its words") && text(nothing).includes("hacktricks_search"), "nothing by that name says where else to look", text(nothing).slice(0, 240));
    // A word that names one page by its title and another by the name of its file names none of them for reading. "edr" used to read "Elastic EDR" and say nothing of edr-bypass.md.
    const edr = await call(G, { target: "edr" });
    expect(
      edr.isError === true && text(edr).includes('"edr" fits 2 pages') && text(edr).includes("Elastic EDR  [redteam/evasion/elastic-edr.md]") && text(edr).includes("Endpoint Detection and Response  [redteam/evasion/edr-bypass.md]  (its file is named after the word)"),
      "a word shared by a title and a file name lists both",
      text(edr).slice(0, 400),
    );
    const iam = await call(G, { target: "iam" });
    expect(iam.isError === true && text(iam).includes("Azure AD - IAM") && text(iam).includes("AWS - Identity & Access Management"), "a word of one title and of another file's name lists both", text(iam).slice(0, 300));
    expect((await call(G, { target: "rodc" })).structuredContent?.path === "active-directory/ad-adds-rodc.md", "a word that only one file is named after is still read", "");
    expect((await call(G, { target: "phishing" })).structuredContent?.path === "redteam/access/phishing.md", "a page titled with the word itself is still read", "");
  });

  await check("a page is read as its outline, in one section and as its code blocks; the slices of a long page join", async () => {
    const outline = await call(G, { target: "esc1", outlineOnly: true });
    expect(outline.structuredContent?.kind === "page" && outline.structuredContent?.content === "" && outline.structuredContent?.outline?.length >= 2, "the outline", text(outline).slice(0, 200));
    const section = await call(G, { target: "esc1", section: "References" });
    expect(text(section).includes("## References"), "a section", text(section).slice(0, 120));
    const wrong = await call(G, { target: "esc1", section: "No Such Section" });
    expect(wrong.isError === true && text(wrong).includes("Available sections"), "a section that is not there", text(wrong).slice(0, 160));
    const code = await call(G, { target: "esc1", codeOnly: true });
    expect(text(code).includes("\n```") && text(code).startsWith("# Active Directory - Certificate ESC1\n"), "its code blocks", text(code).slice(0, 120));
    // The longest page comes in slices that join to what the index holds. A slice ends before a code block rather than inside one.
    const longest = row("SELECT path, content FROM internal_pages ORDER BY length(content) DESC LIMIT 1") as { path: string; content: string };
    const first = await call(G, { target: longest.path });
    const cut = first.structuredContent?.nextOffset;
    expect(first.structuredContent?.truncated === true && cut > SLICE / 10 && cut <= SLICE, "a long page is cut between blocks", cut);
    const joined = await readJoined(client, { target: longest.path });
    expect(joined.slices > 1 && joined.content === longest.content, "the slices join to the page", `${joined.slices} slices, ${joined.content.length} against ${longest.content.length} characters`);
    const past = await call(G, { target: longest.path, offset: 999_999 });
    expect(text(past).includes("Nothing left to read"), "an offset past the end", text(past).slice(0, 120));
    return `${longest.content.length.toLocaleString("en-US")} characters in ${joined.slices} slices`;
  });

  await check("a page stored upstream with Windows line endings keeps its code blocks", async () => {
    const bind = await call(G, { target: "bind shell", codeOnly: true });
    const blocks = (text(bind).match(/\n```\w*\n/g) ?? []).length;
    expect(blocks >= 8, "the bind shell cheatsheet's code blocks", `${blocks} blocks`);
    const stored = count("SELECT count(*) AS n FROM internal_pages WHERE content LIKE '%' || char(13) || '%'");
    expect(stored === 0, "no page is stored with a carriage return", stored);
    return `${blocks} blocks`;
  });

  await check("search ranks by terms, finds text exactly as typed with its lines, and says what it searched", async () => {
    const relay = await call(S, { query: "ntlm relay" });
    expect(paths(relay)[0] === "active-directory/internal-relay-ntlm.md" && text(relay).includes('Terms "ntlm", "relay" in Internal All The Things:'), "terms", text(relay).slice(0, 200));
    const rodc = await call(S, { query: "extract credentials from a read only domain controller" });
    expect(paths(rodc)[0] === "active-directory/ad-adds-rodc.md", "a page whose title carries the words comes first", paths(rodc).slice(0, 2));
    const exact = await call(S, { query: "AmsiScanBuffer", match: "exact", limit: 3 });
    const found: { path: string; line?: number; snippet: string }[] = exact.structuredContent?.results ?? [];
    expect(found.length === 2 && paths(exact).includes("redteam/evasion/windows-amsi-bypass.md") && text(exact).includes('Exact text "AmsiScanBuffer": 2 pages hold it.'), "which pages hold the text", text(exact).slice(0, 200));
    expect(found.every((h) => typeof h.line === "number" && h.line > 0 && /^\d+: .*AmsiScanBuffer/m.test(h.snippet)), "its lines, with the line they are on", found.map((h) => [h.path, h.line, h.snippet.length]));
    const one = await call(S, { query: "kerberoasting", limit: 1 });
    expect(paths(one).length === 1 && paths(one)[0] === "active-directory/ad-roasting-kerberoasting.md", "the limit", paths(one));
    const nothing = await call(S, { query: "zqxjkwqz" });
    expect(paths(nothing).length === 0 && text(nothing).startsWith("No page of Internal All The Things matched"), "nothing found", text(nothing).slice(0, 120));
    const pasted = await call(S, { query: Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ") });
    expect(pasted.isError !== true && text(pasted).includes("Only the first 32 of 40 terms were searched"), "pasted text: only the first terms are searched", text(pasted).slice(0, 160));
  });

  await check("the code blocks antivirus software flags are notes with the link, and the rest of the page is as it was", async () => {
    const path = "redteam/evasion/windows-amsi-bypass.md";
    const page = row("SELECT content FROM internal_pages WHERE path = ?", path) as { content: string };
    const notes = (page.content.match(/block of \d+ lines? is not held: antivirus software flags it/g) ?? []).length;
    expect(notes === FLAGGED_BLOCKS.filter((f) => f.path === path).length && flaggedIn(page.content, "internal", path).blocks === 0, "one note per listed block, and no listed block held", `${notes} notes, ${flaggedIn(page.content, "internal", path).blocks} held`);
    expect(page.content.includes("https://swisskyrepo.github.io/InternalAllTheThings/redteam/evasion/windows-amsi-bypass/"), "the link is the page on its site", "");
    // A read of the code only comes in slices here; the first says at least once that a block is missing.
    const code = await call(G, { target: "windows amsi bypass", codeOnly: true });
    expect(text(code).includes("is not held: antivirus software flags it"), "a read of the code only says that a block is missing", text(code).length);
    expect((await call(G, { target: path, codeOnly: true })).structuredContent?.path === path, "found by its path too", "");
    return `${notes} blocks swapped for notes`;
  });

  await check("inputs from outside the happy path are refused at the schema or answered without a crash", async () => {
    expect((await call(G, { target: "x".repeat(301) })).isError === true, "a target of 301 characters", "");
    expect((await call(G, { section: "x".repeat(301) })).isError === true, "a section of 301 characters", "");
    expect((await call(G, { target: " " })).structuredContent?.kind === "map", "a blank target is the map", "");
    expect((await call(G, { target: "....." })).structuredContent?.kind === "map", "a target without a letter or a digit is the map", "");
    expect((await call(S, { query: "" })).isError === true, "an empty query", "");
    expect((await call(S, { query: "x".repeat(501) })).isError === true, "a query of 501 characters", "");
    expect((await call(S, { query: "a", limit: 26 })).isError === true, "a limit over 25", "");
    expect((await call(S, { query: "a", match: "nope" } as any)).isError === true, "a match that is not one", "");
  });

  await check("everything the collection holds reads back as the index holds it (every page, every title, every folder)", async () => {
    const all = await readInternalEverything(client, db);
    expect(all.problems.length === 0, `${all.problems.length} differ, the first: ${all.problems.slice(0, 5).join(" | ")}`, "");
    return `${all.pages} pages, ${all.titles} titles, ${all.folders} folders, ${(all.chars / 1e6).toFixed(1)} million characters read`;
  });
  await client.close();
  db.close();

  await check("an index without the collection is answered with what to do, and the other tools still work on it", async () => {
    const folder = fs.mkdtempSync(path.join(cache, "old-index-"));
    const file = path.join(folder, "hacktricks.db");
    const old = createDb(file);
    // The tables of the layout before the collection existed.
    for (const name of ["internal_pages_fts", "internal_pages"]) old.exec(`DROP TABLE ${name}`);
    old.exec("INSERT INTO pages (book, path, title, content) VALUES ('hacktricks', 'a.md', 'A', 'x')");
    old.close();
    const oldClient = await start({ HACKTRICKS_DB: file });
    const oldCall = async (name: string, args: Record<string, unknown>) => (await oldClient.callTool({ name, arguments: args })) as Answer;
    const got = await oldCall(G, { target: "reverse shell" });
    expect(got.isError === true && text(got).includes("no Internal All The Things") && text(got).includes("npx -y @zebbern/hacktricks-mcp@latest"), "a lookup", text(got).slice(0, 200));
    expect((await oldCall(S, { query: "shell" })).isError === true, "a search", "");
    expect((await oldCall("payloads_topics", {})).isError !== true, "the payload tools still answer on it", "");
    const search = await oldCall("hacktricks_search", { query: "anything" });
    expect(search.isError !== true && text(search).includes("No HackTricks pages matched"), "the HackTricks search on the old index", text(search).slice(0, 160));
    await oldClient.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  if (failed.length > 0) {
    console.error(`\n${failed.length} of the internal checks failed: ${failed.join("; ")}`);
    process.exit(1);
  }
  console.log("\nAll internal checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
