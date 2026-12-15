// senpi omo-senpi `components/memory/worker/supervisor-process-identity.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
import { describe, expect, test } from "bun:test"

import { getProcessStartIdentity } from "../../../src/memory/core/locks/process-identity"

import { getSupervisorProcessStart } from "../../../src/memory/worker/supervisor-process-identity"

function scheme(identity: string | null): string | null {
  if (identity === null) return null
  const separator = identity.indexOf(":")
  return separator <= 0 ? null : identity.slice(0, separator)
}

describe("supervisor start identity", () => {
  test("#given one runtime records a pid as the supervisor and reads it back as the parent #when both identities are compared #then they share one scheme", async () => {
    // 실행
    const recorded = await getSupervisorProcessStart(process.pid)
    const actual = await getProcessStartIdentity(process.pid)

    // 검사
    expect(recorded).not.toBeNull()
    expect(scheme(recorded)).toBe(scheme(actual))
  })
})
