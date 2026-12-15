// senpi omo-senpi `components/memory/worker/runner-extension-provider.integration.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: OpenCode 플러그인 설정, 에이전트, persona 환경 변수를 검사한다. 주석은 한국어로 쓴다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { readReflectionParkFile } from "../../../src/memory/core/reflection/park-file"

import { REFLECTION_PARKED_ENTRY_TYPE } from "../../../src/memory/worker/park-alert"
import { REFLECTION_HEALTH_ENTRY_TYPE } from "../../../src/memory/worker/health-alert"
import { reflectionRemediation } from "../../../src/memory/worker/remediation"
import { createRunnerHarness, type RunnerHarness } from "./runner.test-support"
import { rmEfaultTolerant } from "../teardown.test-support"

// 케이스별 실제 supervisor, bootstrap, 모델 child (see runner.integration.test.ts).
setDefaultTimeout(60_000)

const harnesses: RunnerHarness[] = []

afterEach(async () => {
  await Promise.all(
    harnesses
      .splice(0)
      .map((item) => rmEfaultTolerant(item.root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })),
  )
})

async function harness(childMode: "extension-provider" | "extension-provider-unreachable"): Promise<RunnerHarness> {
  const created = await createRunnerHarness({ childMode })
  harnesses.push(created)
  return created
}

describe("SenpiSubprocessRunner with an extension-registered provider (#9175)", () => {
  test("#given the only model comes from an extension provider #when reflection launches #then the child loads extensions and the run merges", async () => {
    // 준비
    const item = await harness("extension-provider")

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect({ outcome: result.outcome, detail: result.detail }).toEqual({ outcome: "merged", detail: undefined })
    expect(item.spawnCalls).toHaveLength(1)
    const spawn = item.spawnCalls[0]
    expect(spawn?.model).toBe("extension-only/primary")
    expect(spawn?.env.OPENCODE_CONFIG_CONTENT).toBeUndefined()
    expect(spawn?.args.slice(-5, -3)).toEqual(["--agent", "memory-reflection"])
    // Extensions는 이제 자식에서 로드되므로, sentinel이 자체 메모리 컴포넌트를 비활성화한다.
    expect(spawn?.env.SENPI_MEMORY_REFLECTION).toBe("1")
    expect(spawn?.env.OPENCODE_OMO_REFLECTION_PERSONA).toBe(spawn?.paths.persona)
    // discovery-disabled 카탈로그 하나, 그리고 생략된 후보에 대한 extensions가 있는 카탈로그 하나.
    expect(await readFile(item.preflightProbeLog, "utf8")).toBe("probe\nprobe\n")
  })

  test("#given a model no child can see even with extensions #when automatic reflection fails once #then it parks after that one failure with one notice naming a core-provider model", async () => {
    // 준비
    const item = await harness("extension-provider-unreachable")

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result.outcome).toBe("failed")
    expect(result.detail).toContain("extension-only/primary")
    expect(item.spawnCalls).toHaveLength(1)
    expect(item.spawnCalls[0]?.env.OPENCODE_CONFIG_CONTENT).toBeUndefined()
    const park = await readReflectionParkFile(join(item.identity.paths.reflection))
    expect({ streak: park.streak, parked: park.parkedAt !== undefined }).toEqual({ streak: 1, parked: true })
    const notices = item.api.entries.filter(
      (entry) => entry.customType === REFLECTION_PARKED_ENTRY_TYPE || entry.customType === REFLECTION_HEALTH_ENTRY_TYPE,
    )
    expect(notices.map((entry) => entry.customType)).toEqual([REFLECTION_PARKED_ENTRY_TYPE])
    expect(item.notifications).toHaveLength(1)
    const recommendation = (notices[0]?.data as { readonly recommendation?: string } | undefined)?.recommendation
    expect(recommendation).toBe(reflectionRemediation(result.reason, result.detail))
    expect(recommendation).not.toBe(
      reflectionRemediation(
        "spawn_failed",
        "model_not_visible:extension-only/primary; attempted:extension-only/primary",
      ),
    )
  })
})
