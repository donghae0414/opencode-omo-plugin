// Storage layout constants and path builders for memory identities.
// Layout decision (plan todo 3): <memory-root>/agents/<safe-id>/{repo,runtime/...}
// opencode-omo-plugin: memory-root는 ~/.opencode-omo/memory이다. OMO_MEMORY_HOME 재정의는 없다. senpi의
// ~/.omo/memory와 다른 루트를 써서 두 하네스가 같은 repo를 쓰지 않게 한다.

import { join } from "node:path"
import { userHomeDir } from "./home-directory"

export const AGENTS_DIRNAME = "agents"
export const REPO_DIRNAME = "repo"
export const RUNTIME_DIRNAME = "runtime"
export const RUNTIME_SUBDIRNAMES = [
  "locks",
  "transcripts",
  "reflection",
  "reflection-sessions",
  "worktrees",
  "viewers",
  "push-queue",
  "facts-queue",
  "facts",
  "notices",
  "recall",
] as const
export type RuntimeSubdirname = (typeof RUNTIME_SUBDIRNAMES)[number]

export interface MemoryIdentityPaths {
  root: string
  repo: string
  runtime: string
  locks: string
  transcripts: string
  reflection: string
  reflectionSessions: string
  worktrees: string
  viewers: string
  pushQueue: string
  factsQueue: string
  facts: string
  notices: string
  /** Recall runtime tree: per-session surfaced-path ledgers and pending gate nudges. */
  recall: string
  recallLedger: string
  recallPending: string
}

export function defaultMemoryRoot(): string {
  return join(userHomeDir(), ".opencode-omo", "memory")
}

export function buildIdentityPaths(memoryRoot: string, id: string): MemoryIdentityPaths {
  const root = join(memoryRoot, AGENTS_DIRNAME, id)
  const runtime = join(root, RUNTIME_DIRNAME)
  return {
    root,
    repo: join(root, REPO_DIRNAME),
    runtime,
    locks: join(runtime, "locks"),
    transcripts: join(runtime, "transcripts"),
    reflection: join(runtime, "reflection"),
    reflectionSessions: join(runtime, "reflection-sessions"),
    worktrees: join(runtime, "worktrees"),
    viewers: join(runtime, "viewers"),
    pushQueue: join(runtime, "push-queue"),
    factsQueue: join(runtime, "facts-queue"),
    facts: join(runtime, "facts"),
    notices: join(runtime, "notices"),
    recall: join(runtime, "recall"),
    recallLedger: join(runtime, "recall", "ledger"),
    recallPending: join(runtime, "recall", "pending"),
  }
}
