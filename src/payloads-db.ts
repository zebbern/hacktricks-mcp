/**
 * The payload tables of the index: what the sync script writes (scripts/sync.ts)
 * and the lookups the payloads_* tools answer (src/payloads-tools.ts). The
 * tables themselves are defined with the rest of the layout (src/db.ts).
 */
import type { DatabaseSync } from "node:sqlite";
import { MAX_TERMS, STOPWORDS, searchTerms, wordStem } from "./db.js";
import { nameKey, type FileKind } from "./payloads.js";

export interface PayloadTopicRow {
  source_id: string;
  topic: string;
  name: string;
  description: string;
  pages: number;
  files: number;
  bytes: number;
}

export interface PayloadPageRow {
  page_id: number;
  source_id: string;
  path: string;
  title: string;
  topic: string;
  summary: string;
  outline: string;
  content: string;
  url: string;
}

export interface PayloadFileRow {
  file_id: number;
  source_id: string;
  path: string;
  folder: string;
  name: string;
  ext: string;
  kind: FileKind;
  bytes: number;
  lines: number | null;
  described_by: string;
  content: string | null;
  preview: string;
  url: string;
  raw_url: string;
}

const inTransaction = (db: DatabaseSync, run: () => void): void => {
  db.exec("BEGIN");
  try {
    run();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
};

export function insertPayloadTopics(db: DatabaseSync, rows: PayloadTopicRow[]): void {
  inTransaction(db, () => {
    const insert = db.prepare(
      "INSERT INTO payload_topics (source_id, topic, name, description, pages, files, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const row of rows) insert.run(row.source_id, row.topic, row.name, row.description, row.pages, row.files, row.bytes);
  });
}

export function insertPayloadPages(db: DatabaseSync, rows: Omit<PayloadPageRow, "page_id">[]): void {
  inTransaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO payload_pages (source_id, path, title, topic, summary, outline, content, url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(row.source_id, row.path, row.title, row.topic, row.summary, row.outline, row.content, row.url);
    }
  });
}

export function insertPayloadFiles(db: DatabaseSync, rows: Omit<PayloadFileRow, "file_id">[]): void {
  inTransaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO payload_files (source_id, path, folder, name, ext, kind, bytes, lines, described_by, content, preview, url, raw_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(
        row.source_id, row.path, row.folder, row.name, row.ext, row.kind, row.bytes, row.lines, row.described_by,
        row.content, row.preview, row.url, row.raw_url,
      );
    }
  });
}

/** Whether the index has the payload tables: one built before layout 8 has none. */
export function hasPayloads(db: DatabaseSync): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'payload_files'").get();
}

/** What a source holds, in the words a listing uses. */
export function payloadCounts(db: DatabaseSync, sourceId: string): { topics: number; pages: number; files: number; bytes: number } {
  const files = db
    .prepare("SELECT count(*) AS n, coalesce(sum(bytes), 0) AS bytes FROM payload_files WHERE source_id = ?")
    .get(sourceId) as { n: number; bytes: number };
  const pages = (db.prepare("SELECT count(*) AS n FROM payload_pages WHERE source_id = ?").get(sourceId) as { n: number }).n;
  const topics = (db.prepare("SELECT count(*) AS n FROM payload_topics WHERE source_id = ?").get(sourceId) as { n: number }).n;
  return { topics, pages, files: files.n, bytes: files.bytes };
}

export function listPayloadTopics(db: DatabaseSync, sourceId?: string): PayloadTopicRow[] {
  return sourceId
    ? (db.prepare("SELECT * FROM payload_topics WHERE source_id = ? ORDER BY lower(topic)").all(sourceId) as unknown as PayloadTopicRow[])
    : (db.prepare("SELECT * FROM payload_topics ORDER BY source_id, lower(topic)").all() as unknown as PayloadTopicRow[]);
}

/**
 * Topics a filter word belongs to: in the folder's name or description, or in
 * the name of a page or file under it. The last two come with an example, so
 * that the listing can say what matched.
 */
