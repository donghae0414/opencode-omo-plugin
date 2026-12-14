// senpi omo-senpi `components/memory/memory-usage.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 세션 바인딩 없이 현재 플러그인의 메모리 ID 컨텍스트를 만든다. senpi 이벤트 도우미를 제외했다.
import { onTestFinished } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"

import { type MemoryIdentityContext } from "../../src/memory/context.ts"
import { memoryUsagePaths } from "../../src/memory/memory-usage.ts"

export const IDENTITY = "memory-usage-agent"

export async function fixture(): Promise<{
  readonly context: MemoryIdentityContext
  readonly repoDir: string
  readonly paths: ReturnType<typeof memoryUsagePaths>
}> {
  const dir = await mkdtemp(join(tmpdir(), "memory-usage-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const identityPaths = buildIdentityPaths(join(dir, "memory"), IDENTITY)
  await mkdir(identityPaths.locks, { recursive: true })
  await mkdir(identityPaths.runtime, { recursive: true })
  await mkdir(join(identityPaths.repo, "reference", "project"), { recursive: true })
  await mkdir(join(identityPaths.repo, "notes"), { recursive: true })
  await mkdir(join(identityPaths.repo, "system"), { recursive: true })
  await mkdir(join(identityPaths.repo, ".tmp"), { recursive: true })
  await writeFile(join(identityPaths.repo, "reference", "project", "foo.md"), "# Foo")
  await writeFile(join(identityPaths.repo, "notes", "facts.md"), "# Facts")
  await writeFile(join(identityPaths.repo, "system", "persona.md"), "# Persona")
  await writeFile(join(identityPaths.repo, ".tmp", "scratch.md"), "# Scratch")
  const context = { identity: IDENTITY, identityPaths, durableRoot: identityPaths.root }
  return {
    context,
    repoDir: identityPaths.repo,
    paths: memoryUsagePaths(identityPaths),
  }
}
