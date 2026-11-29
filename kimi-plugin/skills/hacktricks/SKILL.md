---
name: hacktricks
description: Look up offensive-security and cloud techniques in HackTricks (hacktricks_search, hacktricks_get_page, hacktricks_get_toc) and check cloud permissions (hacktricks_cloud_permissions). Use it for pentesting, privilege escalation (privesc), web exploitation (SQLi, XSS, SSRF, SSTI, XXE, JWT, deserialization, file upload), Active Directory and Kerberos, Linux, Windows or macOS, CTF challenges, or cloud and CI/CD security (AWS, GCP, Azure, Kubernetes, GitHub Actions, Jenkins, Terraform). It reviews IAM roles and policies, Azure role definitions, GCP IAM or Kubernetes RBAC, and whenever the user names a technique or tool (kerberoast, mimikatz, BloodHound) or only describes a situation. Use it too for a ready-made payload, bypass file or wordlist (Payloads All The Things, SecLists; payloads_topics, payloads_get, payloads_search) or a cheatsheet or playbook of Internal All The Things for shells, PowerShell, Mimikatz, certificate attacks, C2 frameworks, evasion and cloud checklists (internal_get, internal_search).
---

<!-- GENERATED COPY of skills/hacktricks/SKILL.md - do not edit directly; run: npm run sync:skills -->

# HackTricks lookup

The index of two books, HackTricks and HackTricks Cloud, is local and fast, so the only cost to manage is context: pages run to 20,000 characters and more, and everything read stays in the conversation. The steps below find the page that answers a question with the least reading. Measured on 89 questions, each asked as a named technique and as a bare situation, they found it every time.

Beside the books sit two payload collections, Payloads All The Things and SecLists, and one collection of cheatsheets and playbooks, Internal All The Things, each with tools of its own (see "Ready-made payloads and wordlists" and "Cheatsheets and playbooks" below). They answer lookups and take no question: pass a name, a path or a term.

## Answer directly, or delegate

Everything read stays in this conversation until it ends, so match the route to how much reading the question needs.

- **Answer directly** when the user names one technique or tool and one page will do. One search, one outline and one section is roughly 6,000 characters.
- **Delegate** when the answer needs several pages: comparing options, listing every route, a multi-step task, or a review of a policy with many permissions. Hand it to the `hacktricks-researcher` subagent, which reads in its own context and returns a short report. It comes with the plugin on Claude Code, ZCode and Kimi; on Codex its definition has to be copied once (the project README has the command). Without it, spawn a general-purpose subagent that has the `hacktricks_*` tools and tell it to load and follow this skill. Delegating takes minutes, so say that you are doing it.

The report is all you will see of that work, so ask for it in three parts:

```text
ANSWER:   <at most 200 words>
COMMANDS: <the commands that apply, copied verbatim, in one code block; or "none">
PAGES:    <each path read, with the link from the page's first lines>
```

## Find the page

1. **Name the need.** Decide whether the question names cloud permissions, a technique or tool, only a situation, or asks for commands or a checklist.
2. **Permissions.** For a question about cloud permissions (an IAM action, an Azure role, a Kubernetes verb and resource), call `hacktricks_cloud_permissions` instead of searching: the book keeps that knowledge in structured lists that search cannot reach. Pass the cloud (`aws`, `gcp`, `azure`, `k8s`) and the permissions as written; for Kubernetes write one grant per entry as `verb resource[.group][/subresource]`. It lists every technique whose named permissions are all held, so a permission such as `iam:PassRole` brings dozens, most of which need further permissions that appear only in their `conditions`. Read the sections of the techniques whose `needs` and `conditions` name no permission the user lacks, and of the sections it lists under the held permissions. Raise `limit` only when the user asks for every technique.
3. **Search.** Otherwise call `hacktricks_search` with `limit` 5. It takes terms, not a question. Search with the technique's name when the question has one or you recognise it behind the description: that finds the page for 95% of questions, where the question as typed finds it for 57%. Otherwise search with the words of the situation. When the need is commands or a checklist, start with `internal_search` instead ("Cheatsheets and playbooks" below), even when no technique is named.
4. **Choose.** Read the titles of all five results before choosing, because the first is right only about eight times in ten. In the Cloud book a title is `<provider> - <service> <phase>`, so take the phase the question asks for. When the hits are off-topic, name the technique behind the situation and search again with that name: "request a ticket for a service account and crack it" finds nothing useful as typed, `kerberoast service account ticket crack` puts the Kerberoast page first.
5. **List.** When you cannot name it, call `hacktricks_get_toc` with the provider or service word (`K8s`, `AWS - IAM`) and pick the page from the listing.

## Ready-made payloads and wordlists