export function topicsMatching(
  db: DatabaseSync,
  word: string,
  sourceId?: string,
): { topic: PayloadTopicRow; example?: { path: string; what: "page" | "file" } }[] {
  const needle = word.toLowerCase();
  const out: { topic: PayloadTopicRow; example?: { path: string; what: "page" | "file" } }[] = [];
  for (const topic of listPayloadTopics(db, sourceId)) {
    if (topic.topic.toLowerCase().includes(needle) || topic.description.toLowerCase().includes(needle)) {
      out.push({ topic });
      continue;
    }
    // The path of everything under the folder, with the folder left out, so
    // that the folder's own name does not match again.
    const page = db
      .prepare(
        `SELECT path FROM payload_pages WHERE source_id = ? AND substr(path, 1, ?) = ?
         AND instr(lower(substr(path, ?)), ?) > 0 ORDER BY length(path) LIMIT 1`,
      )
      .get(topic.source_id, topic.topic.length + 1, `${topic.topic}/`, topic.topic.length + 1, needle) as { path: string } | undefined;
    if (page) {
      out.push({ topic, example: { path: page.path, what: "page" } });
      continue;
    }
    const file = db
      .prepare(
        `SELECT path FROM payload_files WHERE source_id = ? AND substr(path, 1, ?) = ?
         AND instr(lower(substr(path, ?)), ?) > 0 ORDER BY length(path) LIMIT 1`,
      )
      .get(topic.source_id, topic.topic.length + 1, `${topic.topic}/`, topic.topic.length + 1, needle) as { path: string } | undefined;
    if (file) out.push({ topic, example: { path: file.path, what: "file" } });
  }
  return out;
}

/**
 * The topic a name stands for.
 *
 * 1. A folder's path or last name ("SQL Injection").
 * 2. The name lying in exactly one folder's name, as whole words ("upload"
 *    for "Upload Insecure Files"; "sql injection" is not part of "NoSQL
 *    Injection").
 * 3. A single word (three letters or more, not a filler word) that is a whole
 *    word of exactly one topic's name or description ("ssrf" for "Server
 *    Side Request Forgery", "jwt" for "JSON Web Token"). A word of a longer
 *    name means nothing by itself: "extension" of "Extension PHP" lies in the
 *    description of one folder about something else.
 *
 * Otherwise the topics that share the name are listed for the caller to
 * choose from, or none is. A name one collection has whole and another has
 * as part of a longer name ("xss") names several of them.
 */
export type TopicLookup =
  | { kind: "topic"; topic: PayloadTopicRow }
  | { kind: "several"; topics: PayloadTopicRow[] }
  | { kind: "none" };

