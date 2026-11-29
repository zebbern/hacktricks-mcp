/**
 * Markdown cleaning and section utilities for HackTricks content.
 *
 * HackTricks pages are GitBook-flavored markdown with templating and markup on
 * top: the `{{#include}}` of the training banner, `{{#ref}}` link scaffolding,
 * `{{#tab}}` groups, `{% hint %}` callouts, HTML comments. That is removed at
 * index time, and only outside code blocks: the pages on injection hold
 * `{{ ... }}`, `{% ... %}` and `<!-- -->` that look exactly like it and are
 * payloads. What a template carried stays, such as a tab's label and a
 * warning's text.
 */

/** What a GitBook hint style is called, in the words the book's own callouts use. */
const HINT_LABELS: Record<string, string> = {
  info: "Note",
  note: "Note",
  success: "Tip",
  tip: "Tip",
  warning: "Warning",
  danger: "Caution",
  caution: "Caution",
};

/** HackTricks templating that stands on a line of its own and carries nothing to keep. */
const SCAFFOLDING_LINE = /^\s*(\{\{#(tabs|endtabs|endtab|file|endfile)\b[^}]*\}\}|\{%\s*(embed|endembed)\b[^%]*%\})\s*$/;
const TAB_LINE = /^\s*\{\{#tab\s+name\s*=\s*["']([^"']*)["']\s*\}\}\s*$/;
/** A badge of GitBook's own assets, alone on its line. */
const BADGE_LINE = /^\s*!\[[^\]]*\]\([^)]*\.gitbook\/assets[^)]*\)\s*$/;
/** An HTML comment that starts a line: the wiki does not show it either. One written inside a line is content (the XML pages hold `<!--`). */
const COMMENT_LINE = /^[ \t]*<!--[\s\S]*?-->[ \t]*$/gm;
/** A callout. */
const HINT_BLOCK = /\{%\s*hint([^%]*)%\}([\s\S]*?)\{%\s*endhint\s*%\}/g;
/**
 * A line that starts a code block or ends one: three or more backticks or
 * tildes after nothing but whitespace, blockquote markers and, on the first
 * line of a list item, a list marker, which is how a quote or a list item
 * opens one (`> ```bash`, `- ```python`); then whatever follows the fence.
 * A carriage return may end the line: pages are stored with LF, but a line
 * that ends in CR is still a fence.
 */
const FENCE = /^([ \t]*)((?:>[ \t]?)*)([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)\r?$/;

/**
 * The text of a markdown page with LF line endings, whatever the file holds.
 * The indexer reads every page through this. A carriage return makes a line
 * that would be a code fence no fence at all for the parser below (the end of
 * the line is not the end of the text), so a page with Windows line endings
 * lost every code block: most of Internal All The Things is written so.
 */
export const normalizeLineEndings = (text: string): string => text.replace(/\r\n?/g, "\n");

/**
 * The fenced code blocks of a page's lines: for each, the line of its
 * opening fence, the first line after it, whether a fence closed it, and
 * what stands around the block on its first line: the number of blockquote
 * markers and the number of characters of indentation. A fence opens a block
 * with its character and its length, and only a bare fence of the same
 * character, at least as long, in a quote of the same depth and not on a
 * line that starts a list item closes it, as markdown has it. A page that
 * shows a code block inside one uses a longer fence for the outer block, and
 * so does one whose author left out a closing fence: read by flipping at
 * every fence, the rest of such a page is taken for the other kind of text,
 * its headings for comments and its code for prose. A block that is never
 * closed runs to the end of the page.
 */
export function codeBlocks(lines: string[]): [number, number, boolean, [number, number]][] {
  const blocks: [number, number, boolean, [number, number]][] = [];
  let open: { char: string; length: number; line: number; depth: number; indent: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const match = FENCE.exec(lines[i]);
    if (!match) continue;
    const marker = match[5];
    const depth = (match[2].match(/>/g) ?? []).length;
    if (!open) {
      // The word after an opening fence names its language. A backtick in it means the line is no fence.
      if (marker.startsWith("`") && match[6].includes("`")) continue;
      // Around the block, to be left out when its code is shown: the indentation before the fence and, in a list item, the list marker too.
      const indent = match[3].length + (match[4]?.length ?? 0) + (depth > 0 ? 0 : match[1].length);
      open = { char: marker[0], length: marker.length, line: i, depth, indent };
    } else if (depth === open.depth && !match[4] && marker[0] === open.char && marker.length >= open.length && match[6].trim() === "") {
      blocks.push([open.line, i + 1, true, [open.depth, open.indent]]);
      open = null;
    }
  }
  if (open) blocks.push([open.line, lines.length, false, [open.depth, open.indent]]);
  return blocks;
}

/**
 * A line of a code block as the wiki shows it: without the blockquote markers
 * that stand before the block, and without as much indentation as stands
 * before its fence, which in a list item is the list marker's width. The
 * indentation of the lines among themselves stays.
 */
function shown(line: string, depth: number, indent: number): string {
  let text = line;
  if (depth > 0) {
    const quote = new RegExp(`^[ \\t]*(?:>[ \\t]?){${depth}}`).exec(text);
    if (quote) text = text.slice(quote[0].length);
  }
  return text.replace(new RegExp(`^[ \\t]{0,${indent}}`), "");
}

/**
 * Clean one stretch of a page that lies outside code blocks. Every rule of
 * the cleaner acts here and nowhere else, so a code block is stored as it is.
 */
function cleanProse(lines: string[]): string[] {
  if (lines.length === 0) return [];
  // A hint block stays as what it says, led by the word the book's own
  // callouts use, except for the training advertisement, which was written
  // as a hint once. One that held a code block would lie in two stretches
  // and keep its markers, which is noise; the code would stay whole.
  const text = lines
    .join("\n")
    .replace(HINT_BLOCK, (_block, attributes: string, body: string) => {
      if (/hacktricks\s+training/i.test(body)) return "";
      const style = (attributes.match(/style\s*=\s*["']?([a-z]+)/) ?? [])[1];
      const bodyLines = body
        .split("\n")
        .filter((line) => !/\{\{#include/.test(line))
        .map((line) => line.trimEnd());
      while (bodyLines.length > 0 && !bodyLines[0].trim()) bodyLines.shift();
      while (bodyLines.length > 0 && !bodyLines[bodyLines.length - 1].trim()) bodyLines.pop();
      if (bodyLines.length === 0) return "";
      return [`**${HINT_LABELS[style] ?? "Note"}.** ${bodyLines[0].trim()}`, ...bodyLines.slice(1)].join("\n");
    })
    .replace(COMMENT_LINE, "");
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (SCAFFOLDING_LINE.test(line) || BADGE_LINE.test(line)) continue;
    const tab = TAB_LINE.exec(line);
    if (tab) {
      kept.push(`**${tab[1].trim()}**`);
      continue;
    }
    const plain = line.replace(/\{\{#include[^}]*\}\}/g, "").replaceAll("{{#ref}}", "").replaceAll("{{#endref}}", "");
    // A heading that only held the training banner is no heading.
    if (/^\s*#+\s*$/.test(plain)) continue;
    kept.push(plain);
  }
  // Trailing spaces and runs of blank lines, in prose only.
  return kept.join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n");
}

export function cleanMarkdown(raw: string): string {
  // Code blocks are stored line by line as they are; the stretches between
  // them are cleaned.
  const lines = raw.split("\n");
  const blocks = codeBlocks(lines);
  const kept: string[] = [];
  let prose = 0;
  const cleanTheRest = (until: number) => {
    kept.push(...cleanProse(lines.slice(prose, until)));
  };
  for (const [from, to] of blocks) {
    cleanTheRest(from);
    kept.push(...lines.slice(from, to));
    prose = to;
  }
  cleanTheRest(lines.length);
  const text = kept.join("\n");
  // The start of a page is prose. One that stops inside a code block keeps
  // its last lines as they are.
  const unclosed = blocks.length > 0 && !blocks[blocks.length - 1][2];
  return unclosed ? text.replace(/^\s+/, "") : text.trim();
}

export interface Heading {
  level: number;
  text: string;
  /** 0-based line index in the cleaned markdown */
  line: number;
}

/** Extract the heading outline of a markdown document: its headings outside code blocks. */
export function extractOutline(content: string): Heading[] {
  const headings: Heading[] = [];
  const lines = content.split("\n");
  const blocks = codeBlocks(lines);
  for (let i = 0; i < lines.length; i++) {
    if (blocks.some(([from, to]) => from <= i && i < to)) continue;
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (m) headings.push({ level: m[1].length, text: m[2], line: i });
  }
  return headings;
}

/** A heading or title as it is shown: without the footnote links that hang off many of them. */
/**
 * The anchor a page puts after a heading, as HackTricks writes it: an empty
 * link element whose id is the heading's address. 264 headings of the two
 * books carry one.
 */
const EMPTY_ANCHOR = /<a\b[^>]*>\s*<\/a>/gi;

/**
 * A heading or title as it is shown: without the footnote links that hang off
 * many of them and without the empty anchor some carry, with single spaces.
 *
 * Angle brackets that are not an empty anchor stay, because a heading can
 * hold a placeholder in them: "adb install [option] `<path>`".
 */
export const withoutFootnotes = (text: string) => text.replace(EMPTY_ANCHOR, "").replace(/<sup>[\s\S]*?<\/sup>/gi, "").replace(/\s+/g, " ").trim();

/** The title of a page: its first heading, without the emojis HackTricks puts in some; else `fallback`. */
export function pageTitle(content: string, fallback: string): string {
  const m = /^#\s+(.+?)\s*$/m.exec(content);
  return m ? m[1].replace(/[📌🔥⭐️🛠️🔍🎯]/gu, "").trim() : fallback;
}

/**
 * A heading as a reader sees it and as a request for a section names it:
 * without footnote links, empty anchors and marks for code style and
 * emphasis, with single spaces, in one case. HackTricks writes permission
 * headings as "`iam:PassRole`, `lambda:CreateFunction`", a caller names them
 * without the backticks, and the permissions check prints them with single
 * spaces. The check builds its pointers with this definition, so a pointer
 * names its heading exactly; until it did not, 6 of 684 pointers and every
 * one to a heading with an anchor led to the first heading that contained
 * the name.
 */
export const plainText = (text: string) => withoutFootnotes(text).replace(/[`*_~]/g, "").toLowerCase();

/** Which heading a request for a section names. */
export interface SectionMatch {
  heading: Heading | null;
  /** How many other headings of the page have exactly the text asked for. */
  sameName: number;
  /** Whether a heading has exactly the text asked for. If not, the first whose text contains it was taken. */
  exact: boolean;
}

/**
 * The heading a request names: one with exactly that text if there is one,
 * else the first whose text contains it.
 *
 * The exact match comes first because the first heading that contains the
 * text was often the wrong one: a page titled "Deep Learning
 * <sup>[[1]](#references)</sup>" answered a request for its "References"
 * section with the whole page, and a request for "usage" returned an earlier
 * "usage of the tool". On the index of 2026-11-28, a request for a heading's
 * own text reached another heading 1,854 times.
 */
export function findHeading(headings: Heading[], section: string): SectionMatch {
  const needle = plainText(section);
  const matches = (exact: boolean) =>
    needle ? headings.filter((h) => (exact ? plainText(h.text) === needle : plainText(h.text).includes(needle))) : [];
  const exact = matches(true);
  if (exact.length > 0) return { heading: exact[0], sameName: exact.length - 1, exact: true };
  const partial = matches(false);
  // Headings that only contain the text do not share a name.
  return partial.length > 0 ? { heading: partial[0], sameName: 0, exact: false } : { heading: null, sameName: 0, exact: false };
}

/** The text of a section: from its heading until the next heading of the same or higher level. */
export function sectionText(content: string, heading: Heading, headings: Heading[] = extractOutline(content)): string {
  const lines = content.split("\n");
  let end = lines.length;
  for (const h of headings) {
    if (h.line > heading.line && h.level <= heading.level) {
      end = h.line;
      break;
    }
  }
  return lines.slice(heading.line, end).join("\n").trim();
}

/** Extract one section by heading text; findHeading says which heading a name picks. Null if none matches. */
export function extractSection(content: string, section: string): string | null {
  const headings = extractOutline(content);
  const { heading } = findHeading(headings, section);
  return heading ? sectionText(content, heading, headings) : null;
}

/**
 * Length in characters of each heading's section, cut the way sectionText
 * cuts it: from the heading to the next one of the same or higher level. Lets
 * a caller pick a section before reading any of the page.
 */
export function sectionLengths(content: string, outline: Heading[]): number[] {
  const lines = content.split("\n");
  return outline.map((h, i) => {
    const next = outline.slice(i + 1).find((n) => n.level <= h.level);
    return lines.slice(h.line, next?.line ?? lines.length).join("\n").length;
  });
}

export interface CodeBlock {
  /** The word after the opening fence, when there is one: the language. */
  language: string;
  code: string;
  /** A line that is only a bold label right above the fence. The cleaner turns the name of a tab into one. */
  label?: string;
}

/**
 * The fenced code blocks (commands and payloads) of a document, each as the
 * wiki shows it and with the word after its fence, and with the label above it
 * when there is one, so that the blocks of two tabs can be told apart. A
 * block inside a blockquote or a list item comes without the markers around
 * it; the indentation of its lines among themselves stays, so that the code
 * runs as it does on the page.
 */
export function extractCodeBlocks(content: string): CodeBlock[] {
  const lines = content.split("\n");
  const blocks: CodeBlock[] = [];
  for (const [from, to, closed, [depth, indent]] of codeBlocks(lines)) {
    const code = lines
      .slice(from + 1, closed ? to - 1 : to)
      .map((line) => shown(line, depth, indent))
      .join("\n");
    if (!code.trim()) continue;
    let above = from - 1;
    while (above >= 0 && !lines[above].trim()) above--;
    const label = above >= 0 ? /^\s*\*\*([^*\n]+)\*\*\s*$/.exec(lines[above]) : null;
    const word = FENCE.exec(lines[from])![6].trim().split(/\s+/)[0] ?? "";
    blocks.push({ language: word.replace(/[^\w+-].*$/, "").toLowerCase(), code, ...(label ? { label: label[1].trim() } : {}) });
  }
  return blocks;
}
