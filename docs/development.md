# Development

Local setup, testing and releasing. Pipeline internals are in [architecture.md](architecture.md); tool behavior is in [tools.md](tools.md).

## Setup

```bash
git clone https://github.com/zebbern/hacktricks-mcp.git
cd hacktricks-mcp
npm install
npm run sync     # build the index from the two books, the two payload collections and Internal All The Things; it needs the network
```

Requires Node.js 22.13 or newer. The index is not in git ([architecture.md](architecture.md#design-choices-and-why)), so without the last line there is nothing to serve or test. Without `GITHUB_TOKEN` in the environment, the sync lists the files of SecLists as one of GitHub's 60 anonymous API requests an hour.

## Scripts

| Command | What it does |
|---|---|
| `npm run sync` | Fetch both upstream books, both payload collections and Internal All The Things (if changed) and rebuild `data/` |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run eval` | Keyword gate: fixtures from `tests/queries.json` |
| `npm run eval:workflow` | Agent gate: whether the skill's route finds the page for every scenario question (build first) |
| `npm run eval:permissions` | Permissions gate: the permissions check against the whole catalog and against hand-checked cases |
| `npm run eval:payloads` | Payload lookup gate: whether the skill's route reaches the file or page of every payload need (build first) |
| `npm run eval:internal` | Internal lookup gate: whether the skill's route reaches the page of every need the cheatsheets answer (build first) |
| `npm run verify:payloads` | Read every page, file and topic of the payload collections back through the tools and compare with the index (build first) |
| `npm run verify:internal` | Read every page of Internal All The Things back through the tools and compare with the index (build first) |
| `npm run cost` | The characters that four reads return on the built index; the README quotes them (build first) |
| `npm run smoke` | End-to-end MCP tests over stdio against the built server: the four HackTricks tools (`scripts/smoke.ts`), inputs from outside the happy path (`scripts/smoke-edge.ts`), the three payload tools with a sample of what they hold read back (`scripts/smoke-payloads.ts`), then the two internal tools the same way (`scripts/smoke-internal.ts`) |
| `npm run smoke:refresh` | End-to-end test of the background index refresh (build first) |
| `npm run sync:skills`, `npm run sync:agents` | Regenerate the mirrored copies of the skill and of the researcher; `--check` fails on drift and, for the skill, on frontmatter the Agent Skills specification refuses ([agents.md](agents.md)) |
| `npm start` | Run the built server on stdio |

Typical loop after touching `src/db.ts`, `src/toc.ts`, `src/markdown.ts`, `src/permissions.ts`, `src/permission-check.ts`, `src/payloads.ts`, `src/payloads-db.ts`, `src/internal.ts`, `src/internal-db.ts` or the indexer:

```bash
rm data/hacktricks.db   # force a rebuild even if the upstream SHAs are unchanged
npm run sync && npm run build && npm run eval && npm run eval:workflow && npm run eval:permissions && npm run eval:payloads && npm run eval:internal && npm run smoke && npm run smoke:refresh
```

The sync skips the rebuild when `data/meta.json` carries the same upstream SHAs and the same `schema` as `INDEX_SCHEMA` in `src/db.ts`. Bump that constant when your change alters what the indexer writes ([architecture.md](architecture.md#data-files)); the loop above forces one rebuild by hand. The sync also refuses to write an index when cleaning took more than the scaffolding out of a page ([architecture.md](architecture.md#markdown-cleaning)); change `src/markdown.ts` and not that check.

## Evaluating quality

Five evals, and all are gates. An agent has to find the page for nearly every question, whichever way the question is asked, the permissions check has to be faithful to the book, a payload lookup has to reach the file for nearly every need, and a lookup in the cheatsheets has to reach the page; a change that lowers any of the numbers does not ship.

**`npm run eval` is the keyword gate.** The 42 fixtures in `tests/queries.json` are short keyword queries with one expected page each, 12 of them for the Cloud book. A query passes when an expected page is among the top 5. CI, the sync workflow and the release workflow fail below 80%, so keep it at 42/42. Add a fixture when you fix or change ranking behavior:

```json
{ "query": "smb relay attack", "expectPath": "ntlm", "category": "Windows Hardening" }
```

`expectPath` is a substring matched against result paths.

**`npm run eval:workflow` is the agent gate.** `tests/scenarios.json` holds 89 realistic questions with the pages that answer them, each written twice: `named` (the question names the technique) and `goal` (it only describes the situation). The harness plays the steps of the skill against the built server over stdio and reports where each route ends and what it reads:

```bash
npm run build && npm run eval:workflow       # tables
npm run eval:workflow -- --misses           # what the skill's route does not find
```

The steps are `hacktricks_cloud_permissions` for a question that names cloud permissions, a search with the question (`limit` 5), a search with the technique's name (the `named` form of the question), and `hacktricks_get_toc` with the cloud's word (`K8s`, `AWS - `) or with the rarest topic words of the question. A question is found when an expected page is among the results of a step. The last route of each table is what the skill tells agents to do; the run fails when that route finds the page for less than 90% of the questions, asked either way.

Reference numbers, index of 2,954 pages at upstream `439b5fc` and `d0752bd`. Calls and characters are averages over all 89 questions, so the permissions check, which answers 6 of them, comes to 5,038 characters a question.

| Route | Found | Calls | Characters read |
|---|---|---|---|
| The question names the technique: permissions check alone | 6 of 89 | 0.08 | 345 |
| The question names the technique: search only | 85 of 89 | 1.00 | 1,966 |
| The question names the technique: the skill's route | 89 of 89 | 1.06 | 2,462 |
| The question only describes the situation: permissions check alone | 6 of 89 | 0.07 | 340 |
| The question only describes the situation: search as typed only | 51 of 89 | 1.00 | 1,932 |
| The same: as typed, then with the technique's name | 87 of 89 | 1.43 | 2,770 |
| The same: name first, then as typed | 87 of 89 | 1.04 | 2,055 |
| The same: the skill's route | 89 of 89 | 1.09 | 2,462 |

Two limits of the harness: it counts a page that is in a listing as found, so for the one Kubernetes question that only `hacktricks_get_toc` finds the agent still has to pick the right title; and it cannot show whether a live agent names the technique as the scenario's `named` question does. Only a live run shows that.

Scenarios whose pages upstream has removed are skipped. `area` groups the report.

**`npm run eval:permissions` is the permissions gate.** It checks `hacktricks_cloud_permissions` three ways. Against the catalog by construction: every technique that names permissions the check evaluates (657 of 685) is listed when exactly those are held, and each of the 519 plain conjunctions is not listed without the grants that satisfy one of its requirements. Against `tests/permissions.json`: 17 cases with the expected rating, the techniques that must and must not be listed, the first technique and a page section. And every pointer the check can print names its heading exactly: each of the 16,263 headings of the Cloud book as the check shows it, and each technique pointer, found through the page tool's own lookup. Until both tools shared one definition of a heading's text, 78 headings of the Cloud book with an empty anchor, and 6 technique pointers to them, were answered with the first heading that contained the name. Four techniques are known not to be evaluated and are named in the script; a fifth that is not listed from its own permissions fails the run. Add a case when you change the matcher or the indexer's permission step, and look the answer up in the book's data rather than copying it from the tool.

**`npm run eval:payloads` is the payload lookup gate.** `tests/payloads.json` holds 68 realistic needs with the files or pages that answer them, 47 about Payloads All The Things and 21 about SecLists, each written twice: `named` (the technique or folder is named) and `goal` (the need in the agent's words). The harness plays four steps against the built server: `payloads_get` with the name, `payloads_search` with the need as written (`limit` 5), `payloads_topics` with the need's longest telling word, and `payloads_get` with a folder the answer before it named. A need is reached when an answer names a target, or names a folder it lies in and the next call into that folder does. The last route of each table is what the skill tells agents to do; the run fails when it reaches less than 90% of the needs, asked either way.

```bash
npm run build && npm run eval:payloads              # tables
npm run eval:payloads -- --misses=all               # what every single route does not reach
npm run eval:payloads -- --strict                   # only the best target of each need counts
```

Reference numbers, index at upstream `08ea40e` and `16f750c`. Calls and characters are averages over the needs the route reached.

| Route | Reached | Calls | Characters read |
|---|---|---|---|
| The need names the technique or folder: `payloads_search` with the name | 68 of 68 | 1.41 | 1,792 |
| The same: `payloads_get` by name, then a search with the name | 68 of 68 | 1.41 | 2,003 |
| The need is described in the agent's words: `payloads_search` as typed only | 67 of 68 | 1.12 | 1,238 |
| The same: the map with a telling word | 56 of 68 | 2.23 | 3,085 |
| The same: search as typed, name it and get it, then the map | 68 of 68 | 1.13 | 1,243 |

With `--strict`, counting only the best target of each need, the lookup by name still reaches 68 of 68, a search with the name 68 and a search as typed 66. The target itself is among the first five results for 61 of the 68 described needs and is the first for 38; asked by name, 48 and 36.

### Tune a ranking on a held-out set first

Before the ranking is changed to fit these needs, write new needs in areas they do not cover, measure the old and the new ranking on them, and only then add them here. A set of 46 needs is too small to tell two rules apart: on the first 46 of the payload lookup, the rule that a row named after every term comes first is within one of the rule without it, and the 22 needs that came next showed what it is worth. Those 22, from `prototype-pollution` on, were such a set for the ranking of 0.5.5 and 0.5.6, in 19 areas the first 46 did not cover. Before they were added, a need described in words had the target itself among the first five for 14 of the 22 by text relevance alone, 21 with the credit and the name bonus, and first for 8 and 13; asked by name, 18 and 21, and first for 12, 14, and 21 with a page named after every term first.

A fixture looks like this; `expect` holds paths, the best first, and a path ending in a slash for a folder:

```json
{ "id": "sqli-auth-bypass", "area": "web", "expect": ["SQL Injection/Intruder/Auth_Bypass.txt", "SQL Injection/Intruder/Auth_Bypass2.txt"], "named": "SQL Injection", "goal": "payload list to bypass a login form with sql injection" }
```

**`npm run eval:internal` is the internal lookup gate.** `tests/internal.json` holds 92 needs with the pages of Internal All The Things that answer them, each written twice: `named` (the page's name, or words its title has) and `goal` (the need in the agent's words). The harness plays two steps against the built server: `internal_get` with the name, and `internal_search` with the need as written (`limit` 5). A need is reached when an answer is the page, or names it among its results or in a listing. The last route of each table is what the skill tells agents to do; the run fails when it reaches less than 90% of the needs, asked either way.

```bash
npm run build && npm run eval:internal        # tables
npm run eval:internal -- --misses             # what the skill's route does not reach
```

Reference numbers, index at upstream `203bb0c`. Calls and characters are averages over the needs the route reached.

| Route | Reached | Calls | Characters read |
|---|---|---|---|
| The need names the page: `internal_get` by name, which reads the page whole | 92 of 92 | 1.04 | 8,210 |
| The same: `internal_search` with the name | 92 of 92 | 1.00 | 998 |
| The need is described in the agent's words: `internal_search` as typed | 92 of 92 | 1.00 | 1,189 |

The first of the five results is an expected page for 98% of the needs searched by name and for 97% searched as typed. A fixture looks like this:

```json
{ "id": "revshell", "area": "cheatsheets", "expect": ["cheatsheets/shell-reverse-cheatsheet.md"], "named": "reverse shell", "goal": "one liner reverse shells for bash python and powershell" }
```

To add a scenario, append to `tests/scenarios.json`:
```json
{
  "id": "shadow-credentials",
  "area": "windows",
  "expect": ["shadow-credentials.md"],
  "named": "How do Shadow Credentials work and how do I abuse them with certipy?",
  "goal": "How can I add my own key pair to a computer or user object, authenticate as it, and get its NT hash?"
}
```

`expect` holds path suffixes, the best page first. Write `named` as a user who knows the term would, and `goal` without it. For Cloud pages use a suffix that ends the path (`aws-iam-privesc/README.md`), and check that the page really answers the question: `npm run eval:workflow -- --misses` lists what is not found. A permission question names the permissions as the cloud writes them, and its expected page is one the permissions check points to.

**Changes are measured here, and the misses are recorded too.** The ideas below were measured on this question set and rejected; check the list before trying one again:

- Match titles by the exact start of a word, without stemming: `escalate privileges` earned nothing on a page called `IAM Privesc`.
- Leave out every term found in at least half of the pages, with no exception: `post` and `exploitation` were left out, and "S3 post exploitation" returned S3 privesc and enumeration pages first.
- Give no name credit to any term above the 20% line that defines *specific*: the gate fell to 38 of 42.
- On equal credit, prefer the shorter title: 41 of 42.
- Order the credit-ranked half of the candidate pool by credit with relevance as the tie-break: no question moved.
- Cap the credit of very common words at a small value instead of leaving them out: "S3 post exploitation" gained and three questions lost.
- Scale every common word's credit down with how common it is: 38 of 42, because ordinary topic words such as "password" are everywhere too.
- Add a phase word to a Cloud question (`aws iam privesc` instead of the sentence): no gain.
- Weight a page's headings or its first prose higher than its body: one or two questions moved, in either direction.
- Bind questions to pages and rank the page of the closest bound question first: the closest is right for 31 of 83 situational questions, where the plain search finds 46, and it needs a source of questions for every page.
- Name in each search hit the sections of the page where the query's words lie (the way `Xplo8E/hacktricks-mcp-server` groups its results): 350 to 530 characters for five hits, against about 800 for the outline it would save, and for two questions it named "References" and "Detection".

For the payload lookup, measured on `tests/payloads.json`. The first four bullets are what the search does; the rest were rejected. Unless a bullet says otherwise the needs are the 68 described in the agent's words: "reached" is the gate's rule and "in the first five" the target itself among the first five results, which the search now has for 61 of them.

- Rank by text relevance alone, as the search did before 0.5.5: 58 reached, the target in the first five for 49 and first for 30; asked by name, 64 reached and 42 in the first five. A row that holds three terms lost to one that holds two with a word repeated in its path, and a term that most of a table holds in its folder gave a row no relevance of its own. Raising the relevance by four times the share of the terms a row holds and lowering it by twenty times the share its own name holds takes that to 67 reached, 61 and 37; asked by name, 67, 47 and 30.
- Put a row whose own name holds every term first, whatever its relevance: 38 first against 37, and asked by name 68 reached with 48 in the first five and 36 first against 67, 47 and 30. Relevance is not on one scale for pages and files, so for "Web Sockets" an image of that folder came ahead of the page called Web Sockets, and for "Prompt Injection" a list of XSS payloads did. On the first 46 needs this rule is within one either way; the 22 needs of the held-out set showed what it is worth. It also puts the readme of a folder of SecLists ahead of its lists.
- The size of that credit and bonus: any credit from 2 to 8 and any bonus from 10 to 30 gives between 57 and 61 in the first five. Without the bonus 59 in the first five and 65 reached, without the credit 54 and 61. A bonus for words in the path and the folder on top of the one for the name changes nothing.
- Keep function words as terms, as the search did for a query of three words or fewer: "a php webshell" took "a" as a term, and four files with that letter in their name came among the first five, with no webshell.
- Order rows by how many terms their own name holds: 51 in the first five and 64 reached against 61 and 67.
- Divide a row's relevance by the best relevance of its own table, so that pages and files share one scale: 51 to 58 in the first five and 62 to 67 reached against 61 and 67.
- Scale the relevance down of a row that holds a third of the terms or less: 57 to 60 in the first five and 65 to 67 reached.
- Rank pages and files that hold every term first, as the HackTricks search does: 54 in the first five and 63 reached against 61 and 67.
- Put pages ahead of files among the rows named after every term: the target first for 35 against 36 asked by name, and nothing else moved.
- Rank only the 200 most relevant rows of each table, as the search did, with or without 800 more whose name, path or folder hold two terms: the same 61 and 67. For "user agents" all 4,500 files of the folder tie at no relevance, so which of them were ranked depended on their order in the index; every row that holds a term is ranked now, in under 100 ms.
- Keep the words that say what is wanted (`list`, `payload`, `wordlist`), on the first 46 needs: 41 reached instead of 43. "Wordlist" alone matched the readme of every folder of SecLists before the list asked for.
- Sort by what is named after every term first, counting the path and the folder, then by what holds all of them, on the first 46 needs: 34 reached and 2,579 characters. The two tables keep their word statistics apart, and half of the files of SecLists lie under one folder, so a file's own folder is worth nothing to a score that counts how rare a word is.
- Resolve a multi-word name through any word that one topic's description has: "Extension PHP" answered *Web-Shells/Vtiger*, whose readme says "extension". Only a single word resolves through a description now.
- Tell a server-side program by the tags it holds (`<?php`, `<%`): that took the `.htaccess` bypass files, `web.config`, a list of command-injection payloads wrapped in PHP and the XSS lists (they hold an encoded `<`) along with the shells, 58 files against 51. A shell is told by its ending and by the word in its name.
- Look for the name's letters in a topic's name: "SQL Injection" was called ambiguous with "NoSQL Injection". The words have to be whole.
- Hold webshells as text: antivirus software flags their text wherever it lands in a file it scans. A live agent that read ten shells through the tool got nothing back, because the host's file for that output was quarantined, and Defender flagged the session's own log file. A link serves as well for a whole program ([architecture.md](architecture.md#payload-collections)).

For the internal lookup, measured on `tests/internal.json`:

- Leave the ranking to the full-text index's column weights, with the title weighted 10: the page titled *Read Only Domain Controller* came sixth for "extract credentials from a read only domain controller". Those weights multiply how often a term occurs in a column, and that saturates, so a weight of 10 is worth about two mentions in the body. The credit a title gets is figured out in code instead ([tools.md](tools.md#internal_search)).
- How much that title credit counts, for a title that carries every term of the query: with 0 a search as typed reaches 89 of the 92 described needs and a search by name 91; with 1, 91 and 92; with 2, 92 and 92; with 4 and 8 the same as 2. It is 2.
- Have the skill start with a lookup by name, as the payload rule does: 92 of 92 at about 8,200 characters in 1.04 calls, because such a lookup reads the page whole, and a name several pages fit lists them first. The search reaches 92 of 92 for about 1,000, so the skill has agents search first.
- Find an area only through the folders that lie under it: "cloud" and "redteam" hold no page directly, so a lookup by either name listed three titles that happen to contain the word. The smoke test caught it; an area is now found by its name, whatever lies under it.

## What a read costs

`npm run cost` prints, for the built index, the characters that four reads return as an agent reads them. CI prints them for every change.

- A search of five hits, for each of the 89 questions of the scenarios that names the technique.
- A page's outline, for every page.
- One section of a page: the one in the middle of the page by length, for every page with two sections or more.
- A whole page: its length.

The README quotes these numbers, rounded, with tokens. Run it again when the index or what a tool returns has changed, and move the README with it.

Reference numbers, an index of 2,954 pages. The tokens were counted on the same reads with tiktoken's `o200k_base`; `cl100k_base` gives the same within 1 percent.

| Read | Characters | Tokens |
|---|---|---|
| A search of five hits | 1,966 on average | 545 |
| A page's outline | 686 median; nine pages in ten under 1,368 | 178 |
| One section of a page | 1,302 median; nine in ten under 3,026 | 305 |
| A whole page | 8,386 median; nine in ten under 24,962 | 1,955 |

A page is 6.3 times that section in the median page, and under 2.5 times in a tenth of the pages. HackTricks text runs at 3.6 characters to a token in search results and at 4.2 to 4.3 in pages and sections, so the tokens of a later run follow from its characters.

## Against a grep-based server

Measured once, on 2026-11-28: this server against `hacktricks-mcp-server` 1.3.4 as published (the server of `Xplo8E/hacktricks-mcp-server`, ripgrep over a clone of the main book), both reading the main book at `45eade3`. It ran on Linux, because as published that server's search returns nothing on Windows: it misreads the drive letter in ripgrep's output, and its own fix for that is unmerged. Tokens as the `o200k_base` tokenizer counts them. A script made every call; no agent took part.

| | This server | That server |
|---|---|---|
| The 30 keyword queries of the gate that the main book answers: expected page among five results | 30, at a median of 532 tokens | 9; 17 queries returned nothing, and the 13 that returned files took 578 |
| The 69 scenario questions that the main book answers, asked as typed: page found when it names the technique, and when it only describes the situation | 67 and 39 | 0 and 0: every one answered "No results found" |
| Outline of the 69 pages that answer them | 273 tokens, 18 headings | 334 tokens, 30 "headings" |
| Their 1,626 sections, read one by one | 884,257 tokens, whole | 634,502 tokens, with 350 sections cut short |
| Their 1,357 code blocks | all returned | 185 missing, with prose labelled as code in their place |

Why it comes out so:

- Its search hands the query to `rg` as one pattern, so a phrase or a question matches nothing unless a line holds it word for word. In 7 of the 13 searches that did return files, one of the five was the table of contents.
- It finds headings with a regular expression over every line, so 850 of the 2,689 headings it sees on these pages are `#` comments inside code blocks. The same rule ends 350 sections early and leaves out 1,226,417 characters.
- A whole page costs the same in both, about 4,150 tokens for the median page. Ours came in slices of exactly 20,000 characters at the time and came to about 7% more over the 69 pages, because a cut slice repeats the outline.

What it does not show: any server but this one, what its maintainer could make of it, or what a live agent would do with either.

## Edge cases

`npm run smoke` runs four end-to-end tests over stdio against the built server. `scripts/smoke.ts` calls the four HackTricks tools. `scripts/smoke-edge.ts` sends what an agent or a host can send by mistake or on purpose: a page path that names several pages, a permission or a path in a query, pasted text and oversized fields, permissions glued into one entry or malformed, a blank environment setting, an index that cannot be read and a Node.js that is too old. It also pins the cleaner's rules, the lookup of a section by its exact name, and that the index a server starts on leaves the package's files replaceable, which a server on Windows once did not. `scripts/smoke-payloads.ts` does the same for the three payload tools: the map, a lookup by name, path and link, the reads, both searches, ambiguous names, inputs from outside the happy path, an index without the payload tables, and a sample of everything the collections hold read back and compared with the index (`scripts/payload-exhaustive.ts`; `npm run verify:payloads` reads all of it). `scripts/smoke-internal.ts` does it for the two internal tools, and adds that a page stored upstream with Windows line endings keeps its code blocks (`npm run verify:internal` reads all of it back). Every check is the answer to a defect an earlier release or this build had. The input rules they pin down are in [tools.md](tools.md#input-limits).

None of the payload and internal tests prints page text, and new ones should not either: antivirus software flags a log file that holds it. On a failed check they print the first lines of an answer, cut short.

Every harness lists the tools before it calls one, and a new one should too. The SDK client validates a structured answer against the tool's output schema only for tools it has listed, as a host lists them. `internal_get` once answered with a key outside its schema; no harness had listed the tools, so every gate passed while each of its page answers would have been refused by a real host. The packed package, started with a client that lists, showed it.

A pointer of the permissions check once led to another section. The check and the page tool each decided what a heading's text is, and they disagreed on the empty anchor that a page puts after some headings: the check dropped it, the page tool kept it, so a pointer named no heading exactly and fell back to the first heading that contained the name. They now share `withoutFootnotes` (`src/markdown.ts`). `scripts/smoke.ts` reads every pointer of two checks back and fails unless the section returned is the one named; `npm run eval:permissions` holds every heading of the Cloud book to the same rule.

To add a check, put it in a `check(...)` block in `scripts/smoke-edge.ts`, `scripts/smoke-payloads.ts` or `scripts/smoke-internal.ts`. Assert on what the answer says, not on counts that a new index would change.

## The antivirus list

`src/antivirus.ts` names the blocks, snippets and files that Windows Defender flagged ([architecture.md](architecture.md#what-antivirus-software-flags)), each by the SHA-256 of what the index would store. Two things keep it honest. The sync stops with the hashes it did not find when upstream has changed a listed text: measure that page again before the index is written. And the list says nothing about texts it has never seen, so measure again when a host's log is flagged, or before a release if you want the list current.

Measuring needs Windows with Defender, and it is report-only throughout:

1. Write every held text the way an agent host logs a tool result: one JSON line per text, with the tool's answer JSON-escaped. Defender flags that form, and not always the plain file.
2. Scan folders of forty with `MpCmdRun.exe -Scan -ScanType 3 -File <folder> -DisableRemediation`, and read the threats and files from its output. One folder of thousands under-reports: it missed a page that a folder of forty showed.
3. A page that is flagged is halved, in line order, until the parts that are flagged stand alone; a block is then hashed with its fences, a snippet without its backticks. Two things mislead here. The same block is flagged in one scan and not in another when it is scanned on its own, so start from the whole page. And a detection can need two blocks together, so a block that is harmless on its own is part of the list.
4. Add the hashes, run `npm run sync`, and scan everything again in folders of forty and of ten. Done when nothing is flagged.
5. Delete the files you wrote at once: Defender lists what a report-only scan saw as an active threat until they are gone.

The four smoke files check the rule three ways: on a synthetic page in `scripts/smoke-edge.ts`, and on the built index in each of the others, where a listed block must be a note with the link and no listed text may be held.

## Releasing to npm

The package name is `@zebbern/hacktricks-mcp` (the unscoped name is taken by an unrelated project).

Everything runs off version tags:

```bash
npm version patch -m "chore: release v%s"   # or minor / major
git push --follow-tags
```

Run `npm run sync` first, and commit `data/upstream.json` if it changed. The release job rebuilds the index in its own runner and publishes that, so a record that is behind upstream would ship a newer index than the commit holds, and the next sync would publish a second patch for the same content.

`npm version` also stamps every manifest, so the version commit is always consistent ([CONTRIBUTING.md](../CONTRIBUTING.md)). `kimi-plugin/kimi.plugin.json` is left alone: the Kimi marketplace manages its own numbering.

Index-only releases need no bump by hand, only the approval: `sync.yml` runs the same two commands whenever the index changes ([architecture.md](architecture.md#sync-automation)). Bump by hand only for code changes.

`release.yml` then rebuilds the index, runs the five gates, reads the payload collections and Internal All The Things back through the tools, creates the GitHub release with the three index files attached, stages the version on npm through OIDC trusted publishing (no `NPM_TOKEN` anywhere), and removes those files from every older release (a failed removal does not fail the release). The attached files are what a running server downloads ([architecture.md](architecture.md#runtime-index-refresh)), so a new index reaches running servers before npm serves the version. A run for a version that npm already serves stages nothing; one for a version that still waits for approval fails at the npm step.

### Approving a release

The package is declared as dual-use content: `contentPolicy` in `package.json` and the `DISCLOSURE` file in the package. [npm's policy](https://docs.npmjs.com/policies/dual-use) lets such a package be published from CI only in two steps, so a staged version, index releases included, is not public until a maintainer approves it with 2FA, in the Staged Packages tab on npmjs.com or with npm 11.15 or newer:

```bash
npm stage list @zebbern/hacktricks-mcp   # the stage id of each waiting version
npm stage approve <stage-id>             # asks for 2FA, then npm serves the version
npm stage reject <stage-id>              # drops a version that should not go out
```

- **When several versions wait, approve the newest and reject the older ones.** Each is staged with the tag `latest`, and each index release holds everything the one before it did.
- **The listing in the MCP registry follows** within 6 hours, or at once with `gh workflow run registry.yml` ([agents.md](agents.md#mcp-registry)).
- **Keep the declaration.** npm may refuse a later version without `contentPolicy` or `DISCLOSURE`. Update `DISCLOSURE` when a change adds a source, a network request or anything else it describes.

### Before a release

The gates run inside the repository on CI's Node version, so they miss three things:

- **The packed package.** Run `npm run sync` first, then install the tarball somewhere else and start it from another folder. A package that looked for its index next to the working directory would fail here and pass everywhere else.
- **The oldest Node that `engines` allows.** Run the gates and both smoke tests once on Node 22.13 or a later 22.x.
- **A change to the sync workflow.** CI does not run `sync.yml`. Start it by hand after merging a change to it (`gh workflow run sync.yml --ref main`) and read its steps until the end.
- **Texts antivirus software flags in the new index.** When the sync finds that upstream moved, pages changed that nobody has scanned. Scan the index again before the release ([The antivirus list](#the-antivirus-list)).

```bash
npm pack --pack-destination /tmp/ht-pack
npm install --prefix /tmp/ht-pack /tmp/ht-pack/zebbern-hacktricks-mcp-*.tgz
(cd /tmp && HACKTRICKS_OFFLINE=1 HACKTRICKS_CACHE_DIR=/tmp/ht-pack/cache /tmp/ht-pack/node_modules/.bin/hacktricks-mcp </dev/null)
```

The last command must print `hacktricks-mcp running on stdio` and exit 0. It packs into `/tmp` so that no tarball is left in the repository, and starts with a scratch cache because on Windows a server copies its index into its cache at startup. Finish with `mcp-publisher validate`, which checks `server.json` against the registry without publishing ([agents.md](agents.md#mcp-registry)).

### What ships in the package

Defined by `files` in `package.json`: `dist/`, `DISCLOSURE`, `data/hacktricks.db`, `data/toc.json`, `data/meta.json`. The index inside the package is the one the release job builds from upstream when it releases, and every sync that finds a change stages a release.

The index is 74 MB unpacked, 57 MB of it the two books' pages, 7 MB the permission data, 7 MB the payload collections and 2 MB Internal All The Things, and makes the npm tarball 26.5 MB.

## CI

- `ci.yml` on push/PR: typecheck, build, full index rebuild, keyword gate, agent gate, permissions gate, payload lookup gate, internal lookup gate, stdio smoke tests, refresh smoke test, and the payload collections and Internal All The Things read back through the tools.
- `sync.yml` every 3 days: index rebuild plus an automatic patch release, which waits for approval on npm, see [architecture.md](architecture.md#sync-automation).
- `registry.yml` every 6 hours: brings the MCP registry's listing up to the version npm serves, see [agents.md](agents.md#mcp-registry).
