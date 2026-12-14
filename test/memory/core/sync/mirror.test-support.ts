import { GitMemoryRepo } from "../../../../src/memory/core/git"
import { createNodeGitExec } from "../../../../src/memory/core/git/exec"
import { disableFixtureAutoMaintenance } from "../git/test-repo-config.test-support"
import { MirrorSync } from "../../../../src/memory/core/sync/mirror"

// opencode-omo-plugin: post-commit hook을 설치하지 않는다. 이 플러그인에는 그 hook이 없다.
export async function createMirrorRepo(dir: string): Promise<{ dir: string; repo: GitMemoryRepo; mirror: MirrorSync }> {
  const repo = new GitMemoryRepo({ dir, agentId: "agent-mirror" })
  await repo.init({ seedFiles: [{ relativePath: "system/persona.md", content: "seed\n" }] })
  disableFixtureAutoMaintenance(dir)
  return { dir, repo, mirror: new MirrorSync({ repo }) }
}

export async function initBareMirror(dir: string): Promise<void> {
  const result = await createNodeGitExec().run(["init", "--bare", "--quiet", "--initial-branch=main"], {
    cwd: dir,
    timeoutMs: 30_000,
  })
  if (result.code !== 0) throw new Error(result.stderr)
  disableFixtureAutoMaintenance(dir, true)
}