const wholeWord = (text: string, word: string): boolean =>
  new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`, "i").test(text);

/** The words of a name, padded, so that one name can be looked for in another as whole words: "sql injection" lies in "SQL Injection" and not in "NoSQL Injection". */
const paddedWords = (name: string): string => ` ${name.toLowerCase().match(/[a-z0-9]+/g)?.join(" ") ?? ""} `;

const oneOf = (rows: PayloadTopicRow[]): TopicLookup =>
  rows.length === 1 ? { kind: "topic", topic: rows[0] } : rows.length > 1 ? { kind: "several", topics: rows } : { kind: "none" };

export function findTopic(topics: PayloadTopicRow[], target: string): TopicLookup {
  const key = nameKey(target);
  if (!key) return { kind: "none" };
  const exact = topics.filter((t) => t.topic.toLowerCase() === target.toLowerCase() || nameKey(t.name) === key);
  const words = paddedWords(target);
  // A top-level topic that extends the name counts against an exact one elsewhere ("xss": the topic XSS Injection, and the folder XSS of SecLists). A folder deeper down that merely ends with the word does not ("payloads" is the folder Payloads, not the sqlmap risk folders).
  const part = topics.filter((t) => !exact.includes(t) && (!t.topic.includes("/") || exact.length === 0) && paddedWords(t.name).includes(words));
  if (exact.length + part.length > 0) return oneOf([...exact, ...part]);
  if (!/^[a-z0-9]{3,}$/i.test(target) || STOPWORDS.has(target.toLowerCase())) return { kind: "none" };
  return oneOf(topics.filter((t) => wholeWord(`${t.name} ${t.description}`, target)));
}

/** The README of a folder, when the folder has one. */
export function readmeOf(db: DatabaseSync, sourceId: string, folder: string): PayloadPageRow | null {
  const row = db
    .prepare("SELECT * FROM payload_pages WHERE source_id = ? AND path = ?")
    .get(sourceId, folder ? `${folder}/README.md` : "README.md");
  return (row as PayloadPageRow | undefined) ?? null;
}

/** A page or a file by its exact path, at most one per source; `sourceId` settles the few paths both collections have (README.md). */
export function payloadPageByPath(db: DatabaseSync, path: string, sourceId?: string): PayloadPageRow | null {
  const row = sourceId
    ? db.prepare("SELECT * FROM payload_pages WHERE source_id = ? AND path = ?").get(sourceId, path)
    : db.prepare("SELECT * FROM payload_pages WHERE path = ? ORDER BY length(path), source_id LIMIT 1").get(path);
  return (row as PayloadPageRow | undefined) ?? null;
}

export function payloadFileByPath(db: DatabaseSync, path: string, sourceId?: string): PayloadFileRow | null {
  const row = sourceId
    ? db.prepare("SELECT * FROM payload_files WHERE source_id = ? AND path = ?").get(sourceId, path)
    : db.prepare("SELECT * FROM payload_files WHERE path = ? ORDER BY source_id LIMIT 1").get(path);
  return (row as PayloadFileRow | undefined) ?? null;
}

/** What a folder holds directly: its pages, its files (smallest first) and its subfolders with everything under them. */
export function folderContents(
  db: DatabaseSync,
  sourceId: string,
  folder: string,
): {
  pages: { path: string; title: string; chars: number }[];
  files: { path: string; name: string; kind: FileKind; bytes: number; lines: number | null; described_by: string }[];
  subfolders: { folder: string; pages: number; files: number; bytes: number }[];
} {
  const pages = db
    .prepare("SELECT path, title, length(content) AS chars FROM payload_pages WHERE source_id = ? AND topic = ? ORDER BY path")
    .all(sourceId, folder) as unknown as { path: string; title: string; chars: number }[];
  const files = db
    .prepare(
      `SELECT path, name, kind, bytes, lines, described_by FROM payload_files
       WHERE source_id = ? AND folder = ? ORDER BY bytes, path`,
    )
    .all(sourceId, folder) as unknown as {
    path: string;
    name: string;
    kind: FileKind;
    bytes: number;
    lines: number | null;
    described_by: string;
  }[];
  // Everything under the folder, by the subfolder it lies in.
  const under = new Map<string, { pages: number; files: number; bytes: number }>();
  const add = (child: string | null, bytes: number, page: boolean) => {
    if (!child) return;
    const entry = under.get(child) ?? { pages: 0, files: 0, bytes: 0 };
    if (page) entry.pages++;
    else entry.files++;
    entry.bytes += bytes;
    under.set(child, entry);
  };
  // The root of a collection has no prefix: every folder under it is its.
  const prefix = folder ? `${folder}/` : "";
  for (const row of db
    .prepare("SELECT topic FROM payload_pages WHERE source_id = ? AND substr(topic, 1, ?) = ?")
    .all(sourceId, prefix.length, prefix) as unknown as { topic: string }[]) {
    add(row.topic.slice(prefix.length).split("/")[0], 0, true);
  }
  for (const row of db
    .prepare("SELECT folder, bytes FROM payload_files WHERE source_id = ? AND substr(folder, 1, ?) = ?")
    .all(sourceId, prefix.length, prefix) as unknown as { folder: string; bytes: number }[]) {
    add(row.folder.slice(prefix.length).split("/")[0], row.bytes, false);
  }
  const subfolders = [...under].map(([name, counts]) => ({ folder: `${prefix}${name}`, ...counts })).sort((a, b) => a.folder.localeCompare(b.folder));
  return { pages, files, subfolders };
}

/** Whether a folder of a collection exists: a topic row, or the folder of a page or file. */
export function folderExists(db: DatabaseSync, sourceId: string, folder: string): boolean {
  if (folder === "") return true;
  return !!(
    db.prepare("SELECT 1 FROM payload_topics WHERE source_id = ? AND topic = ?").get(sourceId, folder) ??
    db.prepare("SELECT 1 FROM payload_files WHERE source_id = ? AND folder = ? LIMIT 1").get(sourceId, folder) ??
    db.prepare("SELECT 1 FROM payload_pages WHERE source_id = ? AND topic = ? LIMIT 1").get(sourceId, folder)
  );
}

/** The paths of pages and files that contain a piece, the shortest first. */
export function pathsContaining(
  db: DatabaseSync,
  piece: string,
  limit: number,
  sourceId?: string,
): { total: number; paths: { what: "page" | "file"; path: string }[] } {
  const scope = sourceId ? "AND source_id = ?" : "";
  const params = sourceId ? [piece.toLowerCase(), sourceId, piece.toLowerCase(), sourceId] : [piece.toLowerCase(), piece.toLowerCase()];
  const rows = db
    .prepare(
      `SELECT what, path, count(*) OVER () AS total FROM (
         SELECT 'page' AS what, path FROM payload_pages WHERE instr(lower(path), ?) > 0 ${scope}
         UNION ALL
         SELECT 'file', path FROM payload_files WHERE instr(lower(path), ?) > 0 ${scope}
       ) ORDER BY length(path), path LIMIT ?`,
    )
    .all(...params, limit) as unknown as { what: "page" | "file"; path: string; total: number }[];
  return { total: rows.length > 0 ? rows[0].total : 0, paths: rows.map(({ what, path }) => ({ what, path })) };
}

export interface PayloadHit {
  what: "page" | "file";
  source_id: string;
  path: string;
  name: string;
  folder: string;
  /** "page" for a page; for a file its kind. */
  kind: "page" | FileKind;
  /** Characters of a page; bytes of a file. */
  bytes: number;
  lines: number | null;
  described_by: string;
  snippet: string;
  url: string;
}

export const quote = (term: string) => `"${term.replace(/"/g, '""')}"`;

