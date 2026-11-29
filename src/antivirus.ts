/**
 * What antivirus software flags, and how the index holds it instead.
 *
 * Windows Defender (definitions of 2026-11-29) flags some texts of the
 * collections wherever they land in a file it scans, an agent host's session
 * log included; the log is then quarantined, so the agent loses the answer and
 * the host its record of the session. A file it flags is therefore listed with
 * its link and never held, as a webshell is, and a fenced block or an inline
 * snippet it flags is swapped for a note at index time. The note says why the
 * text is missing and where a person reads it, and asks the agent to hand the
 * link over instead of fetching the page, which would put the text into the
 * log all the same. Everything else on the page stays as it was written.
 *
 * A listed text is named by the SHA-256 of what the index would store (a
 * fenced block with its fences, an inline span without its backticks), so no
 * flagged text stands in this repository or in the package. The sync stops
 * when a listed text is no longer found: upstream changed it, and the list has
 * to be measured again (docs/development.md).
 *
 * What the list holds was measured, not guessed: each text as the index
 * stores it, written the way an agent host logs a tool result, in folders of
 * forty at a time (one folder of thousands under-reports), and each page that
 * was still flagged halved until the parts that are stood alone. With the
 * list applied, none of the 3,433 held texts is flagged.
 */
import { createHash } from "node:crypto";
import { codeBlocks, extractOutline, withoutFootnotes } from "./markdown.js";

export interface FlaggedText {
  /** A book's id, `payloads`, `seclists` or `internal`: the source as the index names it. */
  source: string;
  /** The page's path as the index stores it. */
  path: string;
  /** The SHA-256 of the flagged text. */
  sha256: string;
}

/**
 * Fenced code blocks, with their fences. A detection can need two blocks of a
 * page together, so a block that is harmless on its own is listed next to the
 * one it belongs to (listing the AMSI providers, a line that starts a session).
 */
export const FLAGGED_BLOCKS: FlaggedText[] = [
  // A webshell written to disk with OUTFILE, 6 lines of SQL.
  { source: "payloads", path: "SQL Injection/MySQL Injection.md", sha256: "bea5c1d00f8b5bc075e3c0ee4dc590d9c0e4796588d42e4175e1b4a98c92b603" },
  // A shell sent by mail, 3 lines.
  { source: "payloads", path: "File Inclusion/LFI-to-RCE.md", sha256: "191fc6ee6991dfd94c1bd8aaec20cbc133f5cadcaec459e2ef887b975191d64a" },
  // Two more shells, through PHP sessions and through pearcmd.
  { source: "payloads", path: "File Inclusion/LFI-to-RCE.md", sha256: "8f8c3b13dcdbcc62c735eea045c80a7ff6aad69e67d9b55cd305b1519f2c7990" },
  { source: "payloads", path: "File Inclusion/LFI-to-RCE.md", sha256: "de130899464e17257b6ec97b1d6e1ef6112bb134376c3e550777f7c25fedcfdb" },
  // A shell inside an archive, 14 lines.
  { source: "hacktricks", path: "pentesting-web/file-inclusion/README.md", sha256: "ed891eb0f3e79e76562bc63a66662e7ac2277b61824f6d60bb7c88a9938bbd26" },
  // Two shells put into an upload, 18 and 16 lines.
  { source: "hacktricks", path: "pentesting-web/file-upload/README.md", sha256: "d91a1e110120093ce5dc5a194f545cbf072197567a0066666ac4e780e9369043" },
  { source: "hacktricks", path: "pentesting-web/file-upload/README.md", sha256: "06708c1ab53ce2b4cb0d8eda210c4ae788c32cbf1474771fddb25daea04d8c44" },
  // The scan-buffer patch, 87 lines of PowerShell.
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "cded7a3cc392c436fd954a965402e02d642c445a581c73ebd5b85f931238ec2e" },
  // The patch in memory, 9 lines of PowerShell.
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "51b56c1849fb77fe9a4a2f29f0950a4f42d9876539f397616b51031b3a021eac" },
  // The reflection method, 3 lines of PowerShell.
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "b1f2f6c9db10f14edbe63abb4079f095a007268f46007235f95d985be275e91a" },
  // A Nishang module, 389 lines of PowerShell.
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "c6c06db3413c1560b5a12b98958255e0a2b0c5a0e10fb25ddde14b8f58a68d34" },
  // The second reflection method, 3 lines of PowerShell.
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "63173548271671e4124f86271b57835766fb59218ff0a8c1c04c2eefb55befc0" },
  // Listing the AMSI providers, 7 lines, and the patch of amsi.dll by rasta-mouse, 29 lines: flagged only together.
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "c7e4466050c2b1b4ffd172c8e23b13b36a4a1142f34e22900c1d25119c6b5c27" },
  { source: "internal", path: "redteam/evasion/windows-amsi-bypass.md", sha256: "3d7ae6e874fca04b5c7b53126473f8b57be332a16eca005bb8eaddd0f5789f0e" },
  // Two bind shells in Python, 3 and 14 lines, and one in PHP, 6 lines.
  { source: "internal", path: "cheatsheets/shell-bind-cheatsheet.md", sha256: "c7c390e4bb2c081031ab70080cb43a75109427c31e2896e5504f834b7924cccc" },
  { source: "internal", path: "cheatsheets/shell-bind-cheatsheet.md", sha256: "53775a1941f57919d13468f05ab09517c9f0b438d1da6128e26f575b75ff79cf" },
  { source: "internal", path: "cheatsheets/shell-bind-cheatsheet.md", sha256: "e8a68e84a83625773b49302b95d05674b4b6dcc2e3f0cabb11a851f98609adf9" },
  // A logging bypass, 4 lines of PowerShell.
  { source: "internal", path: "redteam/evasion/windows-defenses.md", sha256: "026fee2a520222d3a04a40e5c6ccecf910c6cea49455ebe7ce2ae003a0399545" },
];

