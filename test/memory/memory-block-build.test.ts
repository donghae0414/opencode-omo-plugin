import { expect, test } from "bun:test"
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const repo = join(import.meta.dir, "..", "..")

// 컴파일러는 `core/compile` 밖의 `core/agreements/render.ts`도 가져온다(core/compile/compile.ts). 그 파일이 바뀌어도 ID가 바뀌어야 한다.
test("a change to any memory core file outside core/compile changes the build ID", async () => {
  const root = mkdtempSync(join(tmpdir(), "memory-block-build-"))
  try {
    cpSync(join(repo, "package.json"), join(root, "package.json"))
    cpSync(join(repo, "src", "memory", "memory-block-build.ts"), join(root, "src", "memory", "memory-block-build.ts"))
    cpSync(join(repo, "src", "memory", "core"), join(root, "src", "memory", "core"), { recursive: true })
    const { memoryBlockBuild } = await import(join(root, "src", "memory", "memory-block-build.ts")) as typeof import("../../src/memory/memory-block-build")
    const before = memoryBlockBuild()
    expect(before).toStartWith("0.1.0:")
    appendFileSync(join(root, "src", "memory", "core", "agreements", "render.ts"), "\n// changed\n")
    expect(memoryBlockBuild()).not.toBe(before)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
