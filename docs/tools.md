# Tool reference

Parameters, limits and rules of the nine tools: four over the two HackTricks books, three over the payload collections beside them, and two over Internal All The Things. All are read-only and answer from a local index; the only network use is a background check for a newer index ([architecture.md](architecture.md#runtime-index-refresh)), which never delays a call.

Every page names its book in `book`: `hacktricks` (the [HackTricks](https://hacktricks.wiki) book, about 1,150 pages) or `hacktricks-cloud` ([HackTricks Cloud](https://cloud.hacktricks.wiki), about 1,800 pages), which also supplies the permission data behind the fourth tool.

## hacktricks_search

Ranked full-text search over the pages of both books.

| Name | Type | Default | Description |
|---|---|---|---|
| `query` | string | required | Terms: the technique's name, or the words of the situation when it cannot be named, e.g. `"kerberoast"`, `"aws s3 enumeration"` or `"unconstrained delegation"`. The first 32 terms are searched, and the answer says so when it had to leave some out. |
| `category` | string | none | Restrict to one category of the table of contents, substring match, e.g. `"Linux"` or `"Pentesting CI/CD"`; `hacktricks_get_toc` lists them. Only useful when the top hits are for the wrong platform. At most 200 characters. |
| `limit` | integer | 10 | Max results, 1 to 25 |

**Ranking**

1. The query is cut into terms at whitespace and at the separators of a permission or a path (`iam:PassRole`, `a/b.md`), and each term counts once. Filler words are dropped from queries of more than three words, and abbreviations are expanded.
2. Two candidate pools are taken by FTS5 BM25 (column weights: title 10, path 8, category 5, content 1, porter stemming): pages containing every *specific* term (one found in at most 20% of pages), and pages containing any term, because a question often carries an incidental word that the best page does not use.
3. The pool is ranked by *name credit*, a likelihood ratio on how few pages name each query term in its title or path, plus a bonus for containing every specific term. That puts the page named after the technique above hub pages that merely contain the words. Two rules keep the credit honest:
   - A term is matched in titles and paths by its stem, so `escalate` matches `escalation`.
   - A term found in at least half of the pages takes no part, unless the pages that contain it name it in its title or path at least 5% of the time. `id` is everywhere and rarely named; `post` is everywhere because Cloud pages repeat their phase names, and there it is what the page is about.

**Abbreviations**

`privesc`, `privescalation`, `sqli`, `rce`, `lfi`, `rfi`, `xss`, `csrf`, `ssrf`, `ssti`, `xxe`, `idor`, `lpe`, `deserial` and `revshell` expand at query time. The list is `ALIASES` in `src/db.ts`.

**Measured** on `tests/scenarios.json` (89 questions, each asked two ways; [development.md](development.md#evaluating-quality)). A question counts as found when an expected page is among the five results.

| Question | Found after one search | Found first | Found after the route the skill gives |
|---|---|---|---|
| names the technique | 85 of 89 | 79% | 89 of 89 |
| only describes the situation, searched as typed | 51 of 89 | 25% | 89 of 89 |

**Returns** (structured): `results[]` with `pageId`, `book`, `path`, `title`, `category`, `url`, `wikiUrl`, `chars`, `snippet`.

- `url` is the markdown source on GitHub. `wikiUrl` is the page on the public wiki, the link to cite; it is empty for the few pages the wiki does not publish.
- `chars` is the page's length: under about 8,000 is cheap to read whole, above that read the outline first.
- Pass `path` to `hacktricks_get_page`.

## hacktricks_get_page

Reads one page from the index.

| Name | Type | Default | Description |
|---|---|---|---|
| `path` | string | required | Page path from search, e.g. `windows-hardening/active-directory-methodology/kerberoast.md`. The ending of a path (`ntlm/README.md`) and a file name without `.md` (`kerberoast`) also work. At most 1,000 characters. |
| `book` | string | main book wins | `hacktricks` or `hacktricks-cloud`. Only `README.md` and `banners/hacktricks-training.md` exist in both books; use it to pick one of those. |
| `outlineOnly` | boolean | false | Return the headings with the size of each section and no content. Takes precedence over `section` and `codeOnly`. |
| `section` | string | none | Extract one section. A heading with exactly that text is preferred, else the first whose text contains it. Marks, footnote links, the empty anchor some headings carry and double spaces do not count. The answer says when several sections share the name, or when none has the text exactly. |
| `codeOnly` | boolean | false | Return only the fenced code blocks (commands and payloads), each as the wiki shows it: a block in a blockquote or a list item without the markers around it, in a fence with its language, with the label above it when the page gives one |
| `offset` | integer | 0 | Skip this many characters of the page or section. A cut response ends with the offset where the rest continues. |

**Rules**

- The first lines give the title and the link to cite: the page on the public wiki, where a `README.md` is the index of its folder (`.../aws-iam-privesc/`), or the GitHub source for a page the wiki does not publish. Footnote links are not shown.
- `outlineOnly` is the cheap first read for a long page: a median of 686 characters, and nine pages in ten under 1,368, against a median page of about 10,800 characters in the main book and 7,100 in the Cloud book ([what a read costs](development.md#what-a-read-costs)). Each heading carries the length of its section, and a heading whose section is mostly subsections says so (`24,716 chars in 19 subsections`).
- Without `section`, returns the whole page in slices of up to 20,000 characters. A cut is moved back to the end of a line and before a code block, as long as that leaves 2,000 characters, so a command comes whole unless its block fills nearly a whole slice. A slice that is cut appends the heading outline and ends with `offset=<n>` for the rest. A long section without subsections is read the same way.
- A path is matched as it is, then as the whole ending of a path (with or without `.md`), then as a piece that exactly one page has. A piece that several pages have is not read as one of them: `"kerberos"`, which lies in six paths, returns an error that lists them, and a piece that lies in at least half of the paths (`"e"`) returns only how common it is.
- Content is cleaned at index time outside code blocks, and nothing inside a code block is touched ([architecture.md](architecture.md#markdown-cleaning)), with one exception: a block or an inline snippet that antivirus software flags is a note with the page's link, standing where the text was ([architecture.md](architecture.md#what-antivirus-software-flags)).

**Returns** (structured): `title`, `book`, `path`, `url`, `wikiUrl`, `outline`, `content`, `truncated`, `nextOffset` (where a cut text continues; absent when everything was returned).

## hacktricks_get_toc

Returns the tables of contents of both books, parsed from each book's upstream `src/SUMMARY.md`.

| Name | Type | Default | Description |
|---|---|---|---|
| `category` | string | none | Text filter on entry titles, case-insensitive, e.g. `"Kerberos"`, `"Key Vault"` or `"AWS - IAM"`. Omit for the overview. |

**Returns** (structured): `categories[]` (`book`, `category`, `pages`) and `tree` (text).

- Without `category`, `tree` is a map of about 17,000 characters: for each book its categories and, under them, the chapters with the number of pages they hold (`AWS Pentesting (816 pages)`). It carries no page paths, so it replaces a full listing of about 90,000 characters. Its first line states the page count and sync time of the index in use.
- With `category`, `tree` holds every entry whose title contains the text, with everything under it and its path, from both books. `Kerberos` or `Key Vault` return a few kilobytes, `K8s` every Kubernetes page (about 8,000 characters); a broad word is cut at 300 lines.
- Entries that only link to another site are left out.

## hacktricks_cloud_permissions

Checks cloud permissions against HackTricks Cloud: how dangerous each permission is, and which privilege escalation techniques the held set enables.

| Name | Type | Default | Description |
|---|---|---|---|
| `provider` | string | required | `aws`, `gcp`, `azure` or `k8s` |
| `permissions` | string[] | required | The permissions held, as the cloud writes them: `iam:PassRole`, `iam.serviceAccounts.actAs`, `Microsoft.Authorization/roleAssignments/write`, `Application.ReadWrite.All`. Wildcards as in a policy: `*` for any run of characters (`iam:*`, `s3:Get*`) and `?` for one. 1 to 200 entries, each at most 500 characters. Several permissions pasted into one entry (`iam:PassRole, lambda:CreateFunction`) are rated each. |
| `limit` | integer | 20 | How many escalation techniques to list at most, 1 to 100. The total is always reported. |

For Kubernetes, write one grant per entry as `verb resource[.group][/subresource]`, `verb *` or `verb /url`: `create pods`, `get secrets`, `create deployments.apps`, `create pods/exec`, `get *`, `impersonate users`. A resource written without its group matches any group. Anything else is refused with the expected form.

**What it answers from** ([architecture.md](architecture.md#permission-data)):

- The book's rated list for the cloud, 51,928 permissions rated `critical`, `high`, `medium` or `low`; a permission not on the list is `not rated`. A wildcard is matched against the whole list and summarised.
- The book's combination rules: one is held when every permission in it is held. The book lists one of them twice (`s3:GetObject` among the combinations AWS rates high); the index holds it once.
- The book's escalation catalog, 685 techniques: every technique whose required permissions are all held, each with the page section that explains it. Techniques of a service the held permissions belong to come first, then those that use more of them.
- Sections of the Cloud book whose heading names a held permission (`Microsoft.Authorization/roleAssignments/write`, `iam:PassRole (+ a compute service)`), because the catalog does not cover everything the book describes.
- For Kubernetes, the book's 68 rules: the first rule a grant matches gives its rating.

**What it does not evaluate**: resources, scopes, request conditions and the properties of the target. A technique is listed when every permission it names is held and may still be blocked in practice; its `conditions` and `blockers` say what to check. The 28 techniques that depend on such facts are never listed, and four constrained-impersonation techniques of Kubernetes use a matching rule that is not evaluated. The result says so.

**Returns** (structured):

- `risk[]`: `permission`, `severity`, and `note` (what a wildcard matches, or the rule a Kubernetes grant trips). A permission given twice is rated once.
- `combinations[]`: `severity`, `permissions`. The 25 most severe at most; `combinationsTotal` says how many are held.
- `escalation[]`: `id`, `service`, `title`, `summary`, `severity`, `confidence`, `needs`, `gains`, `conditions`, `blockers`, `mitigation`, `page`, `section`. `page` and `section` are the arguments for `hacktricks_get_page`. A `section` names its heading exactly, as the page tool matches headings, so the call returns that section and not the first heading that contains it.
- `escalationTotal`, `combinationsTotal`, `notEvaluated`, `sections[]` (`permission`, `page`, `heading`).

A call returns about 1,000 to 3,000 characters when a few techniques apply and about 19,000 for a permission such as `iam:PassRole` that enables dozens. The size follows `limit`: `*` returns 26,653 characters with the default 20 techniques and about 100,000 with 100.

## The payload tools

Three tools answer lookups in two collections that sit beside the books and never mix into their answers ([architecture.md](architecture.md#payload-collections)): [Payloads All The Things](https://github.com/swisskyrepo/PayloadsAllTheThings) (63 topics: 105 pages and 294 files, every text file that is neither a server-side program nor flagged by antivirus software held as written) and [SecLists](https://github.com/danielmiessler/SecLists) (146 folders, 6,183 wordlists and webshells, listed with size and download link). Both take a name, a path, a link or a term, never a question: the agent decides what it needs, and the skill says which call to make.

### payloads_topics

| Name | Type | Default | Description |
|---|---|---|---|
| `filter` | string | none | A word that a topic's or folder's name, description or the names of its files must contain, case-insensitive. Omit for the whole map. At most 200 characters. |
| `source` | string | both | `payloads` or `seclists`. |

**Returns** (structured): `sources[]` (`id`, `title`, `revision`, `topics`, `pages`, `files`) and `map`.

- The whole map is about 16,000 characters: each topic of Payloads All The Things with its counts and the first sentence of its README, and the top two levels of SecLists with the number of folders under each. A filter narrows it (`shell`: about 2,100 characters) and names a file when the match came from a file name.

### payloads_get

Reads one thing by name, by path or by link.

| Name | Type | Default | Description |
|---|---|---|---|
| `target` | string | required | A topic by name (`SQL Injection`, `upload`, `ssrf`), a folder (`Passwords/Default-Credentials`), a page or a file path as a listing prints it, or a link to a file of either collection. At most 500 characters. |
| `source` | string | both | Only needed when both collections have what you pass (`README.md`). |
| `outlineOnly`, `section`, `codeOnly`, `offset` | | | As in `hacktricks_get_page`. For a page; for a topic they mean its README. |

**What a name resolves to**, in this order: a link to a file of either collection; a path that starts with the collection's own name; the collection's own name, which is its root; a topic whose name is the name or has it as whole words (`upload` for *Upload Insecure Files*, while `sql injection` is not part of *NoSQL Injection*); for a single word of three letters or more, the one topic whose name or description has it as a whole word (`jwt` for *JSON Web Token*); then the path of a page or file, a folder, the ending of a path, and a piece of a path that exactly one thing has.

Anything several things share is not read. The answer names the candidates instead: `xss` names *XSS Injection* and the *Fuzzing/XSS* folder of SecLists, `README.md` lies in both collections, `htaccess` lies in six paths.

**What comes back**

- A topic or folder (median about 900 characters): what it holds, and the sections of its README when that has more than one and is at least 3,000 characters. Pages are listed with their size. Files of Payloads All The Things come by name with their kind; files of SecLists by size, the smallest first, at most 60 directly in the folder. Subfolders come with what they hold.
- A page: as `hacktricks_get_page` returns it, with the link to the file at the commit the index holds.
- A text file (163): its content as written, in one block; `content` is the text itself. The answer also carries the raw link, to save the file byte for byte when an agent's own tools would not. A long text comes in slices like a page.
- A wordlist (5 of Payloads All The Things, 6,064 of SecLists): size, line count and first lines where the index read it, and the link to download it.
- Any other file (245), among them every webshell and every page of server-side code of either collection: what it is, its size and the link to download it. A program that runs on a server as it is, by its ending or because it is named as a shell, and a file that antivirus software flags (one helper script), are never held as text: antivirus software flags that text wherever it lands in a file, an agent host's session log included.

**Returns** (structured): `kind` (`topic`, `page`, `text`, `wordlist`, `download`), `source`, `path`, `name`, `url`, `rawUrl` (a file as plain text), `bytes`, `lines`, `description`, `pages[]`, `files[]`, `subfolders[]`, `readme`, `outline`, `content`, `truncated`, `nextOffset`.

### payloads_search

| Name | Type | Default | Description |
|---|---|---|---|
| `query` | string | required | Terms, or with `match: "exact"` the text as typed. At most 500 characters; the first 32 terms are searched. |
| `match` | string | `terms` | `terms` ranks pages and files by relevance (about 900 characters for five hits); `exact` finds the text as typed, in the case it is typed, and returns its lines. |
| `extension` | string | none | Only files with this ending, with or without the dot (`php`, `.htaccess`). |
| `source` | string | both | `payloads` or `seclists`. |
| `limit` | integer | 10 | Max results, 1 to 25. |

**Rules**

- Function words (`a`, `the`, `with`) and single letters are never terms. Words that say what is wanted and not what it is about (`list`, `payload`, `wordlist`) are left out when other words remain.
- Every page and file that holds a term is ranked. Its score is its text relevance (FTS5 BM25; title or file name 10, path 5, folder 10, text 1, porter stemming), raised by four times the share of the terms it holds anywhere and lowered by a bonus of twenty times the share its own name holds as whole words (a title for a page, a file name without its ending). So "a list of php file extensions" puts `extensions.lst` second, ahead of the PHP shells of its folder, and "a list of user agents" puts the files named after both first.
- A page or file whose own name holds every term comes first, whatever its relevance. So "Web Sockets" puts the page of that name first, where an image of its folder came first by relevance.
- An exact search covers the text of every page and text file and the path of every file, so a wordlist of SecLists is found by its name. It returns at most three lines per page or file with their line numbers, and says how often the text occurs.
- A file the index only lists is never searched by its content.

**Measured** on `tests/payloads.json` (68 needs, 47 about Payloads All The Things and 21 about SecLists, each asked two ways; [development.md](development.md#evaluating-quality)). A need is reached when an answer names a file or page that answers it, or names a folder it lies in and the next call into that folder does.

| Need | Reached | Calls | Characters read |
|---|---|---|---|
| names the technique or folder: `payloads_get` by name | 68 of 68 | 1.41 | 2,003 |
| the same: `payloads_search` with the name | 68 of 68 | 1.41 | 1,792 |
| described in the agent's words: `payloads_search` as typed | 67 of 68 | 1.12 | 1,238 |
| the same: the map with a telling word | 56 of 68 | 2.23 | 3,085 |
| the same: the route the skill gives | 68 of 68 | 1.13 | 1,243 |

Counted strictly, the target itself is among the first five results for 61 of the 68 needs described in the agent's words and is the first for 38; asked by name, 48 and 36. A search takes a median of 5 ms and under 100 ms for every need, on the index this was measured on.

**Returns** (structured): `results[]` with `kind`, `source`, `path`, `name`, `bytes`, `line` (an exact search), `snippet`, `url`.

On an index built before the payload collections existed, the three tools answer with what to do instead of failing.

## The internal tools

Two tools answer lookups in a third collection that sits beside the books and never mixes into any other answer ([architecture.md](architecture.md#internal-all-the-things)): [Internal All The Things](https://github.com/swisskyrepo/InternalAllTheThings), 167 cheatsheets and playbooks in 9 areas (shells, PowerShell and Mimikatz; Active Directory, with the certificate attacks ESC1 to ESC15; AWS, Azure and IBM Cloud; C2 frameworks; red team access, escalation, evasion, persistence and pivoting; databases; containers; CI/CD; methodology). They take a name, a path or a term, never a question.

### internal_get

Reads a page by its name, or lists a folder, an area or the whole collection.

| Name | Type | Default | Description |
|---|---|---|---|
| `target` | string | the map | A page by its title (`Windows - AMSI Bypass`) or by words its title has (`reverse shell`, `esc8`); a folder (`cloud/aws`, `redteam/evasion`) or an area (`cloud`); a link to a page of the site or of the repository; or the path of a page. At most 300 characters. |
| `outlineOnly`, `section`, `codeOnly`, `offset` | | | As in `hacktricks_get_page`. |

**What a name resolves to**, in this order:

1. A link to a page of the rendered site, or to a page or a folder of the repository.
2. The path of a page (with or without `.md` and `docs/`), then of a folder.
3. A page's title as it is (`Cobalt Strike`, `Mimikatz`, `Docker`).
4. An area by its name (`cloud`, `redteam`), then a folder by the last name of its path when only one has it (`aws`, `azure`, `evasion`).
5. The pages whose title has every word of the target as a whole word (`reverse shell`, `amsi bypass`), and the pages whose file is named after every word of it (`rodc`, `gmsa`, `aws iam`), where the title spells it out. When several fit, by title or by file, the answer lists them with their paths and reads none: `linux` fits four pages, and `edr` fits *Elastic EDR* by its title and the *Endpoint Detection and Response* page by its file, `edr-bypass.md`.

A name that fits nothing is an error that points at the pages a search for its words finds, at most five, so that the next call is a read. A folder comes before the titles that merely contain its word: `devops` is the folder of CI/CD pages, not the one page about Azure DevOps. An exact title comes before a folder.

**What comes back**

- A page (median about 4,200 characters; 133 of 167 are under 8,000): as `hacktricks_get_page` returns it, with the page's address on the rendered site in its first lines and its markdown on GitHub in `sourceUrl`.
- A folder or an area: the pages that lie directly in it, with their size, and its subfolders. `cloud` holds only subfolders, so its answer counts the 37 pages under them and says that none lies directly in it.
- With no target: the map of the collection, about 8,700 characters, each area with its folders and the title of every page. It carries no paths, because a title is all a read needs.

**Returns** (structured): `kind` (`map`, `folder`, `page`), `path`, `title`, `url` (the page on the rendered site; a folder on GitHub; the site for the map), `sourceUrl`, `pages[]` (`path`, `title`, `chars`), `folders[]` (`path`, `pages`), `outline`, `content`, `truncated`, `nextOffset`.

### internal_search

| Name | Type | Default | Description |
|---|---|---|---|
| `query` | string | required | Terms (`pass the hash`, `applocker bypass`), or with `match: "exact"` the text as typed (`AmsiScanBuffer`). At most 500 characters; the first 32 terms are searched. |
| `match` | string | `terms` | `terms` ranks the pages by relevance; `exact` finds the text as typed, in the case it is typed, and returns its lines. |
| `limit` | integer | 10 | Max results, 1 to 25. |

**Ranking.** The terms are the query without the words that say what is wanted (`list`, `payload`), as in `payloads_search`. FTS5 BM25 takes the 50 most relevant pages. Each is then scored by its relevance, raised by twice the share of the terms its title carries; a title word carries a term when it is the same word or one begins with the other from four letters on (`credentials` and `credential`). The credit is not left to the full-text index's column weights: those multiply how often a term occurs in a column, and that saturates, so a weight of 10 on the title is worth about twice one mention in the body.

**Measured** on `tests/internal.json` (92 needs, each asked two ways; [development.md](development.md#evaluating-quality)). A need is reached when an answer is the page, or names it among its results.

| Need | Reached | Calls | Characters read |
|---|---|---|---|
| names the page: `internal_get` by name, which reads the page whole | 92 of 92 | 1.04 | 8,210 |
| the same: `internal_search` with the name | 92 of 92 | 1.00 | 998 |
| described in the agent's words: `internal_search` as typed | 92 of 92 | 1.00 | 1,189 |

The first of the five results is an expected page for 98% of the needs searched by name and for 97% searched as typed. So the skill has agents search first, with the name or with the words of the need, read the titles, and then read the best one.

**Returns** (structured): `results[]` with `path`, `title`, `folder`, `chars`, `line` (an exact search), `snippet`, `url`, `sourceUrl`.

On an index built before the collection existed, both tools answer with what to do instead of failing.

## Input limits

| Field | Limit | Longer input |
|---|---|---|
| `hacktricks_get_page` `path` | 1,000 characters | Refused by the schema |
| `hacktricks_search` `category` | 200 characters | Refused by the schema |
| `hacktricks_cloud_permissions` `permissions`, each | 500 characters | Refused by the schema |
| `hacktricks_search` `query` | 32 terms searched | Answered; the answer says how many terms were left out |
| `payloads_get` `target`, `payloads_search` `query` | 500 characters | Refused by the schema |
| `payloads_search` `query` | 32 terms searched | Answered; the answer says how many terms were left out |
| `payloads_topics` `filter` | 200 characters | Refused by the schema |
| `internal_get` `target`, `internal_get` `section` | 300 characters | Refused by the schema |
| `internal_search` `query` | 500 characters | Refused by the schema |
| `internal_search` `query` | 32 terms searched | Answered; the answer says how many terms were left out |
| `hacktricks_get_page` `section`, `hacktricks_get_toc` `category`, `payloads_get` `section` | none | Answered |

A path, a category and a permission are short by nature, so a longer one is pasted text. A query may be a pasted page and is searched, not echoed: an answer quotes an input in at most 120 characters and gives its length.

## Using the tools

`skills/hacktricks/SKILL.md` is the full guidance for agents. In short: a question that names cloud permissions goes to `hacktricks_cloud_permissions`; anything else starts with `hacktricks_search`, naming the technique where it can, and reads the best hit by outline and section rather than whole. For a cloud service, `hacktricks_get_toc` with the service name often is the better first call: it lists the pages of that service across enumeration, privilege escalation, post exploitation and persistence in a few kilobytes.

For a ready-made payload, a bypass file or a wordlist, a technique or folder the agent can name is a lookup (`payloads_get` with the name), and a need it cannot name is a search.

For a cheatsheet or playbook, search Internal All The Things first (`internal_search` with the name of the page or the words of the need), read the titles, then read the best one (`internal_get` with its title). HackTricks explains a technique and when it applies; Internal All The Things gives the commands and the steps.
