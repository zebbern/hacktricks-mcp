/**
 * End-to-end tests of inputs from outside the happy path: vague page paths,
 * pasted text, oversized fields, malformed permissions and blank environment
 * settings. Each once made the built server answer with something wrong or
 * unreadable, so the answer is asserted on here. The rules are in docs/tools.md.
 * The last two checks are on the page cleaner, which once deleted payloads,
 * and on the index a server starts on, which once kept npx from updating the
 * package on Windows.
 *
 * Every check runs even after one fails, and the test fails if any did.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { flaggedIn, withoutFlaggedTexts } from "../src/antivirus.js";
import { INDEX_SCHEMA, openDbReadonly } from "../src/db.js";
import { cleanMarkdown, codeBlocks, extractCodeBlocks, extractOutline, extractSection, findHeading, withoutFootnotes } from "../src/markdown.js";
import { printCodeBlock } from "../src/reading.js";
import { startupIndex } from "../src/refresh.js";
import { scratchCache } from "./scratch-cache.js";
import { takenByCleaning } from "./sync.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(PKG_ROOT, "dist", "server.js");
const cache = scratchCache("smoke-edge");
const S = "hacktricks_search";
const P = "hacktricks_get_page";
const C = "hacktricks_cloud_permissions";
const KERBEROAST = "windows-hardening/active-directory-methodology/kerberoast.md";
const LAMBDA_PRIVESC = "pentesting-cloud/aws-security/aws-privilege-escalation/aws-lambda-privesc/README.md";
const text = (result: any): string => (result.content as { text?: string }[]).map((c) => c.text ?? "").join("\n");
const paths = (result: any): string[] => (result.structuredContent?.results ?? []).map((r: any) => r.path as string);
/** The permissions the check rates, by name: their severity. */
const risk = (result: any): Record<string, string> =>
  Object.fromEntries((result.structuredContent?.risk ?? []).map((r: any) => [r.permission as string, r.severity as string]));

/** Fail the check with what came back. */
function expect(ok: boolean, what: string, got: string): void {
  if (!ok) throw new Error(`${what}:\n${got.slice(0, 600)}`);
}

const failed: string[] = [];
async function check(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    const note = await run();
    console.log(`${label} OK${note ? ` (${note})` : ""}`);
  } catch (err) {
    failed.push(label);
    console.error(`${label} FAILED:\n${String((err as Error).message).slice(0, 900)}\n`);
  }
}

/** A server started with `env` added to this process's environment, on a scratch cache. What it prints on stderr is kept, and shown unless it is the usual start-up line. */
async function start(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    stderr: "pipe",
    env: { ...process.env, HACKTRICKS_OFFLINE: "1", HACKTRICKS_CACHE_DIR: cache, ...env } as Record<string, string>,
  });
  let stderr = "";
  transport.stderr?.on("data", (d: Buffer) => {
    const s = d.toString();
    stderr += s;
    if (!s.includes("running on stdio")) console.error("[server stderr]", s.slice(0, 500));
  });
  return { transport, stderr: () => stderr, client: new Client({ name: "smoke-edge", version: "0.0.1" }) };
}

