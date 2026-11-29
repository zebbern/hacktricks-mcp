/**
 * The payloads_* tools: the map of two payload collections, a lookup by name
 * or by path, and a search for terms. They answer lookups and take no
 * question: an agent arrives with the name of a technique, the path of a file
 * a listing showed it, or a term to find, and the skill says which to use
 * (skills/hacktricks/SKILL.md). The collections and what a file can be are
 * defined in src/payloads.ts, the index queries in src/payloads-db.ts.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { MAX_TERMS, searchTerms } from "./db.js";
import { extractCodeBlocks, findHeading, plainText, sectionText, withoutFootnotes, type Heading } from "./markdown.js";
import {
  findExact,
  findTopic,
  folderContents,
  folderExists,
  hasPayloads,
  listPayloadTopics,
  payloadCounts,
  payloadFileByPath,
  payloadPageByPath,
  pathsContaining,
  payloadTerms,
  readmeOf,
  searchPayloads,
  topicsMatching,
  type PayloadFileRow,
  type PayloadPageRow,
  type PayloadTopicRow,
} from "./payloads-db.js";
import { PAYLOAD_SOURCES, isServerProgram, nameKey, payloadFolderUrl, payloadLink, sizeOf, type FileKind } from "./payloads.js";
import type { PayloadSource } from "./payloads.js";
import { isFlaggedFile } from "./antivirus.js";
import { endOfSlice, outlineLines, printCodeBlock, shown } from "./reading.js";
import type { Index } from "./refresh.js";

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;
const sourceOf = (id: string): PayloadSource => PAYLOAD_SOURCES.find((s) => s.id === id)!;
const error = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

// Longer than this is pasted text, not a name, a path or a term: it is
// refused at the schema instead of being echoed back or matched against.
const MAX_TARGET = 500;
const MAX_FILTER = 200;
const MAX_QUERY = 500;
/** How many entries a listing shows, and how many candidates an ambiguous name lists. */
const FILES_SHOWN = 200;
/** A listed collection holds hundreds of tiny files in some folders; the rest are found by name. */
const FILES_SHOWN_LISTED = 60;
const PAGES_SHOWN = 100;
const CANDIDATES_SHOWN = 8;

/** What the tools answer on an index without the payload tables: one built by a version before 0.4.0. */
const NO_PAYLOADS =
  "This index has no payload collections: it was built by a version before 0.4.0. Update the package (npx -y @zebbern/hacktricks-mcp@latest), or run npm run sync and restart the server.";

/** What a file whose text the index does not hold is, from its path. */
function whatItIs(target: string): string {
  const ext = target.split(".").pop()!.toLowerCase();
  // A shell or a page of server-side code: it is downloaded, not read.
  if (isServerProgram(target)) return "Server program";
  // Its text is flagged by antivirus software wherever it lands in a file, so it is downloaded and not read (src/antivirus.ts).
  if (isFlaggedFile(target)) return "Text file that antivirus software flags";
  if (["png", "jpg", "jpeg", "gif", "bmp", "webp", "ico", "svgz", "tif", "tiff"].includes(ext)) return "Image";
  if (["mp4", "avi", "mov", "mkv", "webm", "mp3", "wav", "swf", "flv"].includes(ext)) return "Media";
  if (["zip", "gz", "tgz", "tar", "7z", "rar", "bz2", "xz", "jar", "war"].includes(ext)) return "Archive";
  if (["exe", "dll", "so", "elf", "bin", "class", "deb", "rpm", "msi", "dmg", "hta"].includes(ext)) return "Program";
  return "File";
}

/** The longest run of backticks in a text: a fence around it has to be longer. */
const longestFence = (text: string): number => Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));

/** How the counts of a topic or folder are printed: "(2 pages, 1 file)", "(83 files)", "(2 pages)". */
function countsOf(pages: number, files: number, listOnly: boolean): string {
  if (listOnly) return files > 0 ? ` (${plural(files, "file")})` : "";
  const parts = [plural(pages, "page")];
  if (files > 0) parts.push(plural(files, "file"));
  return ` (${parts.join(", ")})`;
}

/** The line the user sees when a listing was cut, or nothing. */
function cut(n: number, shown: number, what: string, source: PayloadSource): string {
  return n > shown ? `  ... and ${count(n - shown)} more ${what}; payloads_search with source="${source.id}" and a word of the name lists them.` : "";
}

/** An answer as a tool returns it: text for the model, and the same facts as structured content. */
export interface Answer {
  text: string;
  structured: Record<string, unknown>;
  /** Set when nothing was read and the text says why. */
  isError?: boolean;
}