/** The filters a search takes, as SQL over the columns both tables have: a page has the ending md. */
function searchScope(options: { sourceId?: string; ext?: string }): { sql: string; params: string[] } {
  const scope: string[] = [];
  const params: string[] = [];
  if (options.sourceId) {
    scope.push("source_id = ?");
    params.push(options.sourceId);
  }
  return { sql: scope.length ? ` AND ${scope.join(" AND ")}` : "", params };
}

/** Words that say what is wanted and not what it is about: they are in almost every need, and "wordlist" alone matched the readme of every folder of SecLists before any list of the thing asked for. */
const WANTED_WORDS = new Set("payload payloads list wordlist wordlists file files ready made".split(" "));

/**
 * The terms a search looks for: the query's words without function words
 * and single letters, without those that say what is wanted when others
 * remain, and at most MAX_TERMS. Function words go however short the query
 * is: "a php webshell" is two terms, and "a" once matched every file with the
 * letter in its name.
 */
export function payloadTerms(query: string): string[] {
  const all = searchTerms(query).slice(0, MAX_TERMS);
  const words = all.filter((term) => !STOPWORDS.has(term.toLowerCase()) && term.length > 1);
  const kept = words.length > 0 ? words : all;
  const about = kept.filter((term) => !WANTED_WORDS.has(term.toLowerCase()));
  return about.length > 0 ? about : kept;
}

/** The two tables a search ranks, each with its full-text table and the columns its rows are named and filed by. */
const SEARCH_TABLES = [
  { what: "page", table: "payload_pages", fts: "payload_pages_fts", key: "page_id", name: "title", folder: "topic" },
  { what: "file", table: "payload_files", fts: "payload_files_fts", key: "file_id", name: "name", folder: "folder" },
] as const;