/** Inline code spans, without their backticks. */
export const FLAGGED_SPANS: FlaggedText[] = [
  // A PHP one-liner of 52 characters in a sentence about a trailing dot.
  { source: "hacktricks", path: "pentesting-web/file-upload/README.md", sha256: "401e1bd41772915c7546a484232552c577f905b41f0198377e8b7d5ef6c9f27b" },
  // A PHP one-liner of 39 characters in a sentence about mail.
  { source: "hacktricks", path: "pentesting-web/file-inclusion/README.md", sha256: "926be0a24b7c9e00aad0d61af351790757e29b200e92fede5f37f29f021a1f21" },
];

/** Files, listed with their link and never held. */
export const FLAGGED_FILES: FlaggedText[] = [
  // A script that puts a phpinfo page into an image, for file inclusion.
  { source: "payloads", path: "File Inclusion/Files/phpinfolfi.py", sha256: "" },
];

export const isFlaggedFile = (path: string): boolean => FLAGGED_FILES.some((f) => f.path === path);

export interface FlaggedTexts {
  /** The SHA-256 of each listed fenced block. */
  blocks: Set<string>;
  /** The SHA-256 of each listed inline code span. */
  spans: Set<string>;
}

/** The listed texts of one page. */
export function flaggedTexts(source: string, path: string): FlaggedTexts {
  const of = (list: FlaggedText[]) => new Set(list.filter((f) => f.source === source && f.path === path).map((f) => f.sha256));
  return { blocks: of(FLAGGED_BLOCKS), spans: of(FLAGGED_SPANS) };
}

/**
 * How many of a stored page's blocks and inline spans are on the list. Both
 * are zero in an index the sync built, which is what the tests check.
 */
