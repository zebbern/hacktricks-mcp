/**
 * Index the payload collections (src/payloads.ts) for the payloads_* tools.
 *
 * Payloads All The Things comes as one tarball and is read whole into memory:
 * every file is indexed, a text file with its content. Nothing of it is
 * written to disk, where antivirus software removes the webshells before the
 * indexer gets to them. What it does not hold: the antivirus test file, a
 * program that runs on a server as it is (a shell: antivirus software flags
 * its text wherever that lands in a file, an agent host's log included), and
 * the pages that only say their content moved to InternalAllTheThings
 * (src/payloads.ts). SecLists is nearly two
 * gigabytes of wordlists and webshells, so only its file listing is fetched (one call to GitHub's API,
 * which allows 60 an hour without a token and more with GITHUB_TOKEN set) and
 * the README of each folder; its files are listed with their path, their size
 * and their link, to be downloaded.
 *
 * The folders are the topics an agent can ask for by name: the top-level
 * folders of Payloads All The Things, and every folder of SecLists, each with
 * what its README opens with.
 */
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { t as listTar } from "tar";
import { downloadBuffer } from "./download.js";
import { cleanMarkdown, extractOutline, pageTitle } from "../src/markdown.js";
import {
  describe,
  extensionOf,
  fileText,
  isAntivirusTest,
  isServerProgram,
  kindOfListed,
  kindOfText,
  payloadFileUrl,
  payloadRawUrl,
  PAYLOAD_SOURCES,
  type FileKind,
  type PayloadSource,
} from "../src/payloads.js";
import { insertPayloadFiles, insertPayloadPages, insertPayloadTopics, type PayloadFileRow, type PayloadPageRow } from "../src/payloads-db.js";

/** What one source gave: its page and file count, and the pages cleaning damaged. */
export interface PayloadIndex {
  pages: number;
  files: number;
  damaged: string[];
}

/** A file of a collection as the indexer gets it: listed, read as markdown, or read whole. */
interface Entry {
  path: string;
  size: number;
  markdown?: string;
  buffer?: Buffer;
}

const folderOf = (file: string): string => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
const isReadme = (file: string): boolean => file.split("/").pop() === "README.md";