/** A row both tables have, with what its ranking needs. */
interface Candidate {
  what: "page" | "file";
  id: number;
  source_id: string;
  path: string;
  name: string;
  folder: string;
  kind: "page" | FileKind;
  bytes: number;
  /** bm25 of the row for the terms: lower is a better match. It is about 0 for a row whose matched terms most of the table holds. */
  rank: number;
  /** How many of the terms the row holds anywhere. */
  held: number;
}

/**
 * How much the share of the terms a row holds raises its text relevance, and
 * how much the share its own name holds as whole words adds. On the 68 needs
 * of tests/payloads.json (scripts/eval-payloads.ts) a need described in the
 * agent's words has the target itself among the first five results for 61
 * needs against 49 by text relevance alone, and first for 38 against 30;
 * asked by name, 48 against 42, and first for 36 against 28. Any credit from
 * 2 to 8 and any bonus from 10 to 30 gives between 57 and 61 of the first
 * five. Without the bonus 59, without the credit 54.
 */
const COVERAGE_CREDIT = 4;
const NAME_BONUS = 20;

/**
 * Rank every page and file that holds a term: by text relevance, raised by
 * the share of the terms a row holds anywhere and lowered by a bonus for the
 * terms its own name holds as whole words. A row whose own name holds every
 * term comes first. Function words and words that say what is wanted are
 * left out (payloadTerms).
 *
 * Text relevance alone has two weaknesses, measured on tests/payloads.json: a
 * row that holds three terms can lose to one that holds two because a word
 * repeats in its path ("a list of php file extensions" put the PHP shells of
 * the folder ahead of extensions.lst), and a term that most of a table holds
 * in its folder, "user" in Fuzzing/User-Agents, gives a row no relevance of
 * its own. The first group matters because relevance is not on one scale for
 * pages and files: for "Web Sockets" an image of that folder came ahead of
 * the page called Web Sockets. Rejected with their numbers in
 * docs/development.md: rows that hold every term first; relevance divided by
 * the best of its own table; and a row that holds a third of the terms or
 * less scaled down.
 */