async function main() {
  // On a Node.js without node:sqlite the executable used to die with a stack
  // trace about a missing built-in module, naming neither the package nor the
  // Node.js it needs. A preload makes the running Node.js report an older
  // version, since the oldest supported one is not at hand.
  await check("a Node.js that is too old is told what the executable needs", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "hacktricks-smoke-edge-"));
    const preload = path.join(folder, "old-node.mjs");
    fs.writeFileSync(preload, 'Object.defineProperty(process.versions, "node", { value: "20.11.1" });\n');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", pathToFileURL(preload).href, path.join(PKG_ROOT, "dist", "main.js")],
      stderr: "pipe",
      env: { ...process.env, HACKTRICKS_OFFLINE: "1" } as Record<string, string>,
    });
    let stderr = "";
    transport.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    const client = new Client({ name: "smoke-edge", version: "0.0.1" });
    const connected = await Promise.race([
      client.connect(transport).then(
        () => true,
        () => false,
      ),
      new Promise<true>((resolve) => setTimeout(() => resolve(true), 10_000)),
    ]);
    if (connected) await client.close().catch(() => {});
    fs.rmSync(folder, { recursive: true, force: true });
    expect(
      !connected && /hacktricks-mcp needs Node.js 22\.13 or newer, and this is Node\.js 20\.11\.1\. Update Node\.js and start again\./.test(stderr),
      "an old Node.js is not told what the executable needs",
      stderr.slice(0, 400),
    );
  });

  // Blank settings mean "not set": the server starts on the bundled index.
  // With the cache setting blank it uses its default cache folder, which lies
  // under one of HOME, LOCALAPPDATA and XDG_CACHE_HOME by platform, so those
  // point into scratch for this one server.
  await check("blank environment settings are taken as unset", async () => {
    const home = scratchCache("smoke-edge-home");
    const blank = await start({ HACKTRICKS_DB: "", HACKTRICKS_INDEX_URL: "   ", HACKTRICKS_CACHE_DIR: "", LOCALAPPDATA: home, XDG_CACHE_HOME: home, HOME: home });
    await blank.client.connect(blank.transport);
    const { tools } = await blank.client.listTools();
    const listed = tools.map((t) => t.name).join();
    expect(
      listed ===
        "hacktricks_search,hacktricks_get_page,hacktricks_get_toc,hacktricks_cloud_permissions,payloads_topics,payloads_get,payloads_search,internal_get,internal_search",
      "a blank HACKTRICKS_DB or HACKTRICKS_INDEX_URL kept a tool from being listed",
      listed,
    );
    // Where Windows puts its copy of the bundled index says which cache folder was used.
    const defaults = ["hacktricks-mcp/cache", "Library/Caches/hacktricks-mcp", ".cache/hacktricks-mcp"].filter((p) => fs.existsSync(path.join(home, p)));
    expect(
      process.platform !== "win32" || (defaults.length === 1 && fs.readdirSync(path.join(home, defaults[0])).some((name) => name.startsWith("index-"))),
      "with HACKTRICKS_CACHE_DIR blank, the server did not start on its default cache folder",
      `${home}: ${fs.readdirSync(home).join(", ")}`,
    );
    await blank.client.close();
  });

  // A file that is not an index is refused before the first call, and the
  // message reaches stderr although the process exits at once.
  await check("an index that cannot be read is refused at startup", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "hacktricks-smoke-edge-"));
    const notAnIndex = path.join(folder, "not-an-index.db");
    fs.writeFileSync(notAnIndex, "this is not a database");
    const bad = await start({ HACKTRICKS_DB: notAnIndex });
    const connected = await Promise.race([
      bad.client.connect(bad.transport).then(
        () => true,
        () => false,
      ),
      new Promise<true>((resolve) => setTimeout(() => resolve(true), 10_000)),
    ]);
    if (connected) await bad.client.close().catch(() => {});
    const said = bad.stderr();
    fs.rmSync(folder, { recursive: true, force: true });
    expect(
      !connected && /cannot start, the index at .* is not readable/.test(said) && /HACKTRICKS_DB must point at a HackTricks index/.test(said),
      "a HACKTRICKS_DB that is not an index was not refused with a message that says what to do",
      `connected: ${connected}\nstderr: ${said}`,
    );
  });

  const { transport, client } = await start({});
  await client.connect(transport);
