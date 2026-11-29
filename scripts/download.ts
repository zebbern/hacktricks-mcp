/**
 * What the sync script fetches from GitHub: the commit a branch is at, and a
 * repository at that commit as one tarball. Two HTTP requests per repository,
 * no clone and no authentication.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";

/** The commit a repository's branch is at: its master branch, unless another is named. */
export function headSha(repository: string, branch = "master"): string {
  const out = execFileSync("git", ["ls-remote", `https://github.com/${repository}.git`, `refs/heads/${branch}`], {
    encoding: "utf8",
  }).trim();
  const sha = out.split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Unexpected ls-remote output: ${out}`);
  return sha;
}

/** Download a repository at a commit as a tarball, into a file. */
export async function downloadTarball(repository: string, sha: string, dest: string): Promise<void> {
  fs.writeFileSync(dest, await downloadBuffer(repository, sha));
}

/**
 * Download a repository at a commit as a tarball, into memory: nothing is
 * written to disk. For a repository whose files antivirus software removes.
 */
export async function downloadBuffer(repository: string, sha: string): Promise<Buffer> {
  const url = `https://codeload.github.com/${repository}/tar.gz/${sha}`;
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Tarball download failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
