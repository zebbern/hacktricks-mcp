/**
 * Sync the HackTricks books (src/books.ts), the payload collections
 * (src/payloads.ts) and Internal All The Things (src/internal.ts) with
 * upstream and rebuild the search index.
 *
 * 1. Resolve each repository's default-branch SHA via `git ls-remote` (no clone needed)
 * 2. Skip the rebuild entirely if data/meta.json already matches those SHAs
 * 3. Download each book's tarball and index every .md under src/ into one
 *    database, tagged with its book, plus the permission data of a book that
 *    has it (src/permissions.ts); then index the collections
 *    (scripts/sync-payloads.ts) into the same database. In every page, the
 *    code blocks and snippets antivirus software flags become notes with the
 *    page's link (src/antivirus.ts), and a listed text that is no longer
 *    found stops the build. Writes:
 *    - data/hacktricks.db  (SQLite FTS5)
 *    - data/toc.json       (each book's SUMMARY.md tree, keyed by book id)
 *    - data/meta.json      (upstream SHAs, sync time, counts, index schema)
 *    - data/upstream.json  (upstream SHAs and index schema alone: tracked, as the
 *                          record of what a release was built from, so that a
 *                          local sync leaves it unchanged)
 */
import { extract } from "tar";
import { parse as parseYaml } from "yaml";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { BOOKS, sourceUrl, wikiUrl, type Book } from "../src/books.js";
import { assertFlaggedFound, flaggedTexts, noteFlaggedFound, withoutFlaggedTexts } from "../src/antivirus.js";
import { INDEX_SCHEMA, createDb, insertPage, insertPermissionData } from "../src/db.js";
import { cleanMarkdown, codeBlocks, extractOutline, normalizeLineEndings, pageTitle } from "../src/markdown.js";
import {
  combinationRows,
  escalationRows,
  PROVIDERS,
  riskRows,
  ruleRows,
  type CombinationRow,
  type EscalationRow,
  type RiskRow,
  type RuleRow,
} from "../src/permissions.js";
import { PAYLOAD_SOURCES } from "../src/payloads.js";
import { INTERNAL } from "../src/internal.js";
import { parseSummary, pruneToc, type TocNode } from "../src/toc.js";
import { downloadTarball, headSha } from "./download.js";
import { indexPayloadSources } from "./sync-payloads.js";

type PermissionData = { risk: RiskRow[]; combinations: CombinationRow[]; escalations: EscalationRow[]; rules: RuleRow[] };

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(PKG_ROOT, "data");
const DB_PATH = path.join(DATA_DIR, "hacktricks.db");
const META_PATH = path.join(DATA_DIR, "meta.json");
const RECORD_PATH = path.join(DATA_DIR, "upstream.json");
const TOC_PATH = path.join(DATA_DIR, "toc.json");

function walkMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMarkdown(full));
    else if (entry.isFile() && entry.name.endsWith(".md")) out.push(full);
  }
  return out;
}

/**
 * Upstream keeps "(former URL)" pages that only say where a section moved to.
 * They carry the title of the page they point to and are shorter, so they
 * outranked it; the page they point to is indexed in its own right. Longer
 * pages with that label still hold content and are kept.
 */
const REDIRECT_MAX_CHARS = 2000;

/**
 * What cleaning took out of a page that it never may. The cleaner removes
 * scaffolding only, so a heading outside code blocks, a code fence and a line
 * of prose holding a template expression (a payload, on the pages about
 * injection) must survive it, and a code block must come out as it was
 * written, character for character, its fences included. Nothing checked that
 * until 2026-11-28, when the cleaner was found to have taken 176 payload lines
 * off 15 pages and the body of the polyglot cheatsheet.
 */