export function searchPayloads(
  db: DatabaseSync,
  query: string,
  options: { sourceId?: string; ext?: string; limit: number },
): PayloadHit[] {
  const terms = payloadTerms(query);
  if (terms.length === 0) return [];
  const { sql: scope, params: scopeParams } = searchScope(options);
  // What each table's filter takes, in the order its placeholders stand.
  const filters = [...scopeParams, ...(options.ext ? [options.ext] : [])];
  const any = terms.map(quote).join(" OR ");
  const candidates: Candidate[] = [];
  for (const table of SEARCH_TABLES) {
    const ext = options.ext ? ` AND ${table.what === "page" ? "'md'" : "ext"} = ?` : "";
    // The full-text tables hold the text only; everything else comes from the table they index.
    const sql = `SELECT '${table.what}' AS what, t.${table.key} AS id, t.source_id, t.path, t.${table.name} AS name, t.${table.folder} AS folder,
             ${table.what === "page" ? "'page'" : "t.kind"} AS kind, ${table.what === "page" ? "length(t.content)" : "t.bytes"} AS bytes,
             bm25(${table.fts}, 10.0, 5.0, 10.0, 1.0) AS rank
      FROM ${table.fts} JOIN ${table.table} t ON t.${table.key} = ${table.fts}.rowid
      WHERE ${table.fts} MATCH ?${scope}${ext}`;
    // Every row that holds a term is ranked: the most there are is the 6,477 files, 35 ms.
    const rows = db.prepare(sql).all(any, ...filters) as unknown as Candidate[];
    // What each term holds anywhere: one match per term, counted here.
    const matching = db.prepare(`SELECT rowid AS id FROM ${table.fts} WHERE ${table.fts} MATCH ?`);
    const anywhere = terms.map((term) => new Set((matching.all(quote(term)) as { id: number }[]).map((row) => row.id)));
    for (const row of rows) candidates.push({ ...row, held: anywhere.filter((ids) => ids.has(row.id)).length });
  }
  const stems = terms.map(wordStem);
  /** The score of a row, and how many of the terms its own name holds as whole words. */
  const rate = (row: Candidate): { score: number; named: number } => {
    // The words of the row's own name, its file ending left out.
    const own = new Set((row.name.replace(/\.[^.]*$/, "").match(/[a-z0-9]+/gi) ?? []).map(wordStem));
    const named = stems.filter((stem) => own.has(stem)).length;
    return { score: row.rank * (1 + (COVERAGE_CREDIT * row.held) / terms.length) - (NAME_BONUS * named) / terms.length, named };
  };
  const scored = candidates.map((row) => ({ row, ...rate(row) }));
  // A row whose own name holds every term comes first, whatever its relevance.
  const group = ({ named }: { named: number }) => (named === terms.length ? 0 : 1);
  scored.sort((a, b) => group(a) - group(b) || a.score - b.score || a.row.path.localeCompare(b.row.path));
  const ranked = scored.slice(0, options.limit).map(({ row }) => row);
  if (ranked.length === 0) return [];
  const ids = ranked.map((row) => row.id);
  const inList = ranked.map(() => "?").join(", ");
  const snippets = (table: "payload_pages" | "payload_files") =>
    new Map(
      (
        db
          .prepare(
            `SELECT rowid AS id, coalesce(snippet(${table}_fts, 3, '**', '**', ' … ', 14), '') AS snippet
             FROM ${table}_fts WHERE ${table}_fts MATCH ? AND rowid IN (${inList})`,
          )
          .all(any, ...ids) as { id: number; snippet: string }[]
      ).map((row) => [row.id, row.snippet] as const),
    );
  const pageSnippets = snippets("payload_pages");
  const fileSnippets = snippets("payload_files");
  // A page's link and a file's facts; the ids of the other kind simply answer with nothing.
  const pageUrls = new Map(
    (db.prepare(`SELECT page_id AS id, url FROM payload_pages WHERE page_id IN (${inList})`).all(...ids) as { id: number; url: string }[]).map(
      (row) => [row.id, row.url] as const,
    ),
  );
  const fileFacts = new Map(
    (
      db
        .prepare(`SELECT file_id AS id, lines, described_by, url FROM payload_files WHERE file_id IN (${inList})`)
        .all(...ids) as { id: number; lines: number | null; described_by: string; url: string }[]
    ).map((row) => [row.id, row] as const),
  );
  return ranked.map((row) => ({
    what: row.what,
    source_id: row.source_id,
    path: row.path,
    name: row.name,
    folder: row.folder,
    kind: row.kind,
    bytes: row.bytes,
    lines: row.what === "file" ? (fileFacts.get(row.id)?.lines ?? null) : null,
    described_by: row.what === "file" ? (fileFacts.get(row.id)?.described_by ?? "") : "",
    snippet: row.what === "page" ? (pageSnippets.get(row.id) ?? "") : (fileSnippets.get(row.id) ?? ""),
    url: row.what === "page" ? (pageUrls.get(row.id) ?? "") : (fileFacts.get(row.id)?.url ?? ""),
  }));
}

/** A line of a page or file that holds the text asked for. */
export interface ExactLine {
  line: number;
  text: string;
}

export interface ExactHit {
  what: "page" | "file";
  source_id: string;
  path: string;
  name: string;
  kind: "page" | FileKind;
  bytes: number;
  /** How often the text occurs; its first lines are in `lines`. Zero for a hit by path alone. */
  count: number;
  lines: ExactLine[];
  url: string;
}

/** How many lines of one file are listed, how long each is printed, and after how many hits a file stops being counted. */
const LINES_SHOWN = 3;
const LINE_CHARS = 200;
const COUNT_LIMIT = 10_000;

type TextRow = {
  what: "page" | "file";
  source_id: string;
  path: string;
  name: string;
  kind: "page" | FileKind;
  bytes: number;
  url: string;
  content: string;
};

/** Newlines in `content` between two offsets. */
function newlinesBetween(content: string, from: number, to: number): number {
  let n = 0;
  for (let at = content.indexOf("\n", from); at >= 0 && at < to; at = content.indexOf("\n", at + 1)) n++;
  return n;
}

