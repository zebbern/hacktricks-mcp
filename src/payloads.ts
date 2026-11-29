/**
 * The payload collections behind the payloads_* tools (src/payloads-tools.ts):
 * ready-made payloads, bypass files and wordlists, kept apart from the
 * HackTricks books. Shared by the indexer and the server, so what a file
 * is and where it is online is derived in one place.
 */
import { codeBlocks } from "./markdown.js";

export interface PayloadSource {
  /** Stored in the `source_id` column and returned with every answer. */
  id: string;
  title: string;
  /** GitHub repository, `owner/name`. */
  repository: string;
  /** The key of the source's commit in data/upstream.json. */
  recordKey: string;
  license: string;
  /**
   * How much of the source the index holds. `all`: every file, read whole
   * when it is text. `catalogue`: the file listing with the folder readmes;
   * the other files are listed with their size and their link, because the
   * repository is too large to download for a list of paths.
   */
  holds: "all" | "catalogue";
}

export const PAYLOAD_SOURCES: PayloadSource[] = [
  {
    id: "payloads",
    title: "Payloads All The Things",
    repository: "swisskyrepo/PayloadsAllTheThings",
    recordKey: "payloads-all-the-things",
    license: "MIT",
    holds: "all",
  },
  {
    id: "seclists",
    title: "SecLists",
    repository: "danielmiessler/SecLists",
    recordKey: "seclists",
    license: "MIT",
    holds: "catalogue",
  },
];

