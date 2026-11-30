/**
 * End-to-end tests of the payload tools over stdio: the map, a lookup by
 * name, by path and by link, the reads of a page and of a file, the two ways
 * to search, inputs from outside the happy path, an index without the payload
 * tables, and a sample of everything the collections hold read back and
 * compared with the index (scripts/payload-exhaustive.ts). The rules are in
 * docs/tools.md.
 *
 * Every check runs even after one fails, and the test fails if any did. What
 * a check prints on failure is cut short: payload text must not land in a log.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flaggedIn } from "../src/antivirus.js";
import { createDb, openDbReadonly } from "../src/db.js";
import { readEverything } from "./payload-exhaustive.js";
import { scratchCache } from "./scratch-cache.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(PKG_ROOT, "dist", "server.js");
const cache = scratchCache("smoke-payloads");
const T = "payloads_topics";
const G = "payloads_get";
const S = "payloads_search";
const text = (result: any): string => (result.content as { text?: string }[]).map((c) => c.text ?? "").join("\n");
const paths = (result: any): string[] => (result.structuredContent?.results ?? []).map((r: any) => r.path as string);
/** One file in this many is read back, besides every text file. */
const SAMPLE = 7;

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
  const client = new Client({ name: "smoke-payloads", version: "0.0.1" });
  await client.connect(transport);
// The tools are listed first, as a host lists them: the client validates a structured answer against its tool's output schema only for tools it has listed.
await client.listTools();
  return client;
}

