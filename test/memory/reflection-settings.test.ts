// senpi omo-senpi `components/memory/reflection-settings.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 플러그인의 readSettings로 설정을 읽는다.
import { describe, expect, test } from "bun:test"

import { readSettings } from "../../src/options.ts"
import { resolveAgentReflectionSettings } from "../../src/memory/reflection-settings.ts"

function memorySettings(memory: Readonly<Record<string, unknown>> = {}) {
  return readSettings({ memory }, (problem) => { throw new Error(problem) }).memory
}

describe("effective reflection settings", () => {
  test("#given conflicting base and agent fields #when resolved #then every override wins and nested trigger defaults survive", () => {
    // 준비
    const settings = memorySettings({
      reflection: {
        enabled: true,
        trigger: { step_count: 25, on_compaction: true },
        merge: "auto",
        category: "quick",
        timeout_minutes: 15,
        max_concurrent_runs: 1,
        sandbox: "required",
      },
      agents: {
        "agent-test": {
          reflection: {
            enabled: false,
            trigger: { step_count: 5 },
            merge: "integration",
            category: "deep",
            timeout_minutes: 30,
            sandbox: "off",
          },
        },
      },
    })

    // 실행
    const resolved = resolveAgentReflectionSettings(settings, "agent-test")

    // 확인
    expect(resolved).toEqual({
      enabled: false,
      trigger: { step_count: 5, on_compaction: true },
      merge: "integration",
      category: "deep",
      timeout_minutes: 30,
      max_concurrent_runs: 1,
      sandbox: "off",
    })
  })
})
