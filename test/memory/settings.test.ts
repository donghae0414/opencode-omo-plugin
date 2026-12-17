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
      reflection: {
        enabled: true,
        trigger: { step_count: 25, on_compaction: true },
        merge: "auto",
        category: "quick",
        timeout_minutes: 15,
        max_concurrent_runs: 1,
        sandbox: "auto",
      },
      writeNotice: { enabled: true },
      soul: { edit_notice: true },
      dream: { enabled: true, idle_minutes: 30, min_hours_between: 24, shutdown_launch: true, auto_select_max: 5, auto_select_max_chars: 150000 },
      runtime: {
        retention_days: 7,
        abandoned_journal_days: 14,
        completions_days: 30,
        pass_budget_ms: 60000,
        discard_unreflected_journals: false,
        max_bytes: 2147483648,
      },
      people: { enabled: true, max_entries: 40, max_entry_chars: 200 },
      recall: {
        enabled: true,
        max_items: 2,
        category: "quick",
        event_caps: { tool_args: 400, result_head: 600, assistant: 1500, prompt: 4000 },
        sidecar_max_tokens: 48000,
        max_concurrent_wakes: 2,
        tool_budget: 8,
        query_expansion: false,
      },
      projectScope: { nudge: true, recall: true },
      search: { enabled: true },
      agents: {},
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
      reflection: {
        enabled: false,
        trigger: { step_count: 0, on_compaction: false },
        merge: "integration",
        category: "deep",
        timeout_minutes: 5,
        max_concurrent_runs: 2,
        sandbox: "required",
      },
      write_notice: { enabled: false },
      soul: { edit_notice: false },
      dream: { enabled: false, idle_minutes: 0, min_hours_between: 2, shutdown_launch: false, auto_select_max: 10, auto_select_max_chars: 10000 },
      runtime: {
        retention_days: 1,
        abandoned_journal_days: 2,
        completions_days: 3,
        pass_budget_ms: 500,
        discard_unreflected_journals: true,
        max_bytes: 0,
      },
      people: { enabled: false, max_entries: 12, max_entry_chars: 80 },
      recall: {
        enabled: false,
        max_items: 4,
        category: "deep",
        event_caps: { tool_args: 0, result_head: 1, assistant: 2, prompt: 3 },
        sidecar_max_tokens: 24000,
        max_concurrent_wakes: 1,
        tool_budget: 4,
        query_expansion: true,
      },
      project_scope: { nudge: false, recall: false },
      search: { enabled: false },
      agents: { "backend-lead": { reflection: { trigger: { step_count: 3 }, sandbox: "off" }, soul: { edit_notice: true }, people: { max_entries: 5 }, write_notice: { enabled: false } } },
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
      reflection: {
        enabled: false,
        trigger: { step_count: 0, on_compaction: false },
        merge: "integration",
        category: "deep",
        timeout_minutes: 5,
        max_concurrent_runs: 2,
        sandbox: "required",
      },
      writeNotice: { enabled: false },
      soul: { edit_notice: false },
      dream: { enabled: false, idle_minutes: 0, min_hours_between: 2, shutdown_launch: false, auto_select_max: 10, auto_select_max_chars: 10000 },
      runtime: {
        retention_days: 1,
        abandoned_journal_days: 2,
        completions_days: 3,
        pass_budget_ms: 500,
        discard_unreflected_journals: true,
        max_bytes: 0,
      },
      people: { enabled: false, max_entries: 12, max_entry_chars: 80 },
      recall: {
        enabled: false,
        max_items: 4,
        category: "deep",
        event_caps: { tool_args: 0, result_head: 1, assistant: 2, prompt: 3 },
        sidecar_max_tokens: 24000,
        max_concurrent_wakes: 1,
        tool_budget: 4,
        query_expansion: true,
      },
      projectScope: { nudge: false, recall: false },
      search: { enabled: false },
      agents: { "backend-lead": { people: { max_entries: 5 }, reflection: { trigger: { step_count: 3 }, sandbox: "off" }, soul: { edit_notice: true }, write_notice: { enabled: false } } },
    })
    expect(problems).toEqual([])
  })

  it("keeps omo's people ranges and reads them as an agent layer", () => {
    // given / when: OmoMemoryPeopleSchema max_entries 1..100, max_entry_chars 50..500
    const { memory, problems } = read({
      people: { max_entries: 101, max_entry_chars: 49, extra: true },
      agents: { a: { people: { enabled: false, max_entry_chars: 501 } } },
    })

    // then
    expect(memory.people).toEqual({ enabled: true, max_entries: 40, max_entry_chars: 200 })
    expect(memory.agents).toEqual({ a: { people: { enabled: false } } })
    expect(problems).toEqual([
      'option "memory.people.extra" is not supported and is ignored',
      'option "memory.people.max_entries" must be an integer from 1 to 100',
      'option "memory.people.max_entry_chars" must be an integer from 50 to 500',
      'option "memory.agents.a.people.max_entry_chars" must be an integer from 50 to 500',
    ])
  })

  it("keeps omo's dream and runtime ranges and reads them as agent layers", () => {
    // given / when: OmoMemoryDreamSchema idle_minutes min 0, min_hours_between min 1, auto_select_max 1..10,
    // auto_select_max_chars min 10000; OmoMemoryRuntimeSchema days and pass_budget_ms min 1, max_bytes min 0
    const { memory, problems } = read({
      dream: { idle_minutes: -1, min_hours_between: 0, auto_select_max: 11, auto_select_max_chars: 9999 },
      runtime: { retention_days: 0, max_bytes: -1, keep: 1 },
      agents: { a: { dream: { idle_minutes: 1, auto_select_max: 0 }, runtime: { retention_days: 2 } } },
    })

    // then
    expect(memory.dream).toEqual({
      enabled: true, idle_minutes: 30, min_hours_between: 24, shutdown_launch: true, auto_select_max: 5, auto_select_max_chars: 150000,
    })
    expect(memory.runtime.retention_days).toBe(7)
    expect(memory.runtime.max_bytes).toBe(2147483648)
    expect(memory.agents).toEqual({ a: { dream: { idle_minutes: 1 }, runtime: { retention_days: 2 } } })
    expect(problems).toEqual([
      'option "memory.dream.idle_minutes" must be an integer of 0 or more',
      'option "memory.dream.min_hours_between" must be a positive integer',
      'option "memory.dream.auto_select_max" must be an integer from 1 to 10',
      'option "memory.dream.auto_select_max_chars" must be an integer of 10000 or more',
      'option "memory.runtime.keep" is not supported and is ignored',
      'option "memory.runtime.retention_days" must be a positive integer',
      'option "memory.runtime.max_bytes" must be an integer of 0 or more',
      'option "memory.agents.a.dream.auto_select_max" must be an integer from 1 to 10',
    ])
  })

  it("keeps senpi's reflection ranges and refuses max_concurrent_runs in an agent override", () => {
    // given / when: OmoMemoryReflectionSchema timeout_minutes positive, sandbox enum; agent layer omits max_concurrent_runs
    const { memory, problems } = read({
      reflection: { timeout_minutes: 0, sandbox: "strict", trigger: { step_count: -1 } },
      agents: { a: { reflection: { max_concurrent_runs: 2 } } },
    })

    // then
    expect(memory.reflection.timeout_minutes).toBe(15)
    expect(memory.reflection.sandbox).toBe("auto")
    expect(memory.reflection.trigger.step_count).toBe(25)
    expect(memory.agents).toEqual({ a: { reflection: {} } })
    expect(problems).toEqual([
      'option "memory.reflection.trigger.step_count" must be an integer of 0 or more',
      'option "memory.reflection.timeout_minutes" must be a positive integer',
      'option "memory.reflection.sandbox" must be "auto", "required" or "off"',
      'option "memory.agents.a.reflection.max_concurrent_runs" is not supported and is ignored',
    ])
  })

  it("reads nudge and facts in an agent override with omo's layer ranges", () => {
    // given / when: OmoMemoryAgentOverridesSchema nudge, facts (schema/memory.ts:333-340)
    const { memory, problems } = read({
      agents: {
        a: { nudge: { enabled: false, every_user_turns: 4 }, facts: { enabled: false, debounce_settles: 2, model: "openai/gpt-6-sol" } },
        b: { nudge: { every_user_turns: 0 }, facts: { model: "" } },
      },
    })

    // then
    expect(memory.agents).toEqual({
      a: { nudge: { enabled: false, every_user_turns: 4 }, facts: { enabled: false, debounce_settles: 2, model: "openai/gpt-6-sol" } },
      b: { nudge: {}, facts: {} },
    })
    expect(problems).toEqual([
      'option "memory.agents.b.nudge.every_user_turns" must be a positive integer',
      'option "memory.agents.b.facts.model" must be a non-empty "provider/model" string',
    ])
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
    const { problems } = read({ sync: { enabled: true }, projection: { max_lines: 3 } })

    // then
    expect(problems).toEqual([
      'option "memory.sync" is not supported and is ignored',
      'option "memory.projection.max_lines" is not supported and is ignored',
    ])
  })

  it("fills nested recall defaults for an empty recall block", () => {
    // given / when: omo memory.test.ts "an empty recall block"
    const { memory, problems } = read({ recall: {} })

    // then
    expect(memory.recall.enabled).toBe(true)
    expect(memory.recall.max_items).toBe(2)
    expect(memory.recall.category).toBe("quick")
    expect(memory.recall.event_caps).toEqual({ tool_args: 400, result_head: 600, assistant: 1500, prompt: 4000 })
    expect(problems).toEqual([])
  })

  it("keeps omo's recall ranges and strict keys", () => {
    // given / when: max_items 1..5 int, mode and removed knobs are unknown keys, event_caps nonnegative ints, others positive ints
    const { memory, problems } = read({
      recall: {
        enabled: "yes",
        max_items: 6,
        category: "",
        mode: "lexical",
        budget_tokens: 600,
        event_caps: { tool_args: -1, prompt: 2.5, extra: 1 },
        sidecar_max_tokens: 0,
        max_concurrent_wakes: 0,
        tool_budget: 0,
        query_expansion: "on",
      },
    })

    // then
    expect(memory.recall).toEqual(read(undefined).memory.recall)
    expect(problems).toEqual([
      'option "memory.recall.mode" is not supported and is ignored',
      'option "memory.recall.budget_tokens" is not supported and is ignored',
      'option "memory.recall.event_caps.extra" is not supported and is ignored',
      'option "memory.recall.event_caps.tool_args" must be an integer of 0 or more',
      'option "memory.recall.event_caps.prompt" must be an integer of 0 or more',
      'option "memory.recall.enabled" must be true or false',
      'option "memory.recall.max_items" must be an integer from 1 to 5',
      'option "memory.recall.category" must be a non-empty category name',
      'option "memory.recall.sidecar_max_tokens" must be a positive integer',
      'option "memory.recall.max_concurrent_wakes" must be a positive integer',
      'option "memory.recall.tool_budget" must be a positive integer',
      'option "memory.recall.query_expansion" must be true or false',
    ])
    expect(read({ recall: { max_items: 0 } }).problems).toEqual(['option "memory.recall.max_items" must be an integer from 1 to 5'])
    expect(read({ recall: { max_items: 2.5 } }).memory.recall.max_items).toBe(2)
  })

  it("reads a per-agent recall override as a deep partial", () => {
    // given / when: omo OmoMemoryRecallLayerSchema; event_caps keeps only the fields set
    const { memory, problems } = read({
      recall: { enabled: false },
      agents: {
        "backend-lead": { recall: { max_items: 1 } },
        research: { recall: { query_expansion: false, event_caps: { tool_args: 200 }, tool_budget: 4 }, search: { enabled: false } },
        bad: { recall: { query_expansion: "on", max_items: 9, event_caps: { prompt: -1 }, mode: "x" } },
      },
    })

    // then
    expect(memory.recall.enabled).toBe(false)
    expect(memory.agents["backend-lead"]).toEqual({ recall: { max_items: 1 } })
    expect(memory.agents.research).toEqual({ recall: { query_expansion: false, event_caps: { tool_args: 200 }, tool_budget: 4 }, search: { enabled: false } })
    expect(memory.agents.bad).toEqual({ recall: {} })
    expect(problems).toEqual([
      'option "memory.agents.bad.recall.mode" is not supported and is ignored',
      'option "memory.agents.bad.recall.event_caps.prompt" must be an integer of 0 or more',
      'option "memory.agents.bad.recall.max_items" must be an integer from 1 to 5',
      'option "memory.agents.bad.recall.query_expansion" must be true or false',
    ])
  })

  it("reads project_scope and search with omo's defaults and strict keys", () => {
    // given / when: omo OmoMemoryProjectScopeSchema, OmoMemorySearchSchema
    const { memory, problems } = read({ project_scope: { nudge: "no", other: 1 }, search: { enabled: 1, extra: 1 } })

    // then
    expect(memory.projectScope).toEqual({ nudge: true, recall: true })
    expect(memory.search).toEqual({ enabled: true })
    expect(problems).toEqual([
      'option "memory.project_scope.other" is not supported and is ignored',
      'option "memory.search.extra" is not supported and is ignored',
      'option "memory.project_scope.nudge" must be true or false',
      'option "memory.search.enabled" must be true or false',
    ])
    expect(read({ project_scope: { recall: false } }).memory.projectScope).toEqual({ nudge: true, recall: false })
  })
})
