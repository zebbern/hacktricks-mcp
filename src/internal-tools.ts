/**
 * The internal_* tools over Internal All The Things (src/internal.ts): a
 * lookup by name or by path, and a search for terms. They answer lookups and
 * take no question, like the payload tools (src/payloads-tools.ts), whose
 * page reader they share. Nothing of the collection reaches a caller through
 * any other tool.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  findExactInternal,
  findInternal,
  hasInternal,
  internalFolders,
  internalPagesIn,
  internalTerms,
  searchInternal,
  INTERNAL_MAX_TERMS,
  type InternalExactHit,
  type InternalHit,
  type InternalPageRow,
} from "./internal-db.js";
import { INTERNAL, internalFolderUrl } from "./internal.js";
import type { PayloadPageRow } from "./payloads-db.js";
import { quote } from "./payloads-db.js";
import { readPage } from "./payloads-tools.js";
import { shown } from "./reading.js";
import type { Index } from "./refresh.js";

const count = (n: number) => n.toLocaleString("en-US");
const error = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

// Longer than this is pasted text, not a name, a path or a term: it is
// refused at the schema instead of being echoed back or matched against.
const MAX_TARGET = 300;
const MAX_QUERY = 500;
/** How many titles an ambiguous name lists. */
const TITLES_SHOWN = 10;
/** How many search results an answer that is not a search lists. */
const POINTED = 5;

/** What the tools answer on an index without the collection: one built by a version before 0.5.0. */
const NO_INTERNAL =
  "This index has no Internal All The Things: it was built by a version before 0.5.0. Update the package (npx -y @zebbern/hacktricks-mcp@latest), or run npm run sync and restart the server.";

/** A page of the collection in the shape the shared page reader takes. */
const asPayloadPage = (page: InternalPageRow): PayloadPageRow => ({
  page_id: page.page_id,
  source_id: INTERNAL.id,
  path: page.path,
  title: page.title,
  topic: page.folder,
  summary: page.summary,
  outline: page.outline,
  content: page.content,
  url: page.url,
});

type Listing = { path: string; title: string; chars: number };
type Answer = { text: string; structured: Record<string, unknown> };

/** A page of a listing: its title, which is all an agent passes to read it, and its size. */
const pageLine = (page: Listing): string => `  - ${page.title} (${count(page.chars)} chars)`;

/** The whole map: each folder with its pages, by area. */
function theMap(db: DatabaseSync, revision: string): Answer {
  const folders = internalFolders(db);
  const areas = [...new Set(folders.map((f) => f.area))];
  const listed: Listing[] = [];
  const lines = [
    `Internal All The Things at ${revision}: ${count(folders.reduce((n, f) => n + f.pages, 0))} pages in ${areas.length} areas. Pass a page's title as target to read it; a folder's name lists its pages.`,
  ];
  for (const area of areas) {
    const inArea = folders.filter((f) => f.area === area);
    lines.push("", `${area}: ${count(inArea.reduce((n, f) => n + f.pages, 0))} pages`);
    for (const folder of inArea) {
      const pages = internalPagesIn(db, folder.folder);
      const name = folder.folder.slice(area.length + 1);
      lines.push(`  ${name || "(directly in the area)"}: ${count(pages.length)} pages`);
      for (const page of pages) {
        lines.push(`    ${pageLine(page)}`);
        listed.push(page);
      }
    }
  }
  return {
    text: lines.join("\n"),
    structured: {
      kind: "map",
      path: "",
      title: INTERNAL.title,
      url: INTERNAL.site,
      pages: listed,
      folders: folders.map((f) => ({ path: f.folder, pages: f.pages })),
      content: "",
      truncated: false,
    },
  };
}

/** A folder or an area: the pages that lie directly in it, and the folders under it. */
function theFolder(db: DatabaseSync, revision: string, folder: string): Answer {
  const pages = internalPagesIn(db, folder);
  const prefix = `${folder}/`;
  const subfolders = internalFolders(db).filter((f) => f.folder.startsWith(prefix) && !f.folder.slice(prefix.length).includes("/"));
  // An area ("cloud", "redteam") holds only subfolders, so the count says how many pages lie under it.
  const under = pages.length + subfolders.reduce((n, s) => n + s.pages, 0);
  const lines = [
    `Folder ${folder}: ${count(under)} pages of Internal All The Things at ${revision}${subfolders.length > 0 ? `, ${count(pages.length)} of them directly in it` : ""}.`,
    internalFolderUrl(revision, folder),
  ];
  if (pages.length > 0) lines.push("", "Pages (read one with internal_get, target as its title):", ...pages.map(pageLine));
  if (subfolders.length > 0) {
    lines.push("", "Subfolders (pass one as target):");
    for (const sub of subfolders) lines.push(`  ${sub.folder.slice(prefix.length)}: ${count(sub.pages)} pages`);
  }
  return {
    text: lines.join("\n"),
    structured: {
      kind: "folder",
      path: folder,
      title: folder.split("/").pop() ?? folder,
      url: internalFolderUrl(revision, folder),
      pages,
      folders: subfolders.map((s) => ({ path: s.folder, pages: s.pages })),
      content: "",
      truncated: false,
    },
  };
}

