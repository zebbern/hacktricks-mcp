/**
 * The table of Internal All The Things in the index: what the sync script
 * writes (scripts/sync-payloads.ts) and the lookups the internal_* tools
 * answer (src/internal-tools.ts). The table is defined with the rest of the
 * layout (src/db.ts).
 */
import type { DatabaseSync } from "node:sqlite";
import { internalLink } from "./internal.js";
import { nameKey } from "./payloads.js";
import { MAX_TERMS, searchTerms } from "./db.js";
import { occurrences, payloadTerms, quote, type ExactLine } from "./payloads-db.js";

export interface InternalPageRow {
  page_id: number;
  /** Under docs/, e.g. cheatsheets/shell-reverse-cheatsheet.md. */
  path: string;
  title: string;
  /** Its top-level folder. */
  area: string;
  /** The folder it lies in; empty at the root. */
  folder: string;
  summary: string;
  outline: string;
  content: string;
  /** The page on the rendered site. */
  url: string;
  /** Its markdown on GitHub, at the commit the index holds. */
  source: string;
}

export function insertInternalPages(db: DatabaseSync, rows: Omit<InternalPageRow, "page_id">[]): void {
  db.exec("BEGIN");
  try {
    const insert = db.prepare(
      `INSERT INTO internal_pages (path, title, area, folder, summary, outline, content, url, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) insert.run(row.path, row.title, row.area, row.folder, row.summary, row.outline, row.content, row.url, row.source);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Whether the index has the collection: one built before layout 9 has none. */
export function hasInternal(db: DatabaseSync): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'internal_pages'").get();
}

export interface InternalFolder {
  /** The folder's path; empty at the root. */
  folder: string;
  area: string;
  /** Pages that lie directly in it. */
  pages: number;
  chars: number;
}

/** Every folder with what it holds directly, in reading order. */
export function internalFolders(db: DatabaseSync): InternalFolder[] {
  return db
    .prepare(
      `SELECT folder, area, count(*) AS pages, sum(length(content)) AS chars
       FROM internal_pages GROUP BY folder, area ORDER BY lower(area), lower(folder)`,
    )
    .all() as unknown as InternalFolder[];
}

/** The pages that lie directly in a folder, by path. */
export function internalPagesIn(db: DatabaseSync, folder: string): { path: string; title: string; chars: number }[] {
  return db
    .prepare("SELECT path, title, length(content) AS chars FROM internal_pages WHERE folder = ? ORDER BY lower(path)")
    .all(folder) as unknown as { path: string; title: string; chars: number }[];
}

/** How a target names no page, several, a folder, or one. */
export type InternalLookup =
  | { kind: "page"; page: InternalPageRow }
  /** `folder` is the folder to list; the empty folder is the whole map. */
  | { kind: "folder"; folder: string }
  /** The pages a name fits, when it fits more than one: by its title, or by the name of its file. */
  | { kind: "several"; titles: { title: string; path: string; by: "title" | "file" }[] }
  | { kind: "none" };

const words = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
/** The words of a page's file name, without its ending and its folders. */
const fileWords = (pagePath: string): string[] => words(pagePath.split("/").pop()?.replace(/\.md$/i, "") ?? "");

/**
 * What a target names, in this order:
 *
 * 1. A link to a page or a folder of the site or the repository.
 * 2. The path of a page (with or without `.md` and `docs/`), then of a folder.
 * 3. A page's title as it is ("Cobalt Strike", "Mimikatz").
 * 4. An area by its name ("cloud", "redteam"), then a folder by the last
 *    name of its path, when only one has it ("aws", "azure", "evasion").
 * 5. The pages whose title has every word of the target as a whole word
 *    ("reverse shell", "amsi bypass", "ESC8"), and the pages whose file is
 *    named after every word of it ("rodc", "gmsa", "aws iam": the file's
 *    name says it where the title spells it out). One is read; several are
 *    listed, whichever way they are named. "edr" is a word of the title
 *    "Elastic EDR" and of the name of `edr-bypass.md`, whose title spells
 *    it out, and reading the first of the two said nothing of the second.
 *
 * A folder comes before the titles that merely contain its word ("devops" is
 * the folder of CI/CD pages, not the one page about Azure DevOps), and an
 * exact title before the folder ("docker" and "kubernetes" are pages). A
 * name that several pages share is never read as one of them, as in the
 * payload tools.
 */
export function findInternal(db: DatabaseSync, target: string): InternalLookup {
  const folders = internalFolders(db);
  const key = (text: string) => nameKey(text);
  const text = (internalLink(target) ?? target).trim().replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+$/, "").replace(/^docs\//i, "");
  if (!text || !/[\p{L}\p{N}]/u.test(text)) return { kind: "folder", folder: "" };

  const pageByPath = (pagePath: string): InternalPageRow | null => {
    const row = db.prepare("SELECT * FROM internal_pages WHERE lower(path) = lower(?)").get(pagePath);
    return (row as InternalPageRow | undefined) ?? null;
  };
  // 1 and 2.
  const page = pageByPath(/\.md$/i.test(text) ? text : `${text}.md`);
  if (page) return { kind: "page", page };
  const folder = folders.find((f) => key(f.folder) === key(text));
  if (folder) return { kind: "folder", folder: folder.folder };

  // 3.
  const pages = db.prepare("SELECT * FROM internal_pages ORDER BY lower(path)").all() as unknown as InternalPageRow[];
  const exact = pages.filter((p) => key(p.title) === key(text));
  if (exact.length === 1) return { kind: "page", page: exact[0] };

  // 4. An area by its name: its name is the path of its folder, whether or not a page lies directly in it ("cloud" and "redteam" hold only subfolders).
  const area = folders.find((f) => key(f.area) === key(text));
  if (area) return { kind: "folder", folder: area.area };
  const named = folders.filter((f) => f.folder && key(f.folder.split("/").pop() ?? "") === key(text));
  if (named.length === 1) return { kind: "folder", folder: named[0].folder };

  // 5. The pages whose title has every word of the target, and the pages whose file is named after every word of it ("rodc", "gmsa", "aws iam"): one is read and several are listed, whichever way they are named.
  const wanted = [...new Set(words(text))];
  if (wanted.length === 0) return { kind: "none" };
  const has = (title: string) => {
    const have = new Set(words(title));
    return wanted.every((w) => have.has(w));
  };
  const hits = pages.filter((p) => has(p.title));
  const byFile = pages.filter((p) => !hits.includes(p) && wanted.every((w) => fileWords(p.path).includes(w)));
  const candidates = [...hits.map((page) => ({ page, by: "title" as const })), ...byFile.map((page) => ({ page, by: "file" as const }))];
  if (candidates.length === 0) return { kind: "none" };
  return candidates.length === 1 ? { kind: "page", page: candidates[0].page } : { kind: "several", titles: candidates.map(({ page, by }) => ({ title: page.title, path: page.path, by })) };
}

/**
 * Whether a title word carries a query term: the same word, or one that the
 * other begins with, from four letters on ("credentials" and "credential",
 * "enumerate" and "enumeration", "beacons" and "beacon"). "use" and "using"
 * share two letters and do not count.
 */
export const wordCarries = (titleWord: string, term: string): boolean => {
  const a = titleWord.toLowerCase();
  const b = term.toLowerCase();
  const shared = 4;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i === Math.min(a.length, b.length) && (a === b || i >= shared);
};

/** How many of the terms a title carries. */
export const titleCarries = (title: string, terms: string[]): number => terms.filter((term) => words(title).some((w) => wordCarries(w, term))).length;

export interface InternalHit {
  path: string;
  title: string;
  folder: string;
  chars: number;
  snippet: string;
  url: string;
  source: string;
}

/** How many pages the relevance ranking yields before the title credit orders them. */
const CANDIDATES = 50;

/**
 * How much a title that carries the terms counts, on top of relevance: the
 * share of the terms a title carries raises a page's relevance by up to this.
 * Measured on tests/internal.json with scripts/eval-internal.ts: with 0 the
 * described need has its page among five results for 89 of 92 and the name
 * for 91; with 1, 91 and 92; with 2, 92 and 92; 4 and 8 give the same.
 */
const TITLE_CREDIT = 2;

/**
 * Rank the pages for terms: by text relevance, raised by the share of the
 * terms the page's title carries, and without the words that say what is
 * wanted (payloadTerms).
 *
 * The title credit is figured out here and not left to the full-text index's
 * column weights: those multiply how often a term occurs in a column, and
 * that saturates, so a weight of 10 on the title is worth about twice one
 * mention in the body. Without more, a page titled "Read Only Domain
 * Controller" came sixth for "extract credentials from a read only domain
 * controller", behind pages that merely mention the words.
 */
export function searchInternal(db: DatabaseSync, query: string, limit: number): InternalHit[] {
  const terms = payloadTerms(query);
  if (terms.length === 0) return [];
  const any = terms.map(quote).join(" OR ");
  type Candidate = Omit<InternalHit, "snippet"> & { id: number; rank: number };
  const candidates = db
    .prepare(
      `SELECT p.page_id AS id, p.path, p.title, p.folder, length(p.content) AS chars, p.url, p.source,
              bm25(internal_pages_fts) AS rank
       FROM internal_pages_fts JOIN internal_pages p ON p.page_id = internal_pages_fts.rowid
       WHERE internal_pages_fts MATCH ?
       ORDER BY rank LIMIT ${CANDIDATES}`,
    )
    .all(any) as unknown as Candidate[];
  const scored = candidates
    .map((row) => ({ row, score: row.rank * (1 + (TITLE_CREDIT * titleCarries(row.title, terms)) / terms.length) }))
    .sort((a, b) => a.score - b.score || a.row.path.localeCompare(b.row.path))
    .slice(0, limit);
  if (scored.length === 0) return [];
  const snippets = new Map(
    (
      db
        .prepare(
          `SELECT rowid AS id, coalesce(snippet(internal_pages_fts, 3, '**', '**', ' … ', 14), '') AS snippet
           FROM internal_pages_fts WHERE internal_pages_fts MATCH ? AND rowid IN (${scored.map(() => "?").join(", ")})`,
        )
        .all(any, ...scored.map((s) => s.row.id)) as { id: number; snippet: string }[]
    ).map((row) => [row.id, row.snippet] as const),
  );
  return scored.map(({ row: { id, rank, ...rest } }) => ({ ...rest, snippet: snippets.get(id) ?? "" }));
}

/** The terms a search of the collection looks for, and how many the query held. */
export function internalTerms(query: string): { terms: string[]; asked: number } {
  return { terms: payloadTerms(query), asked: searchTerms(query).length };
}

export interface InternalExactHit {
  path: string;
  title: string;
  folder: string;
  chars: number;
  count: number;
  lines: ExactLine[];
  url: string;
  source: string;
}

/** The pages whose text holds `needle` exactly as typed, with its lines. */
export function findExactInternal(db: DatabaseSync, needle: string, limit: number): { hits: InternalExactHit[]; total: number } {
  if (!needle) return { hits: [], total: 0 };
  const rows = db
    .prepare(
      "SELECT path, title, folder, length(content) AS chars, content, url, source FROM internal_pages ORDER BY length(path), lower(path)",
    )
    .all() as unknown as (InternalExactHit & { content: string })[];
  const found: InternalExactHit[] = [];
  for (const { content, ...facts } of rows) {
    const { count, lines } = occurrences(content, needle);
    if (count === 0) continue;
    found.push({ ...facts, count, lines });
  }
  found.sort((a, b) => b.count - a.count || a.path.length - b.path.length);
  return { hits: found.slice(0, limit), total: found.length };
}

/** How many terms a search looks at most, for the tools to say when a query held more. */
export const INTERNAL_MAX_TERMS = MAX_TERMS;
