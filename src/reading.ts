/**
 * How a long text is handed over: in slices that end between lines, and a
 * code block or a file printed so that it stays one block for the reader.
 * Shared by the HackTricks tools (src/server.ts) and the payload tools
 * (src/payloads-tools.ts).
 */
import { codeBlocks, sectionLengths, withoutFootnotes, type CodeBlock, type Heading } from "./markdown.js";

/** An input as a message quotes it: long enough to recognise, short enough to read, with its length when cut. */
export const shown = (s: string, max = 120): string => (s.length > max ? `${s.slice(0, max)}… (${s.length.toLocaleString("en-US")} characters)` : s);

/** A page's headings with the size of each section, indented by level. A heading whose section is mostly its subsections says how many it has. */
export function outlineLines(content: string, headings: Heading[]): string[] {
  const size = (n: number) => n.toLocaleString("en-US");
  const sizes = sectionLengths(content, headings);
  return headings.map((h, i) => {
    let subsections = 0;
    for (const next of headings.slice(i + 1)) {
      if (next.level <= h.level) break;
      if (next.level === h.level + 1) subsections++;
    }
    const extent = subsections > 0 ? `${size(sizes[i])} chars in ${subsections} subsections` : `${size(sizes[i])} chars`;
    return `${"  ".repeat(h.level - 1)}${withoutFootnotes(h.text)} (${extent})`;
  });
}

/**
 * One code block as a tool prints it: its label when the page gives one,
 * then the fence with its language. A block that shows a fence inside it gets
 * a longer one around it, so that it stays one block for the reader.
 */
export const printCodeBlock = (block: CodeBlock): string => {
  const inner = Math.max(2, ...block.code.split("\n").map((line) => /^\s*(`{3,})/.exec(line)?.[1].length ?? 2));
  return `${block.label ? `**${block.label}**\n` : ""}${"`".repeat(Math.max(3, inner + 1))}${block.language}\n${block.code}\n${"`".repeat(Math.max(3, inner + 1))}`;
};

/** The most a slice of a long text holds. */
export const SLICE = 20_000;

/**
 * Where the slice of `content` that starts at `offset` ends: at most SLICE
 * characters further, and moved back to the end of a line and before any code
 * block that starts there, as long as that leaves a tenth of a slice. The
 * notice of where the text continues then never stands inside a line, and a
 * command is not handed over in two parts unless its block fills nearly a
 * whole slice.
 */
export function endOfSlice(content: string, offset: number): number {
  const hard = Math.min(offset + SLICE, content.length);
  if (hard >= content.length) return content.length;
  const lines = content.split("\n");
  let at = 0;
  const starts = lines.map((line) => {
    const start = at;
    at += line.length + 1;
    return start;
  });
  // The first line that would be cut, and so the line the slice ends before.
  const cut = starts.findIndex((start) => start >= hard);
  if (cut < 0) return hard;
  let end = starts[cut];
  const floor = offset + SLICE / 10;
  if (end <= floor) return hard;
  const block = codeBlocks(lines).find(([from, to]) => from <= cut && cut < to);
  if (block && starts[block[0]] > floor) end = starts[block[0]];
  return end;
}
