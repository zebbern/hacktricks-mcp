/**
 * Read every page of Internal All The Things through the tools and compare
 * with what the index holds: whole, as its outline and as its code blocks;
 * and every title and every folder name as a target. Used by the smoke test
 * and by `npm run verify:internal`.
 *
 * A long page comes in slices; they are joined the way the tool says to (each
 * slice up to the offset where the next one continues). Nothing of what is
 * read is printed: only counts, and the paths of what differs.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { DatabaseSync } from "node:sqlite";
import { extractCodeBlocks, extractOutline } from "../src/markdown.js";
import { printCodeBlock, outlineLines } from "../src/reading.js";

type Answer = { content: { text?: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type PageRow = { path: string; title: string; source: string; outline: string; content: string };

/** Call internal_get and join its slices. The answer of a failed call is returned as its text. */
async function read(client: Client, args: Record<string, unknown>, chars: { total: number }): Promise<{ content: string; structured: Record<string, any> } | string> {
  const parts: { content: string; nextOffset?: number }[] = [];
  let structured: Record<string, any> = {};
  for (let guard = 0; guard < 100; guard++) {
    const res = (await client.callTool({ name: "internal_get", arguments: args })) as Answer;
    chars.total += (res.content ?? []).map((c) => c.text ?? "").join("").length;
    if (res.isError) return (res.content ?? []).map((c) => c.text ?? "").join("\n");
    structured = res.structuredContent ?? {};
    parts.push({ content: structured.content ?? "", nextOffset: structured.nextOffset });
    if (structured.truncated !== true) break;
    args = { ...args, offset: structured.nextOffset };
  }
  let content = "";
  for (const part of parts) content += part.content.slice(0, (part.nextOffset ?? content.length + part.content.length) - content.length);
  return { content, structured };
}

/** Read every page, title and folder. Returns what differed, and the counts of what was read. */
export async function readInternalEverything(
  client: Client,
  db: DatabaseSync,
): Promise<{ problems: string[]; pages: number; titles: number; folders: number; chars: number }> {
  const problems: string[] = [];
  const chars = { total: 0 };
  const head = (text: string) => text.replace(/\s+/g, " ").slice(0, 80);
  const rows = db
    .prepare("SELECT path, title, source, outline, content FROM internal_pages ORDER BY lower(path)")
    .all() as unknown as PageRow[];
  const ask = (text: string): Promise<Answer> => client.callTool({ name: "internal_get", arguments: { target: text } }) as Promise<Answer>;

  for (const row of rows) {
    const whole = await read(client, { target: row.path }, chars);
    if (typeof whole === "string") {
      problems.push(`${row.path}: ${head(whole)}`);
      continue;
    }
    if (whole.content !== row.content) problems.push(`${row.path}: whole read differs from the index (${whole.content.length} against ${row.content.length} characters)`);
    if (whole.structured.kind !== "page" || whole.structured.sourceUrl !== row.source) problems.push(`${row.path}: kind or source link differs`);
    const code = await read(client, { target: row.path, codeOnly: true }, chars);
    if (typeof code === "string") problems.push(`${row.path}, code only: ${head(code)}`);
    else {
      const blocks = extractCodeBlocks(row.content);
      if (code.content !== (blocks.length > 0 ? blocks.map(printCodeBlock).join("\n\n") : "(no code blocks found)")) problems.push(`${row.path}: code only differs from the index's blocks`);
    }
    const outline = await read(client, { target: row.path, outlineOnly: true }, chars);
    if (typeof outline === "string") problems.push(`${row.path}, outline: ${head(outline)}`);
    else if (JSON.stringify(outline.structured.outline) !== JSON.stringify(outlineLines(row.content, extractOutline(row.content)))) {
      problems.push(`${row.path}: the outline differs from the index's headings`);
    }
  }

  // Every title and every folder name is a target.
  let titles = 0;
  let folders = 0;
  const answered = (res: Answer) => (res.isError ? "an error" : `${res.structuredContent?.kind} ${res.structuredContent?.path ?? ""}`);
  for (const row of rows) {
    titles++;
    const res = await ask(row.title);
    chars.total += (res.content ?? []).map((c) => c.text ?? "").join("").length;
    if (res.structuredContent?.kind !== "page" || res.structuredContent?.path !== row.path) problems.push(`title "${row.title}" answered ${answered(res)}`);
  }
  for (const { folder } of db.prepare("SELECT DISTINCT folder FROM internal_pages WHERE folder != '' ORDER BY lower(folder)").all() as { folder: string }[]) {
    folders++;
    const res = await ask(folder);
    chars.total += (res.content ?? []).map((c) => c.text ?? "").join("").length;
    if (res.structuredContent?.kind !== "folder" || res.structuredContent?.path !== folder) problems.push(`folder "${folder}" answered ${answered(res)}`);
  }
  return { problems, pages: rows.length, titles, folders, chars: chars.total };
}
