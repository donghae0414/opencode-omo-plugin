import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "bun:test"
import { loadReflectionPersona } from "../../../../src/memory/core/reflection/assets/assets"

// omo `memory-core/src/reflection/assets/assets.test.ts`의 reflection 사례이다. 이 패키지에는 senpi 플러그인 묶음의 사본이 없어서
// 그 비교는 뺀다. dream persona 사례는 dream과 같이 bundle 3b에서 옮긴다.
const ASSETS_DIR = join(import.meta.dir, "..", "..", "..", "..", "src", "memory", "core", "reflection", "assets")

describe("reflection persona asset", () => {
  it("#given the source asset #when loaded #then the loaded persona is the asset file", () => {
    // given
    const source = readFileSync(join(ASSETS_DIR, "reflection-persona.md"), "utf8")

    // when
    const loaded = loadReflectionPersona().markdown

    // then
    expect(loaded).toBe(source)
  })

  it("#given the reflection persona asset #when trailer keys are parsed #then the runtime keys are present", () => {
    // given
    const { markdown } = loadReflectionPersona()

    // when
    const trailerKeys = markdown
      .split("\n")
      .map((line) => line.slice(0, line.indexOf(":")))
      .filter((key) => key === "Generated-By" || key === "Agent-ID")

    // then
    expect(trailerKeys).toEqual(["Generated-By", "Agent-ID"])
  })
})