type Resolution =
  | { kind: "page"; page: PayloadPageRow }
  | { kind: "file"; file: PayloadFileRow }
  | { kind: "topic"; source: PayloadSource; folder: string; topic: PayloadTopicRow | null }
  | { kind: "failed"; text: string };

/**
 * What a target names, in this order:
 *
 * 1. A link to a file of either collection, or a path that starts with the
 *    collection's own name.
 * 2. A name without a slash: the topic it stands for (src/payloads-db.ts,
 *    findTopic).
 * 3. The path of a page or of a file, as a listing prints it.
 * 4. A folder.
 * 5. The ending of a path, when one page or file has it.
 * 6. A piece of a path, when one page or file has it.
 *
 * Something vaguer is not read as one of them, so that the caller never gets a
 * file it did not ask for: it gets the paths that share the piece.
 */
function resolve(db: DatabaseSync, raw: string, sourceId?: string): Resolution {
  let source = sourceId ? sourceOf(sourceId) : undefined;
  let target = raw.trim().replace(/\\/g, "/");
  const link = payloadLink(target);
  if (link) {
    source ??= link.source;
    target = link.path;
  } else {
    // A path that starts with the collection's own name, as a link of the repository writes it.
    const first = target.split("/")[0];
    const named = PAYLOAD_SOURCES.find((s) => nameKey(first) === nameKey(s.repository.split("/")[1]));
    if (named && target.includes("/")) {
      source ??= named;
      target = target.slice(first.length + 1);
    }
  }
  target = target.replace(/^\.?\//, "").replace(/\/+$/, "");
  const scope = source ? [source] : PAYLOAD_SOURCES;

  if (!target) {
    return source
      ? { kind: "topic", source, folder: "", topic: null }
      : { kind: "failed", text: "Pass a topic name, a folder or a file path as target; payloads_topics lists them all." };
  }
  if (!/[\p{L}\p{N}]/u.test(target)) return { kind: "failed", text: "A target names something: it has a letter or a digit in it." };

  // A collection's own name is its root.
  const collection = PAYLOAD_SOURCES.find((s) => nameKey(target) === nameKey(s.title) || nameKey(target) === nameKey(s.repository.split("/")[1]));
  if (collection && !target.includes("/")) return { kind: "topic", source: collection, folder: "", topic: null };

  // A name on its own.
  if (!target.includes("/")) {
    const found = findTopic(scope.flatMap((s) => listPayloadTopics(db, s.id)), target);
    if (found.kind === "topic") {
      const t = found.topic;
      return { kind: "topic", source: sourceOf(t.source_id), folder: t.topic, topic: t };
    }
    if (found.kind === "several") {
      const list = found.topics
        .slice(0, CANDIDATES_SHOWN)
        .map((t) => `  ${t.topic}${countsOf(t.pages, t.files, t.source_id === "seclists")}  (${sourceOf(t.source_id).title})`)
        .join("\n");
      const more = found.topics.length > CANDIDATES_SHOWN ? `\n  ... and ${count(found.topics.length - CANDIDATES_SHOWN)} more; payloads_topics filter="${shown(target, 60)}" lists them.` : "";
      return { kind: "failed", text: `"${shown(target)}" names ${count(found.topics.length)} topics and folders, so none was read. Pass one as target:\n${list}${more}` };
    }
  }

  const page = (path: string) => payloadPageByPath(db, path, source?.id);
  const file = (path: string) => payloadFileByPath(db, path, source?.id);
  // A path both collections have ("README.md" at their root) is not one thing.
  if (!source) {
    for (const table of ["payload_pages", "payload_files"] as const) {
      const owners = (db.prepare(`SELECT DISTINCT source_id FROM ${table} WHERE path = ?`).all(target) as { source_id: string }[]).map((row) => sourceOf(row.source_id).title);
      if (owners.length > 1) {
        return { kind: "failed", text: `"${shown(target)}" is a path in ${owners.length} collections (${owners.join(", ")}), so none was read. Pass more of the path, or source=${owners[0] === PAYLOAD_SOURCES[0].title ? `"${PAYLOAD_SOURCES[0].id}"` : `"${PAYLOAD_SOURCES[1].id}"`} for one of them.` };
      }
    }
  }
  // A path in another case, when one thing has it: files of one collection differ in more than case, the two collections may not.
  const otherCase = (table: "payload_pages" | "payload_files", apply: (path: string) => Resolution | null): Resolution | null => {
    const rows = db
      .prepare(`SELECT path FROM ${table} WHERE lower(path) = lower(?) ${source ? "AND source_id = ?" : ""} LIMIT 2`)
      .all(target, ...(source ? [source.id] : [])) as { path: string }[];
    return rows.length === 1 ? apply(rows[0].path) : null;
  };

  // The path as it is, then in another case.
  const exactPage = page(target);
  if (exactPage) return { kind: "page", page: exactPage };
  const exactFile = file(target);
  if (exactFile) return { kind: "file", file: exactFile };
  const casedPage = otherCase("payload_pages", (path) => (page(path) ? { kind: "page", page: page(path)! } : null));
  if (casedPage) return casedPage;
  const casedFile = otherCase("payload_files", (path) => (file(path) ? { kind: "file", file: file(path)! } : null));
  if (casedFile) return casedFile;

  // A folder.
  for (const s of scope) {
    if (folderExists(db, s.id, target)) {
      const topic = (db.prepare("SELECT * FROM payload_topics WHERE source_id = ? AND topic = ?").get(s.id, target) as PayloadTopicRow | undefined) ?? null;
      return { kind: "topic", source: s, folder: target, topic };
    }
  }

  // The ending of a path ("README.md" of one folder, ".htaccess" once), when one page or file has it.
  const endings = db
    .prepare(
      `SELECT what, path, count(*) OVER () AS total FROM (
         SELECT 'page' AS what, path FROM payload_pages
         WHERE (substr(path, -length(?) - 1) = '/' || ? OR substr(path, -length(?) - 4) = '/' || ? || '.md') ${source ? "AND source_id = ?" : ""}
         UNION ALL
         SELECT 'file', path FROM payload_files WHERE substr(path, -length(?) - 1) = '/' || ? ${source ? "AND source_id = ?" : ""}
       ) ORDER BY length(path) LIMIT 2`,
    )
    .all(target, target, target, target, ...(source ? [source.id] : []), target, target, ...(source ? [source.id] : [])) as {
    what: "page" | "file";
    path: string;
    total: number;
  }[];
  if (endings.length === 1 && endings[0].total === 1) {
    return endings[0].what === "page" ? { kind: "page", page: page(endings[0].path)! } : { kind: "file", file: file(endings[0].path)! };
  }

  // A piece of a path.
  const piece = pathsContaining(db, target, CANDIDATES_SHOWN + 1, source?.id);
  if (piece.total === 0) {
    return {
      kind: "failed",
      text: `No topic, folder, page or file of ${source ? source.title : "the payload collections"} is named "${shown(target)}". payloads_topics filter="${shown(target, 60)}" lists topics and folders with that word; payloads_search finds it in pages and files.`,
    };
  }
  if (piece.total === 1) {
    const only = piece.paths[0];
    return only.what === "page" ? { kind: "page", page: page(only.path)! } : { kind: "file", file: file(only.path)! };
  }
  const more = piece.total > piece.paths.length ? `\n  ... and ${count(piece.total - piece.paths.length)} more; payloads_search finds them by name.` : "";
  return {
    kind: "failed",
    text: `"${shown(target)}" lies in ${count(piece.total)} paths, so nothing was read. Pass one of these as target, or more of the path:\n${piece.paths.map((p) => `  ${p.path}`).join("\n")}${more}`,
  };
}

export interface ReadOptions {
  outlineOnly: boolean;
  section?: string;
  codeOnly: boolean;
  offset: number;
}

/** A page as asked for: its outline, one section, its code blocks, or the whole of it in slices. */
export function readPage(page: PayloadPageRow, options: ReadOptions): Answer {
  const headings = JSON.parse(page.outline) as Heading[];
  const title = withoutFootnotes(page.title);
  const header = `# ${title}\n${page.url}\n\n`;
  const outline = headings.map((h) => `${"  ".repeat(h.level - 1)}${withoutFootnotes(h.text)}`);
  const facts = { kind: "page", source: page.source_id, path: page.path, name: title, url: page.url };

  if (options.outlineOnly) {
    const size = count(page.content.length);
    const lines = outlineLines(page.content, headings);
    const summary =
      headings.length === 0
        ? `Page is ${size} chars and has no headings, so read it without section.`
        : `Page is ${size} chars in ${headings.length} sections. Read one with section=<heading>, adding codeOnly=true for its commands only.`;
    return { text: header + summary + (lines.length > 0 ? `\n\n${lines.join("\n")}` : ""), structured: { ...facts, outline: lines, content: "", truncated: false } };
  }

  let content: string;
  let note = "";
  if (options.section) {
    const match = findHeading(headings, options.section);
    if (!match.heading) {
      return {
        text: `Section "${shown(options.section)}" not found in "${title}". Available sections:\n${outline.join("\n")}`,
        structured: { ...facts, outline, content: "", truncated: false },
        isError: true,
      };
    }
    content = sectionText(page.content, match.heading, headings);
    if (match.sameName > 0) note = `(${count(match.sameName + 1)} sections of this page are named "${shown(plainText(match.heading.text))}"; this is the first.)`;
    else if (!match.exact) note = `(no section is named exactly "${shown(plainText(options.section))}"; this is the first whose name contains it.)`;
  } else {
    content = page.content;
  }
  if (options.codeOnly) {
    const blocks = extractCodeBlocks(content);
    content = blocks.length > 0 ? blocks.map(printCodeBlock).join("\n\n") : "(no code blocks found)";
  }

  // A long text comes in slices, and a slice that is cut says where the next one starts.
  const whole = content.length;
  const end = endOfSlice(content, options.offset);
  const slice = content.slice(options.offset, end);
  const truncated = end < whole;
  const nextOffset = truncated ? end : undefined;
  let body: string;
  if (slice.length === 0) {
    body = `Nothing left to read: the ${options.section ? "section" : "page"} is ${count(whole)} characters and the offset is ${options.offset}.`;
  } else {
    body = slice;
    if (truncated) {
      body +=
        `\n\n--- [TRUNCATED at ${nextOffset} of ${count(whole)} characters. Read the rest with offset=${nextOffset}, ` +
        `or use section= for a smaller part. Sections:\n${outline.join("\n")}`;
    }
  }
  return {
    text: header + (note ? `${note}\n\n` : "") + body,
    structured: { ...facts, outline, content: body, truncated, ...(nextOffset !== undefined ? { nextOffset } : {}) },
  };
}

/** A file: a text file as it is written, in one block; a wordlist or another file with its size and its link. */
function readFile(file: PayloadFileRow, offset: number): Answer {
  const where = file.described_by ? ` Described in: ${file.described_by}.` : "";
  const facts = { source: file.source_id, path: file.path, name: file.name, rawUrl: file.raw_url, url: file.url, bytes: file.bytes };
  if (file.kind !== "text") {
    const lines = file.lines ? `, ${count(file.lines)} lines` : "";
    const text =
      `File: ${file.path}\n` +
      `${file.kind === "wordlist" ? "Wordlist" : whatItIs(file.path)}, ${sizeOf(file.bytes)}${lines}.${where}\n` +
      `Download: ${file.raw_url}` +
      (file.preview ? `\nFirst lines:\n${file.preview.split("\n").map((line) => `  ${line}`).join("\n")}` : "");
    return { text, structured: { kind: file.kind, ...facts, ...(file.lines ? { lines: file.lines } : {}) } };
  }
  const whole = file.content!;
  const end = endOfSlice(whole, offset);
  const slice = whole.slice(offset, end);
  const truncated = end < whole.length;
  const nextOffset = truncated ? end : undefined;
  const notice = truncated ? `\n\n--- [TRUNCATED at ${nextOffset} of ${count(whole.length)} characters. Read the rest with offset=${nextOffset}.]` : "";
  const fence = "`".repeat(Math.max(3, longestFence(slice) + 1));
  const language = /^[\w+-]{1,24}$/.test(file.ext) ? file.ext : "";
  // The block stands in the text only: structured content holds the file's text, so that slices join.
  const content = slice + notice;
  const body = slice.length === 0 ? `Nothing left to read: the file is ${count(whole.length)} characters and the offset is ${offset}.` : `${fence}${language}\n${slice}\n${fence}${notice}`;
  // The raw link stands in the text too: an agent that writes the text out through its own tools can change its line endings, and a download keeps the file byte for byte.
  return {
    text: `File: ${file.path}\nText, ${sizeOf(file.bytes)}, ${count(file.lines ?? 0)} lines.${where}\n${file.url}\nRaw: ${file.raw_url}\n\n${body}`,
    structured: { kind: "text", ...facts, lines: file.lines, content, truncated, ...(nextOffset !== undefined ? { nextOffset } : {}) },
  };
}

/** A topic or folder: what it holds, and the sections of its README. */
function readFolder(db: DatabaseSync, source: PayloadSource, revision: string, folder: string, topic: PayloadTopicRow | null): Answer {
  const held = folderContents(db, source.id, folder);
  const listOnly = source.holds !== "all";
  const pages = topic?.pages ?? held.pages.length + held.subfolders.reduce((n, s) => n + s.pages, 0);
  const files = topic?.files ?? held.files.length + held.subfolders.reduce((n, s) => n + s.files, 0);
  // A collection read whole is listed by name; a listed one by size, the handy small lists first.
  const filesShown = listOnly ? held.files : [...held.files].sort((a, b) => a.path.localeCompare(b.path));
  const filesShownMax = listOnly ? FILES_SHOWN_LISTED : FILES_SHOWN;
  const readme = readmeOf(db, source.id, folder);
  const description = topic?.description ?? readme?.summary ?? "";
  const topicsByPath = new Map(listPayloadTopics(db, source.id).map((t) => [t.topic, t]));

  const lines = [
    `${listOnly ? "Folder" : "Topic"}: ${folder || source.title}`,
    `${source.title} at ${revision}: ${listOnly ? `${plural(files, "file")}, ${sizeOf(topic?.bytes ?? 0)}` : `${plural(pages, "page")}, ${plural(files, "file")}`}.`,
    payloadFolderUrl(source, revision, folder),
  ];
  if (description) lines.push("", description);
  if (held.pages.length > 0) {
    lines.push("", "Pages (read one with payloads_get, target as printed):");
    for (const p of held.pages.slice(0, PAGES_SHOWN)) lines.push(`  ${p.path}  (${count(p.chars)} chars)`);
    const more = cut(held.pages.length, PAGES_SHOWN, "pages", source);
    if (more) lines.push(more);
  }
  if (filesShown.length > 0) {
    const kinds = new Set(filesShown.map((f) => f.kind));
    const legend = [
      kinds.has("text") ? "text files are read here with payloads_get" : "",
      kinds.has("wordlist") || kinds.has("download") ? "wordlists and other files are downloaded from the link payloads_get gives" : "",
    ].filter(Boolean);
    lines.push("", `Files (${legend.join("; ")}):`);
    for (const f of filesShown.slice(0, filesShownMax)) lines.push(`  ${f.kind.padEnd(9)} ${sizeOf(f.bytes).padStart(8)}  ${f.path}`);
    const more = cut(filesShown.length, filesShownMax, "files", source);
    if (more) lines.push(more);
  }
  if (held.subfolders.length > 0) {
    lines.push("", "Subfolders (pass one as target):");
    for (const s of held.subfolders) {
      const about = topicsByPath.get(s.folder)?.description ?? "";
      lines.push(`  ${s.folder}  (${plural(s.files, "file")}${s.pages ? `, ${plural(s.pages, "readme")}` : ""})${about ? `: ${about.slice(0, 120)}` : ""}`);
    }
  }
  // A short README is read whole and is in the list of pages; a long one gets its sections here.
  if (readme) {
    const headings = JSON.parse(readme.outline) as Heading[];
    if (headings.length > 1 && readme.content.length >= 3_000) {
      lines.push("", `Sections of ${readme.path} (${count(readme.content.length)} chars), read one with section=:`, ...outlineLines(readme.content, headings).map((l) => `  ${l}`));
    }
  }
  return {
    text: lines.join("\n"),
    structured: {
      kind: "topic",
      source: source.id,
      path: folder,
      name: folder.split("/").pop() ?? source.title,
      url: payloadFolderUrl(source, revision, folder),
      description,
      pages: held.pages.map((p) => ({ path: p.path, title: p.title, chars: p.chars })),
      files: filesShown.slice(0, filesShownMax).map((f) => ({ path: f.path, kind: f.kind, bytes: f.bytes, ...(f.lines !== null ? { lines: f.lines } : {}) })),
      subfolders: held.subfolders.map((s) => ({ path: s.folder, files: s.files })),
      ...(readme ? { readme: readme.path } : {}),
    },
  };
}

/** The map, or the part of it a filter word narrows it to. */
function theMap(db: DatabaseSync, revision: (source: PayloadSource) => string, filter: string | undefined, sourceId?: string): { text: string; sources: unknown[] } {
  const sources = (sourceId ? [sourceOf(sourceId)] : PAYLOAD_SOURCES).filter((s) => payloadCounts(db, s.id).topics > 0);
  const infos = sources.map((s) => {
    const totals = payloadCounts(db, s.id);
    return { id: s.id, title: s.title, revision: revision(s), topics: totals.topics, pages: totals.pages, files: totals.files };
  });
  const lines: string[] = [];
  for (const source of sources) {
    const info = infos.find((i) => i.id === source.id)!;
    const listOnly = source.holds !== "all";
    const topics = listPayloadTopics(db, source.id);
    if (filter) {
      const matches = topicsMatching(db, filter, source.id);
      lines.push(`${source.title}: ${matches.length} of ${topics.length} ${listOnly ? "folders" : "topics"} match "${shown(filter, 60)}"`);
      for (const { topic, example } of matches) {
        const by = example ? (example.what === "file" ? `  [file: ${example.path}]` : `  [page: ${example.path}]`) : "";
        lines.push(`- ${topic.topic}${countsOf(topic.pages, topic.files, listOnly)}${topic.description ? `: ${topic.description}` : ""}${by}`);
      }
      continue;
    }
    lines.push(
      `${source.title} (revision ${info.revision}): ${listOnly ? `${count(info.topics)} folders, ${count(info.files)} files` : `${count(info.topics)} topics, ${count(info.pages)} pages, ${count(info.files)} files`}`,
    );
    // The whole of a collection read whole; the top two levels of a listed one, each with how many folders lie under it.
    const depthShown = listOnly ? 2 : 1;
    for (const topic of topics) {
      if (topic.topic.split("/").length > depthShown) continue;
      const under = topics.filter((t) => t.topic.startsWith(`${topic.topic}/`) && t.topic.split("/").length > depthShown).length;
      const counts = countsOf(topic.pages, topic.files, listOnly);
      const listed = under > 0 ? (counts ? `${counts.slice(0, -1)}, ${count(under)} subfolders)` : ` (${count(under)} subfolders)`) : counts;
      lines.push(`- ${topic.topic}${listed}${topic.description ? `: ${topic.description}` : ""}`);
    }
  }
  lines.push(
    "",
    filter
      ? "Pass one as target to payloads_get."
      : `Pass a topic or a folder to payloads_get as target, as printed here or by its name alone ("SQL Injection", "upload"); a filter word narrows this map; payloads_search finds a term.`,
  );
  return { text: lines.join("\n"), sources: infos };
}

/** How a search result is named in the tool's text: "[page] path (28,366 chars)", "[wordlist] path (8.0 MB, 21,145 lines)". */
const labelOf = (h: { what: "page" | "file"; path: string; kind: "page" | FileKind; bytes: number; lines?: number | null }): string =>
  h.what === "page"
    ? `[page] ${h.path} (${count(h.bytes)} chars)`
    : `[${h.kind}] ${h.path} (${sizeOf(h.bytes)}${h.lines ? `, ${count(h.lines)} lines` : ""})`;

export function registerPayloadTools(server: McpServer, active: () => Index): void {
  /** The commit the index holds a collection at, as seven characters. */
  const commits = active().meta.collections ?? active().meta.payloads;
  const revision = (source: PayloadSource): string => (commits?.[source.recordKey] ?? "").slice(0, 7) || "unknown";
  const db = (): DatabaseSync | string => {
    const database = active().db;
    return hasPayloads(database) ? database : NO_PAYLOADS;
  };
  const sourceSchema = z
    .enum(PAYLOAD_SOURCES.map((s) => s.id) as [string, ...string[]])
    .describe(`Collection: "${PAYLOAD_SOURCES[0].id}" for ${PAYLOAD_SOURCES[0].title}, "${PAYLOAD_SOURCES[1].id}" for ${PAYLOAD_SOURCES[1].title}. Only needed when both have what you pass.`);
  const READONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

  server.registerTool(
    "payloads_topics",
    {
      title: "Payload Collections Map",
      description:
        "The map of two payload collections: Payloads All The Things, a topic per attack type with its pages and ready-made files " +
        "(payload lists, bypass files, polyglots), and SecLists, wordlists and webshells by use, listed with their sizes and download links; " +
        "a webshell is listed in both, never held as text. " +
        "Read it once to see what exists; a filter word narrows it to the topics and folders whose name, description or file names contain it. " +
        "It takes a word, not a question. Read a topic, folder or file with payloads_get.",
      inputSchema: {
        filter: z
          .string()
          .max(MAX_FILTER)
          .optional()
          .describe("Optional word that a topic's or folder's name, description or file names must contain, case-insensitive (e.g. 'upload', 'password', 'shell'). Omit for the whole map, about 16,000 characters."),
        source: sourceSchema.optional(),
      },
      outputSchema: {
        sources: z.array(z.object({ id: z.string(), title: z.string(), revision: z.string(), topics: z.number(), pages: z.number(), files: z.number() })),
        map: z.string(),
      },
      annotations: READONLY,
    },
    async ({ filter, source }) => {
      const database = db();
      if (typeof database === "string") return error(database);
      const map = theMap(database, revision, filter?.trim(), source);
      return { content: [{ type: "text", text: map.text }], structuredContent: { sources: map.sources, map: map.text } };
    },
  );

  server.registerTool(
    "payloads_get",
    {
      title: "Read a Payload Topic, Page or File",
      description:
        "Read one thing of the payload collections by name or by path. A topic by name ('SQL Injection', 'upload', 'jwt') lists its pages, its files " +
        "and the sections of its README; a folder of SecLists ('Passwords/Default-Credentials') lists its wordlists with sizes; a page is read whole, " +
        "in one section or as its code blocks; a text file of Payloads All The Things (a bypass file, a payload list, a polyglot) comes back as written, " +
        "ready to be saved under its name; a webshell or other server-side program (in either collection), a file antivirus software flags, a wordlist or a binary file " +
        "comes back with its size and its download link. " +
        "It takes a name, a path or a link, not a question: " +
        "payloads_topics shows what exists, payloads_search finds a term. Text comes in slices of up to 20,000 characters.",
      inputSchema: {
        target: z
          .string()
          .min(1)
          .max(MAX_TARGET)
          .describe('A topic by name ("SQL Injection", "upload"), a folder ("Passwords/Default-Credentials", "Web-Shells"), a page ("SQL Injection/README.md") or a file ("Web-Shells/PHP/php-backdoor.php"), as the map and the listings print it. A link to a file of either collection works too. When several things share what you pass, the tool names them instead of guessing.'),
        source: sourceSchema.optional(),
        outlineOnly: z.boolean().default(false).describe("For a page, or for a topic (its README): the headings with the size of each section instead of the content."),
        section: z
          .string()
          .max(300)
          .optional()
          .describe("For a page, or for a topic (its README): the heading of the one section to read. A heading with exactly that text is preferred, else the first whose text contains it."),
        codeOnly: z.boolean().default(false).describe("For a page, or for a topic (its README): only the fenced code blocks (commands and payloads)."),
        offset: z.number().int().min(0).default(0).describe("Skip this many characters of a long text. A truncated response ends with the offset where the rest continues."),
      },
      outputSchema: {
        kind: z.enum(["topic", "page", "text", "wordlist", "download"]),
        source: z.string(),
        path: z.string(),
        name: z.string(),
        url: z.string().describe("The page or file on GitHub, at the commit the index holds"),
        rawUrl: z.string().optional().describe("A file as plain text, to download or to pipe into a tool"),
        bytes: z.number().optional(),
        lines: z.number().nullable().optional(),
        description: z.string().optional(),
        pages: z.array(z.object({ path: z.string(), title: z.string(), chars: z.number() })).optional(),
        files: z.array(z.object({ path: z.string(), kind: z.string(), bytes: z.number(), lines: z.number().nullable().optional() })).optional(),
        subfolders: z.array(z.object({ path: z.string(), files: z.number() })).optional(),
        readme: z.string().optional().describe("Path of a folder's README"),
        outline: z.array(z.string()).optional(),
        content: z.string().optional(),
        truncated: z.boolean().optional(),
        nextOffset: z.number().optional().describe("Where the rest of a truncated text continues (pass it as offset); absent when everything was returned"),
      },
      annotations: READONLY,
    },
    async ({ target, source, outlineOnly, section, codeOnly, offset }) => {
      const database = db();
      if (typeof database === "string") return error(database);
      const found = resolve(database, target, source);
      if (found.kind === "failed") return error(found.text);
      const options: ReadOptions = { outlineOnly, section, codeOnly, offset };
      if (found.kind === "page") {
        const answer = readPage(found.page, options);
        return answer.isError ? error(answer.text) : { content: [{ type: "text", text: answer.text }], structuredContent: answer.structured };
      }
      if (found.kind === "file") {
        const answer = readFile(found.file, offset);
        return { content: [{ type: "text", text: answer.text }], structuredContent: answer.structured };
      }
      // A topic asked for a section, its code or an outline means its README: the page that describes it.
      const readme = readmeOf(database, found.source.id, found.folder);
      if (readme && (outlineOnly || section || codeOnly)) {
        const answer = readPage(readme, options);
        const text = `Topic: ${found.folder}\n\n${answer.text}`;
        return answer.isError ? error(text) : { content: [{ type: "text", text }], structuredContent: answer.structured };
      }
      const answer = readFolder(database, found.source, revision(found.source), found.folder, found.topic);
      return { content: [{ type: "text", text: answer.text }], structuredContent: answer.structured };
    },
  );

  server.registerTool(
    "payloads_search",
    {
      title: "Search Payload Collections",
      description:
        "Search the payload collections for terms: a technique, a word of a file name, a payload's fragment ('jwt alg none', 'upload bypass', " +
        "'onerror'). With match='exact' it finds text exactly as typed, in the case it is typed, and returns the lines ('alg\": \"none', '<?php system'). " +
        "It takes terms, not a question: name the technique or the words. When you know the topic, payloads_get reads it without searching.",
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(MAX_QUERY)
          .describe("Terms ('jwt alg none', 'htaccess'), or with match='exact' the text as typed ('alg\": \"none', '<%= system(')"),
        match: z.enum(["terms", "exact"]).default("terms").describe("'terms' ranks pages and files by the terms; 'exact' finds the text as typed and returns its lines."),
        extension: z.string().max(24).optional().describe("Only files with this ending, with or without the dot (e.g. 'php', '.htaccess', 'txt')"),
        source: sourceSchema.optional(),
        limit: z.number().int().min(1).max(25).default(10).describe("Max results (default 10)"),
      },
      outputSchema: {
        results: z.array(
          z.object({
            kind: z.string().describe("page, text, wordlist or download"),
            source: z.string(),
            path: z.string().describe("Pass it to payloads_get as target"),
            name: z.string(),
            bytes: z.number(),
            line: z.number().optional().describe("Line of the first occurrence, for an exact search"),
            snippet: z.string(),
            url: z.string(),
          }),
        ),
      },
      annotations: READONLY,
    },
    async ({ query, match, extension: ending, source, limit }) => {
      const database = db();
      if (typeof database === "string") return error(database);
      const ext = ending ? ending.replace(/^\./, "").toLowerCase() || undefined : undefined;
      const options = { sourceId: source, ext, limit };
      const title = (id: string) => sourceOf(id).title;
      const scope = `${ext ? ` with ending .${ext}` : ""}${source ? ` in ${title(source)}` : ""}`;

      if (match === "exact") {
        const { hits, total } = findExact(database, query, options);
        const results = hits.map((h) => ({
          kind: h.kind,
          source: h.source_id,
          path: h.path,
          name: h.name,
          bytes: h.bytes,
          ...(h.lines[0] ? { line: h.lines[0].line } : {}),
          snippet: h.lines.map((l) => `${l.line}: ${l.text}`).join("\n"),
          url: h.url,
        }));
        const head =
          total === 0
            ? `No page or file of the payload collections holds "${shown(query)}". Payloads All The Things is searched by its text, SecLists by its file names.`
            : `Exact text "${shown(query)}": ${count(total)} ${total === 1 ? "page or file holds" : "pages and files hold"} it${total > hits.length ? ` (first ${hits.length})` : ""}.\n\n`;
        const list = hits
          .map((h, i) =>
            [`${i + 1}. ${labelOf({ ...h, lines: null })}  (${h.count > 0 ? `${count(h.count)} times` : "by name"}, ${title(h.source_id)})`, ...h.lines.map((l) => `   line ${l.line}: ${l.text}`)].join("\n"),
          )
          .join("\n\n");
        return { content: [{ type: "text", text: head + list }], structuredContent: { results } };
      }

      const hits = searchPayloads(database, query, options);
      const terms = payloadTerms(query);
      const asked = searchTerms(query).length;
      const results = hits.map((h) => ({ kind: h.kind, source: h.source_id, path: h.path, name: h.name, bytes: h.bytes, snippet: h.snippet.replace(/\n+/g, " ").trim(), url: h.url }));
      const note = asked > MAX_TERMS ? ` Only the first ${MAX_TERMS} of ${asked} terms were searched.` : "";
      const text =
        hits.length === 0
          ? `No page or file of the payload collections matched "${shown(query)}"${scope}.${note} Name the technique or pass fewer or other terms; payloads_topics lists what exists.`
          : `Terms ${terms.map((t) => `"${t}"`).join(", ")}${scope}: ${hits.length} results.${note}\n\n` +
            hits
              .map((h, i) => {
                const lines = [`${i + 1}. ${labelOf(h)}  (${title(h.source_id)})`];
                if (h.what === "file" && h.described_by) lines.push(`   in: ${h.described_by}`);
                if (h.snippet) lines.push(`   ${h.snippet.replace(/\n+/g, " ").trim()}`);
                return lines.join("\n");
              })
              .join("\n\n");
      return { content: [{ type: "text", text }], structuredContent: { results } };
    },
  );
}
