/**
 * Internal All The Things, a collection of cheatsheets and playbooks beside
 * the HackTricks books (src/books.ts) and the payload collections
 * (src/payloads.ts). It is where the methodology pages of Payloads All The
 * Things moved to: shells, PowerShell, Mimikatz, Active Directory (the
 * certificate attacks ESC1 to ESC15 among them), AWS and Azure checklists,
 * C2 frameworks, evasion, persistence. Shared by the indexer and the server.
 *
 * It states no licence, as the HackTricks books do.
 */

export const INTERNAL = {
  /** Stored in no table of its own; the tools are named after it. */
  id: "internal",
  title: "Internal All The Things",
  repository: "swisskyrepo/InternalAllTheThings",
  branch: "main",
  /** The key of its commit in data/upstream.json, beside the payload collections. */
  recordKey: "internal-all-the-things",
  /** Where its pages live in the repository; a page's path is relative to it. */
  docs: "docs",
  /** The rendered site, as mkdocs.yml names it; the sync reads the file to check this. */
  site: "https://swisskyrepo.github.io/InternalAllTheThings",
} as const;

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** A page on the rendered site. The site serves `docs/<path>.md` at `<path>/`, and `.html` is its not-found page. */
export const internalSiteUrl = (pagePath: string): string =>
  `${INTERNAL.site}/${encodePath(pagePath.replace(/\.md$/i, ""))}/`;

/** The markdown of a page on GitHub, at the commit the index holds. */
export const internalSourceUrl = (revision: string, pagePath: string): string =>
  `https://github.com/${INTERNAL.repository}/blob/${revision}/${INTERNAL.docs}/${encodePath(pagePath)}`;

/** A folder of the collection on GitHub. The root is the whole repository. */
export const internalFolderUrl = (revision: string, folder: string): string =>
  `https://github.com/${INTERNAL.repository}/tree/${revision}${folder ? `/${INTERNAL.docs}/${encodePath(folder)}` : ""}`;

/**
 * What a target passed to internal_get names, once a link is taken apart: the
 * path of a page or folder, or null. Agents copy links they have seen.
 */
export function internalLink(link: string): string | null {
  const text = link.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
  const site = new RegExp(`^${INTERNAL.site}/(.+)$`, "i").exec(text);
  if (site) return decodeURIComponent(site[1]).replace(/\.md$/i, "");
  const github = new RegExp(`^https://github\\.com/${INTERNAL.repository}/(?:blob|tree)/[0-9a-f]{7,40}/${INTERNAL.docs}/?(.*)$`, "i").exec(text);
  return github ? decodeURIComponent(github[1]).replace(/\.md$/i, "") : null;
}
