/** Commits of the user's local repositories, through the native `git_log_commits` command. */
import { invoke } from "@tauri-apps/api/core";
import type { GitCommit } from "../../domain/time-allocation/types";
import { isTauriRuntime } from "../storage/factory";

export interface GitCommitListing {
  commits: GitCommit[];
  /** Names of repositories that could not be read. */
  failed: string[];
}

interface NativeListing {
  commits: { repo: string; slug: string | null; authoredAt: number; subject: string }[];
  failed: string[];
}

/** Browser preview has no access to local repositories and returns nothing. */
export const listGitCommits = async (
  repos: readonly string[],
  sinceMs: number,
  untilMs: number,
): Promise<GitCommitListing> => {
  if (!isTauriRuntime() || repos.length === 0) return { commits: [], failed: [] };
  const result = await invoke<NativeListing>("git_log_commits", {
    repos: [...repos],
    since: Math.floor(sinceMs / 1000),
    until: Math.ceil(untilMs / 1000),
  });
  return {
    commits: result.commits.map((commit) => ({
      ...commit,
      authoredAt: new Date(commit.authoredAt * 1000).toISOString(),
    })),
    failed: result.failed,
  };
};