// The tools are listed first, as a host lists them: the client validates a structured answer against its tool's output schema only for tools it has listed.
await client.listTools();
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<any>;

  // A page is read only for a path that names one; anything else says why.
  await check("get_page names candidates instead of reading a page it was not asked for", async () => {
    const page = async (p: string) => call(P, { path: p, outlineOnly: true });
    const read = await page("kerberoast ");
    expect(read.structuredContent?.path === KERBEROAST, "a path with a trailing space is not found", text(read));
    const readme = await page("README");
    expect(readme.structuredContent?.book === "hacktricks" && readme.structuredContent?.path === "README.md", `"README" does not read the book's own README`, text(readme));
    const none = await page("zzz-page.md");
    expect(none.isError && text(none).startsWith('No page found for "zzz-page.md"'), "a path that names no page does not say so", text(none));
    const dots = await page("..");
    expect(dots.isError && text(dots).startsWith("No page found"), `".." is not refused as a path`, text(dots));
    const everywhere = await page("e");
    expect(
      everywhere.isError && /lies in [\d,]+ of the [\d,]+ page paths, so no page was read/.test(text(everywhere)) && !text(everywhere).includes("\n"),
      "a piece that lies in most paths does not say only that",
      text(everywhere),
    );
    // "EADME" lists README.md, a path that is in both books: it must be named once.
    for (const piece of ["kerberos", "EADME"]) {
      const several = await page(piece);
      const listed = text(several).split("\n").slice(1).map((l) => l.trim()).filter((l) => !l.startsWith("..."));
      expect(
        several.isError &&
          /lies in [\d,]+ page paths, so no page was read/.test(text(several)) &&
          listed.length > 1 &&
          listed.every((l) => l.toLowerCase().includes(piece.toLowerCase())) &&
          new Set(listed).size === listed.length,
        `"${piece}" does not list the paths that share it, each once`,
        text(several),
      );
    }
  });

  // A permission and a path are split at their separators, as the pages are.
  await check("search splits permissions and paths at their separators", async () => {
    const split = await call(S, { query: "iam:PassRole lambda:CreateFunction", limit: 5 });
    expect(paths(split).includes(LAMBDA_PRIVESC), "a query of two permissions does not find the Lambda privesc page", text(split));
    const asPath = await call(S, { query: KERBEROAST, limit: 5 });
    expect(paths(asPath)[0] === KERBEROAST, "a page path as the query does not find that page first", text(asPath));
  });

  // Pasted text is searched, within limits it states, and not echoed back.
  await check("search takes pasted text without echoing it", async () => {
    const words = ["kerberoast", ...Array.from({ length: 400 }, (_, i) => `word${i}`)];
    const began = performance.now();
    const long = await call(S, { query: words.join(" "), limit: 3 });
    const ms = Math.round(performance.now() - began);
    expect(
      paths(long)[0] === KERBEROAST && text(long).includes("(Only the first 32 of 401 terms were searched.)"),
      "a query with more terms than are searched does not find the page or say so",
      text(long).slice(-300),
    );
    const megabyte = await call(S, { query: "zzqx".repeat(250_000) });
    expect(text(megabyte).length < 2_000 && text(megabyte).includes("(1,000,000 characters)"), "a query of a megabyte is echoed back", `${text(megabyte).length} chars`);
    return `${ms} ms for ${words.length} terms`;
  });

  // Permissions pasted into one entry are rated each and once, and the lists stay short.
  await check("cloud permissions takes pasted and malformed permissions", async () => {
    const glued = await call(C, { provider: "aws", permissions: ["iam:PassRole, lambda:CreateFunction"] });
    expect(risk(glued)["iam:PassRole"] === "critical" && risk(glued)["lambda:CreateFunction"] === "high", "two permissions glued into one entry are not rated each", text(glued).slice(0, 300));
    const twice = await call(C, { provider: "aws", permissions: ["iam:PassRole", "iam:PassRole"] });
    expect(Object.keys(risk(twice)).length === 1, "a permission given twice is rated twice", text(twice).slice(0, 300));
    const everything = await call(C, { provider: "aws", permissions: ["*"] });
    expect(
      everything.structuredContent?.combinations?.length === 25 &&
        everything.structuredContent?.combinationsTotal > 25 &&
        text(everything).includes("(first 25 of ") &&
        text(everything).length < 60_000,
      "a wildcard that holds every combination rule does not list 25 of them and say so",
      text(everything).split("\n").filter((l) => /Combinations held/.test(l)).join("\n"),
    );
    // "?" matches any single character, and no more than one.
    const one = await call(C, { provider: "aws", permissions: ["iam:Pass?ole"] });
    const two = await call(C, { provider: "aws", permissions: ["iam:Pass??ole"] });
    expect(
      risk(one)["iam:Pass?ole"] === "critical" && risk(two)["iam:Pass??ole"] === "not rated",
      '"?" does not match exactly one character',
      `${text(one).slice(0, 200)}\n---\n${text(two).slice(0, 200)}`,
    );
  });

  // A field far longer than any real one is refused, not echoed back or matched.
  await check("oversized fields are refused", async () => {
    for (const [name, args, limit] of [
      [P, { path: "a".repeat(60_000) }, 1_000],
      [S, { query: "kerberos", category: "x".repeat(60_000) }, 200],
      [C, { provider: "aws", permissions: ["a".repeat(10_000)] }, 500],
    ] as const) {
      const refused = await call(name, args);
      expect(refused.isError && text(refused).includes(`at most ${limit}`) && text(refused).length < 2_000, `${name} took a field of tens of thousands of characters`, text(refused).slice(0, 300));
    }
  });

  // The cleaner once took the pages on injection for templating: it removed
  // `{% ... %}` and `{{ ... }}` lines, and everything from a `<!--` to the next
  // `-->`, inside code blocks too. The polyglot cheatsheet was left with 927 of
  // its 10,277 characters. It also trimmed trailing spaces and runs of blank
  // lines on the whole page, code blocks included. First on a page with every
  // construct, then on the built index. Last, the guard that stops the sync
  // when cleaning changes a code block in any way.
  // A fenced block and an inline snippet that antivirus software flags are
  // swapped for notes with the page's link, and nothing else on the page moves
  // (src/antivirus.ts). The built index is checked by the other smoke tests.
  await check("a block and a snippet antivirus software flags become notes with the link, and the rest of the page stays as it is", async () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const link = "https://example.test/page";
    const page = ["# Upload", "", "Keep `a` and swap `b`.", "", "```bash", "listed", "```", "", "## Elsewhere", "", "```python", "x = 1", "```"].join("\n");
    const none = { blocks: new Set<string>(), spans: new Set<string>() };
    expect(withoutFlaggedTexts(page, link, none).content === page, "a page with nothing listed stays as it is", "");
    const missing = withoutFlaggedTexts(page, link, { blocks: new Set([sha("no such block")]), spans: none.spans });
    expect(missing.content === page && missing.found.length === 0, "a listed text the page does not hold is not missed silently: the page stays and nothing is found", String(missing.found.length));
    const swapped = withoutFlaggedTexts(page, link, { blocks: new Set([sha("```bash\nlisted\n```")]), spans: new Set([sha("b")]) });
    const content = swapped.content;
    expect(swapped.found.length === 2 && !content.includes("listed") && !content.includes("`b`") && content.includes("Keep `a`") && content.includes("x = 1"), "only the listed texts go", String(swapped.found.length));
    expect((content.match(/https:\/\/example\.test\/page/g) ?? []).length === 2 && content.includes('section "Upload"') && !content.includes('section "Elsewhere"'), "each note carries the link and names the section it stands in", "");
    expect(codeBlocks(content.split("\n")).length === 2 && extractCodeBlocks(content)[0]?.code.startsWith("[A bash block of 1 line is not held"), "the note is a fenced block, so a read of the code only shows that a block is missing", extractCodeBlocks(content).map((b) => b.code.slice(0, 30)).join(" | "));
    expect(extractOutline(content).map((h) => h.text).join("|") === "Upload|Elsewhere", "the outline is the same", extractOutline(content).map((h) => h.text).join("|"));
    expect(flaggedIn(content, "hacktricks", "pentesting-web/file-upload/README.md").spans === 0, "nothing of a page's list is left in it", "");
  });

  await check("the cleaner keeps payloads, warnings and tab labels, stores code as written, and removes only scaffolding", async () => {
    const page = [
      "{{#include ../banners/hacktricks-training.md}}",
      '{% hint style="warning" %}',
      "Do not use this on a network you do not own.",
      "{{#include ../banners/hacktricks-training.md}}",
      "{% endhint %}",
      "{{#tabs}}",
      '{{#tab name="vol3"}}',
      "```bash",
      "{% debug %}",
      "{{7*7}}",
      "```",
      "{{#endtab}}",
      '{{#tab name="vol2"}}',
      "```bash",
      "vol.py --profile=Win7SP1x86",
      "```",
      "{{#endtabs}}",
      "See [fast bin attack]({{#ref}}fast-bin-attack.md{{#endref}}) and {{7*7}}[7*7].",
      "```xml",
      "<!DOCTYPE a [ <!NOTATION b SYSTEM 'c'> ]><!-- d -->",
      "```",
      "<!-- a comment -->",
      "- Insert `<!--x-->` before the value.",
      "",
      "```text",
      "kept as written   ",
      "",
      "",
      "",
      "with three blank lines above   ",
    ].join("\n");
    const cleaned = cleanMarkdown(page);
    const kept = [
      "**Warning.** Do not use this on a network you do not own.",
      "**vol3**",
      "**vol2**",
      "{% debug %}",
      "{{7*7}}",
      "[fast bin attack](fast-bin-attack.md)",
      "{{7*7}}[7*7]",
      "<!DOCTYPE a [ <!NOTATION b SYSTEM 'c'> ]><!-- d -->",
      "Insert `<!--x-->` before the value.",
      // The page stops inside this block: its last line keeps its trailing spaces.
      "kept as written   \n\n\n\nwith three blank lines above   ",
    ];
    const gone = ["{{#include", "{{#tab", "{{#tabs}}", "{{#ref}}", "{% hint", "a comment -->"];
    for (const s of kept) expect(cleaned.includes(s), `the cleaner dropped ${JSON.stringify(s)}`, cleaned);
    for (const s of gone) expect(!cleaned.includes(s), `the cleaner left the scaffolding ${JSON.stringify(s)} in the page`, cleaned);
    const fine = takenByCleaning(page, cleaned);
    expect(fine.length === 0, "the sync's guard reports a page the cleaner handled well", fine.join("; "));
    const trimmed = takenByCleaning(page, cleaned.replace("with three blank lines above   ", "with three blank lines above"));
    expect(trimmed.some((problem) => problem.includes("code block(s) changed")), "a code block that lost its trailing spaces is not reported", trimmed.join("; ") || "nothing reported");
    const gutted = takenByCleaning(page, cleaned.replace("{% debug %}", ""));
    expect(gutted.some((problem) => problem.includes("code block(s) changed")), "a payload line taken out of a code block is not reported", gutted.join("; ") || "nothing reported");
    // The cleaner used to put an empty line inside every block, before its closing fence.
    expect(cleaned.includes("```bash\n{% debug %}\n{{7*7}}\n```"), "a line was added inside a code block", JSON.stringify(cleaned.slice(cleaned.indexOf("```bash"), cleaned.indexOf("```bash") + 40)));
    const padded = takenByCleaning(page, cleaned.replace("{{7*7}}\n```", "{{7*7}}\n\n```"));
    expect(padded.some((problem) => problem.includes("code block(s) changed")), "a line added inside a code block is not reported", padded.join("; ") || "nothing reported");
    // Upstream has 32 sections on this page; 4 were left when the cleaner took its payloads for templating.
    const cheatsheet = await call(P, { path: "pentesting-web/pocs-and-polygloths-cheatsheet/README.md", outlineOnly: true });
    expect((cheatsheet.structuredContent?.outline ?? []).length >= 28, "the polyglot cheatsheet has lost sections", text(cheatsheet).slice(0, 600));
  });

  // A section used to be the first heading whose text contained the name asked
  // for: "References" on a page titled "Deep Learning <sup>[[1]](#references)</sup>"
  // returned the whole page, and headings the permissions check prints with
  // single spaces were not found when the page had two. Code blocks came back
  // without the label of their tab and without their language.
  await check("a section is found by its exact name first, a name that fits several says so, and an anchor after a heading counts for nothing", async () => {
    const page = ["# Deep Learning <sup>[[1]](#references)</sup>", "", "## Theory", "", "text of the theory", "", "## References", "", "- a source", "", "## Usage", "", "first", "", "## Usage", "", "second"].join("\n");
    expect(extractSection(page, "references") === "## References\n\n- a source", "the References section is not found under a title that contains the word", String(extractSection(page, "references")));
    expect(extractSection(page, "theory") === "## Theory\n\ntext of the theory", "a section is not found by its name in another case", String(extractSection(page, "theory")));
    const spaced = "# Page\n\n## (`a` | `b`),  `c`\n\nbody\n";
    expect(extractSection(spaced, "(a | b), c") === "## (`a` | `b`),  `c`\n\nbody", "marks and double spaces in a heading count against a name given without them", String(extractSection(spaced, "(a | b), c")));
    const twice = findHeading(extractOutline(page), "usage");
    expect(twice.heading?.text === "Usage" && twice.exact && twice.sameName === 1, "a name that two headings share does not say so", JSON.stringify(twice));
    const partial = findHeading(extractOutline(page), "theor");
    expect(partial.heading?.text === "Theory" && !partial.exact && partial.sameName === 0, "a name no heading has exactly is not told apart", JSON.stringify(partial));
    expect(withoutFootnotes("Deep Learning <sup>[[1]](#references)</sup><sup>[[2]](#references)</sup>") === "Deep Learning", "footnote links are not dropped from a title", withoutFootnotes(page.split("\n")[0]));
    // The empty anchor a page puts after a heading is dropped when the heading is shown and when it is matched; a placeholder in angle brackets is content and stays.
    const anchored = [
      "# Page",
      "",
      "### `s3:PutObject`, `s3:GetObject` <a href=\"#s3putobject-s3getobject\" id=\"s3putobject-s3getobject\"></a>",
      "",
      "first",
      "",
      "### `s3:PutObject`, `s3:GetObject` (optional)",
      "",
      "second",
      "",
      "### adb install [option] `<path>`",
      "",
      "third",
    ].join("\n");
    const anchoredHeadings = extractOutline(anchored);
    expect(withoutFootnotes(anchoredHeadings[1].text) === "`s3:PutObject`, `s3:GetObject`", "the anchor is not dropped from a heading as it is shown", withoutFootnotes(anchoredHeadings[1].text));
    const withAnchor = findHeading(anchoredHeadings, "s3:PutObject, s3:GetObject");
    expect(withAnchor.heading === anchoredHeadings[1] && withAnchor.exact, "a heading with an anchor is not found by its name", JSON.stringify(withAnchor));
    const section = extractSection(anchored, "s3:PutObject, s3:GetObject") ?? "";
    expect(section.startsWith("### `s3:PutObject`, `s3:GetObject` <a") && section.endsWith("first"), "the section is not the heading's own", section);
    const placeholder = findHeading(anchoredHeadings, "adb install [option] <path>");
    const withoutPlaceholder = findHeading(anchoredHeadings, "adb install [option]");
    expect(placeholder.heading === anchoredHeadings[3] && placeholder.exact && withoutPlaceholder.heading === anchoredHeadings[3] && !withoutPlaceholder.exact, "a placeholder in angle brackets does not count as part of the name", JSON.stringify([placeholder.exact, withoutPlaceholder.exact]));
    const blocks = extractCodeBlocks(["**vol3**", "", "```Bash", "vol.py --version", "```", "", "text in between", "", "```", "plain", "```", "unclosed"].join("\n"));
    expect(blocks.length === 2 && blocks[0].language === "bash" && blocks[0].label === "vol3" && blocks[1].code === "plain" && !blocks[1].label, "a code block loses its language or the label above it", JSON.stringify(blocks));

    // Through the server: a name that fits no heading exactly is answered with a note, an exact one without.
    const outline = await call(P, { path: KERBEROAST, outlineOnly: true });
    const headings: string[] = outline.structuredContent?.outline ?? [];
    const name = (headings[2] ?? headings[0]).replace(/\(\d[\d,]+ chars.*\)$/, "").trim();
    const part = name.slice(0, 3).toLowerCase();
    const noted = await call(P, { path: KERBEROAST, section: part });
    expect(!noted.isError && text(noted).includes(`(no section is named exactly "${part}"`) && !text(noted).includes("sections of this page are named"), "a section read by a part of its name does not say so, or claims a shared name", text(noted).slice(0, 300));
    const exact = await call(P, { path: KERBEROAST, section: name });
    expect(!exact.isError && !text(exact).includes("(no section is named exactly"), "a section read by its exact name is treated as a partial one", text(exact).slice(0, 300));
    const commands = await call(P, { path: "pentesting-web/pocs-and-polygloths-cheatsheet/README.md", codeOnly: true });
    expect(!commands.isError && text(commands).includes("```bash\n"), "code blocks come back without their language", text(commands).slice(0, 300));
  });

  // Code used to be told from prose by flipping at every line of three
  // backticks. A page that shows a code block inside one, or one whose author
  // left out a closing fence, was read out of step from there on: 15 pages of
  // the books lost 39 real headings from their outlines, listed 35 comments
  // from inside code as headings, and had their code cleaned as prose. The
  // code-only read trimmed each block, so that a block indented inside a list
  // item lost the indentation of its first line. And a fence that does not
  // stand alone on its line, after a blockquote marker or a list marker, was
  // no fence at all: 77 blocks on 55 pages were left out of the code-only
  // answer, among them the commands of the chattr example below.
  await check("code is told from prose as markdown has it, and printed as the wiki shows it", async () => {
    const nested = [
      "## Before",
      "",
      "````sql",
      "select 1",
      "",
      "```sql",
      "-- a shorter fence inside",
      "```",
      "select 2",
      "````",
      "",
      "## After the block",
      "",
      "```bash",
      "ls",
      "```bash",
      "ls -la",
      "```",
      "",
      "## Later",
      "",
      "~~~yaml",
      "# not a heading",
      "~~~",
      "",
      "> ```bash",
      "> ls -la",
      "> ```",
      "",
      "- ```python",
      "  # not a heading either",
      "  ```",
      "",
      "## Last",
    ].join("\n");
    const headings = extractOutline(nested).map((h) => h.text);
    expect(JSON.stringify(headings) === JSON.stringify(["Before", "After the block", "Later", "Last"]), "headings are not told from code as markdown has it", JSON.stringify(headings));
    const blocks = extractCodeBlocks(nested);
    expect(
      blocks.length === 5 &&
        blocks[0].language === "sql" &&
        blocks[0].code === "select 1\n\n```sql\n-- a shorter fence inside\n```\nselect 2" &&
        blocks[1].code === "ls\n```bash\nls -la" &&
        blocks[2].language === "yaml" &&
        blocks[2].code === "# not a heading" &&
        blocks[3].language === "bash" &&
        blocks[3].code === "ls -la" &&
        blocks[4].language === "python" &&
        blocks[4].code === "# not a heading either",
      "a code block is not read with markdown's fence rule",
      JSON.stringify(blocks),
    );
    expect(printCodeBlock(blocks[0]) === `\`\`\`\`sql\n${blocks[0].code}\n\`\`\`\``, "a block that holds a shorter fence is not printed inside a longer one", printCodeBlock(blocks[0]));
    const cleanedNested = cleanMarkdown(nested);
    expect(takenByCleaning(nested, cleanedNested).length === 0, "the guard reports a nested block the cleaner handled well", takenByCleaning(nested, cleanedNested).join("; "));
    const listed = extractCodeBlocks("1. Run:\n   ```yaml\n   uses: a/b@v1\n   with:\n     key: x\n   ```")[0]?.code;
    expect(listed === "uses: a/b@v1\nwith:\n  key: x", "a block inside a list item does not come as the wiki shows it", JSON.stringify(listed));
    const deeper = extractCodeBlocks("```text\n> ``` one quote deeper\n```")[0]?.code;
    expect(deeper === "> ``` one quote deeper", "a fence in a deeper quote closes a block it does not belong to", JSON.stringify(deeper));

    // Through the server, on pages of the books.
    const outline = await call(P, { path: "pentesting-web/sql-injection/mssql-injection.md", outlineOnly: true });
    const listed2: string[] = outline.structuredContent?.outline ?? [];
    expect(!listed2.some((h) => /weirdly built queries|enabling xp_cmdshell/i.test(h)), "comments inside a code block are listed as sections", listed2.filter((h) => /quer|cmdshell/i.test(h)).join(" | "));
    expect(listed2.some((h) => /^References/.test(h.trim())), "the References section of a page with comments in its code is missing from its outline", listed2.slice(-4).join(" | "));
    // Which pages hold a block with a fence inside it changes with upstream, so
    // they are looked up in the index and not named here. A page whose code
    // does not fit one answer is left out: the block may be in a later slice.
    const index = openDbReadonly(path.join(PKG_ROOT, "data", "hacktricks.db"));
    const pages = index.prepare("SELECT path, book, content FROM pages").all() as { path: string; book: string; content: string }[];
    index.close();
    let nestedPages = 0;
    for (const page of pages) {
      const block = extractCodeBlocks(page.content).find((b) => /^\s*`{3,}/m.test(b.code));
      if (!block) continue;
      const answer = await call(P, { path: page.path, book: page.book, codeOnly: true });
      if (answer.structuredContent?.truncated) continue;
      expect(text(answer).includes(printCodeBlock(block)), `the code of ${page.path} does not hold its block with a fence inside as one block`, text(answer).slice(0, 300));
      nestedPages++;
    }
    const code = await call(P, { path: "windows-hardening/active-directory-methodology/bloodhound.md", codeOnly: true });
    expect(/(^|\n)rusthound-ce -d corp\.local -u svc\.collector -p 'Passw0rd!' -c All -z\n/.test(text(code)), "a block inside a list item does not come as the wiki shows it", text(code).slice(0, 300));
    const quoted = await call(P, { path: "binary-exploitation/rop-return-oriented-programing/ret2lib/ret2lib-printf-leak-arm64.md", codeOnly: true });
    expect(/(^|\n)qemu-aarch64 -L \/usr\/aarch64-linux-gnu \.\/rop-no-aslr\n/.test(text(quoted)), "commands in a blockquote are not in the code-only answer", text(quoted).slice(0, 300));
    return `${nestedPages} pages with a fence inside a block`;
  });

  // A long answer used to be cut at exactly 20,000 characters, which falls
  // inside a line nearly always and inside a code block in one cut in five
  // (148 of 676 in the books). The cut now ends a line and, as long as that
  // leaves a tenth of a slice, stands before a code block.
  await check("a long answer is cut at the end of a line, and before a code block", async () => {
    const longPage = "linux-hardening/interesting-files-permissions/linux-capabilities.md";
    const slices: string[] = [];
    let offset;
    for (let calls = 0; calls < 80; calls++) {
      const r = await call(P, offset ? { path: longPage, offset } : { path: longPage });
      const s = r.structuredContent;
      expect(!r.isError && typeof s?.content === "string", "a long page is not read in slices", text(r).slice(0, 200));
      const size = s.truncated ? s.nextOffset - (offset ?? 0) : s.content.length;
      slices.push(s.content.slice(0, size));
      if (!s.truncated) break;
      expect(s.content[size - 1] === "\n", `the slice that ends at ${s.nextOffset} ends inside a line`, JSON.stringify(s.content.slice(Math.max(0, size - 60), size)));
      expect(size >= 2_000, `a slice is shorter than a tenth of its size (${size} characters)`, "");
      offset = s.nextOffset;
    }
    const whole = slices.join("");
    expect(slices.length > 1 && !whole.includes("[TRUNCATED"), "the slices do not join into the page", `${slices.length} slices`);
    const lines = whole.split("\n");
    const starts: number[] = [];
    lines.forEach((_, i) => {
      starts[i] = i === 0 ? 0 : starts[i - 1] + lines[i - 1].length + 1;
    });
    const blocks = codeBlocks(lines);
    let begun = 0;
    for (const slice of slices.slice(0, -1)) {
      const end = begun + slice.length;
      const cutLine = starts.findIndex((start) => start >= end);
      // A block the cut line lies in, after its opening fence: the slice then ends inside code.
      const block = blocks.find(([from, to]) => from < cutLine && cutLine < to);
      expect(!(block && starts[block[0]] >= begun + 2_000), `the slice that ends at ${end} ends inside a code block that starts in it`, "");
      begun = end;
    }
  });

  // Windows does not let a file that is open be replaced. A server that
  // served the package's own index kept npx from updating the package for as
  // long as it ran: npm stopped with EBUSY on data/hacktricks.db, so the next
  // session could not start until the first was closed. Checked on a copy of
  // the package's data folder and on a scratch cache, as a server uses both.
  await check("the index a server starts on leaves the package's files replaceable", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "hacktricks-smoke-edge-"));
    const data = path.join(folder, "data");
    const files = ["meta.json", "toc.json", "hacktricks.db"];
    fs.mkdirSync(data);
    for (const name of files) fs.copyFileSync(path.join(PKG_ROOT, "data", name), path.join(data, name));
    const meta = JSON.parse(fs.readFileSync(path.join(data, "meta.json"), "utf8"));
    const DAY = 86_400_000;
    const at = (offset: number) => new Date(Date.parse(meta.syncedAt) + offset).toISOString();
    const cached = (offset: number) => path.join(folder, "cache", `index-${INDEX_SCHEMA}-${at(offset).replace(/\D/g, "")}`);
    /** A cached index, as a download or a copy leaves one. */
    const download = (offset: number) => {
      fs.mkdirSync(cached(offset), { recursive: true });
      for (const name of files) fs.copyFileSync(path.join(data, name), path.join(cached(offset), name));
      fs.writeFileSync(path.join(cached(offset), "meta.json"), JSON.stringify({ ...meta, syncedAt: at(offset) }));
    };
    const was = process.env.HACKTRICKS_CACHE_DIR;
    process.env.HACKTRICKS_CACHE_DIR = path.join(folder, "cache");
    try {
      download(-DAY); // left behind by an earlier package
      const index = startupIndex(data);
      const fromCopy = path.resolve(index.dir) === path.resolve(cached(0));
      let moved = false;
      try {
        fs.renameSync(path.join(data, "hacktricks.db"), path.join(data, "moved.db"));
        moved = true;
      } catch {
        // still in use
      } finally {
        if (moved) fs.renameSync(path.join(data, "moved.db"), path.join(data, "hacktricks.db"));
      }
      const pages = (index.db.prepare("SELECT count(*) AS n FROM pages").get() as { n: number }).n;
      index.db.close();
      expect(pages === meta.pageCount, "the index a server starts on does not hold every page of the package's", `${pages} of ${meta.pageCount}, from ${index.dir}`);
      expect(moved, "the package's database cannot be replaced while a server holds its index open", `served from ${index.dir}`);
      expect(
        fromCopy === (process.platform === "win32"),
        "the bundled index is served from a copy in the cache on Windows, and from the package elsewhere",
        `served from ${index.dir}`,
      );
      expect(!fs.existsSync(cached(-DAY)), "an index older than the one a server starts on stayed in the cache", fs.readdirSync(path.join(folder, "cache")).join(", "));
      // The copy is made once.
      const made = fromCopy ? fs.statSync(cached(0)).mtimeMs : 0;
      startupIndex(data).db.close();
      expect(!fromCopy || fs.statSync(cached(0)).mtimeMs === made, "the copy of the bundled index was made a second time", fs.readdirSync(path.join(folder, "cache")).join(", "));
      // An index an earlier run downloaded is served when it is newer, and nothing older stays.
      download(DAY);
      const newer = startupIndex(data);
      const served = path.resolve(newer.dir);
      newer.db.close();
      expect(served === path.resolve(cached(DAY)), "a downloaded index newer than the bundled one is not served", served);
      expect(
        fs.readdirSync(path.join(folder, "cache")).join(",") === path.basename(cached(DAY)),
        "indexes older than the one in use stayed in the cache",
        fs.readdirSync(path.join(folder, "cache")).join(", "),
      );
      return fromCopy ? "served from the copy" : "no copy on this platform";
    } finally {
      if (was === undefined) delete process.env.HACKTRICKS_CACHE_DIR;
      else process.env.HACKTRICKS_CACHE_DIR = was;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  await client.close();
  if (failed.length > 0) throw new Error(`Failed: ${failed.join("; ")}`);
  console.log("Edge-case smoke test passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