/** The line a hit lies in, cut around the hit when the line is long. */
function hitLine(content: string, start: number, end: number, at: number, length: number): string {
  const line = content.slice(start, end).replace(/\r$/, "");
  if (line.length <= LINE_CHARS) return line;
  const from = Math.max(0, at - start - 70);
  const to = Math.min(line.length, at - start + length + 70);
  return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
}

/** How often `needle` is in `content`, and its first lines. */
export function occurrences(content: string, needle: string): { count: number; lines: ExactLine[] } {
  let count = 0;
  let line = 1;
  let countedUntil = 0;
  const lines: ExactLine[] = [];
  for (let at = content.indexOf(needle); at >= 0 && count < COUNT_LIMIT; at = content.indexOf(needle, at + needle.length)) {
    line += newlinesBetween(content, countedUntil, at);
    countedUntil = at;
    if (lines.length < LINES_SHOWN) {
      const start = at === 0 ? 0 : content.lastIndexOf("\n", at - 1) + 1;
      const newline = content.indexOf("\n", at);
      lines.push({ line, text: hitLine(content, start, newline < 0 ? content.length : newline, at, needle.length) });
    }
    count++;
  }
  return { count, lines };
}

/**
 * Pages and files whose text holds `needle` exactly as typed, in the case it
 * is typed, with the lines; after them, the paths that hold it whatever their
 * case. A file whose content the index does not hold is found by its path
 * alone.
 */
export function findExact(
  db: DatabaseSync,
  needle: string,
  options: { sourceId?: string; ext?: string; limit: number },
): { hits: ExactHit[]; total: number } {
  if (!needle) return { hits: [], total: 0 };
  const { sql: scope, params: scopeParams } = searchScope(options);
  const pageExt = options.ext ? ` AND 'md' = ?` : "";
  const fileExt = options.ext ? ` AND ext = ?` : "";
  // What each table's filter takes, in the order its placeholders stand.
  const filters = [...scopeParams, ...(options.ext ? [options.ext] : [])];
  // A page is left out by a filter for another ending; the files are always asked.
  const pagesAsked = !options.ext || options.ext === "md";
  const pageTexts = `SELECT 'page' AS what, source_id, path, title AS name, 'page' AS kind, length(content) AS bytes, url, content
                    FROM payload_pages WHERE 1 = 1${scope}${pageExt}`;
  const fileTexts = `SELECT 'file', source_id, path, name, kind, bytes, url, content FROM payload_files
                   WHERE content IS NOT NULL${scope}${fileExt}`;
  const texts = (pagesAsked ? db.prepare(`${pageTexts} UNION ALL ${fileTexts}`).all(...filters, ...filters) : db.prepare(fileTexts).all(...filters)) as unknown as TextRow[];
  const lower = needle.toLowerCase();
  const pagePaths = `SELECT 'page' AS what, source_id, path, title AS name, 'page' AS kind, length(content) AS bytes, url
                    FROM payload_pages WHERE instr(lower(path), ?) > 0${scope}${pageExt}`;
  const filePaths = `SELECT 'file', source_id, path, name, kind, bytes, url FROM payload_files
                   WHERE instr(lower(path), ?) > 0${scope}${fileExt}`;
  const byPath = (
    pagesAsked
      ? db.prepare(`SELECT * FROM (${pagePaths} UNION ALL ${filePaths}) ORDER BY length(path)`).all(lower, ...filters, lower, ...filters)
      : db.prepare(`${filePaths} ORDER BY length(path)`).all(lower, ...filters)
  ) as unknown as Omit<TextRow, "content">[];

  const found: ExactHit[] = [];
  const seen = new Set<string>();
  for (const { content, ...facts } of texts) {
    const { count, lines } = occurrences(content, needle);
    if (count === 0) continue;
    seen.add(`${facts.what}:${facts.path}`);
    found.push({ ...facts, count, lines });
  }
  found.sort((a, b) => b.count - a.count || a.path.length - b.path.length);
  const all = [...found, ...byPath.filter((row) => !seen.has(`${row.what}:${row.path}`)).map((row) => ({ ...row, count: 0, lines: [] }))];
  return { hits: all.slice(0, options.limit), total: all.length };
}