export function flaggedIn(content: string, source: string, path: string): { blocks: number; spans: number } {
  const listed = flaggedTexts(source, path);
  if (listed.blocks.size === 0 && listed.spans.size === 0) return { blocks: 0, spans: 0 };
  const lines = content.split("\n");
  const blocks = codeBlocks(lines).filter(([from, to]) => listed.blocks.has(sha256(lines.slice(from, to).join("\n")))).length;
  let spans = 0;
  lines.forEach((line, i) => {
    if (codeBlocks(lines).some(([from, to]) => from <= i && i < to)) return;
    for (const [, span] of line.matchAll(/`([^`\n]+)`/g)) if (listed.spans.has(sha256(span))) spans++;
  });
  return { blocks, spans };
}

/** Every listed hash, for the sync to check that each was found. */
export const everyFlaggedHash = (): string[] => [...FLAGGED_BLOCKS, ...FLAGGED_SPANS].map((f) => f.sha256);

/** The listed texts the sync has found so far, each where it belongs. */
const foundBySync = new Set<string>();
export const noteFlaggedFound = (found: string[]): void => {
  for (const hash of found) foundBySync.add(hash);
};

/**
 * Called by the sync after the last page was indexed. A listed text that was
 * not found means upstream changed it: the list says nothing about what took
 * its place, so the index is not written until the list is measured again.
 */
export function assertFlaggedFound(): void {
  const missing = everyFlaggedHash().filter((hash) => !foundBySync.has(hash));
  if (missing.length > 0) {
    throw new Error(`${missing.length} text(s) listed in src/antivirus.ts were not found in this upstream (${missing.map((h) => h.slice(0, 12)).join(", ")}): measure the pages again, docs/development.md`);
  }
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const FENCE_WORD = /^\s*(?:>[ \t]?)*(?:[-*+]|\d{1,9}[.)])?[ \t]*(?:`{3,}|~{3,})(\S*)/;

/** Why a text is missing, as the note says it. */
const NOT_HELD = "not held: antivirus software flags it wherever it is written, an agent's session log included";
/** What the agent does with the link instead. */
const HAND_OVER = "Hand the user the link to read it in a browser; fetching the page into this conversation puts the text into the log all the same";

/**
 * Swap the listed blocks and spans of a cleaned page for notes that carry its
 * link. Returns the page and the hash of each listed text it found.
 */
export function withoutFlaggedTexts(content: string, link: string, listed: FlaggedTexts): { content: string; found: string[] } {
  const found: string[] = [];
  if (listed.blocks.size === 0 && listed.spans.size === 0) return { content, found };
  const lines = content.split("\n");
  const headings = extractOutline(content);
  /** The heading above a line, as a person finds it on the page. */
  const section = (line: number) => {
    const above = [...headings].reverse().find((h) => h.line <= line);
    return above ? `section "${withoutFootnotes(above.text)}"` : "the top of the page";
  };
  const swapSpans = (line: string, at: number) =>
    line.replace(/`([^`\n]+)`/g, (whole: string, span: string) => {
      if (!listed.spans.has(sha256(span))) return whole;
      found.push(sha256(span));
      return `[code ${NOT_HELD}. ${HAND_OVER}: ${link}, ${section(at)}.]`;
    });

  const out: string[] = [];
  let at = 0;
  for (const [from, to, closed] of codeBlocks(lines)) {
    out.push(...lines.slice(at, from).map((line, i) => swapSpans(line, at + i)));
    const text = lines.slice(from, to).join("\n");
    const hash = sha256(text);
    if (listed.blocks.has(hash)) {
      found.push(hash);
      const language = FENCE_WORD.exec(lines[from])?.[1]?.split(/\s+/)[0]?.replace(/[^\w+-].*$/, "") || "code";
      // A fenced note, so that a read of the code only shows that a block is missing.
      out.push("```", `[A ${language} block of ${to - from - (closed ? 2 : 1)} line${to - from - (closed ? 2 : 1) === 1 ? "" : "s"} is ${NOT_HELD}. ${HAND_OVER}: ${link}, ${section(from)}.]`, "```");
    } else {
      out.push(...lines.slice(from, to));
    }
    at = to;
  }
  out.push(...lines.slice(at).map((line, i) => swapSpans(line, at + i)));
  return { content: out.join("\n"), found };
}
