import { describe, expect, it } from "bun:test"
import { estimateSystemTokens } from "../../../src/memory/commands/tokens.ts"
import { fixture, tempRoot, writeRepo } from "./fixture.ts"

describe("system token estimate", () => {
  it("counts zero tokens when system/ is absent", async () => {
    // 주어진 상태: system 디렉터리가 없다.
    const repo = tempRoot()

    // 실행: 토큰 수를 추정한다.
    const estimate = await estimateSystemTokens(repo)

    // 확인: 파일과 토큰이 없다.
    expect(estimate).toEqual({ totalBytes: 0, totalTokens: 0, files: [] })
  })

  it("sorts nested system Markdown by size and excludes other paths and extensions", async () => {
    // 주어진 상태: system 안팎에 크기가 다른 파일이 있다.
    const repo = tempRoot()
    writeRepo(repo, "system/projects/index.md", "b".repeat(8))
    writeRepo(repo, "system/persona.md", "a".repeat(40))
    writeRepo(repo, "reference/ignored.md", "skip")
    writeRepo(repo, "system/ignored.txt", "skip")

    // 실행: 토큰 수를 추정한다.
    const estimate = await estimateSystemTokens(repo)

    // 확인: system 마크다운만 크기순으로 집계한다.
    expect(estimate).toEqual({
      totalBytes: 48,
      totalTokens: 12,
      files: [
        { path: "system/persona.md", bytes: 40, tokens: 10 },
        { path: "system/projects/index.md", bytes: 8, tokens: 2 },
      ],
    })
  })

  it("/memfs tokens reports UTF-8 bytes and sums per-file rounded counts", async () => {
    // 주어진 상태: 각각 UTF-8 다섯 바이트와 한 바이트인 파일이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo({})
    writeRepo(paths.repo, "system/odd.md", "한ab")
    writeRepo(paths.repo, "system/sub/tiny.md", "x")

    // 실행: 명령으로 추정을 요청한다.
    const { variant, message } = await command("memfs", "tokens")

    // 확인: 합산 전 각 파일을 올림하고 두 행을 표시한다.
    expect(variant).toBe("info")
    expect(message).toContain("Total: ~3 tokens (6 bytes)")
    expect(message).toMatch(/^\s*2\s+system\/odd\.md$/m)
    expect(message).toMatch(/^\s*1\s+system\/sub\/tiny\.md$/m)
  })
})
