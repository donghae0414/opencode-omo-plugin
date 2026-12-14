import { describe, expect, it } from "bun:test"
import { readSettings } from "../../src/options.ts"

const read = (memory: unknown) => {
  const problems: string[] = []
  return { memory: readSettings(memory === undefined ? {} : { memory }, (problem) => problems.push(problem)).memory, problems }
}

describe("memory settings", () => {
  it("uses senpi's defaults when memory is not set", () => {
    // given / when
    const { memory, problems } = read(undefined)

    // then: omo-config-core schema/memory.ts defaults
    expect(memory).toEqual({
      enabled: true,
      agent: "auto",
      autoIdentity: "path",
      projection: { maxEntriesPerDirectory: 0, maxBytes: 40960 },
      compileWarnTokens: 30000,
      facts: { enabled: true, debounceSettles: 4 },
      agreements: { enabled: true, needsHumanThreshold: 3, maxItems: 64 },
      nudge: { enabled: true, everyUserTurns: 10 },
    })
    expect(problems).toEqual([])
  })

  it("reads every supported key", () => {
    // given / when
    const { memory, problems } = read({
      enabled: false,
      agent: "backend-lead",
      auto_identity: "git",
      projection: { max_entries_per_directory: 5, max_bytes: 0 },
      compile_warn_tokens: 1000,
      facts: { enabled: false, debounce_settles: 2, model: "openai/gpt-6-luna" },
      agreements: { enabled: false, needs_human_threshold: 5, max_items: 32 },
      nudge: { enabled: false, every_user_turns: 3 },
    })

    // then
    expect(memory).toEqual({
      enabled: false,
      agent: "backend-lead",
      autoIdentity: "git",
      projection: { maxEntriesPerDirectory: 5, maxBytes: 0 },
      compileWarnTokens: 1000,
      facts: { enabled: false, debounceSettles: 2, model: "openai/gpt-6-luna" },
      agreements: { enabled: false, needsHumanThreshold: 5, maxItems: 32 },
      nudge: { enabled: false, everyUserTurns: 3 },
    })
    expect(problems).toEqual([])
  })

  it("reports a wrong value and keeps the default for that key only", () => {
    // given / when
    const { memory, problems } = read({ enabled: "no", auto_identity: "worktree", projection: { max_bytes: -1 }, agent: "x" })

    // then
    expect(memory.enabled).toBe(true)
    expect(memory.autoIdentity).toBe("path")
    expect(memory.projection.maxBytes).toBe(40960)
    expect(memory.agent).toBe("x")
    expect(problems).toEqual([
      'option "memory.enabled" must be true or false',
      'option "memory.auto_identity" must be "path" or "git"',
      'option "memory.projection.max_bytes" must be an integer of 0 or more',
    ])
  })

  it("rejects integers outside the safe range like senpi's zod int()", () => {
    // given / when
    const { memory, problems } = read({ compile_warn_tokens: 2 ** 53, projection: { max_bytes: 2 ** 53 } })

    // then
    expect(memory.compileWarnTokens).toBe(30000)
    expect(memory.projection.maxBytes).toBe(40960)
    expect(problems).toEqual([
      'option "memory.projection.max_bytes" must be an integer of 0 or more',
      'option "memory.compile_warn_tokens" must be a positive integer',
    ])
  })

  it("keeps senpi's facts, agreements and nudge ranges", () => {
    // given / when: OmoMemoryFactsSchema debounce_settles min 1, model min 1; OmoMemoryAgreementsSchema max_items 8..256;
    // OmoMemoryNudgeSchema every_user_turns min 1
    const { memory, problems } = read({
      facts: { debounce_settles: 0, model: "", category: "quick" },
      agreements: { needs_human_threshold: 0, max_items: 257 },
      nudge: { every_user_turns: 0 },
    })

    // then
    expect(memory.facts).toEqual({ enabled: true, debounceSettles: 4 })
    expect(memory.agreements).toEqual({ enabled: true, needsHumanThreshold: 3, maxItems: 64 })
    expect(memory.nudge).toEqual({ enabled: true, everyUserTurns: 10 })
    expect(problems).toEqual([
      'option "memory.facts.category" is not supported and is ignored',
      'option "memory.facts.model" must be a non-empty "provider/model" string',
      'option "memory.facts.debounce_settles" must be a positive integer',
      'option "memory.agreements.needs_human_threshold" must be a positive integer',
      'option "memory.agreements.max_items" must be an integer from 8 to 256',
      'option "memory.nudge.every_user_turns" must be a positive integer',
    ])
  })

  it("reports keys of memory features this plugin does not have", () => {
    // given / when
    const { problems } = read({ recall: { enabled: true }, projection: { max_lines: 3 } })

    // then
    expect(problems).toEqual([
      'option "memory.recall" is not supported and is ignored',
      'option "memory.projection.max_lines" is not supported and is ignored',
    ])
  })
})
