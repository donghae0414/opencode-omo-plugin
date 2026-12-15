// senpi omo-senpi `components/memory/worker/runner-results.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { failureReason } from "../../../src/memory/worker/runner-results"

describe("failureReason", () => {
  test("#given a failed finalize whose detail names secret-like content #when mapped #then the reason is secret_like_content", () => {
    // 준비
    const result = {
      status: "failed" as const,
      detail: "secret_like_content: reference/y.md (pem_block) @abc1234",
      cleanup: { worktreeRemoved: true, branchRemoved: true },
    }

    // 실행
    const mapped = failureReason(result)

    // 검사
    expect(mapped.reason).toBe("secret_like_content")
  })

  test("#given a failed finalize with a validation detail #when mapped #then the reason stays completion_validation", () => {
    const mapped = failureReason({
      status: "failed",
      detail: "Git administration files were modified",
      cleanup: { worktreeRemoved: true, branchRemoved: true },
    })
    expect(mapped.reason).toBe("completion_validation")
  })
})
