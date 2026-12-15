// senpi omo-senpi `components/memory/worker/runner-fork-spawn.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 세션 파일 대신 세션 id를 쓴다. 접두부를 유지하는 fork 인자와 환경을 검사한다. 주석은 한국어로 쓴다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { rmSyncEfaultTolerant } from "../teardown.test-support"

import { createRunnerHarness } from "./runner.test-support"

const roots: string[] = []

// 각 케이스는 실제 supervisor와 child 프로세스를 실행하고 git 작업을 수행한다. supervisor suites에서 사용하는 60s ceiling에 맞춰, 로드된 Windows CI 러너가 동일한 coverage를 유지한다.
setDefaultTimeout(60_000)

afterEach(() => {
  for (const root of roots.splice(0))
    rmSyncEfaultTolerant(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const LUNA = { input: 0.25, cacheRead: 0.025, output: 2.0 }
const KIMI = { input: 0.6, cacheRead: 0.15, output: 2.5 }
const OPUS = { input: 5.0, cacheRead: 0.5, output: 25.0 }

const PARENT_SESSION_ID = "ses_parent"

describe("reflection fork-mode spawn", () => {
  describe("#given a cheap-cache session model and a small parent context", () => {
    test("#when launched #then the spawn forks the parent session and never breaks the prefix", async () => {
      // 준비
      const parent = PARENT_SESSION_ID
      const harness = await createRunnerHarness({
        childMode: "commit",
        models: [
          { provider: "kimi", id: "kimi-for-coding-highspeed", cost: KIMI },
          { provider: "openai", id: "gpt-5.6-luna-fast", cost: LUNA },
        ],
        resolveSessionModel: () => ({ provider: "openai", id: "gpt-5.6-luna-fast" }),
        resolveParentContextTokens: () => 5_000,
        resolveParentSessionId: () => parent,
        resolveParentCacheReusable: () => true,
      })
      roots.push(harness.root)

      // 실행
      await harness.runner.launch(harness.run)

      // 검사
      const spawn = harness.spawnCalls[0]
      expect(spawn).toBeDefined()
      expect(spawn?.fork).toEqual({ parentSessionId: parent })
      expect(spawn?.args).toContain("--fork")
      expect(spawn?.args).toContain(parent)
      if (!spawn) throw new Error("expected the fork child")
      expect(spawn.args.slice(1)).toEqual([
        "run", "--standalone", "--archived", "-s", parent, "--fork", "--format", "json", "--auto", "-m",
        "openai/gpt-5.6-luna-fast", await readFile(spawn.paths.prompt, "utf8"),
      ])
      expect(spawn.env.OPENCODE_CONFIG_CONTENT).toBeUndefined()
      expect(spawn.env.OPENCODE_OMO_REFLECTION_PERSONA).toBeUndefined()
      expect(spawn.cwd).toBe(harness.root)
    })
  })

  describe("#given an expensive session model", () => {
    test("#when launched #then the spawn keeps the sandboxed shape with the reflection agent", async () => {
      // 준비
      const harness = await createRunnerHarness({
        childMode: "commit",
        models: [
          { provider: "kimi", id: "kimi-for-coding-highspeed", cost: KIMI },
          { provider: "anthropic", id: "claude-opus-5-5", cost: OPUS },
        ],
        resolveSessionModel: () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
        resolveParentContextTokens: () => 156_872,
      })
      roots.push(harness.root)

      // 실행
      await harness.runner.launch(harness.run)

      // 검사
      const spawn = harness.spawnCalls[0]
      expect(spawn?.fork).toBeUndefined()
      expect(spawn?.env.OPENCODE_OMO_REFLECTION_PERSONA).toBe(spawn?.paths.persona)
      expect(spawn?.args.slice(-5, -3)).toEqual(["--agent", "memory-reflection"])
      expect(spawn?.env.OPENCODE_CONFIG_CONTENT).toBe('{"plugins":["-fixture-provider"]}')
    })
  })

  describe("#given the parent cache cannot be proven reusable", () => {
    // 캐시된 prefix는 provider TTL 안에서만 재사용된다. 유일한 진짜 신호는 세션 자체 사용량 총계이다. cacheHit은 가격 입력이지 거부가 아니다: miss는 fork 비용을 더 높이지만 금지하지 않는다. 그래서 결정은 miss가 실제로 더 비용인 곳에서만 전환된다.
    test("#when the parent context is large enough that a miss costs more than quick #then it stays sandboxed", async () => {
      // given: prefix에 적용되는 전체 입력 가격이 quick child보다 이기는 큰 parent context
      const harness = await createRunnerHarness({
        childMode: "commit",
        models: [
          { provider: "kimi", id: "kimi-for-coding-highspeed", cost: KIMI },
          { provider: "openai", id: "gpt-5.6-luna-fast", cost: LUNA },
        ],
        resolveSessionModel: () => ({ provider: "openai", id: "gpt-5.6-luna-fast" }),
        resolveParentContextTokens: () => 360_463,
        resolveParentSessionId: () => PARENT_SESSION_ID,
        resolveParentCacheReusable: () => false,
      })
      roots.push(harness.root)

      // 실행
      await harness.runner.launch(harness.run)

      // 검사
      const spawn = harness.spawnCalls[0]
      expect(spawn?.fork).toBeUndefined()
      expect(spawn?.env.OPENCODE_OMO_REFLECTION_PERSONA).toBe(spawn?.paths.persona)
      expect(spawn?.args.slice(-5, -3)).toEqual(["--agent", "memory-reflection"])
    })
  })

  describe("#given no parent session id", () => {
    test("#when fork would otherwise win #then it stays sandboxed rather than crashing", async () => {
      // given: 비용에서 fork가 이기지만, fork할 parent session id가 없다
      const harness = await createRunnerHarness({
        childMode: "commit",
        models: [
          { provider: "kimi", id: "kimi-for-coding-highspeed", cost: KIMI },
          { provider: "openai", id: "gpt-5.6-luna-fast", cost: LUNA },
        ],
        resolveSessionModel: () => ({ provider: "openai", id: "gpt-5.6-luna-fast" }),
        resolveParentContextTokens: () => 5_000,
      })
      roots.push(harness.root)

      // 실행
      await harness.runner.launch(harness.run)

      // 검사
      const spawn = harness.spawnCalls[0]
      expect(spawn?.fork).toBeUndefined()
      expect(spawn?.env.OPENCODE_OMO_REFLECTION_PERSONA).toBe(spawn?.paths.persona)
      expect(spawn?.args.slice(-5, -3)).toEqual(["--agent", "memory-reflection"])
    })
  })
})
