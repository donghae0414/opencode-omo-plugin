// senpi omo-senpi `components/memory/engine-session.ts`, `context.ts`(`ensureIdentityRuntimeDirs`),
// `worker/spawn-supervisor-support.ts`(`memoryHookChecker`)(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: hook 검사기 스크립트는 omo-ai의 memory-run-supervisor 대신 이 패키지의 `core/memfs/memory-hook-cli.ts`이다.
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { existsSync, mkdir } from "./core/fs/resilient"
import { GitMemoryRepo } from "./core/git/repo"
import type { GitCommitAuthor } from "./core/git/repo-types"
import type { MemoryIdentityPaths } from "./core/identity/layout"
import { LockContentionError } from "./core/locks/acquire-core"
import { withLock } from "./core/locks/acquire"
import { memoryWriterLockPath } from "./core/locks/domains"
import { createLockRecord } from "./core/locks/lock-record"
import { installHooks, type MemoryHookChecker } from "./core/memfs/hooks"
import { frontmatterNormalizationPending, normalizeMemoryFrontmatter, type NormalizeFrontmatterResult } from "./core/memfs/normalize"
import { buildDefaultSeedFiles } from "./core/seeds/seeds"
import type { MemoryToolLock } from "./core/tools/memory"
import { MemoryToolError } from "./core/tools/tool-errors"

export interface MemoryEngineSession {
  readonly repo: GitMemoryRepo
  readonly lock: MemoryToolLock
  readonly author: GitCommitAuthor
  readonly normalization?: NormalizeFrontmatterResult
  readonly created?: true
}

/**
 * hook이 staged 파일을 검사할 때 부르는 런타임과 스크립트이다. opencode 서버 실행 파일은 Bun으로 컴파일되어 있어서
 * `BUN_BE_BUN=1`이면 이 스크립트를 Bun으로 실행한다(senpi와 같은 방법).
 */
export function memoryHookChecker(): MemoryHookChecker {
  return { execPath: process.execPath, script: fileURLToPath(new URL("./core/memfs/memory-hook-cli.ts", import.meta.url)) }
}

/** 첫 쓰기 직전에만 부른다. 읽기는 identity 저장소를 만들지 않는다. */
export async function ensureIdentityRuntimeDirs(paths: MemoryIdentityPaths): Promise<void> {
  await Promise.all(
    [
      paths.locks,
      paths.transcripts,
      paths.reflection,
      paths.reflectionSessions,
      paths.worktrees,
      paths.viewers,
      paths.pushQueue,
      paths.factsQueue,
      paths.facts,
      paths.notices,
    ].map((path) => mkdir(path, { recursive: true, mode: 0o700 })),
  )
}

const normalizedRepos = new Set<string>()
/** 같은 프로세스에서 진행 중인 repo 생성이다. 생성 중인 repo를 만난 준비 과정은 writer lock을 기다리지 않고 그 생성에 합류한다. */
const repoCreations = new Map<string, Promise<boolean>>()

export interface MemoryEngineSessionOptions {
  readonly lockWaitTimeoutMs?: number
  readonly lockRetryDelayMs?: number
}

export async function prepareMemoryEngineSession(
  identity: string,
  identityPaths: MemoryIdentityPaths,
  options: MemoryEngineSessionOptions = {},
): Promise<MemoryEngineSession> {
  await ensureIdentityRuntimeDirs(identityPaths)
  const repo = new GitMemoryRepo({ dir: identityPaths.repo, agentId: identity })
  const lock = createMemoryWriterLock(identity, identityPaths, options)
  const author: GitCommitAuthor = { agentId: identity, authorName: identity }
  let created = false
  const inFlight = repoCreations.get(identityPaths.repo)
  if (inFlight !== undefined) await inFlight
  else if (!existsSync(join(identityPaths.repo, ".git"))) {
    const creation = lock("memory-write", async () => {
      if (existsSync(join(identityPaths.repo, ".git"))) return false
      await repo.init({
        seedFiles: buildDefaultSeedFiles(),
        installHooks: (dir) => {
          installHooks(dir, { checker: memoryHookChecker() })
        },
      })
      return true
    })
    repoCreations.set(identityPaths.repo, creation)
    try {
      created = await creation
    } finally {
      repoCreations.delete(identityPaths.repo)
    }
  }
  const createdField = created ? ({ created: true } as const) : {}
  if (normalizedRepos.has(identityPaths.repo)) return { repo, lock, author, ...createdField }
  if (!(await frontmatterNormalizationPending(repo))) {
    normalizedRepos.add(identityPaths.repo)
    return { repo, lock, author, ...createdField }
  }
  try {
    const normalization = await lock("memory-write", async () => {
      installHooks(identityPaths.repo, { checker: memoryHookChecker() })
      return normalizeMemoryFrontmatter(repo, author)
    })
    normalizedRepos.add(identityPaths.repo)
    return { repo, lock, author, normalization, ...createdField }
  } catch (error) {
    // 다른 writer가 지금 repo를 가지고 있다. 도구의 lock 획득이 경합을 보고하고, 다음 준비 과정이 복구를 다시 시도한다.
    if (error instanceof LockContentionError) return { repo, lock, author, ...createdField }
    throw error
  }
}

function createMemoryWriterLock(identity: string, identityPaths: MemoryIdentityPaths, options: MemoryEngineSessionOptions): MemoryToolLock {
  return async (domain, operation) => {
    if (domain !== "memory-write") throw new MemoryToolError(`unsupported lock domain '${domain}'`)
    const record = await createLockRecord(`memory tool (${identity})`)
    return withLock(memoryWriterLockPath(identityPaths.locks), record, operation, {
      waitTimeoutMs: options.lockWaitTimeoutMs ?? 5_000,
      ...(options.lockRetryDelayMs === undefined ? {} : { retryDelayMs: options.lockRetryDelayMs }),
    })
  }
}
