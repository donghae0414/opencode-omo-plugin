// senpi omo-senpi `components/memory/skills-usage.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 세션 바인딩 없이 현재 플러그인의 메모리 ID 컨텍스트를 만든다. senpi 이벤트 도우미를 제외했다.
import { onTestFinished } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout.ts"

import { type MemoryIdentityContext } from "../../src/memory/context.ts"
import { skillsUsagePaths } from "../../src/memory/skills-usage.ts"

export const IDENTITY = "skills-usage-agent"

export async function fixture(): Promise<{
  readonly context: MemoryIdentityContext
  readonly repoDir: string
  readonly paths: ReturnType<typeof skillsUsagePaths>
}> {
  const dir = await mkdtemp(join(tmpdir(), "memory-skills-usage-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const identityPaths = buildIdentityPaths(join(dir, "memory"), IDENTITY)
  await mkdir(identityPaths.locks, { recursive: true })
  await mkdir(identityPaths.runtime, { recursive: true })
  await mkdir(join(identityPaths.repo, "skills", "foo"), { recursive: true })
  await mkdir(join(identityPaths.repo, "skills", "bar"), { recursive: true })
  await writeFile(join(identityPaths.repo, "skills", "foo", "SKILL.md"), "# Foo")
  await writeFile(join(identityPaths.repo, "skills", "bar", "SKILL.md"), "# Bar")
  await mkdir(join(identityPaths.repo, "notes"), { recursive: true })
  await writeFile(join(identityPaths.repo, "notes", "facts.md"), "# Facts")
  const context = { identity: IDENTITY, identityPaths, durableRoot: identityPaths.root }
  return {
    context,
    repoDir: identityPaths.repo,
    paths: skillsUsagePaths(identityPaths),
  }
}