/** The search results an answer that is not a search points at. */
function pointed(hits: InternalHit[]): string {
  return hits.map((h, i) => [`${i + 1}. ${h.title} (${count(h.chars)} chars)`, `   path: ${h.path}`]).flat().join("\n");
}

export function registerInternalTools(server: McpServer, active: () => Index): void {
  const revision = (): string => (active().meta.collections?.[INTERNAL.recordKey] ?? "").slice(0, 7) || "unknown";
  const db = (): DatabaseSync | string => {
    const database = active().db;
    return hasInternal(database) ? database : NO_INTERNAL;
  };
  const READONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

  server.registerTool(
    "internal_get",
    {
      title: "Read an Internal All The Things Page",
      description:
        "Read a cheatsheet or playbook of Internal All The Things by its name: 'reverse shell', 'amsi bypass', " +
        "'ESC8', 'S3 buckets', 'Cobalt Strike', 'MSSQL command execution', 'GitHub Actions'. The name of a folder or an area " +
        "('aws', 'azure', 'evasion', 'cloud') lists its pages; no target returns the map of the collection " +
        "(shells, PowerShell, Mimikatz, Active Directory with the certificate attacks ESC1 to ESC15, AWS and Azure " +
        "checklists, C2 frameworks, red team access, evasion, persistence, CI/CD attacks). " +
        "A page is read whole, as its outline, in one section or as its code blocks. A name that several pages share, by their " +
        "title or by the name of their file, lists them instead of reading one ('edr'). It takes a name or a path, not a question.",
      inputSchema: {
        target: z
          .string()
          .max(MAX_TARGET)
          .optional()
          .describe('A page by its title ("Windows - AMSI Bypass", "Reverse Shell Cheat Sheet") or by words its title has ("reverse shell", "esc8"); a folder ("cloud/aws", "redteam/evasion") or an area ("active-directory", "cloud"); or the path of a page. Omit for the map of the collection.'),
        outlineOnly: z.boolean().default(false).describe("For a page: the headings with the size of each section instead of the content."),
        section: z
          .string()
          .max(300)
          .optional()
          .describe("For a page: the heading of the one section to read. A heading with exactly that text is preferred, else the first whose text contains it."),
        codeOnly: z.boolean().default(false).describe("For a page: only the code blocks (commands and payloads)."),
        offset: z.number().int().min(0).default(0).describe("Skip this many characters of a long page. A truncated response ends with the offset where the rest continues."),
      },
      outputSchema: {
        kind: z.enum(["map", "folder", "page"]),
        path: z.string(),
        title: z.string(),
        url: z.string().describe("A page on the rendered site; a folder on GitHub; the collection's site for the map"),
        sourceUrl: z.string().optional().describe("The page's markdown on GitHub, at the commit the index holds"),
        pages: z.array(z.object({ path: z.string(), title: z.string(), chars: z.number() })).optional(),
        folders: z.array(z.object({ path: z.string(), pages: z.number() })).optional(),
        outline: z.array(z.string()).optional(),
        content: z.string().optional(),
        truncated: z.boolean().optional(),
        nextOffset: z.number().optional().describe("Where the rest of a truncated page continues (pass it as offset); absent when everything was returned"),
      },
      annotations: READONLY,
    },
    async ({ target, outlineOnly, section, codeOnly, offset }) => {
      const database = db();
      if (typeof database === "string") return error(database);
      const asked = target?.trim() ?? "";
      const found = findInternal(database, asked);
      if (found.kind === "folder") {
        const answer = found.folder ? theFolder(database, revision(), found.folder) : theMap(database, revision());
        return { content: [{ type: "text", text: answer.text }], structuredContent: answer.structured };
      }
      if (found.kind === "page") {
        const answer = readPage(asPayloadPage(found.page), { outlineOnly, section, codeOnly, offset });
        if (answer.isError) return error(answer.text);
        // The page reader's facts name the collection (`source`) and the title (`name`); this tool's output schema has neither.
        const { name, source: _source, ...rest } = answer.structured;
        return { content: [{ type: "text", text: answer.text }], structuredContent: { ...rest, kind: "page", title: name, sourceUrl: found.page.source } };
      }
      if (found.kind === "several") {
        // A page the word names by the name of its file says so, because its title does not.
        const list = found.titles
          .slice(0, TITLES_SHOWN)
          .map((t) => `  ${t.title}  [${t.path}]${t.by === "file" ? "  (its file is named after the word)" : ""}`)
          .join("\n");
        const more = found.titles.length > TITLES_SHOWN ? `\n  ... and ${count(found.titles.length - TITLES_SHOWN)} more; internal_search finds them.` : "";
        return error(
          `"${shown(asked)}" fits ${count(found.titles.length)} pages of Internal All The Things, so none was read. Pass a title, or more of its words:\n${list}${more}`,
        );
      }
      // Nothing by that name: the best pages for its words save a call.
      const hits = searchInternal(database, asked, POINTED);
      return error(
        hits.length === 0
          ? `No page or folder of Internal All The Things is named "${shown(asked)}", and none holds its words. internal_get without a target shows the map; HackTricks (hacktricks_search) explains techniques in more depth.`
          : `No page or folder of Internal All The Things is named "${shown(asked)}". Pages that hold its words (pass a title or a path as target):\n${pointed(hits)}`,
      );
    },
  );

  const resultSchema = z.object({
    path: z.string().describe("Pass it to internal_get as target"),
    title: z.string().describe("Pass it to internal_get as target too"),
    folder: z.string(),
    chars: z.number().describe("Length of the page. Under about 8,000 is cheap to read whole; above that, read the outline first."),
    line: z.number().optional().describe("Line of the first occurrence, for an exact search"),
    snippet: z.string(),
    url: z.string().describe("The page on the rendered site"),
    sourceUrl: z.string().describe("The page's markdown on GitHub, at the commit the index holds"),
  });
  /** One search result as the tool's text names it. */
  const resultLines = (h: InternalHit, i: number): string[] => [
    `${i + 1}. ${h.title} (${count(h.chars)} chars)`,
    `   path: ${h.path}`,
    ...(h.snippet ? [`   ${h.snippet.replace(/\n+/g, " ").trim()}`] : []),
  ];

  server.registerTool(
    "internal_search",
    {
      title: "Search Internal All The Things",
      description:
        "Search the cheatsheets and playbooks of Internal All The Things for terms ('kerberoast', 'ntlm relay', " +
        "'amsi patch', 's3 bucket policy'). With match='exact' it finds text exactly as typed, in the case it is typed, " +
        "and returns its lines. It takes terms, not a question. When the page's title is known, internal_get reads it without searching.",
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(MAX_QUERY)
          .describe("Terms ('pass the hash', 'applocker bypass'), or with match='exact' the text as typed ('AmsiScanBuffer')"),
        match: z.enum(["terms", "exact"]).default("terms").describe("'terms' ranks the pages by relevance; 'exact' finds the text as typed and returns its lines."),
        limit: z.number().int().min(1).max(25).default(10).describe("Max results (default 10)"),
      },
      outputSchema: { results: z.array(resultSchema) },
      annotations: READONLY,
    },
    async ({ query, match, limit }) => {
      const database = db();
      if (typeof database === "string") return error(database);
      if (match === "exact") {
        const { hits, total } = findExactInternal(database, query, limit);
        const results = hits.map((h: InternalExactHit) => ({
          path: h.path,
          title: h.title,
          folder: h.folder,
          chars: h.chars,
          ...(h.lines[0] ? { line: h.lines[0].line } : {}),
          snippet: h.lines.map((l) => `${l.line}: ${l.text}`).join("\n"),
          url: h.url,
          sourceUrl: h.source,
        }));
        const list = hits
          .map((h, i) => [`${i + 1}. ${h.title} (${count(h.chars)} chars, ${count(h.count)} times)`, ...h.lines.map((l) => `   line ${l.line}: ${l.text}`)])
          .join("\n\n");
        const text =
          total === 0
            ? `No page of Internal All The Things holds "${shown(query)}".`
            : `Exact text "${shown(query)}": ${count(total)} ${total === 1 ? "page holds" : "pages hold"} it${total > hits.length ? ` (first ${hits.length})` : ""}.\n\n${list}`;
        return { content: [{ type: "text", text }], structuredContent: { results } };
      }
      const { terms, asked } = internalTerms(query);
      const hits = searchInternal(database, query, limit);
      const note = asked > INTERNAL_MAX_TERMS ? ` Only the first ${INTERNAL_MAX_TERMS} of ${asked} terms were searched.` : "";
      const text =
        hits.length === 0
          ? `No page of Internal All The Things matched "${shown(query)}".${note} Pass a title to internal_get; without a target it shows the map.`
          : `Terms ${terms.map(quote).join(", ")} in Internal All The Things: ${hits.length} results.${note}\n\n${hits.map(resultLines).join("\n\n")}`;
      const results = hits.map((h) => ({
        path: h.path,
        title: h.title,
        folder: h.folder,
        chars: h.chars,
        snippet: h.snippet.replace(/\n+/g, " ").trim(),
        url: h.url,
        sourceUrl: h.source,
      }));
      return { content: [{ type: "text", text }], structuredContent: { results } };
    },
  );
}
