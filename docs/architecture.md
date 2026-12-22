# Architecture

How the index is built, served and kept current.

## Components

```
HackTricks-wiki/hacktricks (master)        HackTricks-wiki/hacktricks-cloud (master)
        |                                          |
        |  tarball per commit SHA (no clone)       |
        v                                          v
scripts/sync.ts
  1. git ls-remote -> one SHA per book and per collection beside them
  2. skip if data/meta.json already matches those SHAs and the index layout
  3. download + extract each tarball
  4. parse each src/SUMMARY.md -> toc.json + page metadata
  5. clean the markdown outside code blocks (src/markdown.ts); an index is not
     written when that took a heading, a code fence, a payload line or any
     part of a code block
  6. swap the code blocks and snippets antivirus software flags for notes that
     carry the page's link (src/antivirus.ts); nothing is written when a
     listed text is no longer found
  7. build one SQLite FTS5 index, each page tagged with its book (src/db.ts)
  8. read the Cloud book's permission lists and escalation catalog into tables (src/permissions.ts)
  9. index the payload collections and Internal All The Things into tables of their own (scripts/sync-payloads.ts)
 10. write data/{hacktricks.db, toc.json, meta.json, upstream.json}
        |
        v
dist/main.js (the executable, package.json "bin")
  names the Node.js it needs when the one running it is too old (src/main.ts)
dist/server.js (MCP stdio server)
  reads data/hacktricks.db read-only at startup
  swaps in a newer index from the releases in the background (src/refresh.ts)
```

The books are listed in `src/books.ts`: id, title, GitHub repository and public site. The indexer, the server and the refresh all read that table, so adding a book is one entry. The payload collections are listed the same way in `src/payloads.ts`, and Internal All The Things in `src/internal.ts`.

`dist/main.js` imports nothing that needs `node:sqlite`, so that on a Node.js older than 22.13 it can say what to do instead of failing on the missing module. `scripts/smoke.ts` starts the executable; the other tests start `dist/server.js` directly.

## Data files

| File | Content | Source of truth |
|---|---|---|
| `data/hacktricks.db` | SQLite DB: one `pages` table and its `pages_fts` FTS5 table for all books, the permission tables, the tables of the payload collections and the table of Internal All The Things | rebuilt by `npm run sync` |
| `data/toc.json` | Each book's table of contents tree, keyed by book id | parsed from each upstream `SUMMARY.md` |
| `data/meta.json` | `schema`, `books` and `collections` (upstream SHA per source), `syncedAt`, `pageCount`, `payloadPages`, `payloadFiles`, `internalPages`, `dbBytes` | written by sync |
| `data/upstream.json` | `schema`, `books` and `collections` alone, so that a local sync leaves it unchanged | written by sync; the one file of `data/` that is tracked |

`meta.json` has three readers. The sync script compares `books` and `collections` with upstream to know whether to rebuild, and rebuilds regardless when `schema` differs from `INDEX_SCHEMA` in `src/db.ts`. The server puts `pageCount` and `syncedAt` into its instructions and into the first line of `hacktricks_get_toc`. The runtime refresh reads `schema` and `syncedAt` from a release's copy to decide whether it can use that index and whether it is newer, and checks the counts of what it downloaded: pages, and the payload pages, payload files and internal pages that the release names. `upstream.json` is what the sync workflow compares before and after a rebuild to tell whether the index changed. The key `collections` was named `payloads` before layout 9, and the code still reads it under that name.

Bump `INDEX_SCHEMA` whenever a rebuild must reach every index although upstream has not moved: a layout change, or a change in how pages or files become rows (`src/db.ts`, `src/toc.ts`, `src/markdown.ts`, `src/permissions.ts`, `src/payloads.ts`, `src/internal.ts`).

The `wiki` column follows the public site: a page is its path with `.md` replaced by `.html`, except a `README.md`, which is the index of its folder (`.../aws-iam-privesc/`), because `README.html` is the site's not-found page. Pages the table of contents does not list (`LICENSE.md`, the training banner) have none.

## Table of contents parsing

`src/toc.ts` reads the mdBook-style `SUMMARY.md` of each book into a tree of `{ title, path, category, children }`:

