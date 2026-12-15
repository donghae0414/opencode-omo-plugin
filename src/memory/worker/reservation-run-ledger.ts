import { createNodeGitExec } from "../core/git/exec"
import { GitMemoryRepo } from "../core/git/repo"
import { type MemoryIdentity } from "../core/identity/resolve"
import { type ReflectionWorktree } from "../core/reflection/worktree"
import { type ReservationRunLedger } from "../core/reflection/run-ledger"

export { parseReservationRunLedger, type ReservationRunLedger } from "../core/reflection/run-ledger"

export function worktreeFromLedger(identity: MemoryIdentity, ledger: ReservationRunLedger): ReflectionWorktree {
  return {
    parent: new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id }),
    dir: ledger.worktreeDir,
    branch: ledger.worktreeBranch,
    baseSha: ledger.baseSha,
    gitFilePath: ledger.gitFilePath,
    gitFileSnapshot: ledger.gitFileSnapshot,
    commonConfigPath: ledger.commonConfigPath,
    commonConfigSnapshot: ledger.commonConfigSnapshot,
    exec: createNodeGitExec(),
  }
}
