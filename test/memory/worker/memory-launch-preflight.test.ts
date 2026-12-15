// senpi omo-senpi `components/memory/worker/memory-launch-preflight.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode 2.5.1 실측대로 모델 목록은 한 줄에 `provider/model` 하나이다. 플러그인은 설정의 `-id` 항목으로 끈다.
import { afterEach, describe, expect, test } from "bun:test"
import { modelNoRoute } from "./model-miss.test-support"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resolveAndPreflightMemoryLaunch } from "../../../src/memory/worker/memory-launch-preflight"
import { reflectionRemediation } from "../../../src/memory/worker/remediation"
import { MemoryModelExhaustedError } from "../../../src/memory/worker/memory-model-attempts"
import type { ReflectionChildResult } from "../../../src/memory/worker/spawn"

const SUCCESSFUL_CHILD: ReflectionChildResult = {
  code: 0,
  signal: null,
  stdout: "",
  stderr: "",
  timedOut: false,
}

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function catalog(table: string): Promise<{
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly config: string
}> {
  const root = await mkdtemp(join(tmpdir(), "memory-launch-preflight-"))
  roots.push(root)
  const launcher = join(root, "fake-opencode.mjs")
  const config = join(root, "omo.jsonc")
  await writeFile(launcher, `process.stdout.write(${JSON.stringify(table)})\n`, "utf8")
  await writeFile(config, "{}\n", "utf8")
  return { command: process.execPath, prefixArgs: [launcher], config }
}

// 두 번째 행을 두어 슬래시가 있는 모델을 누락해도 목록이 비지 않게 한다. 경고가 없어야 preflight가 실제로 모델을 찾은 것이다.
const CATALOG_WITH_SLASH_ID = "apitopia/z-ai/glm-5.2-ultrafast-unlocked\napitopia/kimi-for-coding-highspeed\n"
const CATALOG_WITHOUT_THE_MODEL = "apitopia/kimi-for-coding-highspeed\n"

describe("resolveAndPreflightMemoryLaunch", () => {
  describe("#given a catalog whose model id contains a slash", () => {
    // reflection과 facts 모두 같은 목록 검사에서 슬래시가 있는 모델 ID를 찾는다.
    for (const surface of ["reflection", "facts"] as const) {
      test(`#when the ${surface} surface launches #then the slashed candidate reaches the child`, async () => {
        const item = await catalog(CATALOG_WITH_SLASH_ID)
        const launched: string[] = []
        const warnings: string[] = []

        await resolveAndPreflightMemoryLaunch({
          candidates: [{ model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked" }],
          opencodeCommand: item.command,
          opencodePrefixArgs: item.prefixArgs,
          env: { PATH: process.env.PATH },
          envFlag: surface === "reflection" ? "SENPI_MEMORY_REFLECTION" : "SENPI_MEMORY_FACTS",
          otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
          warn: (message) => warnings.push(message),
          surfaceName: surface,
          attempt: async (candidate) => {
            launched.push(candidate.model)
            return SUCCESSFUL_CHILD
          },
        })

        expect(launched).toEqual(["apitopia/z-ai/glm-5.2-ultrafast-unlocked"])
        expect(warnings).toEqual([])
      })
    }
  })

  describe("#given a freshly probed catalog that omits the only candidate", () => {
    // 목록에서 제공자가 빠져도 자식 실행을 시도한다(#7923). 실제 실행 오류로 사용 가능 여부를 판단한다.
    test("#when the reflection surface launches #then the candidate still reaches the child instead of failing closed", async () => {
      const item = await catalog(CATALOG_WITHOUT_THE_MODEL)
      const launched: string[] = []

      await resolveAndPreflightMemoryLaunch({
        candidates: [{ model: "chatgpt-subscription/gpt-5.6-luna-fast" }],
        opencodeCommand: item.command,
        opencodePrefixArgs: item.prefixArgs,
        env: { PATH: process.env.PATH },
        envFlag: "SENPI_MEMORY_REFLECTION",
        otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
        surfaceName: "reflection",
        attempt: async (candidate) => {
          launched.push(candidate.model)
          return SUCCESSFUL_CHILD
        },
      })

      expect(launched).toEqual(["chatgpt-subscription/gpt-5.6-luna-fast"])
    })
  })

  describe("#given a model the child genuinely cannot see", () => {
    // 모델 오류로 후보를 모두 소진하면 자식 로그가 아니라 memory.reflection 설정을 안내한다.
    test("#when the only candidate is launched #then the exhausted chain is rejected with a remediation that names the config", async () => {
      const item = await catalog(CATALOG_WITHOUT_THE_MODEL)
      let attempts = 0

      const launch = resolveAndPreflightMemoryLaunch({
        candidates: [{ model: "apitopia/truly-absent-model" }],
        opencodeCommand: item.command,
        opencodePrefixArgs: item.prefixArgs,
        env: { PATH: process.env.PATH },
        envFlag: "SENPI_MEMORY_REFLECTION",
        otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
        surfaceName: "reflection",
        attempt: async () => {
          attempts += 1
          return {
            code: 1,
            signal: null,
            stdout: modelNoRoute("apitopia/truly-absent-model"),
            stderr: "",
            timedOut: false,
          }
        },
      })

      const error = await launch.then(
        () => undefined,
        (reason: unknown) => reason,
      )
      expect(error).toBeInstanceOf(MemoryModelExhaustedError)
      const message = error instanceof Error ? error.message : ""
      expect(message).toContain("model_not_visible:apitopia/truly-absent-model")
      expect(attempts).toBe(1)
      const hint = reflectionRemediation("failed", message)
      expect(hint).toContain("memory.reflection")
      expect(hint).not.toContain("child-stderr.log")
    })
  })
})