/** GitHub's API speaks freely to a token; without one it allows few requests. */
const gitHubHeaders = (): Record<string, string> => {
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  return { Accept: "application/vnd.github+json", "User-Agent": "hacktricks-mcp", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
};

/** Every file of a repository at a commit: its path and its size. */
async function fileTree(repository: string, sha: string): Promise<{ path: string; size: number }[]> {
  const res = await fetch(`https://api.github.com/repos/${repository}/git/trees/${sha}?recursive=1`, { headers: gitHubHeaders() });
  if (!res.ok) {
    const limit = res.status === 403 || res.status === 429 ? "; GitHub limits requests without a token, so set GITHUB_TOKEN" : "";
    throw new Error(`File listing of ${repository} failed: HTTP ${res.status}${limit}`);
  }
  const body = (await res.json()) as { truncated?: boolean; tree?: { type: string; path: string; size?: number }[] };
  if (body.truncated || !body.tree) throw new Error(`The file listing of ${repository} at ${sha.slice(0, 7)} came back incomplete`);
  return body.tree.filter((entry) => entry.type === "blob").map((entry) => ({ path: entry.path, size: entry.size ?? 0 }));
}

/** A source that is read whole, straight out of its tarball into memory. */
async function readWhole(source: PayloadSource, sha: string): Promise<Entry[]> {
  const tarball = await downloadBuffer(source.repository, sha);
  const root = `${source.repository.split("/")[1]}-${sha}/`;
  const entries: Entry[] = [];
  const reading: Promise<void>[] = [];
  const parser = listTar({
    onReadEntry: (entry) => {
      // Regular files of the repository only: no folders, links or archive metadata.
      if (entry.type !== "File" || !entry.path.startsWith(root)) return;
      const file = entry.path.slice(root.length);
      const chunks: Buffer[] = [];
      reading.push(
        new Promise<void>((resolve, reject) => {
          entry.on("data", (chunk: Buffer) => chunks.push(chunk));
          entry.on("error", reject);
          entry.on("end", () => {
            const buffer = Buffer.concat(chunks);
            // Tarballs of GitHub hold text as UTF-8; a markdown file that is not stays a file.
            const markdown = /\.md$/i.test(file) ? fileText(buffer) : null;
            entries.push(markdown !== null ? { path: file, size: buffer.length, markdown } : { path: file, size: buffer.length, buffer });
            resolve();
          });
        }),
      );
    },
  });
  // The listeners go on first: a buffer is parsed as it is handed over, so "end" can come before the call returns.
  const done = new Promise<void>((resolve, reject) => {
    parser.on("end", resolve);
    parser.on("error", reject);
  });
  parser.end(tarball);
  await done;
  await Promise.all(reading);
  if (entries.length === 0) throw new Error(`The tarball of ${source.title} at ${sha.slice(0, 7)} holds no file under ${root}`);
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

/** A source that is listed: every path and size, and the README of each folder. */
async function readCatalogue(source: PayloadSource, sha: string): Promise<Entry[]> {
  const tree = await fileTree(source.repository, sha);
  const [owner, name] = source.repository.split("/");
  const readmes = new Map<string, Buffer>();
  const wanted = tree.filter((entry) => isReadme(entry.path));
  // A few at a time: some fifty small requests, finished in seconds.
  const pool = 4;
  let next = 0;
  await Promise.all(
    Array.from({ length: pool }, async () => {
      for (let i = next++; i < wanted.length; i = next++) {
        const entry = wanted[i];
        const url = `https://raw.githubusercontent.com/${owner}/${name}/${sha}/${entry.path.split("/").map(encodeURIComponent).join("/")}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${source.title}: ${entry.path}: HTTP ${res.status}`);
        readmes.set(entry.path, Buffer.from(await res.arrayBuffer()));
      }
    }),
  );
  console.log(`${source.title}: ${tree.length} files listed, ${readmes.size} readmes read`);
  return tree.map((entry) => {
    const buffer = readmes.get(entry.path);
    if (!buffer) return entry;
    const markdown = fileText(buffer);
    return markdown !== null ? { path: entry.path, size: buffer.length, markdown } : entry;
  });
}

/** The repository's own scaffolding stays out: dot-folders, folders starting with an underscore, and root files that are not pages. */
function kept(entry: Entry): boolean {
  const parts = entry.path.split("/");
  if (parts.slice(0, -1).some((part) => part.startsWith(".") || part.startsWith("_"))) return false;
  return parts.length > 1 || entry.markdown !== undefined;
}

/**
 * Turn what was read into the rows of the index. A page is cleaned as a
 * HackTricks page is, and `guard` says when that took more than scaffolding
 * out of it; a file is stored as it is.
 */
function rowsOf(
  source: PayloadSource,
  sha: string,
  entries: Entry[],
  guard: (raw: string, cleaned: string) => string[],
): { pages: Omit<PayloadPageRow, "page_id">[]; files: Omit<PayloadFileRow, "file_id">[]; damaged: string[] } {
  const keptEntries = entries.filter(kept);
  const pages: Omit<PayloadPageRow, "page_id">[] = [];
  const files: Omit<PayloadFileRow, "file_id">[] = [];
  const damaged: string[] = [];
  for (const entry of keptEntries) {
    if (entry.markdown !== undefined) {
      if (isAntivirusTest(entry.markdown)) {
        console.log(`${source.title}: ${entry.path} holds the antivirus test file and is left out`);
        continue;
      }
      const content = cleanMarkdown(entry.markdown);
      if (content.length < 40) continue; // skip stubs
      // Upstream keeps pages that only say their content moved to a collection the index does not hold; in a listing or a search they are a dead end.
      if (/Content of this page has been moved to \[InternalAllTheThings/i.test(content.slice(0, 400))) continue;
      const taken = guard(entry.markdown, content);
      if (taken.length > 0) damaged.push(`${source.id}: ${entry.path}: ${taken.join(", ")}`);
      pages.push({
        source_id: source.id,
        path: entry.path,
        // A README without a heading is named after its folder.
        title: pageTitle(content, isReadme(entry.path) ? `README of ${folderOf(entry.path)}` : path.basename(entry.path, ".md")),
        topic: folderOf(entry.path),
        summary: describe(content),
        outline: JSON.stringify(extractOutline(content)),
        content,
        url: payloadFileUrl(source, sha, entry.path),
      });
      continue;
    }
    // A file that was read is what its content is, unless it is the antivirus test file or a program that runs on a server as it is: those, like every file that is only listed, are known by their name.
    const read = entry.buffer ? fileText(entry.buffer) : null;
    const text = read !== null && !isAntivirusTest(read) && !isServerProgram(entry.path) ? read : null;
    const kind: FileKind = entry.buffer ? kindOfText(text) : kindOfListed(entry.path);
    files.push({
      source_id: source.id,
      path: entry.path,
      folder: folderOf(entry.path),
      name: entry.path.split("/").pop()!,
      ext: extensionOf(entry.path),
      kind,
      bytes: entry.size,
      lines: text === null ? null : text.split("\n").length,
      described_by: "",
      content: kind === "text" ? text! : null,
      preview: kind === "wordlist" && text !== null ? text.split("\n").slice(0, 5).map((line) => line.replace(/\r$/, "").slice(0, 120)).join("\n") : "",
      url: payloadFileUrl(source, sha, entry.path),
      raw_url: payloadRawUrl(source, sha, entry.path),
    });
  }
  // What explains a file: the README of its folder, or of the nearest folder above it that has one.
  const readmeFolders = new Set(pages.filter((page) => isReadme(page.path)).map((page) => folderOf(page.path)));
  const describedBy = (file: string): string => {
    const parts = folderOf(file).split("/").filter(Boolean);
    for (let i = parts.length; i > 0; i--) {
      if (readmeFolders.has(parts.slice(0, i).join("/"))) return `${parts.slice(0, i).join("/")}/README.md`;
    }
    return "";
  };
  for (const file of files) file.described_by = describedBy(file.path);
  return { pages, files, damaged };
}

/**
 * Index every collection at its commit. Returns the page and file count and
 * the pages cleaning damaged; the caller refuses the index when there are any.
 */
export async function indexPayloadSources(
  db: DatabaseSync,
  shas: Map<string, string>,
  guard: (raw: string, cleaned: string) => string[],
): Promise<PayloadIndex> {
  let pageCount = 0;
  let fileCount = 0;
  const damaged: string[] = [];
  for (const source of PAYLOAD_SOURCES) {
    const sha = shas.get(source.recordKey)!;
    const entries = source.holds === "all" ? await readWhole(source, sha) : await readCatalogue(source, sha);
    const { pages, files, damaged: hurt } = rowsOf(source, sha, entries, guard);
    damaged.push(...hurt);

    // The topics: for a source read whole its top-level folders, for one that is listed every folder.
    const depth = source.holds === "all" ? 1 : Infinity;
    const topics = new Map<string, { name: string; pages: number; files: number; bytes: number }>();
    const under = (file: string): string[] => file.split("/").slice(0, -1).slice(0, depth);
    const count = (file: string, bytes: number, page: boolean) => {
      const folders = under(file);
      folders.forEach((folder, i) => {
        const topic = folders.slice(0, i + 1).join("/");
        const entry = topics.get(topic) ?? { name: folder, pages: 0, files: 0, bytes: 0 };
        if (page) entry.pages++;
        else entry.files++;
        entry.bytes += bytes;
        topics.set(topic, entry);
      });
    };
    for (const page of pages) count(page.path, Buffer.byteLength(page.content), true);
    for (const file of files) count(file.path, file.bytes, false);

    insertPayloadTopics(
      db,
      [...topics].map(([topic, entry]) => ({
        source_id: source.id,
        topic,
        name: entry.name,
        description: pages.find((page) => page.path === `${topic}/README.md`)?.summary ?? "",
        pages: entry.pages,
        files: entry.files,
        bytes: entry.bytes,
      })),
    );
    insertPayloadPages(db, pages);
    insertPayloadFiles(db, files);
    pageCount += pages.length;
    fileCount += files.length;
    console.log(`${source.title}: indexed ${pages.length} pages, ${files.length} files, ${topics.size} topics (${sha.slice(0, 7)})`);
  }
  return { pages: pageCount, files: fileCount, damaged };
}
