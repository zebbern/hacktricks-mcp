# Agents: skill, registry and plugin packaging

How hacktricks-mcp shows up inside agent hosts: the skill, the researcher subagent, the MCP registry listing and the plugin manifests.

## The skill

The tools tell an agent what it can call; `skills/hacktricks/SKILL.md` tells it how to use them well. It is written in the [Agent Skills](https://agentskills.io) format, which also lets the [skills CLI](https://github.com/vercel-labs/skills) install it on its own: the CLI reads `skills/*/SKILL.md` at the repository root and copies what it finds, so that folder stays where it is. It adds the skill alone, not the server or the researcher; the README has the command. When tool behaviour changes in `src/server.ts`, `src/payloads-tools.ts` or `src/internal-tools.ts`, the skill changes with it; [tools.md](tools.md) describes the API. The format caps the `description` at 1,024 characters, and a host loads it for every installed skill, so keep it under that: `node scripts/sync-skills.mjs --check` refuses a longer one.

Every rule in it rests on a measurement. The scripted ones are `npm run eval:workflow`, `npm run eval:payloads` and `npm run eval:internal` ([development.md](development.md#evaluating-quality)). Live runs put subagents on the real server, one run per question, and are directional only.

- **Name the technique first.** A question that only describes a situation finds its page with one search for 51 of 89 questions; the same need with the technique named finds it for 85. Naming first and falling back to the question as typed reaches 87 of 89 in 1.04 calls; typing first costs 1.43.
- **A payload technique you can name is a lookup.** `payloads_get` with the name reached the file for 68 of 68 needs, a search with the same name for 68. A need the agent cannot name is a search: as typed it reached 67 of 68 (58 while the search ranked by text relevance alone), and the route the skill gives (search, then name it and get it, then the map) 68 of 68. The map alone reached 56 at more than twice the reading, so the skill says to read it once at most. Live, on 2026-11-29, seven agents each given the skill and a stand-in for the server (a list of extensions to save, SQL login-bypass payloads, LFI paths, a password wordlist link, a JSP webshell link, subdomain wordlists, and the researcher on upload-filter bypasses) all looked the name up first, none opened with a search or the map, and all seven reached the file or the link in 5 to 16 calls, the researcher in 67. The agent asked for a webshell gave its pinned link and warned about antivirus.
- **A cheatsheet is a search, then a read.** In Internal All The Things a lookup by name reads the page whole: it reaches the page for 92 of 92 needs at about 8,200 characters. A search reaches 92 of 92 for about 1,000, and the first of its five results is the page 19 times in 20, so the skill has agents search first and read the best title. Live, on 2026-11-29, the seven agents that used the collection searched first every time, none looked a name up, and all seven reached the page.
- **Say when to reach for the cheatsheets.** With one line on it ("reach for it for commands and steps"), three of six live needs began in HackTricks, and one of them, to enumerate AWS access keys, stayed there and answered without commands. The skill now names the case in its first step ("asks for commands or a checklist") and says to start with `internal_search` then, named or not. Four needs phrased as goals were run with that: three began with `internal_search` and reached the page in 2 to 4 calls at about 7,000 to 9,600 characters (a Meterpreter session, xp_cmdshell, a Cobalt Strike DNS beacon); the fourth, the AWS keys again, went to HackTricks Cloud and this time found its page on IAM enumeration.
- **A tool takes terms, and says so.** `hacktricks_search` was described as taking "technical terms or the question in plain words", against the rule that no tool takes a question. Whether it says that or "terms, not a question", live agents type the technique's name or topic words: in three pairs of runs on situation-only questions all six first searches were `kerberoast`, `reverse shell` and `aws iam privilege escalation`, and both wordings reached the page each time. So the wording changed for consistency with the other tools, at no measured gain and no measured cost. A search with the words of a situation finds no more than the whole sentence: for those three situations it found nothing, where the technique's name found the page first each time. Naming the technique stays what matters.
- **A link where antivirus software flags a text.** A block that Defender flags is swapped, at index time, for a note that carries the page's link ([architecture.md](architecture.md#what-antivirus-software-flags)). The link helps only when the agent hands it to the user, because fetching the page puts the text into the session log all the same. The note says so itself, so an agent without the skill reads it too, and the skill repeats it. Measured live on 2026-11-29, with web access allowed: two agents, asked for an AMSI bypass and for bind shells, read the page through the tool, told the user which blocks were withheld and why, gave the link, and fetched nothing (about 250,000 tokens for the two).
- **Send permission questions to `hacktricks_cloud_permissions`.** A search finds the page for all six permission questions too, and reads less (2,164 characters a question against the check's 5,038), but only the check gives the rating of each permission, the techniques they enable and the section that explains each. Live, agents call the check however the step is worded.
- **Read the smallest part that answers.** Agents read whole pages of 9,000 to 23,000 characters just to find the headings. The outline costs about 800, so the skill says to read a page whole under about 8,000 characters and the outline first above that.
- **Delegate broad research.** Tool results stay in the main conversation until it ends. A researcher subagent reads in its own context and returns 2,000 to 8,000 characters of report after reading 11,000 to 144,000; with the skill it made fewer calls in every comparison. Delegation takes minutes and 100,000 to 850,000 tokens in the subagent, so it is for questions that need several pages.
- **Read Cloud titles for the phase.** The Cloud book titles its pages `<provider> - <service> <phase>`, so a search about a service returns several phases, and adding the phase word to the query does not help. `hacktricks_get_toc` with the provider's word lists its pages in 2,000 to 8,000 characters.
- **Never build a link from a path.** A `README.md` page, a quarter of all pages, lives at its folder address on the wiki, and `README.html` is the site's not-found page. The server returns the link to cite (`wikiUrl`, and the first lines of every page read).

## The researcher subagent

`agents/hacktricks-researcher.md` is the only hand-edited researcher. Claude Code and ZCode read it from the plugin root. It carries the lookup route in its own prompt and never loads the skill, which Kimi and Codex cannot preload, and its tools are the four HackTricks tools, the three payload tools and the two internal tools, and nothing else.

`scripts/sync-agents.mjs` generates the other two formats from it with the same description and prompt; `--check` (run by CI and the `npm version` hook) fails on drift:

- `kimi-plugin/agents/hacktricks-researcher.md`: Kimi's frontmatter has no `model` or `color` and takes `whenToUse`; the copy denies file edits and shell commands.
- `.codex/agents/hacktricks-researcher.toml`: Codex plugins cannot bundle agents and an agent file cannot restrict tools, so users install this copy with one command (the README has it) and it states its limits in words.

Hosts without a bundled researcher use the hand-off the skill describes: the main agent spawns a general-purpose subagent and points it at the skill.

## MCP registry

`server.json` at the repo root is the manifest for the [official MCP registry](https://registry.modelcontextprotocol.io). `registry.yml` publishes it for every version npm serves, index releases included, through the registry's trusted publishing: the workflow logs in with GitHub OIDC (`mcp-publisher login github-oidc`) and no token is stored anywhere.

The registry limits the `description` to 100 characters and refused 0.4.0's, at 131, after the package was already on npm. `node scripts/check-registry.mjs` checks that limit and the manifest's other plain rules; CI and the release job run it before anything is published.

It is a workflow of its own because the registry checks the package on npm, and npm serves a version only once a maintainer has approved it ([development.md](development.md#approving-a-release)). Every 6 hours it compares npm's `latest` with the listing and, when the listing is behind, publishes `server.json` from that version's tag. `gh workflow run registry.yml` does the same at once. If the registry refuses, the package and the GitHub release are already out and only the listing is behind. Fix the manifest for the next release, or publish the listing by hand from the tag that was released:

```bash
mcp-publisher login github   # device flow, once per machine
mcp-publisher validate       # checks server.json against the registry, publishes nothing
mcp-publisher publish
```

`mcp-publisher` is the registry's own CLI, a binary that is not on npm (the npm package of that name is something else): `brew install mcp-publisher` on macOS or Linux, or `mcp-publisher_windows_amd64.tar.gz` from [its releases](https://github.com/modelcontextprotocol/registry/releases) on Windows. Without it, the same check is one request: `curl -X POST https://registry.modelcontextprotocol.io/v0/validate -H "Content-Type: application/json" -d @server.json` answers `{"valid":true,"issues":[]}` for a manifest the registry accepts.

The registry verifies npm ownership through `mcpName` in `package.json`, requires the versions in `server.json` to equal the published npm version, and limits `description` to 100 characters.

## Plugin packaging: one plugin, four hosts

The repo root is the plugin. Each host gets a small manifest in its own dot-directory, and all point at the same `skills/` directory and the same `.mcp.json`:

| Host | Manifest | Skill | MCP server | Researcher subagent |
|---|---|---|---|---|
| Claude Code | `.claude-plugin/plugin.json` | auto-discovers `skills/` at the plugin root | auto-discovers `.mcp.json` at the plugin root | auto-discovers `agents/` at the plugin root |
| ZCode | `.zcode-plugin/plugin.json` | `skills: "./skills"` | `mcpServers: "./.mcp.json"` | `agents: "agents"`, the same file |
| Codex | `.codex-plugin/plugin.json` | `skills: "./skills/"` | `.mcp.json` (Codex compatibility layout); `mcp.json` is the portable [Agent Plugins](https://agent-plugins.org) form of the same server | not bundleable; `.codex/agents/hacktricks-researcher.toml` is copied to `~/.codex/agents/` |
| Kimi Work | `kimi-plugin/kimi.plugin.json` | mirrored to `kimi-plugin/skills/` | `mcpServers` inline | mirrored to `kimi-plugin/agents/`, read from there by default |

A Kimi plugin installs as a self-contained directory and cannot reach the repo root, so it gets a generated mirror: `scripts/sync-skills.mjs` copies `skills/hacktricks/` into every root in its `MIRRORS` array, and `--check` (run by CI and the `npm version` hook) fails on a mirror that differs from the canonical file or holds a stale one. Symlinks would avoid the mirror but do not survive Windows checkouts or archive installs.

**Always launch with an explicit tag.** Every server definition here runs `npx -y @zebbern/hacktricks-mcp@latest`, and a server added by hand to a host's own configuration should too. Named without a tag, or with the version the clone itself has, npx runs the copy in the folder it is started from: inside a clone of this repository that fails with `'hacktricks-mcp' is not recognized`, and everywhere else it works, which hides the cause. With `@latest`, npx resolves the published package and picks up each new release on launch.

**The repository is its own marketplace.** `.claude-plugin/marketplace.json` lists the plugin with `"source": "./"`. Claude Code, ZCode and Codex read that file, so one catalog serves every host; the README's quick start has the install steps of each.

ZCode takes `owner/repo` as a public GitHub repository and downloads it as one archive, so the repository must declare no Git submodules or LFS filters. The archive is 0.3 MB.

**The icon.** `.claude-plugin/icon.png` is drawn by `scripts/make-icon.mjs`: change the shapes or the colours there and run it. It is none of HackTricks' own artwork. Claude Code reads the file from that place. ZCode and Kimi take an HTTPS address instead, so the marketplace entry's `icon` and the Kimi manifest's `iconUrl` point at the published file on `main`. Claude Code's validator reports `icon` on a marketplace entry as a field it ignores; that note is expected.

## Claude Desktop, Cursor and other clients

No plugin is needed: the server is plain stdio MCP. The README quick start has the config.