- Comments are stripped first, because many entries end in an HTML comment about where their title came from (`<!-- Original navigation label: ... -->`).
- A heading's words become the category name with their punctuation (`Pentesting CI/CD`, `Hardware/Physical Access`); only emoji are dropped.
- Entries that link nowhere point at another site and are pruned.

The tree then lists only pages the index holds (`pruneToc`, called by the indexer with the paths it inserted). `category` of a page is the nearest `#` heading above its entry; pages the table of contents does not list fall back to the first folder of their path.

## Pages that are left out

At index time `scripts/sync.ts` skips:

- pages shorter than 40 characters after cleaning (stubs);
- pages titled `(former URL)` that are under 2,000 characters. Upstream keeps them so that old links still work; they only say where a section moved to, carry the title of the page they point to and outranked that page in search.

The Cloud book also keeps structured data that is not markdown: its permission lists and escalation catalog, read into tables of their own ([Permission data](#permission-data)).

## Payload collections

Two collections sit beside the books, in tables of their own, and reach a caller only through the three `payloads_*` tools ([tools.md](tools.md#the-payload-tools)): never through a HackTricks search, a page or the table of contents.

| Collection | What the index holds | At the commit of 2026-11-29 |
|---|---|---|
| [Payloads All The Things](https://github.com/swisskyrepo/PayloadsAllTheThings) (MIT) | Everything: its pages, and every file, a text file that is neither a server-side program nor flagged by antivirus software with its content as written | 63 topics, 105 pages, 294 files |
| [SecLists](https://github.com/danielmiessler/SecLists) (MIT) | Its file listing, with the README of each folder; every other file by path and size, to download | 146 folders, 6,183 files |

**What a file is** is decided by what it holds, not by its name: about 20 files of Payloads All The Things are named like images and hold a line of code. One exception is decided by the name: a program that runs on a server as it is, by its ending (php, asp, jsp and their variants) or because it is named as a shell, is a `download` even when it is text, and so is a file on the antivirus list. A file that is valid UTF-8 without a NUL byte is `text` when it is at most 64 KB, and comes back as written. A larger text file is a `wordlist`: size, line count, first lines and the link to download it. Everything else is a `download`: size and link. A file that the index only lists, as all of SecLists, is a `wordlist` when its ending says list, else a `download`.

**How they are read** (`scripts/sync-payloads.ts`):

- Payloads All The Things comes as one tarball that is read straight into memory, never written to disk. Antivirus software removes its webshells from a folder within seconds, and a build that depended on winning that race lost it.
- SecLists is nearly two gigabytes, so only its file listing is fetched (one call to GitHub's API, which allows 60 requests an hour without a token) and the README of each folder.
- Pages are cleaned and guarded as the books' pages are. Left out: the repository's own scaffolding (dot-folders, folders starting with an underscore, files at the root that are not pages), the pages of *Methodology and Resources*, which only say that their content moved to InternalAllTheThings, and the content of any file holding the antivirus industry's test string. That file exists to set off every scanner, and inside the index it would be a detection inside the npm package.
- Antivirus software flags a webshell's text wherever that lands in a file it scans, an agent host's session log included: in a live run an agent that read ten shells through the tool got nothing back, because the host's file for that output was quarantined. So a webshell is listed with its link and never held, in both collections. What else the index holds that it flags is in [What antivirus software flags](#what-antivirus-software-flags).

The folders are the topics an agent can ask for by name: the top-level folders of Payloads All The Things and every folder of SecLists, each with the first sentence of its README. A page carries what its first paragraph of prose says, for the listings.

The tables:

```sql
CREATE TABLE payload_topics (       -- a folder an agent can ask for by name
  source_id TEXT NOT NULL,          -- payloads or seclists (src/payloads.ts)
  topic TEXT NOT NULL,              -- the folder's path
  name TEXT NOT NULL,               -- its last folder name
  description TEXT NOT NULL,
  pages INTEGER NOT NULL, files INTEGER NOT NULL, bytes INTEGER NOT NULL,
  PRIMARY KEY (source_id, topic)
);
CREATE TABLE payload_pages (        -- a markdown file, cleaned like a book's page
  page_id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL, path TEXT NOT NULL,
  title TEXT NOT NULL, topic TEXT NOT NULL,   -- topic: the folder the page lies in
  summary TEXT NOT NULL, outline TEXT NOT NULL, content TEXT NOT NULL, url TEXT NOT NULL,
  UNIQUE (source_id, path)
);
CREATE TABLE payload_files (
  file_id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL, path TEXT NOT NULL,
  folder TEXT NOT NULL, name TEXT NOT NULL, ext TEXT NOT NULL,
  kind TEXT NOT NULL,               -- text, wordlist or download
  bytes INTEGER NOT NULL, lines INTEGER,
  described_by TEXT NOT NULL,       -- README of the file's folder or of the nearest one above
  content TEXT,                     -- a text file as written; NULL for the rest
  preview TEXT NOT NULL,            -- first lines of a wordlist the index read
  url TEXT NOT NULL, raw_url TEXT NOT NULL,
  UNIQUE (source_id, path)
);
```

`payload_pages_fts` (title, path, topic, content) and `payload_files_fts` (name, path, folder, content) are external-content FTS5 tables kept in sync by triggers, with the same tokenizer as `pages_fts`.

## Internal All The Things

A third collection sits beside the books, in a table of its own, and reaches a caller only through the two `internal_*` tools ([tools.md](tools.md#the-internal-tools)). `src/internal.ts` defines it: repository, branch, the folder its pages lie in (`docs/`) and the address of its rendered site.

| What the index holds | At the commit of 2026-11-29 |
|---|---|
| [Internal All The Things](https://github.com/swisskyrepo/InternalAllTheThings): every markdown page under `docs/`, cleaned as a book's page is | 167 pages in 9 areas and 16 folders, 1.2 million characters, 1,736 code blocks and 11 notes in place of blocks antivirus software flags |

Left out: the two files at the root of `docs/`, `README.md`, which asks for contributions, and `DISCLAIMER.md`. The repository has no licence file, as the HackTricks books have none.

**How it is read** (`scripts/sync-payloads.ts`): its tarball is read into memory, as Payloads All The Things is. A page's link is built from the address of its rendered site and its path, with `.md` replaced by a slash, so the sync first checks that the repository's `mkdocs.yml` still names that address; `.html` is the site's not-found page. A page also carries the link to its markdown on GitHub, at the commit the index holds.

**Line endings are normalised before anything else.** Most files of the repository end their lines with CRLF, and the cleaner's pattern for a fence ended in `$`, which does not match before a `\r`. A page stored as it came lost every code block: the bind shell cheatsheet had 0 instead of 10. `normalizeLineEndings` (`src/markdown.ts`) now turns every markdown page of every source into LF before it is cleaned, and the pattern accepts a trailing `\r` as well. No page of the layout-9 index holds a carriage return.

**A search is the front door.** A page is also found by its title, by words its title has, by a link or by its path, and such a lookup reads the page whole. Measured on 92 needs, it reaches the page for 92 at about 8,200 characters; a search with the same words reaches it for 92 at about 1,000. So the skill has agents search first and read the best title after ([tools.md](tools.md#internal_search)). A name that several pages fit, by their title or by the name of their file, lists them and reads none, as the payload tools do: `edr` used to read *Elastic EDR* and say nothing of `edr-bypass.md`.

The table:

```sql
CREATE TABLE internal_pages (
  page_id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,        -- under docs/, e.g. cheatsheets/shell-reverse-cheatsheet.md
  title TEXT NOT NULL,
  area TEXT NOT NULL,               -- its top-level folder
  folder TEXT NOT NULL,             -- the folder it lies in
  summary TEXT NOT NULL, outline TEXT NOT NULL, content TEXT NOT NULL,
  url TEXT NOT NULL,                -- the page on the rendered site
  source TEXT NOT NULL              -- its markdown on GitHub, at the commit the index holds
);
```

`internal_pages_fts` (title, path, folder, content) is an external-content FTS5 table kept in sync by a trigger. Its ranking is in [tools.md](tools.md#internal_search).

## What antivirus software flags

Windows Defender (definitions of 2026-11-29) flags some texts of the collections wherever they land in a file it scans, an agent host's session log included, and then quarantines that file: an agent that reads such a text loses the answer, and the host its record of the session. A webshell is one (see [Payload collections](#payload-collections)). So are a few blocks inside pages that are otherwise fine, two inline snippets of one line each, and one helper script.

**The rule** (`src/antivirus.ts`): what it flags is a link, never text.

- A file it flags is listed with its download link and never held, as a webshell is.
- A fenced block or an inline snippet it flags is swapped at index time for a note that stands where the text was. The note says why the text is missing, names the section, carries the page's link, and asks the agent to hand the link to the user instead of fetching the page, which would put the text into the log all the same. A block's note is fenced too, so that a read of the code only shows that a block is missing. Everything else on the page is as upstream wrote it.
- The list names each text by the SHA-256 of what the index would store (a block with its fences, a snippet without its backticks), so no flagged text stands in this repository or in the package. The sync stops when a listed text is no longer found ([development.md](development.md#the-antivirus-list)).

It holds 18 blocks on 7 pages (3 of Internal All The Things, 2 of Payloads All The Things and 2 of HackTricks), 2 snippets and 1 file.

**How it was measured.** Each held text is written the way an agent host logs a tool result, one file each, and scanned with Defender's report-only mode (`MpCmdRun -Scan -ScanType 3 -DisableRemediation`), which lists what it would flag and changes nothing. In folders of forty at a time: one folder of thousands under-reports, and it had missed a page. A page that was still flagged is halved until the parts that are stand alone. Two pages are flagged only by combination, so a block that is harmless on its own (listing the AMSI providers) is listed with the one it belongs to. With the list applied, Defender flags none of the 3,433 held texts, in folders of forty and of ten, and not the index file either.

The list is one scanner's definitions of one day. Another scanner, or a later definition, may flag other texts; [development.md](development.md#the-antivirus-list) says how to measure again.

## Markdown cleaning

`src/markdown.ts` cleans each page outside code blocks only, after its line endings are turned into LF (most pages of Internal All The Things end in CRLF; see [Internal All The Things](#internal-all-the-things)). Code is told from prose as markdown has it: a fence opens a block with its character and its length, and only a bare fence of the same character, at least as long and in a quote of the same depth closes it. A fence may follow blockquote markers and, on the first line of a list item, a list marker (`> ```bash`, `- ```python`). Flipping at every fence instead took 1,095 lines on 15 pages for the other kind of text, and a fence after a quote or list marker was no fence at all, which left 77 blocks on 55 pages out of the code-only answer and out of the guard's sight. A code block is stored as it is, with the one exception of the blocks on the antivirus list, which become notes after cleaning, because the pages on injection hold `{{ ... }}`, `{% ... %}` and `<!-- -->` that look like templating and are payloads. What a template carries stays, such as the name of a tab and the text of a warning.

1. A `{% hint %}` block stays as its text, led by `**Note.**`, `**Tip.**`, `**Warning.**` or `**Caution.**` as its style says. The one that advertises training is dropped, and so is a line of a hint that holds an include.
2. An HTML comment that starts a line is removed; the wiki does not show it either. One inside a line is content (the XML pages hold `<!--`).
3. A line that holds only a marker of a tab group (`{{#tabs}}`, `{{#endtabs}}`, `{{#endtab}}`), of a file or an embed (`{{#file}}`, `{{#endfile}}`, `{% embed %}`, `{% endembed %}`) or a badge image of `.gitbook/assets` is removed. A `{{#tab name="..."}}` line becomes a bold line with the tab's name.
4. An include of the training banner and the `{{#ref}}` and `{{#endref}}` markers are removed wherever they stand, which leaves the reference they wrap. A heading left without text is dropped.
5. Trailing spaces and runs of three or more blank lines.

The sync script compares each raw page with its cleaned copy and refuses to write an index when cleaning took a heading outside code, a code fence or a line of prose holding a template expression, or changed a code block in any way, its fences included. The comparison runs before the antivirus list is applied, which is the one step that swaps a block for a note.

## Database schema

```sql
CREATE TABLE pages (
  page_id INTEGER PRIMARY KEY,
  book TEXT NOT NULL,             -- "hacktricks" or "hacktricks-cloud" (src/books.ts)
  path TEXT NOT NULL,             -- repo-relative, e.g. windows-hardening/ntlm/README.md
  title TEXT NOT NULL,            -- from SUMMARY.md, falling back to first H1
  category TEXT NOT NULL,         -- top-level SUMMARY.md section
  url TEXT NOT NULL,              -- GitHub blob URL for the source page
  wiki TEXT NOT NULL DEFAULT '',  -- the page on the public wiki; empty if SUMMARY.md does not list it
  outline TEXT NOT NULL,          -- JSON array of {level, text, line}
  content TEXT NOT NULL,          -- cleaned markdown
  UNIQUE (book, path)
);
CREATE VIRTUAL TABLE pages_fts USING fts5(
  title, path, category, content,
  content='pages', content_rowid='page_id',
  tokenize='porter unicode61'
);
```

An `AFTER INSERT` trigger keeps the FTS table in sync. Ranking is described in [tools.md](tools.md#hacktricks_search).

The permission data fills four tables next to the pages:

```sql
CREATE TABLE permission_risk (       -- a rated permission
  provider TEXT NOT NULL,            -- aws, gcp, azure, k8s
  permission TEXT NOT NULL,
  severity TEXT NOT NULL,            -- critical, high, medium, low
  PRIMARY KEY (provider, permission)
);
CREATE TABLE permission_combination ( -- every permission must be held
  provider TEXT NOT NULL,
  severity TEXT NOT NULL,
  permissions TEXT NOT NULL          -- JSON list
);
CREATE TABLE escalation (            -- one technique of the catalog
  provider TEXT NOT NULL,
  id TEXT NOT NULL,
  service TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  severity TEXT NOT NULL,
  confidence TEXT NOT NULL,
  target TEXT NOT NULL,              -- JSON { kind, scope, outcome }
  source TEXT NOT NULL,              -- <page path>#<anchor>
  requires TEXT NOT NULL,            -- JSON, as the book writes it
  needs TEXT NOT NULL,               -- JSON list of the permissions named
  conditions TEXT NOT NULL,          -- JSON list of sentences
  blockers TEXT NOT NULL,            -- JSON list of identifiers
  mitigation TEXT NOT NULL,
  PRIMARY KEY (provider, id)
);
CREATE TABLE permission_rule (       -- Kubernetes: the first rule that matches wins
  provider TEXT NOT NULL,
  position INTEGER NOT NULL,
  rule TEXT NOT NULL,                -- JSON, as the book writes it
  PRIMARY KEY (provider, position)
);
```

## Permission data

HackTricks Cloud keeps two sets of structured data about cloud permissions. The wiki pages that present them embed the YAML and are stubs in the index, so `scripts/sync.ts` parses the files themselves into the tables above (`src/permissions.ts` turns them into rows):

- `src/permission-categorizations/{aws,gcp,azure,k8s}.yaml`: the rated list (51,928 permissions of AWS, GCP and Azure) and the combination rules of each cloud, with a rule the book lists twice (`s3:GetObject` among AWS's high combinations) stored once. Kubernetes is rated by 68 ordered rules instead of a list.
- `src/privilege-escalation-paths/<provider>/<service>.yaml`: 685 techniques, each stating the permissions it needs (`requires`, a tree of `all_of` and `any_of`), what it gains, its conditions and blockers, and the page section that explains it. Files whose name starts with `_` are the book's own register of what it left out and are not read.

`hacktricks_cloud_permissions` answers from these tables (`src/permission-check.ts`, `src/kubernetes-rbac.ts`). It evaluates permissions only. A technique is listed when every permission it names is held: `requires` is evaluated as a three-valued tree, where a requirement the check cannot evaluate (a condition on a resource, a scope or the request that stands on its own) makes the technique unknown rather than held. Wildcards are matched as IAM and Azure match them, `*` and `?`. A technique's `source` anchor is resolved to the heading of its page section, so the tool hands the caller the `section` for `hacktricks_get_page`. The heading is shown as the page tool matches headings (`withoutFootnotes` in `src/markdown.ts`): without footnote links and without the empty anchor a page puts after some of them (264 of the two books' headings), but with a placeholder in angle brackets, which is content. Until both tools used that one definition, a pointer to a heading with an anchor named no heading exactly.

The catalog does not describe everything the book does (`Microsoft.Authorization/roleAssignments/write` has a page section and no technique), so the check also returns the sections of the Cloud book whose heading names a held permission.

## Sync automation

`.github/workflows/sync.yml` runs at `17 4 */3 * *` (every 3rd day) and on manual dispatch:

1. `npm run sync` rebuilds the index. Locally the script skips when the index is already built for the same upstream commits; the workflow starts without one.
2. The five quality gates run (see below).
3. When the layout number or an upstream commit in `data/upstream.json` differs from the one on record, it commits `data/upstream.json` with the five upstream SHAs in the message and tags `index-YYYY.MM.DD-<sha>-<sha>-<sha>-<sha>-<sha>`, one per book and per collection beside them. A tag of the books' commits alone would already exist when only a collection moved.
4. On a change, it bumps the patch version (`npm version patch`, which also stamps the manifests and tags `vX.Y.Z`), pushes it and dispatches `release.yml` on that tag, which stages the version on npm for a maintainer to approve ([development.md](development.md#approving-a-release)).

The index itself is not kept in git: every install path resolves to the npm package or to a release asset. Only `upstream.json` is, as the record of what was released, and it carries no time, so a local sync leaves it as it is. The dispatch in step 4 is explicit because a tag pushed with `GITHUB_TOKEN` does not fire the `push` trigger in `release.yml`; `workflow_dispatch` always does. When nothing changed, the run commits and releases nothing.

## Runtime index refresh

A release only reaches a user who installs it. Pinned versions, plugin installs and sessions that stay open for days would keep an older index until then. `src/refresh.ts` lets a running server pick up a newer one:

1. **Startup.** The server opens the bundled index, or a newer one that an earlier run left in the cache. On Windows the bundled index is first copied into the cache and opened there: Windows does not let an open file be replaced, so a server holding the package's own `hacktricks.db` kept npx from updating the package (`npm error code EBUSY`) for as long as it ran. The copy has the name a download of the same index would have, so one stands for both. Tool calls answer from the first moment, online or not.
2. **Check.** In the background it fetches `meta.json` from the project's latest GitHub release (`releases/latest/download/`, which redirects to the asset). If that index has the same `schema` and a later `syncedAt`, it downloads `meta.json`, `toc.json` and `hacktricks.db` into a staging folder in the cache.
3. **Validate.** The download must have the advertised size, page count and, when it names them, payload page and file counts and internal page count, the expected columns and a table of contents.
4. **Swap.** Only then does the folder get its final name (`index-<schema>-<sync time as digits>`) and the index replace the one in use, between two tool calls. Indexes older than the one in use are removed, here and whenever a server starts.
5. **Repeat.** The same check runs every 6 hours.

Tool calls never wait on the network, and every failure leaves the current index in place:

| Situation | Result |
|---|---|
| No network, DNS failure, proxy, rate limit | One line on stderr; the bundled or cached index keeps serving |
| Latest release has no index files (HTTP 404) | Same |
| Release built for another index layout (`schema`) | Ignored without downloading |
| Network accepts the connection and never answers | Given up after 5 s (check) or 10 min (download) |
| Download cut short or not the advertised database | Rejected by validation; staging folder removed |
| Process dies during a download or a copy | Its staging folder is removed by the next one that finds it over an hour old |

The cache is `%LOCALAPPDATA%\hacktricks-mcp\cache` on Windows, `~/Library/Caches/hacktricks-mcp` on macOS and `$XDG_CACHE_HOME/hacktricks-mcp` (else `~/.cache/hacktricks-mcp`) elsewhere. A download is about 74 MB and happens at most once per release, because later sessions find it in the cache. On Windows the cache also holds the copy of the bundled index, one more folder of about 74 MB.

| Variable | Effect |
|---|---|
| `HACKTRICKS_OFFLINE=1` | No network use at all; a cached index is still used |
| `HACKTRICKS_INDEX_URL` | Base URL to fetch the three files from, instead of this project's releases |
| `HACKTRICKS_CACHE_DIR` | Where downloaded indexes are kept and, on Windows, the copy of the bundled index |
| `HACKTRICKS_DB` | Path of a database to serve; an explicit choice of index, so the refresh stays off |

An empty or blank variable counts as unset, as a host's configuration form may leave it. The index is opened before the server answers its first message: one that is missing or not a database stops the start with one line on stderr that says which file and what to do. A damaged download in the cache is logged and skipped, and the bundled index is served.

Node's built-in `fetch` does not read `HTTP_PROXY` on its own. Behind such a proxy the check fails, the server logs that on stderr and the bundled index stays in use.

`release.yml` attaches all three files of `data/` to every release for this, and once the version is staged on npm removes them from every older release in a step that is allowed to fail: running servers only ever download the latest one. `scripts/smoke-refresh.ts` plays each row of the table above against a local stand-in for the releases.

## Quality gates

Five evals run in CI, in the sync workflow and in the release workflow, and all block. What each proves, and where its threshold lies, is in [development.md](development.md#evaluating-quality):

- `scripts/eval.ts`: keyword queries find their expected page.
- `scripts/eval-workflow.ts`: the route the skill gives finds the page of a scenario question, asked two ways.
- `scripts/eval-permissions.ts`: the permissions check is faithful to the catalog and to hand-checked cases.
- `scripts/eval-payloads.ts`: the route the skill gives reaches the file or page of a payload need, asked two ways.
- `scripts/eval-internal.ts`: the route the skill gives reaches the page of a need the cheatsheets answer, asked two ways.

`npm run smoke` adds four end-to-end tests over stdio against the built server: `scripts/smoke.ts` calls the four HackTricks tools, `scripts/smoke-edge.ts` sends the inputs from outside the happy path ([development.md](development.md#edge-cases)), `scripts/smoke-payloads.ts` exercises the three payload tools and reads a sample of everything they hold back through them, and `scripts/smoke-internal.ts` does the same for the two internal tools. `npm run verify:payloads` and `npm run verify:internal` read all of it back: every page, file, topic and folder, compared with the index.

## Design choices and why

- **Pre-built index over live fetching**: answers in milliseconds, works offline, and no rate limit at query time.
- **node:sqlite over better-sqlite3**: no native compilation, so `npx` works on any machine with Node 22.13 or newer.
- **FTS5 over ripgrep**: ranked relevance (BM25 plus name credit) instead of raw match lines, and no external binary to install.
- **One index for both books**: most questions do not say which book answers them (`privilege escalation`, `docker`), so one search must cover both. The `book` column lets a caller narrow.
- **A dedicated check for cloud permissions over search**: the rating of each permission and the techniques they enable are in structured files that the wiki pages only embed.
- **The payload collections beside the books, with tools of their own**: a caller who asks for a HackTricks page gets HackTricks pages. A technique or folder an agent can name is a lookup (`payloads_get`), which reached the target for 68 of 68 needs, as a search with the same name does; a need it cannot name is a search, ranked by the words a row holds and the words its own name holds, which reaches 67 of 68 described needs where text relevance alone reached 58. No tool takes a question: the store answers what it is asked for by name, path or term, and the agent decides what to ask for.
- **A webshell listed with its link and never held, in both collections**: antivirus software flags its text wherever that lands in a file, an agent host's session log included, and one download serves as well for a whole program.
- **A block or a snippet that antivirus software flags is a note with the link, never text**: the same reason, at the size of a block, so that a page stays usable and nothing a scanner flags reaches a session log through a tool ([What antivirus software flags](#what-antivirus-software-flags)).
- **Internal All The Things beside the books, with tools of its own**, for the same reason as the payload collections. A search is the front door there, where the payload rule starts with a lookup by name: the lookup reads a page whole, 92 of 92 needs at about 8,200 characters, the search 92 of 92 at about 1,000.
- **Line endings normalised for every page**: most of Internal All The Things ends its lines with CRLF, which cost a page every one of its code blocks.
- **SecLists listed and not held**: its files are lists to hand to a tool, made to be downloaded. Listing it with path, size and link takes one API call instead of a download of nearly two gigabytes.
- **Payloads All The Things read into memory, not extracted**: antivirus software removed about twenty of its files from the temp folder, the webshells, as soon as another program touched them.
- **Tarball over git clone in sync**: two HTTP requests, no history, no auth.
- **A section by its exact name first**: taking the first heading that contained the name read another heading for 1,854 of 34,585 headings asked for by their own text. 470 share a name with an earlier heading; the answer says so.
- **The index not in git**: it served local development only and cost 23 MB of history per sync and a 23 MB download for a plugin install. `npm run sync` builds it after a clone.
