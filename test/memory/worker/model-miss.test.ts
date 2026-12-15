// senpi omo-senpi `components/memory/worker/model-miss.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 실측한 opencode JSON 오류로 모델과 인증 정보가 없는 경우를 검사한다.
import { describe, expect, test } from "bun:test"
import { modelNoRoute } from "./model-miss.test-support"

import { classifyRetryableModelMiss } from "../../../src/memory/worker/model-miss"

function result(stderr: string, stdout = "") {
  return { code: 1, stdout, stderr, timedOut: false }
}

describe("classifyRetryableModelMiss", () => {
  test("#given a model-not-found child failure #when classified #then it returns the missing model id", () => {
    const child = result("", modelNoRoute("extension-only/primary"))
    expect(classifyRetryableModelMiss(child)).toEqual({ kind: "model_not_visible", id: "extension-only/primary" })
  })

  test("#given a missing API key child failure #when classified #then it returns the model id from the same no-route event", () => {
    const child = result("", modelNoRoute("anthropic/fixture"))
    expect(classifyRetryableModelMiss(child)).toEqual({ kind: "model_not_visible", id: "anthropic/fixture" })
  })

  test("#given an OpenAI context overflow #when classified #then it returns context_overflow", () => {
    expect(classifyRetryableModelMiss(result("Your input exceeds the context window of this model"))).toEqual({
      kind: "context_overflow",
      detail: "Your input exceeds the context window of this model",
    })
  })

  test("#given an Anthropic context overflow #when classified #then it returns context_overflow", () => {
    expect(classifyRetryableModelMiss(result("prompt is too long: 213462 tokens > 200000 maximum"))).toEqual({
      kind: "context_overflow",
      detail: "prompt is too long: 213462 tokens > 200000 maximum",
    })
  })

  test("#given a provider cooldown 503 child failure #when classified #then it is retryable as a provider outage", () => {
    const child = result('503: {"message":"All providers are temporarily cooling down"}')
    expect(classifyRetryableModelMiss(child)).toEqual({
      kind: "provider_unavailable",
      detail: '503: {"message":"All providers are temporarily cooling down"}',
    })
  })

  test("#given an exhausted senpi fallback chain #when classified #then the provider outage is still retryable on the next candidate", () => {
    expect(classifyRetryableModelMiss(result("All configured providers are temporarily unavailable"))).toEqual({
      kind: "provider_unavailable",
      detail: "All configured providers are temporarily unavailable",
    })
  })

  test("#given a quota exhaustion child failure #when classified #then the next candidate may serve it (#6808)", () => {
    expect(classifyRetryableModelMiss(result("Error: quota exceeded for this organization"))).toEqual({
      kind: "provider_unavailable",
      detail: "Error: quota exceeded for this organization",
    })
  })

  test("#given a prompt-shaped child failure #when classified #then it is a context overflow the next candidate may fit", () => {
    // 문맥 초과는 현재 후보가 너무 작다는 뜻이다. 다음 후보를 시도한다(#7838).
    expect(classifyRetryableModelMiss(result("Error: context length exceeded for the submitted transcript"))).toEqual({
      kind: "context_overflow",
      detail: "Error: context length exceeded for the submitted transcript",
    })
  })

  test("#given a timeout or successful child #when classified #then it is not retryable", () => {
    const timeout = { ...result("", modelNoRoute("anthropic/fixture")), timedOut: true }
    const success = { ...result("", modelNoRoute("anthropic/fixture")), code: 0 }
    expect(classifyRetryableModelMiss(timeout)).toBeUndefined()
    expect(classifyRetryableModelMiss(success)).toBeUndefined()
  })
})

describe("runtime advisories before the child's real failure (#9553)", () => {
  // Windows의 Bun은 작업자 스레드를 종료한 뒤 이 안내를 먼저 출력한다.
  const REAPER_ADVISORY =
    "child reaper unavailable under Bun on win32: children orphaned by a terminated worker thread stay as zombies until this host exits"

  test("#given the reaper advisory then a non-provider error #when classified #then it is the child's own failure, not a provider outage", () => {
    const child = result(`${REAPER_ADVISORY}\nError: reflection worker could not open its session file`)

    const miss = classifyRetryableModelMiss(child)

    expect(miss).toBeUndefined()
  })

  test("#given the reaper advisory then a real rate limit #when classified #then it is a provider outage named by the provider's line", () => {
    const child = result(`${REAPER_ADVISORY}\n429: {"error":{"type":"rate_limit_error","message":"Too many requests"}}`)

    const miss = classifyRetryableModelMiss(child)

    expect(miss).toEqual({
      kind: "provider_unavailable",
      detail: '429: {"error":{"type":"rate_limit_error","message":"Too many requests"}}',
    })
  })

  test("#given only the reaper advisory #when classified #then nothing says a provider refused the model", () => {
    const child = result(REAPER_ADVISORY)

    const miss = classifyRetryableModelMiss(child)

    expect(miss).toBeUndefined()
  })

  test("#given an advisory we have never seen then a real error #when classified #then the real error decides, not the advisory's wording", () => {
    // 낯선 안내 문구에 일시적 장애처럼 보이는 표현을 넣는다.
    const child = result(
      "note: response cache temporarily unavailable, continuing without it\nError: reflection worker could not open its session file",
    )

    const miss = classifyRetryableModelMiss(child)

    expect(miss).toBeUndefined()
  })

  test("#given a provider's own outage sentence then a stack error line #when classified #then the provider's sentence decides", () => {
    // 실제 오류 뒤의 스택 행은 먼저 나온 제공자 오류를 덮어쓰지 않는다.
    const child = result("The model is temporarily unavailable\nError: request failed\n    at send (provider.js:10:3)")

    const miss = classifyRetryableModelMiss(child)

    expect(miss).toEqual({ kind: "provider_unavailable", detail: "The model is temporarily unavailable" })
  })
})