/** The source an id, a repository name or a link names ("seclists", "SecLists"). */
export function payloadSource(id: string): PayloadSource | undefined {
  return PAYLOAD_SOURCES.find((s) => nameKey(s.id) === nameKey(id) || nameKey(s.repository.split("/")[1]) === nameKey(id));
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** A file or page of a collection as it is at the commit the index holds. */
export const payloadFileUrl = (source: PayloadSource, revision: string, path: string): string =>
  `https://github.com/${source.repository}/blob/${revision}/${encodePath(path)}`;

/** A file as plain text, to download or to pipe into a tool. */
export const payloadRawUrl = (source: PayloadSource, revision: string, path: string): string => {
  const [owner, name] = source.repository.split("/");
  return `https://raw.githubusercontent.com/${owner}/${name}/${revision}/${encodePath(path)}`;
};

/** A folder of a collection as it is at that commit. */
export const payloadFolderUrl = (source: PayloadSource, revision: string, folder: string): string =>
  `https://github.com/${source.repository}/tree/${revision}${folder ? `/${encodePath(folder)}` : ""}`;

/**
 * What a link to a file of one of the collections names: its source and its
 * path, or null for any other link. Agents copy links they have seen.
 */
export function payloadLink(link: string): { source: PayloadSource; path: string } | null {
  const m = /^https:\/\/(?:raw\.githubusercontent\.com|github\.com)\/([^/\s]+)\/([^/\s]+)\/(?:blob\/|tree\/)?([0-9a-f]{7,40}|master|main)\/(.+)$/i.exec(
    link.trim().replace(/[?#].*$/, ""),
  );
  if (!m) return null;
  const source = payloadSource(m[2]);
  const same = source && source.repository.toLowerCase() === `${m[1]}/${m[2]}`.toLowerCase();
  return same ? { source: source!, path: decodeURIComponent(m[4]).replace(/\/+$/, "") } : null;
}

/**
 * How a file can be used, and so what payloads_get returns for it:
 *   text      its content is in the index and is returned
 *   wordlist  a list to download: its size, its first lines when the index
 *             holds them, and its link are returned
 *   download  an image, an archive or a program: its size and link are returned
 */
export type FileKind = "text" | "wordlist" | "download";

/** A text file up to this size is returned whole; a larger one is a wordlist. */
export const TEXT_LIMIT = 64 * 1024;

/** Endings of lists: one entry per line, made to be handed to a tool. */
const LIST_ENDINGS = new Set(["txt", "lst", "list", "csv", "dic", "dico", "names", "wordlist"]);

/** The ending of a file name, in lower case and without the dot; empty when it has none (".htaccess" has the ending "htaccess"). */
export const extensionOf = (name: string): string => {
  const base = name.split("/").pop() ?? name;
  const at = base.lastIndexOf(".");
  return at < 0 ? "" : base.slice(at + 1).toLowerCase();
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The text of a file, as written, or null when it is not text: a file with a
 * NUL byte, or one that is not valid UTF-8, cannot be handed over exactly.
 */
export function fileText(buffer: Buffer): string | null {
  if (buffer.includes(0)) return null;
  try {
    return utf8.decode(buffer);
  } catch {
    return null;
  }
}

/** What a file the index read is: text when its content is and it is small enough, a wordlist when it is larger, else a download. */
export function kindOfText(text: string | null): FileKind {
  return text === null ? "download" : text.length <= TEXT_LIMIT ? "text" : "wordlist";
}

/** What a file that is only listed is, from its name. */
export function kindOfListed(name: string): FileKind {
  const ext = extensionOf(name);
  return LIST_ENDINGS.has(ext) ? "wordlist" : "download";
}

/** The middle of the antivirus industry's test file, as every scanner knows it. */
const ANTIVIRUS_TEST = "EICAR-STANDARD-ANTIVIRUS-TEST-FILE";

/**
 * Whether a text holds the antivirus test file. That file exists to set off
 * every scanner, so a collection's copy is listed with its link and never
 * held: inside the index it would put a detection inside the npm package and
 * the release, on any scanner that looks into a database.
 */
export const isAntivirusTest = (text: string): boolean => text.includes(ANTIVIRUS_TEST);

/**
 * Endings of programs that run on a server as they are: a shell, a page of
 * server-side code. Such a file is listed with its link and never held:
 * antivirus software flags its text wherever that lands in a file, and an
 * agent host that logs a tool's answer is one of them.
 */
const PROGRAM_ENDINGS = new Set(
  (
    "php php3 php4 php5 php6 php7 php8 pht phtml phar phpt " +
    "asp aspx asa asmx ashx axd jsp jspx jspf jsw jsv cfm cfml shtml shtm stm"
  ).split(" "),
);

/**
 * Whether a file is a program that runs on a server as it is: by its ending,
 * or because it is named as a shell. A shell is disguised as an image or a
 * certificate to pass an upload filter, and keeps the word in its name.
 *
 * By name, not by what a file holds: the bypass files an agent wants as
 * text (`.htaccess`, `web.config`) and lists of payloads wrapped in PHP
 * hold server-side tags too.
 */
export const isServerProgram = (path: string): boolean =>
  PROGRAM_ENDINGS.has(extensionOf(path)) || /shell/i.test(path.split("/").pop() ?? path);

/**
 * What a page is about, for a listing: the first sentence of its first
 * paragraph of prose, without markup, cut at `max` characters. Empty when the
 * page opens with anything else (a list, a table, an image, a heading alone).
 */
export function describe(content: string, max = 160): string {
  const lines = content.split("\n");
  const blocks = codeBlocks(lines);
  const text = lines
    // Code blocks, tables and images say nothing about what a page is for.
    .filter((_, i) => !blocks.some(([from, to]) => from <= i && i < to))
    .join("\n")
    .replace(/^\|.*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<[^>]+>/g, "");
  // What stands before the first heading; when a title heading opens the
  // page, what stands under it.
  const sections = text.split(/^#{1,6}\s.*$/m);
  for (const section of [sections[0], sections[1] ?? ""]) {
    for (const paragraph of section.split(/\n\s*\n/)) {
      // A list after an opening line says what the page holds, not what it is.
      const lines = paragraph.split("\n");
      const list = lines.findIndex((line, i) => i > 0 && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line));
      const prose = lines
        .slice(0, list < 0 ? undefined : list)
        .join("\n")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/^\s*(>\s*)+/gm, "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:]|$)/g, "$1$2")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
      // Prose starts with a letter, a digit, a quote or a bracket, and has words in it.
      if (prose.length < 20 || !/^["'(\[]?[\p{L}\d]/u.test(prose) || (prose.match(/\p{L}/gu) ?? []).length < 15) continue;
      const sentence = /^(.*?[.!?])(?=\s+[A-Z0-9"'(\[]|\s*$)/su.exec(prose)?.[1] ?? prose;
      return sentence.length > max ? `${sentence.slice(0, max).replace(/\s+\S*$/, "")}…` : sentence;
    }
  }
  return "";
}

/** A name as a lookup compares it: in one case, without punctuation or spaces ("SQL-Injection" and "sql injection" are the same). */
export const nameKey = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** How a size is printed: bytes up to a thousand, then KB and MB. */
export const sizeOf = (bytes: number): string => {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(bytes < 1e4 ? 1 : 0)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
};
