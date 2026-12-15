import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadKibitzerPersona } from "../../../../../src/memory/core/recall/assets/assets"

describe("kibitzer persona asset", () => {
  it("#given the source asset #when loaded through assets.ts #then it equals the real file and is non-empty", () => {
    // given
    // 플러그인에서는 테스트 파일이 원본 자산과 다른 디렉터리에 있다. 그래서 src의 자산 디렉터리를 읽는다.
    const here = join(dirname(fileURLToPath(import.meta.url)), "../../../../../src/memory/core/recall/assets")
    const source = readFileSync(join(here, "kibitzer-persona.md"), "utf8")

    // when
    const loaded = loadKibitzerPersona()

    // then
    expect(loaded).toBe(source)
    expect(loaded.trim().length).toBeGreaterThan(0)
  })
})
