// senpi omo-senpi `components/memory/worker/memory-model-attempts.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 모델과 인증 정보가 없는 자식은 opencode JSON 오류를 출력한다.
import { describe, expect, test } from "bun:test"
import { modelNoRoute } from "./model-miss.test-support"

import {
  MemoryModelExhaustedError,
  isModelUnreachableDetail,
  runMemoryModelAttempts,
  type MemoryModelChain,
} from "../../../src/memory/worker/memory-model-attempts"
import type { ReflectionChildResult } from "../../../src/memory/worker/spawn"

const candidates: MemoryModelChain = [
  { model: "extension-only/primary", thinking: "off" },
  { model: "builtin/fallback", thinking: "minimal" },
]

function child(overrides: Partial<ReflectionChildResult>): ReflectionChildResult {
  return {
    code: 1,
    signal: null,
    stdout: "",
    stderr: "",
    timedOut: false,
    ...overrides,
  }
}

describe("runMemoryModelAttempts", () => {
  test("#given every candidate ran with extensions and none was visible #when the chain is exhausted #then the detail is marked unreachable", async () => {
    const loaded: MemoryModelChain = [
      { model: "extension-only/primary", loadExtensions: true },
      { model: "builtin/fallback", loadExtensions: true },
    ]

    const error = await runMemoryModelAttempts(loaded, async (candidate) =>
      child({ stdout: modelNoRoute(candidate.model) }),
    ).then(
      () => undefined,
      (reason: unknown) => reason,
    )

    expect(error).toBeInstanceOf(MemoryModelExhaustedError)
    expect(isModelUnreachableDetail(error instanceof Error ? error.message : undefined)).toBe(true)
  })

  test("#given one missing model ran without extensions #when the chain is exhausted #then the detail is not marked unreachable", async () => {
    const mixed: MemoryModelChain = [
      { model: "extension-only/primary", loadExtensions: true },
      { model: "builtin/fallback" },
    ]

    const error = await runMemoryModelAttempts(mixed, async (candidate) =>
      child({ stdout: modelNoRoute(candidate.model) }),
    ).then(
      () => undefined,
      (reason: unknown) => reason,
    )

    expect(error).toBeInstanceOf(MemoryModelExhaustedError)
    expect(isModelUnreachableDetail(error instanceof Error ? error.message : undefined)).toBe(false)
  })

  test("#given an exact model-not-found startup error #when a fallback exists #then it retries the fallback", async () => {
    const attempted: string[] = []

    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return candidate.model === "extension-only/primary"
        ? child({
            stdout: modelNoRoute(candidate.model),
          })
        : child({ code: 0 })
    })

    expect(attempted).toEqual(["extension-only/primary", "builtin/fallback"])
    expect(result.candidate.model).toBe("builtin/fallback")
    expect(result.child.code).toBe(0)
  })

  test("#given a missing API key startup error #when a fallback exists #then it retries the fallback", async () => {
    const attempted: string[] = []

    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return candidate.model === "extension-only/primary"
        ? child({ stdout: modelNoRoute(candidate.model) })
        : child({ code: 0 })
    })

    expect(attempted).toEqual(["extension-only/primary", "builtin/fallback"])
    expect(result.candidate.model).toBe("builtin/fallback")
  })

  test("#given a context overflow #when a fallback exists #then it retries the fallback instead of failing the run", async () => {
    const attempted: string[] = []
    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return candidate.model === "extension-only/primary"
        ? child({ stderr: "Your input exceeds the context window of this model" })
        : child({ code: 0 })
    })
    expect(attempted).toEqual(["extension-only/primary", "builtin/fallback"])
    expect(result.candidate.model).toBe("builtin/fallback")
  })

  test("#given a provider cooldown 503 #when a fallback exists #then it retries the fallback instead of failing the run", async () => {
    const attempted: string[] = []

    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return candidate.model === "extension-only/primary"
        ? child({ stderr: '503: {"message":"All providers are temporarily cooling down"}' })
        : child({ code: 0 })
    })

    expect(attempted).toEqual(["extension-only/primary", "builtin/fallback"])
    expect(result.candidate.model).toBe("builtin/fallback")
    expect(result.child.code).toBe(0)
  })

  test("#given a quota exhaustion failure #when a fallback exists #then the next candidate runs the reflection (#6808)", async () => {
    const attempted: string[] = []

    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return candidate.model === "extension-only/primary"
        ? child({ stderr: "Error: quota exceeded for this organization" })
        : child({ code: 0 })
    })

    expect(attempted).toEqual(["extension-only/primary", "builtin/fallback"])
    expect(result.candidate.model).toBe("builtin/fallback")
    expect(result.child.code).toBe(0)
  })

  test("#given every candidate overflows #when the chain is exhausted #then context_overflow is carried by a typed signal and message", async () => {
    const allOverflow: MemoryModelChain = [{ model: "openai/primary" }, { model: "anthropic/fallback" }]
    const attempt = runMemoryModelAttempts(allOverflow, async () =>
      child({
        stderr: "prompt is too long: 213462 tokens > 200000 maximum",
      }),
    )
    await expect(attempt).rejects.toMatchObject({
      message: expect.stringContaining("context_overflow:"),
      attempts: [{ miss: { kind: "context_overflow" } }, { miss: { kind: "context_overflow" } }],
    })
  })

  test("#given every candidate has a retryable model or auth miss #when the chain is exhausted #then every candidate and cause are carried by a typed signal", async () => {
    const allMissing: MemoryModelChain = [{ model: "extension-only/primary" }, { model: "anthropic/fallback" }]

    const attempt = runMemoryModelAttempts(allMissing, async (candidate) =>
      candidate.model.startsWith("extension-only/")
        ? child({
            stdout: modelNoRoute(candidate.model),
          })
        : child({ stdout: modelNoRoute(candidate.model) }),
    )

    await expect(attempt).rejects.toEqual(
      new MemoryModelExhaustedError([
        { candidate: allMissing[0], miss: { kind: "model_not_visible", id: "extension-only/primary" } },
        { candidate: allMissing[1], miss: { kind: "model_not_visible", id: "anthropic/fallback" } },
      ]),
    )
  })

  test("#given a generic child failure #when a fallback exists #then it does not retry", async () => {
    const attempted: string[] = []

    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return child({ stderr: "provider request failed" })
    })

    expect(attempted).toEqual(["extension-only/primary"])
    expect(result.child.stderr).toBe("provider request failed")
  })

  test("#given a timed-out child #when a fallback exists #then it does not retry", async () => {
    const attempted: string[] = []

    const result = await runMemoryModelAttempts(candidates, async (candidate) => {
      attempted.push(candidate.model)
      return child({ timedOut: true })
    })

    expect(attempted).toEqual(["extension-only/primary"])
    expect(result.child.timedOut).toBe(true)
  })
})