async function main() {
  const client = await start({});
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as any;
  const db = openDbReadonly(path.join(PKG_ROOT, "data", "hacktricks.db"));
  const row = (sql: string, ...params: (string | number)[]) => db.prepare(sql).get(...params) as Record<string, any> | undefined;

  await check("the map names both collections with what each holds, and a filter narrows it", async () => {
    const whole = await call(T, {});
    const map = text(whole);
    const sources = whole.structuredContent.sources as { id: string; topics: number; files: number }[];
    expect(sources.map((s) => s.id).join() === "payloads,seclists" && sources.every((s) => s.topics > 0 && s.files > 0), "sources", sources);
    expect(/^Payloads All The Things \(revision [0-9a-f]{7}\): \d+ topics, \d+ pages, \d+ files$/m.test(map), "the first line", map.slice(0, 200));
    expect(/^SecLists \(revision [0-9a-f]{7}\): \d+ folders, [\d,]+ files$/m.test(map), "the SecLists line", map.slice(0, 200));
    expect(/^- SQL Injection \(\d+ pages, \d+ files\): /m.test(map) && /^- Web-Shells \(\d+ files(, \d+ subfolders)?\)$/m.test(map), "topics in the map", map.slice(0, 200));
    expect(map.length < 20_000, "the map is under 20,000 characters", map.length);
    const narrow = text(await call(T, { filter: "shell" }));
    expect(narrow.includes("- Web-Shells") && narrow.includes("Upload Insecure Files") && narrow.length < map.length / 4, "the filtered map", narrow.slice(0, 200));
    return `${map.length.toLocaleString("en-US")} characters, ${narrow.length.toLocaleString("en-US")} with the filter`;
  });

  await check("a topic by name lists its pages, its subfolders and the sections of its README", async () => {
    const res = await call(G, { target: "SQL Injection" });
    const out = text(res);
    expect(out.startsWith("Topic: SQL Injection\n"), "the first line", out.slice(0, 120));
    expect(out.includes("SQL Injection/README.md") && out.includes("Subfolders") && out.includes("SQL Injection/Intruder") && out.includes("Sections of SQL Injection/README.md"), "the listing", out.slice(0, 300));
    expect(res.structuredContent.kind === "topic" && res.structuredContent.pages.length === 10, "structured pages", res.structuredContent.pages?.length);
    return `${out.length.toLocaleString("en-US")} characters`;
  });

  await check("a name is found as a topic's own name, as part of one name, as a word of one description, and across words", async () => {
    const topic = async (target: string, folder: string) => {
      const res = await call(G, { target });
      expect(res.structuredContent?.kind === "topic" && res.structuredContent.path === folder, `"${target}"`, text(res).slice(0, 160));
    };
    await topic("SQL Injection", "SQL Injection");
    await topic("sql-injection", "SQL Injection");
    await topic("upload", "Upload Insecure Files");
    await topic("ssrf", "Server Side Request Forgery");
    await topic("jwt", "JSON Web Token");
    await topic("default credentials", "Passwords/Default-Credentials");
    await topic("Web-Shells", "Web-Shells");
    // "sql injection" is whole words of "SQL Injection" and not of "NoSQL Injection".
    await topic("Web-Shells/JSP", "Web-Shells/JSP");
    const both = text(await call(G, { target: "xss" }));
    expect(both.includes("Fuzzing/XSS") && both.includes("XSS Injection"), "a name two collections share", both.slice(0, 200));
    const many = text(await call(G, { target: "injection" }));
    expect(many.includes("more") && many.split("\n").length < 13, "a name many topics share lists a few and the count", many.slice(0, 200));
  });

  await check("a folder of SecLists lists its readme, its files by size and its subfolders", async () => {
    const res = await call(G, { target: "Passwords/Default-Credentials" });
    const out = text(res);
    expect(out.startsWith("Folder: Passwords/Default-Credentials\n"), "the first line", out.slice(0, 120));
    expect(out.includes("Passwords/Default-Credentials/README.md") && out.includes("Passwords/Default-Credentials/Routers"), "readme and subfolder", out.slice(0, 300));
    expect(/^  wordlist +[\d.]+ [KMG]?B  Passwords\/Default-Credentials\//m.test(out), "files by kind and size", out.slice(0, 300));
    expect(res.structuredContent.kind === "topic" && res.structuredContent.files.length > 10, "structured files", res.structuredContent.files?.length);
  });

  await check("a page is read as its outline, in one section and as its code blocks; a topic's section is its README's", async () => {
    const outline = await call(G, { target: "SQL Injection/README.md", outlineOnly: true });
    expect(text(outline).includes("Authentication Bypass") && text(outline).includes("Page is"), "the outline", text(outline).slice(0, 200));
    expect(outline.structuredContent.content === "" && outline.structuredContent.outline.length > 20, "structured outline", outline.structuredContent.outline?.length);
    const section = await call(G, { target: "SQL Injection/README.md", section: "Authentication Bypass" });
    expect(text(section).includes("## Authentication Bypass\n"), "the section", text(section).slice(0, 200));
    const byTopic = await call(G, { target: "SQL Injection", section: "Authentication Bypass" });
    expect(text(byTopic).startsWith("Topic: SQL Injection\n\n# SQL Injection\n") && text(byTopic).includes("## Authentication Bypass\n"), "a section of the topic", text(byTopic).slice(0, 200));
    const code = await call(G, { target: "SQL Injection", codeOnly: true });
    expect(text(code).startsWith("Topic: SQL Injection\n\n# SQL Injection\n") && text(code).includes("\n```"), "the code of the topic", text(code).slice(0, 200));
    const wrong = await call(G, { target: "SQL Injection/README.md", section: "No Such Section" });
    expect(wrong.isError === true && text(wrong).includes("Available sections"), "a section that is not there", text(wrong).slice(0, 200));
  });

  await check("a text file comes back as written, in one block, and slices join as the tool says", async () => {
    // The longest text file comes in more than one slice; slices join the way the tool says: each up to the offset where the next continues.
    const file = row("SELECT path, content FROM payload_files WHERE kind = 'text' ORDER BY bytes DESC LIMIT 1")!;
    const read = async (target: string): Promise<{ content: string; first: Record<string, any>; firstText: string }> => {
      let content = "";
      let first: Record<string, any> = {};
      let firstText = "";
      let args: Record<string, unknown> = { target };
      for (let i = 0; i < 20; i++) {
        const offset = (args.offset as number | undefined) ?? 0;
        const res = await call(G, args);
        const p = res.structuredContent;
        content += p.content.slice(0, (p.nextOffset ?? offset + p.content.length) - offset);
        if (i === 0) {
          first = p;
          firstText = text(res);
        }
        if (p.truncated !== true) break;
        args = { target, offset: p.nextOffset };
      }
      return { content, first, firstText };
    };
    const res = await read(file.path);
    expect(file.content.length > 20000 && res.first.truncated === true, "the longest text file comes in slices", file.content.length);
    expect(res.first.kind === "text" && res.content === file.content, "the slices join to the file", `${res.content.length} against ${file.content.length} characters`);
    expect(res.firstText.startsWith(`File: ${file.path}\n`) && res.firstText.includes("\n``"), "the block", res.firstText.slice(0, 160));
    expect(res.first.rawUrl === row("SELECT raw_url FROM payload_files WHERE path = ?", file.path)!.raw_url, "the raw link", res.first.rawUrl);
    // The longest page too.
    const page = row("SELECT path, content FROM payload_pages ORDER BY length(content) DESC LIMIT 1")!;
    expect((await read(page.path)).content === page.content, "the slices of a long page join to the page", page.path);
    // A file with a fence inside it gets a longer fence around it.
    const fenced = row("SELECT path, content FROM payload_files WHERE kind = 'text' AND content LIKE '%````%' LIMIT 1");
    if (fenced) expect(text(await call(G, { target: fenced.path })).includes("\n`````"), "a longer fence around a file with a fence in it", fenced.path);
  });

  await check("a wordlist comes back with size, first lines and link; a file that is only listed with its link", async () => {
    const list = await call(G, { target: "Directory Traversal/Intruder/dotdotpwn.txt" });
    expect(list.structuredContent.kind === "wordlist" && text(list).includes("First lines:") && text(list).includes("Download: https://raw.githubusercontent.com/"), "the wordlist", text(list).slice(0, 200));
    expect(list.structuredContent.content === undefined && list.structuredContent.lines > 1000, "no content, the lines", list.structuredContent.lines);
    const shell = await call(G, { target: "Web-Shells/JSP/simple-shell.jsp" });
    expect(shell.structuredContent.kind === "download" && shell.structuredContent.content === undefined && shell.structuredContent.rawUrl.includes("danielmiessler/SecLists/"), "a webshell is listed, not held", text(shell).slice(0, 200));
    // The same for a webshell of Payloads All The Things, however it is disguised, and for a page of server-side code.
    for (const path of ["Upload Insecure Files/Extension PHP/shell.php", "Upload Insecure Files/Extension ASP/shell.cer", "Upload Insecure Files/Configuration Apache .htaccess/.htaccess_shell", "Upload Insecure Files/Server Side Include/exec.shtml"]) {
      const res = await call(G, { target: path });
      expect(res.structuredContent.kind === "download" && res.structuredContent.content === undefined, `${path} is listed, not held`, JSON.stringify(res.structuredContent?.kind));
    }
    expect(text(await call(G, { target: "Upload Insecure Files/Extension PHP/shell.php" })).includes("Server program"), "named as what it is", "");
    // And no held text is a server program by name.
    const held = db.prepare("SELECT count(*) AS n FROM payload_files WHERE content IS NOT NULL").get() as { n: number };
    const heldPrograms = db.prepare("SELECT count(*) AS n FROM payload_files WHERE content IS NOT NULL AND (path LIKE '%shell.%' OR path LIKE '%.php' OR path LIKE '%.asp%' OR path LIKE '%.jsp%')").get() as { n: number };
    expect(heldPrograms.n === 0 && held.n > 100, "no held text is a server program", `${heldPrograms.n} of ${held.n}`);
    // The antivirus test file is listed with its link and never held.
    const every = db.prepare("SELECT count(*) AS n FROM payload_files WHERE content LIKE '%EICAR-STANDARD-ANTIVIRUS-TEST-FILE%'").get() as { n: number };
    expect(every.n === 0 && row("SELECT kind FROM payload_files WHERE path = 'Upload Insecure Files/EICAR/eicar.txt'")?.kind === "download", "the antivirus test file", every.n);
  });

  await check("a file antivirus software flags is listed with its link, and a block it flags on a page is a note with the link", async () => {
    const file = await call(G, { target: "File Inclusion/Files/phpinfolfi.py" });
    expect(file.structuredContent.kind === "download" && file.structuredContent.content === undefined, "the file is listed, not held", JSON.stringify(file.structuredContent?.kind));
    expect(text(file).includes("Text file that antivirus software flags") && text(file).includes("Download: https://raw.githubusercontent.com/swisskyrepo/PayloadsAllTheThings/"), "named as what it is, with its link", text(file).slice(0, 160));
    const pagePath = "SQL Injection/MySQL Injection.md";
    const page = row("SELECT content FROM payload_pages WHERE path = ?", pagePath) as { content: string };
    const notes = (page.content.match(/block of \d+ lines? is not held: antivirus software flags it/g) ?? []).length;
    expect(notes === 1 && flaggedIn(page.content, "payloads", pagePath).blocks === 0 && page.content.includes("/PayloadsAllTheThings/blob/"), "one block of the page is a note with its link, and no listed block is held", `${notes} notes, ${flaggedIn(page.content, "payloads", pagePath).blocks} held`);
    const code = await call(G, { target: pagePath, codeOnly: true });
    expect(text(code).includes("is not held: antivirus software flags it"), "a read of the code only says that a block is missing", "");
    return "one file, one block";
  });

  await check("a link to a file is a target, and so is a path with the collection's own name in front", async () => {
    const link = "https://github.com/swisskyrepo/PayloadsAllTheThings/blob/master/Directory%20Traversal/Intruder/deep_traversal.txt";
    expect((await call(G, { target: link })).structuredContent?.path === "Directory Traversal/Intruder/deep_traversal.txt", "a link", text(await call(G, { target: link })).slice(0, 160));
    const prefixed = await call(G, { target: "PayloadsAllTheThings/README.md" });
    expect(prefixed.structuredContent?.kind === "page" && prefixed.structuredContent.path === "README.md", "the collection's name in front", text(prefixed).slice(0, 160));
    const root = await call(G, { target: "SecLists" });
    expect(root.structuredContent?.kind === "topic" && root.structuredContent.subfolders.some((s: { path: string }) => s.path === "Passwords"), "a collection's own name is its root", text(root).slice(0, 160));
  });

  await check("what several things share is not read: the candidates are named instead", async () => {
    const readme = text(await call(G, { target: "README.md" }));
    expect(readme.includes("2 collections") && readme.includes('source="payloads"'), "README.md without its folder", readme.slice(0, 200));
    const one = await call(G, { target: "README.md", source: "seclists" });
    expect(one.structuredContent?.path === "README.md" && one.structuredContent?.source === "seclists", "with the source", text(one).slice(0, 120));
    const piece = await call(G, { target: "htaccess" });
    expect(piece.isError === true && text(piece).includes("Upload Insecure Files/Configuration Apache .htaccess/.htaccess"), "a piece of a path", text(piece).slice(0, 200));
    const none = text(await call(G, { target: "zqxjkwqz" }));
    expect(none.startsWith("No topic, folder, page or file") && none.includes("payloads_topics"), "nothing by that name", none.slice(0, 200));
    expect(text(await call(G, { target: "....." })).includes("has a letter or a digit"), "no letter or digit", text(await call(G, { target: "....." })).slice(0, 120));
  });

  await check("search ranks by terms, finds text exactly as typed with its lines, and filters by ending and by collection", async () => {
    const jwt = await call(S, { query: "jwt alg none", limit: 5 });
    expect(paths(jwt)[0] === "JSON Web Token/README.md" && paths(jwt).length === 5, "terms", paths(jwt));
    expect(text(jwt).includes('Terms "jwt", "alg", "none"'), "the terms are echoed", text(jwt).slice(0, 120));
    const exact = await call(S, { query: "{{7*7}}", match: "exact", limit: 5 });
    expect(paths(exact)[0] === "Server Side Template Injection/Intruder/ssti.fuzz" && text(exact).includes("line 2: {{7*7}}"), "exact text", text(exact).slice(0, 200));
    const listed = await call(S, { query: "jwt", match: "exact", source: "seclists", limit: 5 });
    expect(paths(listed).includes("Passwords/scraped-JWT-secrets.txt") && text(listed).includes("by name"), "exact text in a listed collection finds its file names", text(listed).slice(0, 200));
    const seclists = await call(S, { query: "directories", source: "seclists" });
    expect(paths(seclists).length > 0 && paths(seclists).every((p) => !p.includes("Injection")), "only SecLists", paths(seclists));
    const txt = await call(S, { query: "onerror", extension: ".txt" });
    expect(paths(txt).length > 0 && paths(txt).every((p) => p.endsWith(".txt")), "only .txt", paths(txt));
    // Words that say what is wanted are left out when others remain.
    expect(text(await call(S, { query: "a wordlist of usernames" })).includes('Terms "usernames"'), "the words left out", text(await call(S, { query: "a wordlist of usernames" })).slice(0, 120));
    const nothing = await call(S, { query: "zqxjkwqz" });
    expect(paths(nothing).length === 0 && text(nothing).startsWith("No page or file"), "nothing found", text(nothing).slice(0, 160));
    expect(text(await call(S, { query: "zqxjkwqz", match: "exact" })).includes("searched by its text"), "nothing found exactly", text(await call(S, { query: "zqxjkwqz", match: "exact" })).slice(0, 160));
  });

  await check("a search in the agent's words leaves out function words, ranks a row by the words it holds and not by one that repeats, and finds rows named by words too common for relevance", async () => {
    const webshell = await call(S, { query: "a php webshell", limit: 5 });
    expect(text(webshell).includes('Terms "php", "webshell"'), "function words are not terms", text(webshell).slice(0, 120));
    // With "a" a term, files with that letter in their name came first.
    expect(paths(webshell).includes("Web-Shells/laudanum-1.0/php/php-reverse-shell.php"), "a webshell of PHP among the first five", paths(webshell));
    // By text relevance alone this file loses to files that hold two of the words with "php" repeated in their names.
    const extensions = paths(await call(S, { query: "a list of php file extensions to try when an upload filter blocks php", limit: 5 }));
    expect(extensions.includes("Upload Insecure Files/Extension PHP/extensions.lst"), "the list of PHP endings among the first five", extensions);
    // "user" and "agents" are in the path of thousands of files, so they give a file no relevance of its own: these are found because both name them.
    const agents = paths(await call(S, { query: "a list of user agents", limit: 5 }));
    expect(agents.slice(0, 3).every((p) => p.startsWith("Fuzzing/User-Agents/")), "lists of user agents first", agents);
  });

  await check("a search with the name of a technique puts its page first, ahead of the files of its folder", async () => {
    // Text relevance is not on one scale for pages and files: an image of the folder came ahead of the page called Web Sockets.
    const sockets = paths(await call(S, { query: "Web Sockets", limit: 5 }));
    expect(sockets[0] === "Web Sockets/README.md", "the page named after every term is first", sockets);
    const prompt = paths(await call(S, { query: "Prompt Injection", limit: 5 }));
    expect(prompt[0] === "Prompt Injection/README.md", "another such page is first", prompt);
  });

  await check("inputs from outside the happy path are refused at the schema or answered without a crash", async () => {
    const long = await call(G, { target: "x".repeat(501) });
    expect(long.isError === true && !long.structuredContent, "a target of 501 characters", text(long).slice(0, 120));
    expect((await call(S, { query: "x".repeat(501) })).isError === true, "a query of 501 characters", "");
    expect((await call(S, { query: "" })).isError === true, "an empty query", "");
    expect((await call(S, { query: "a", limit: 26 })).isError === true, "a limit over 25", "");
    expect((await call(T, { filter: "x".repeat(201) })).isError === true, "a filter of 201 characters", "");
    expect((await call(G, { target: "SQL Injection", offset: -1 })).isError === true, "a negative offset", "");
    expect((await call(S, { query: "a", extension: "../../etc/passwd" })).isError !== true, "an ending with path separators is only a filter", "");
    const blank = text(await call(G, { target: " " }));
    expect(blank.includes("Pass a topic name"), "a blank target", blank.slice(0, 120));
    expect(text(await call(G, { target: "SQL Injection/Intruder/payloads-sql-blind-MSSQL-INSERT", offset: 99999 })).includes("Nothing left to read"), "an offset past the end", "");
    const pasted = await call(S, { query: Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ") });
    expect(pasted.isError !== true && text(pasted).includes("Only the first 32 of 40 terms were searched"), "pasted text: only the first terms are searched", text(pasted).slice(0, 160));
  });

  await check(`everything the collections hold reads back as the index holds it (every page, every text file, one file in ${SAMPLE}, every topic by name)`, async () => {
    const all = await readEverything(client, db, SAMPLE);
    expect(all.problems.length === 0, `${all.problems.length} differ, the first: ${all.problems.slice(0, 5).join(" | ")}`, "");
    return `${all.pages} pages, ${all.files} files, ${all.topics} topic names, ${(all.chars / 1e6).toFixed(1)} million characters read`;
  });
  await client.close();
  db.close();

  await check("an index without the payload tables is answered with what to do, and the HackTricks tools still work on it", async () => {
    const folder = fs.mkdtempSync(path.join(cache, "old-index-"));
    const file = path.join(folder, "hacktricks.db");
    const old = createDb(file);
    // The tables of the layout before the payload collections existed.
    for (const name of ["payload_pages_fts", "payload_pages", "payload_files_fts", "payload_files", "payload_topics"]) old.exec(`DROP TABLE ${name}`);
    old.exec("INSERT INTO pages (book, path, title, content) VALUES ('hacktricks', 'a.md', 'A', 'x')");
    old.close();
    const oldClient = await start({ HACKTRICKS_DB: file });
    const topics = await oldClient.callTool({ name: T, arguments: {} });
    expect(topics.isError === true && text(topics).includes("no payload collections") && text(topics).includes("npx -y @zebbern/hacktricks-mcp@latest"), "the map", text(topics).slice(0, 200));
    expect((await oldClient.callTool({ name: G, arguments: { target: "SQL Injection" } })).isError === true, "a lookup", "");
    expect((await oldClient.callTool({ name: S, arguments: { query: "jwt" } })).isError === true, "a search", "");
    const search = await oldClient.callTool({ name: "hacktricks_search", arguments: { query: "anything" } });
    expect(search.isError !== true && text(search).includes("No HackTricks pages matched"), "the HackTricks search on the old index", text(search).slice(0, 160));
    await oldClient.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  if (failed.length > 0) {
    console.error(`\n${failed.length} of the payload checks failed: ${failed.join("; ")}`);
    process.exit(1);
  }
  console.log("\nAll payload checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
