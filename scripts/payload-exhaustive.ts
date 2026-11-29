/**
 * Read everything the payload collections hold through the tools, and compare
 * with what the index holds: every page whole and as its code blocks, every
 * text file as written, every other file by its kind and link, and every topic
 * by name. Used by the smoke test over a sample, and by `npm run
 * verify:payloads` over all of it after a release.
 *
 * A long text comes in slices; they are joined the way the tool says to (each
 * slice up to the offset where the next one continues), so a cut in the wrong
 * place shows. Nothing of what is read is printed: only counts, and the paths
 * of what differs.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { DatabaseSync } from "node:sqlite";
import { extractCodeBlocks } from "../src/markdown.js";
import { printCodeBlock } from "../src/reading.js";

type Answer = { content: { text?: string }[]; isError?: boolean; structuredContent?: Record<string, any> };

/** Call payloads_get and join its slices. The answer of a failed call is returned as its text. */
async function read(client: Client, args: Record<string, unknown>, chars: { total: number }): Promise<{ content: string; structured: Record<string, any> } | string> {
  const parts: { content: string; nextOffset?: number }[] = [];
  let structured: Record<string, any> = {};
  for (let guard = 0; guard < 100; guard++) {
    const res = (await client.callTool({ name: "payloads_get", arguments: args })) as Answer;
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

/**
 * Read the rows of the payload tables through payloads_get. `every` 1 reads
 * all of them; a larger number reads one file in that many, and always every
 * text file. Returns what differed, and the counts of what was read.
 */
export async function readEverything(
  client: Client,
  db: DatabaseSync,
  every: number,
): Promise<{ problems: string[]; pages: number; files: number; topics: number; chars: number }> {
  const problems: string[] = [];
  const chars = { total: 0 };
  let pages = 0;
  let files = 0;
  let topics = 0;
  const head = (text: string) => text.replace(/\s+/g, " ").slice(0, 80);

  // Pages: whole, and as their code blocks.
  const pageRows = db
    .prepare("SELECT source_id, path, content FROM payload_pages ORDER BY source_id, path")
    .all() as { source_id: string; path: string; content: string }[];
  for (const row of pageRows) {
    pages++;
    const whole = await read(client, { target: row.path, source: row.source_id }, chars);
    if (typeof whole === "string") problems.push(`${row.path}: ${head(whole)}`);
    else {
      if (whole.content !== row.content) problems.push(`${row.path}: whole read differs from the index (${whole.content.length} against ${row.content.length} characters)`);
      if (whole.structured.kind !== "page") problems.push(`${row.path}: kind ${whole.structured.kind}`);
    }
    const code = await read(client, { target: row.path, source: row.source_id, codeOnly: true }, chars);
    if (typeof code === "string") problems.push(`${row.path}, code only: ${head(code)}`);
    else {
      const blocks = extractCodeBlocks(row.content);
      const expected = blocks.length > 0 ? blocks.map(printCodeBlock).join("\n\n") : "(no code blocks found)";
      if (code.content !== expected) problems.push(`${row.path}: code only differs from the index's blocks`);
    }
  }

  // Files: a text file as written, the rest by kind and link.
  const fileRows = db
    .prepare("SELECT source_id, path, kind, bytes, content, raw_url FROM payload_files ORDER BY source_id, path")
    .all() as { source_id: string; path: string; kind: string; bytes: number; content: string | null; raw_url: string }[];
  let n = 0;
  for (const row of fileRows) {
    if (row.kind !== "text" && every > 1 && n++ % every !== 0) continue;
    files++;
    const res = await read(client, { target: row.path, source: row.source_id }, chars);
    if (typeof res === "string") {
      problems.push(`${row.path}: ${head(res)}`);
      continue;
    }
    const s = res.structured;
    if (s.kind !== row.kind) problems.push(`${row.path}: kind ${s.kind}, the index says ${row.kind}`);
    if (s.rawUrl !== row.raw_url) problems.push(`${row.path}: link differs`);
    if (row.kind === "text") {
      if (res.content !== row.content) problems.push(`${row.path}: text differs from the index`);
    } else if (s.content !== undefined) problems.push(`${row.path}: content returned for a ${row.kind}`);
  }

  // Topics: every folder path resolves to that folder, and so does every folder name, unless several folders of the collection share the name, when the candidates are named.
  const topicRows = db.prepare("SELECT source_id, topic, name FROM payload_topics ORDER BY source_id, topic").all() as {
    source_id: string;
    topic: string;
    name: string;
  }[];
  for (const row of topicRows) {
    for (const target of new Set([row.topic, row.name])) {
      topics++;
      const res = (await client.callTool({ name: "payloads_get", arguments: { target, source: row.source_id } })) as Answer;
      chars.total += (res.content ?? []).map((c) => c.text ?? "").join("").length;
      const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
      if (res.isError) {
        // A shared name lists the folders that have it, among them this one.
        if (target === row.topic || !text.includes(row.topic)) problems.push(`${target}: answered ${head(text)}`);
      } else if (res.structuredContent?.kind !== "topic" || res.structuredContent.path !== row.topic) {
        problems.push(`${target}: answered ${res.structuredContent?.kind} ${res.structuredContent?.path}, the index says the topic ${row.topic}`);
      }
    }
  }
  return { problems, pages, files, topics, chars: chars.total };
}