export function takenByCleaning(raw: string, cleaned: string): string[] {
  const lines = (text: string) => text.split("\n");
  const headingText = (line: string) => line.replace(/^#+\s+/, "").replace(/\{\{#include[^}]*\}\}/, "").replace(/[*_`]/g, "").trim();
  /** Every heading outside code blocks, with how often it occurs. */
  const headingsOutsideCode = (text: string) => {
    const counts = new Map<string, number>();
    const ls = lines(text);
    const blocks = codeBlocks(ls);
    ls.forEach((line, i) => {
      if (blocks.some(([from, to]) => from <= i && i < to) || !/^#{1,6}\s+/.test(line)) return;
      const heading = headingText(line);
      if (heading) counts.set(heading, (counts.get(heading) ?? 0) + 1);
    });
    return counts;
  };

  const problems: string[] = [];
  const markers = (text: string) => lines(text).filter((line) => /^\s*(`{3,}|~{3,})/.test(line)).length;
  const fencesLost = markers(raw) - markers(cleaned);
  if (fencesLost !== 0) problems.push(`${Math.abs(fencesLost)} code fence marker(s)`);

  const kept = lines(cleaned).map((line) => line.trim());
  const headingsKept = headingsOutsideCode(cleaned);
  let headingsLost = 0;
  for (const [heading, count] of headingsOutsideCode(raw)) headingsLost += Math.max(0, count - (headingsKept.get(heading) ?? 0));
  if (headingsLost > 0) problems.push(`${headingsLost} heading(s)`);

  const rawLines = lines(raw);
  const blocks = codeBlocks(rawLines);
  const lostPayloads: string[] = [];
  let inComment = false;
  rawLines.forEach((line, i) => {
    if (blocks.some(([from, to]) => from <= i && i < to)) return;
    // A comment that starts a line is removed on purpose, whatever it holds.
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      return;
    }
    if (/^[ \t]*<!--/.test(line)) {
      if (!line.includes("-->")) inComment = true;
      return;
    }
    if (!/(\{\{|\{%|<!--)/.test(line) || /^\s*(\{\{#|\{%\s*(hint|endhint|embed|endembed))/.test(line)) return;
    const probe = line.replace(/\{\{#include[^}]*\}\}/g, "").replaceAll("{{#ref}}", "").replaceAll("{{#endref}}", "").trim();
    if (probe && !kept.some((keptLine) => keptLine.includes(probe))) lostPayloads.push(probe.slice(0, 80));
  });
  if (lostPayloads.length > 0) problems.push(`${lostPayloads.length} line(s) with a template expression, e.g. ${JSON.stringify(lostPayloads[0])}`);

  // Each code block of the raw page, its fences included, has to be in the
  // cleaned one as it is, so that a line added inside one is refused too.
  const changed = blocks
    .filter(([from, to]) => {
      const text = rawLines.slice(from, to).join("\n");
      return text.trim() && !cleaned.includes(text);
    })
    .map(([from]) => from + 2); // the block's first line, counted from 1
  if (changed.length > 0) problems.push(`${changed.length} code block(s) changed, the first from line ${changed[0]}`);
  return problems;
}

/** Index every page of one book into the shared database. Returns its SUMMARY.md tree, its page count and the pages cleaning damaged. */
function indexBook(book: Book, srcDir: string, db: DatabaseSync): { tree: TocNode[]; indexed: number; damaged: string[] } {
  // Parse the table of contents
  const summary = fs.readFileSync(path.join(srcDir, "SUMMARY.md"), "utf8");
  const { tree, pages } = parseSummary(summary);
  console.log(`${book.title}: SUMMARY.md lists ${pages.size} pages`);

  const files = walkMarkdown(srcDir).filter((f) => path.basename(f) !== "SUMMARY.md");
  const indexed = new Set<string>();
  const damaged: string[] = [];
  for (const file of files) {
    const rel = path.relative(srcDir, file).split(path.sep).join("/");
    const raw = normalizeLineEndings(fs.readFileSync(file, "utf8"));
    const content = cleanMarkdown(raw);
    if (content.length < 40) continue; // skip stubs
    const metaEntry = pages.get(rel);
    const title = metaEntry?.title ?? pageTitle(content, path.basename(rel, ".md"));
    if (/\(former URL\)\s*$/i.test(title) && content.length < REDIRECT_MAX_CHARS) continue;
    const taken = takenByCleaning(raw, content);
    if (taken.length > 0) damaged.push(`${rel}: ${taken.join(", ")}`);
    // A block or a snippet antivirus software flags becomes a note with the page's link (src/antivirus.ts).
    const held = withoutFlaggedTexts(content, metaEntry ? wikiUrl(book, rel) : sourceUrl(book, rel), flaggedTexts(book.id, rel));
    noteFlaggedFound(held.found);
    insertPage(db, {
      book: book.id,
      path: rel,
      title,
      category: metaEntry?.category ?? rel.split("/")[0],
      url: sourceUrl(book, rel),
      // Only the pages the table of contents lists are published on the wiki.
      wiki: metaEntry ? wikiUrl(book, rel) : "",
      outline: JSON.stringify(extractOutline(held.content)),
      content: held.content,
    });
    indexed.add(rel);
  }
  // The table of contents lists what the index holds, not what was skipped.
  return { tree: pruneToc(tree, (node) => !node.path || indexed.has(node.path)), indexed: indexed.size, damaged };
}

/**
 * Index a book's permission data for hacktricks_cloud_permissions, when the
 * book has it: src/permission-categorizations (a rated list per provider plus
 * combination rules) and src/privilege-escalation-paths (one file per
 * service). Files starting with "_" are the book's own notes and exclusions.
 * Returns the number of escalation techniques, or 0 for a book without the data.
 */
function indexPermissions(srcDir: string, db: DatabaseSync): number {
  const escalationDir = path.join(srcDir, "privilege-escalation-paths");
  if (!fs.existsSync(escalationDir)) return 0;
  const readYaml = (file: string) => parseYaml(fs.readFileSync(file, "utf8"));

  const data: PermissionData = { risk: [], combinations: [], escalations: [], rules: [] };
  for (const provider of PROVIDERS) {
    const categories = readYaml(path.join(srcDir, "permission-categorizations", `${provider}.yaml`));
    data.risk.push(...riskRows(provider, categories));
    data.combinations.push(...combinationRows(provider, categories.combinations));
    data.rules.push(...ruleRows(provider, categories.rules));

    const dir = path.join(escalationDir, provider);
    const techniques = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".yaml") && !file.startsWith("_"))
      .flatMap((file) => readYaml(path.join(dir, file)) ?? []);
    data.escalations.push(...escalationRows(provider, techniques));
  }
  insertPermissionData(db, data);
  return data.escalations.length;
}

async function main() {
  const shas = new Map(BOOKS.map((book) => [book.id, headSha(book.repository)] as const));
  for (const book of BOOKS) console.log(`${book.title} master: ${shas.get(book.id)}`);
  // The collections beside the books, by the key each has in the record.
  const collections = new Map<string, string>(PAYLOAD_SOURCES.map((source) => [source.recordKey, headSha(source.repository)] as const));
  collections.set(INTERNAL.recordKey, headSha(INTERNAL.repository, INTERNAL.branch));
  for (const source of [...PAYLOAD_SOURCES, INTERNAL]) console.log(`${source.title} ${"branch" in source ? source.branch : "master"}: ${collections.get(source.recordKey)}`);

  const prev = fs.existsSync(META_PATH) ? JSON.parse(fs.readFileSync(META_PATH, "utf8")) : null;
  if (
    prev?.schema === INDEX_SCHEMA &&
    BOOKS.every((book) => prev.books?.[book.id] === shas.get(book.id)) &&
    [...collections].every(([key, sha]) => prev.collections?.[key] === sha) &&
    fs.existsSync(DB_PATH)
  ) {
    console.log("Index already up to date — nothing to do.");
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hacktricks-"));
  try {
    // Build a fresh index, then atomically swap it in
    const tmpDb = path.join(tmp, "hacktricks.db");
    const db = createDb(tmpDb);
    const toc: Record<string, TocNode[]> = {};
    let indexed = 0;
    const damaged: string[] = [];
    for (const book of BOOKS) {
      const sha = shas.get(book.id)!;
      const tarball = path.join(tmp, `${book.id}.tar.gz`);
      await downloadTarball(book.repository, sha, tarball);
      console.log(`Extracting tarball (${(fs.statSync(tarball).size / 1e6).toFixed(1)} MB)`);
      await extract({ file: tarball, cwd: tmp });

      const srcDir = path.join(tmp, `${book.repository.split("/")[1]}-${sha}`, "src");
      if (!fs.existsSync(srcDir)) throw new Error(`Expected ${srcDir} in tarball`);
      const result = indexBook(book, srcDir, db);
      toc[book.id] = result.tree;
      indexed += result.indexed;
      damaged.push(...result.damaged);
      console.log(`${book.title}: indexed ${result.indexed} pages`);
      const techniques = indexPermissions(srcDir, db);
      if (techniques > 0) console.log(`${book.title}: indexed ${techniques} escalation techniques`);
    }
    const payloads = await indexPayloadSources(db, collections, takenByCleaning);
    damaged.push(...payloads.damaged);
    db.close();
    // Every text src/antivirus.ts lists has to be found where it is listed.
    assertFlaggedFound();
    // An index that lost more than scaffolding is not written at all.
    if (damaged.length > 0) {
      throw new Error(`Cleaning took more than scaffolding out of ${damaged.length} page(s); see src/markdown.ts:\n  ${damaged.slice(0, 12).join("\n  ")}`);
    }

    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.copyFileSync(tmpDb, DB_PATH);
    fs.writeFileSync(TOC_PATH, JSON.stringify(toc, null, 1));
    const record = { schema: INDEX_SCHEMA, books: Object.fromEntries(shas), collections: Object.fromEntries(collections) };
    fs.writeFileSync(RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);
    fs.writeFileSync(
      META_PATH,
      JSON.stringify(
        {
          ...record,
          syncedAt: new Date().toISOString(),
          pageCount: indexed,
          payloadPages: payloads.pages,
          payloadFiles: payloads.files,
          internalPages: payloads.internal,
          dbBytes: fs.statSync(DB_PATH).size,
        },
        null,
        2,
      ),
    );
    console.log(
      `Indexed ${indexed} pages, ${payloads.pages + payloads.files} payload pages and files and ${payloads.internal} cheatsheet pages -> data/hacktricks.db (${(fs.statSync(DB_PATH).size / 1e6).toFixed(1)} MB)`,
    );
  } finally {
    removeTemp(tmp);
  }
}

/**
 * Remove the folder a sync worked in, as well as it can: on Windows antivirus
 * software holds a file of a folder it has just scanned for a moment, and a
 * cleanup that fails must neither fail a sync that succeeded nor hide the
 * error of one that did not.
 */
function removeTemp(dir: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt >= 20) {
        console.error(`Could not remove ${dir} (${(err as Error).message}); it can be deleted by hand.`);
        return;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
  }
}

// Started as a script (`npm run sync`); the tests import the guard above.
const startedAsScript = (): boolean => {
  try {
    return (
      !!process.argv[1] &&
      fs.realpathSync.native(process.argv[1]).toLowerCase() === fs.realpathSync.native(fileURLToPath(import.meta.url)).toLowerCase()
    );
  } catch {
    return false;
  }
};
if (startedAsScript()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