Payloads All The Things holds a topic per attack type: pages, and files such as payload lists, bypass files and polyglots. SecLists holds wordlists and webshells, listed with sizes and download links. Measured on 46 needs, the steps below reached the file every time.

1. **A technique or folder you can name** (`SQL Injection`, `upload`, `XSS Injection`, `Web-Shells`): call `payloads_get` with the name as `target`. It lists the topic's pages, files, subfolders and the sections of its README; one more call with a path from the listing reads the file or the section. A short name works (`ssrf`, `jwt`), and a name several topics share comes back with the candidates.
2. **A need you cannot name**: call `payloads_search` with the words you have, then name the technique behind the hits and call `payloads_get` with that name. `match: "exact"` finds text as typed and returns its lines.
3. **To look around**: `payloads_topics` gives the map (about 16,000 characters, less with a `filter` word). Read it once at most.

- A text file of Payloads All The Things comes back as written, with a raw link: save it under its name, or download it from the raw link when its bytes have to stay as they are (a polyglot, a file with Windows line endings).
- A program that runs on a server as it is (a webshell, a page of server-side code), in either collection, comes back with its download link and not as text. A wordlist or a binary does too. Download it from there.
- Antivirus software flags many of these files when they are written to disk. Say so when you hand one over.

## Cheatsheets and playbooks

Internal All The Things holds cheatsheets and playbooks: shells, PowerShell and Mimikatz, Active Directory (the certificate attacks ESC1 to ESC15), AWS and Azure checklists, C2 frameworks, red team access, evasion, persistence and pivoting, CI/CD attacks. Reach for it first when the need is commands, a checklist or the steps of an attack path, named or not; HackTricks explains a technique and when it applies. Measured on 92 needs, each asked as a name and as a described need, the steps below reached the page every time at about 1,000 characters. A lookup by name alone reached it for 90 at about 8,400, because it reads the page whole.

1. **Search first.** Call `internal_search` with the name of the page or the words of the need, `limit` 5. It takes terms, not a question: `reverse shell`, `amsi bypass`, `certificate esc8`.
2. **Read.** Read the titles, then call `internal_get` with the title as `target`; the first result is the page about 19 times in 20. Add `codeOnly: true` for the commands alone, or `section` for one part. Over about 8,000 characters, `outlineOnly: true` first.
3. **A folder or an area by name** (`aws`, `evasion`, `cloud`): `internal_get` with the name lists its pages. With no target it returns the map of the collection (about 8,700 characters): read it once at most.
- A name that fits several pages comes back with them and their paths; pass one. A name that fits none comes back with the pages that hold its words.

## Read the smallest part that answers

- Let the size in each hit choose the read. Under about 8,000 characters, read the page whole. Above that, call `hacktricks_get_page` with `outlineOnly: true` first and then with `section` for the part that answers: reading a long page whole just to find its headings can cost 20,000 characters, and its outline costs about 800.
- Add `codeOnly: true` to a `section` call when only the commands matter.
- A response that comes back cut (`truncated: true`) ends with `offset=<n>` and, for a whole page, its outline. Pick a heading and call again with `section`. When the section itself is cut, call again with the same `section` and that `offset`, and repeat until nothing is cut.
- `section` takes a heading with exactly that text first, so copy the heading from the outline as it is printed; marks and extra spaces do not count. A wrong guess costs little, because the error lists every heading, and the answer says when several sections share the name.
- A hit ending in `README.md` is often a landing page that only lists sub-pages. When a named sibling is in the results (`lxd-privilege-escalation.md`), read that instead.
- A block or a snippet that says it is not held is one antivirus software flags, an agent's session log included. Give the user its link to read in a browser and say why. Do not fetch that page into this conversation: its text would land in the session log all the same.

## Answer

- Say only what the pages say. If HackTricks has no page that answers the question, after one more search with other words, say so and name the closest page instead of guessing. The question itself can be off, for example a CVE number that belongs to another product; say that too.
- Cite the page with the link in the first lines of what you read: `https://hacktricks.wiki/en/...` for the main book, `https://cloud.hacktricks.wiki/en/...` for the Cloud book. Do not build the link from the path: a `README.md` page lives at its folder address, and `README.html` is the wiki's not-found page.
- Mention when the index was synced only when the answer depends on how recent a page is, for example a technique or a product version that changes fast. The date is on the first line of the whole table of contents, which is about 17,000 characters, so do not fetch it for the date alone.
- Remind the user that the content is a community wiki of offensive techniques, to be used only on systems they are authorized to test.

## If the tools are missing

When `hacktricks_search` is not in the tool list, the `hacktricks` MCP server is not connected. Say so and give the install line, `npx -y @zebbern/hacktricks-mcp@latest`. Do not answer security questions from memory as if they came from HackTricks. When `payloads_*` or `internal_*` tools are missing but the rest is there, the server is an older version: say so and give the same line.
