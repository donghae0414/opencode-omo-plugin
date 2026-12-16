// senpi omo-senpi components/memory/kibitzer/index.test.ts(3be31222a0)를 이식했다.
// 바꾼 점: 호스트 입력 대신 정규화한 사건을 주입한다. 자식은 실행기 경계에서 대체한다.
import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { acquireRecallWakeLease } from "../../../src/memory/core/locks/recall-wake-domain"
import { RecallLedger } from "../../../src/memory/core/recall/ledger"
import { RecallWakeBusyError } from "../../../src/memory/core/locks/recall-wake-domain"
import type { ChildSpec } from "../../../src/memory/kibitzer/sidecar-model"
import type { RunnerOutcome } from "../../../src/memory/kibitzer/child-port"
import type { MemoryIdentityContext } from "../../../src/memory/context"
import { memorySettings } from "./host.test-support"
import { GATE_SURFACE_HASH } from "../../../src/memory/recall-drain"
import { RECALL_CUSTOM_TYPE } from "../../../src/memory/recall-session-read"
import { kibitzerSidecarSessionDir } from "../../../src/memory/kibitzer/index"
import { harness, registry, SESSION_A, SESSION_B } from "./index.test-support"
import { GATE_ENTRY_TYPE, NUDGED_ENTRY_TYPE } from "../../../src/memory/kibitzer/notice"
import { kibitzerSidecarOwnerLockPath, kibitzerWakesFile, type KibitzerWakeRecord } from "../../../src/memory/kibitzer/observe"
import { KIBITZER_SIDECAR_TOOL_NAMES } from "../../../src/memory/kibitzer/sidecar-prompt"
import { withinMs } from "./sidecar.test-support"

const K8S = "reference/kubernetes-rollouts.md"
const HELM = "reference/helm-values.md"
const ISTIO = "reference/istio-retries.md"
const HINT = "Drain nodes before a rollout."
const completed: RunnerOutcome = { status: "completed", finalResponse: "", model: "omo-mock/mock-1" }

function prompt(text: string): unknown {
  return { type: "before_agent_start", prompt: text, systemPrompt: "BASE" }
}

function eventsOf(envelope: string): Array<{ cursor: number; kind: string }> {
  return [...envelope.matchAll(/<event cursor="(\d+)" kind="([a-z_]+)"/g)].map((match) => ({
    cursor: Number(match[1]),
    kind: match[2] ?? "",
  }))
}

async function wakesOf(context: MemoryIdentityContext, sessionId: string): Promise<KibitzerWakeRecord[]> {
  const text = await readFile(kibitzerWakesFile(context.identityPaths.recall, sessionId), "utf8")
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as KibitzerWakeRecord)
}

describe("kibitzerSidecarSessionDir", () => {
  test("#given distinct parent session ids #when their sidecar directories are derived #then each is URL-safe base64 of the id, unpadded, under recall/sidecars", () => {
    expect(kibitzerSidecarSessionDir("/state/recall", "parent-1")).toBe(
      join("/state/recall", "sidecars", "cGFyZW50LTE"),
    )
    const ids = ["parent-1", "parent-2", "a/b?c", "a_b-c", "세션", "x".repeat(70)]
    const dirs = ids.map((id) => kibitzerSidecarSessionDir("/state/recall", id))
    expect(new Set(dirs).size).toBe(ids.length)
    for (const dir of dirs) expect(dir.slice(join("/state/recall", "sidecars").length + 1)).toMatch(/^[A-Za-z0-9_-]+$/)
  })
})

describe("createKibitzerComposition", () => {
  test("#given two main sessions bound to one identity #when their hooks fire #then each session owns exactly one resident sidecar and the identity owns none", async () => {
    const f = await harness()
    f.script(SESSION_A, [K8S])
    f.script(SESSION_B, [HELM])

    const startedA = f.nextChild()
    await f.dispatch("before_agent_start", prompt("how do we handle kubernetes rollouts"), SESSION_A, 1)
    const childA = await startedA
    await f.dispatch(
      "tool_call",
      { toolName: "read", toolCallId: "call-1", input: { path: "deploy/rollout.yaml" } },
      SESSION_A,
      2,
    )
    await f.dispatch(
      "tool_result",
      { toolName: "read", toolCallId: "call-1", content: [{ type: "text", text: "replicas: 3" }] },
      SESSION_A,
      3,
    )
    const startedB = f.nextChild()
    await f.dispatch("before_agent_start", prompt("which helm values do we pin"), SESSION_B, 1)
    const childB = await startedB
    await f.dispatch("tool_call", { toolName: "read", input: { path: "README.md" } }, "unbound-session", 1)
    childA.settle(completed)
    childB.settle(completed)
    await f.composition.whenIdle()

    expect(f.specs.map((spec) => spec.taskId)).toEqual([`kibitzer-${SESSION_A}-1`, `kibitzer-${SESSION_B}-1`])
    expect(f.composition.activeSessions()).toEqual([SESSION_A, SESSION_B])
    expect(f.children).toHaveLength(2)

    expect(childA.steers).toHaveLength(0)
    expect(childA.followUps).toHaveLength(0)
    expect(childB.input.sessionId).toBe(SESSION_B)
    const [specA, specB] = f.specs
    expect(specA?.sessionDir).toBe(kibitzerSidecarSessionDir(f.context.identityPaths.recall, SESSION_A))
    expect(specB?.sessionDir).toBe(kibitzerSidecarSessionDir(f.context.identityPaths.recall, SESSION_B))
    expect(specA?.cwd).toBe(f.root)
    expect(specA?.toolAllowlist).toEqual([...KIBITZER_SIDECAR_TOOL_NAMES])
    expect(specA?.memberScopedTools?.map((tool) => tool.name)).toEqual([...KIBITZER_SIDECAR_TOOL_NAMES])

    expect(specA?.modelRegistry).toBe(registry as unknown as ChildSpec["modelRegistry"])
    expect(specA?.selectedModel).toBe("omo-mock/mock-1")

    for (const [sessionId, spec] of [
      [SESSION_A, specA],
      [SESSION_B, specB],
    ] as const) {
      expect(kibitzerWakesFile(f.context.identityPaths.recall, sessionId)).toBe(
        join(spec?.sessionDir ?? "", "wakes.ndjson"),
      )
      const wakes = await wakesOf(f.context, sessionId)
      expect(
        wakes.map((record) => [record.sessionId, record.wake, record.status, record.model, record.diagnostic]),
      ).toEqual([[sessionId, 1, "completed", "omo-mock/mock-1", false]])

      expect(wakes[0]?.cursors).toEqual({ first: 1, last: 1 })
      expect(existsSync(kibitzerSidecarOwnerLockPath(f.context.identityPaths.locks, sessionId))).toBe(true)
    }
    expect(f.pi.entries.filter((entry) => entry.customType === GATE_ENTRY_TYPE)).toEqual([])
    expect(f.warnings).toEqual([])
  })

  // omo index.ts:207-208은 sidecar를 만들 때 디렉터리를 소유한다. 후보가 아직 없어도 다른 sweep이 그 디렉터리를 가져가지 않는다.
  test("#given a bound session with no candidates yet #when its first hook creates the sidecar #then the sidecar directory is owned at once", async () => {
    const f = await harness()
    f.script(SESSION_A, [])

    await f.dispatch("before_agent_start", prompt("hello"), SESSION_A, 1)
    await f.composition.whenIdle()

    expect(f.specs).toEqual([])
    expect(existsSync(kibitzerSidecarOwnerLockPath(f.context.identityPaths.locks, SESSION_A))).toBe(true)
  })

  // omo index.ts:314-318은 압축에서 held 힌트만 지우고 도구 인자 창은 세션 종료에서만 지운다.
  test("#given tool arguments seen before a compaction #when the next tool call is collected #then the argument window still carries them", async () => {
    const f = await harness()
    f.script(SESSION_A, [])

    await f.dispatch("tool_call", { toolName: "read", input: { path: "deploy/rollout.yaml" } }, SESSION_A, 2)
    await f.composition.whenIdle()
    await f.composition.onCompactionAccepted(SESSION_A, f.context)
    await f.dispatch("tool_call", { toolName: "read", input: { path: "charts/values.yaml" } }, SESSION_A, 3)
    await f.composition.whenIdle()

    expect(f.collections.at(-1)?.extraTexts).toContain("rollout.yaml")
    expect(f.collections.at(-1)?.extraTexts).toContain("values.yaml")
  })

  test("#given recall disabled or an unbound session #when hooks fire #then no sidecar is created and nothing is collected", async () => {
    const f = await harness({ recall: { ...memorySettings().recall, enabled: false } })
    f.script(SESSION_A, [K8S])

    await f.dispatch("before_agent_start", prompt("how do we handle kubernetes rollouts"), SESSION_A, 1)
    await f.dispatch("tool_call", { toolName: "read", input: { path: "deploy/rollout.yaml" } }, SESSION_A, 2)
    await f.dispatch("tool_call", { toolName: "read", input: { path: "deploy/rollout.yaml" } }, "unbound-session", 2)
    await f.composition.whenIdle()

    expect(f.composition.activeSessions()).toEqual([])
    expect(f.specs).toEqual([])
    expect(f.collections).toEqual([])
    expect(f.warnings).toEqual([])
  })

  test("#given a host that disposes the ctx when each handler returns (disposed context) #when prompt, tool_call and tool_result fire #then every event was captured synchronously and the seed carries all of them", async () => {
    const f = await harness()
    f.script(SESSION_A, [])

    await f.dispatch("before_agent_start", prompt("how do we handle kubernetes rollouts"), SESSION_A, 1)
    await f.dispatch(
      "tool_call",
      {
        toolName: "eval",
        toolCallId: "call-1",
        input: { code: "x".repeat(90_000), summary: "list rollout manifests" },
      },
      SESSION_A,
      2,
    )
    await f.dispatch(
      "tool_result",
      {
        toolName: "eval",
        toolCallId: "call-1",
        content: [{ type: "text", text: "deploy/rollout.yaml\ndeploy/canary.yaml" }],
      },
      SESSION_A,
      3,
    )

    f.script(SESSION_A, [K8S])
    const started = f.nextChild()
    await f.dispatch(
      "tool_call",
      { toolName: "read", toolCallId: "call-2", input: { path: "deploy/rollout.yaml" } },
      SESSION_A,
      4,
    )
    const child = await started

    expect(eventsOf(child.input.prompt)).toEqual([
      { cursor: 1, kind: "prompt" },
      { cursor: 2, kind: "assistant" },
      { cursor: 2, kind: "tool_call" },
      { cursor: 3, kind: "tool_result" },
      { cursor: 4, kind: "assistant" },
      { cursor: 4, kind: "tool_call" },
    ])
    expect(child.input.prompt).toContain("how do we handle kubernetes rollouts")
    expect(child.input.prompt).toContain("turn 3")
    expect(child.input.prompt).toContain("list rollout manifests")
    expect(child.input.prompt).not.toContain("x".repeat(500))
    expect(child.input.prompt).toContain("deploy/canary.yaml")

    expect(f.collections.map((entry) => entry.extraTexts)).toEqual([
      ["how do we handle kubernetes rollouts"],
      ["list rollout manifests"],
      ["list rollout manifests", "rollout.yaml", "rollout", "yaml"],
    ])
    expect(f.warnings).toEqual([])
  })

  test("#given a resident child that nudges #when its turn settles #then the nudge is ledger-marked, steered into the running turn once at a tool boundary, and the accepted cooldown parks the third wake", async () => {
    const f = await harness()
    f.script(SESSION_A, [K8S])

    const started = f.nextChild()
    await f.dispatch("before_agent_start", prompt("how do we handle kubernetes rollouts"), SESSION_A, 1)
    const child = await started
    expect((await child.nudge(K8S, HINT)).isError).not.toBe(true)
    child.settle(completed)
    await f.composition.whenIdle()

    const ledger = new RecallLedger(f.context.identityPaths.recallLedger)
    expect(await ledger.surfacedPaths(SESSION_A)).toEqual(new Set([K8S]))
    const ledgerFile = JSON.parse(
      await readFile(join(f.context.identityPaths.recallLedger, `${SESSION_A}.json`), "utf8"),
    ) as { surfaced: Record<string, { hash: string }> }
    expect(ledgerFile.surfaced[K8S]?.hash).toBe(GATE_SURFACE_HASH)

    expect(f.pi.messages).toHaveLength(0)
    await f.dispatch("tool_result", { toolName: "read", content: [{ type: "text", text: "ok" }] }, SESSION_A, 2)
    await f.composition.whenIdle()
    expect(f.pi.messages).toHaveLength(1)
    expect(f.pi.messages[0]?.options).toEqual({ deliverAs: "steer" })
    expect(f.pi.messages[0]?.message).toMatchObject({ customType: RECALL_CUSTOM_TYPE, display: false })
    expect(String(f.pi.messages[0]?.message.content)).toContain(HINT)
    const nudged = f.pi.entries.filter((entry) => entry.customType === NUDGED_ENTRY_TYPE)
    expect(nudged).toHaveLength(1)
    expect(nudged[0]?.data).toEqual({ version: 1, nudges: [{ path: K8S, hint: HINT }], via: "steer" })

    f.script(SESSION_A, [HELM])
    const revived = f.nextFollowUp()
    await f.dispatch(
      "tool_call",
      { toolName: "read", toolCallId: "call-helm", input: { path: "charts/values.yaml" } },
      SESSION_A,
      3,
    )
    await revived
    expect(child.followUps).toHaveLength(1)
    expect((await child.nudge(HELM, "Pin chart versions in values.")).isError).not.toBe(true)
    child.settle(completed)
    await f.composition.whenIdle()
    expect(await ledger.surfacedPaths(SESSION_A)).toEqual(new Set([K8S, HELM]))
    expect(f.pi.messages).toHaveLength(2)

    f.script(SESSION_A, [ISTIO])
    await f.dispatch("tool_call", { toolName: "read", input: { path: "mesh/retries.yaml" } }, SESSION_A, 4)
    await f.composition.whenIdle()
    expect(child.followUps).toHaveLength(1)
    expect(child.steers).toHaveLength(0)
    expect(f.specs).toHaveLength(1)
    expect(await ledger.surfacedPaths(SESSION_A)).toEqual(new Set([K8S, HELM]))
    expect(f.warnings).toEqual([])
  })

  test("#given a running wake holding the machine slot #when the session shuts down (shutdown no recreation) #then the child is aborted and disposed, the lease is released, and a racing offer starts nothing", async () => {
    const f = await harness({ recall: { ...memorySettings().recall, max_concurrent_wakes: 1 } })
    f.script(SESSION_A, [K8S])
    const locks = f.context.identityPaths.locks

    const started = f.nextChild()
    await f.dispatch("before_agent_start", prompt("how do we handle kubernetes rollouts"), SESSION_A, 1)
    const child = await started

    await expect(acquireRecallWakeLease(locks, { maxConcurrent: 1, waitTimeoutMs: 0 })).rejects.toBeInstanceOf(
      RecallWakeBusyError,
    )

    f.script(SESSION_A, [HELM])
    const release = f.holdNextCollection()
    await f.dispatch("tool_call", { toolName: "read", input: { path: "charts/values.yaml" } }, SESSION_A, 2)
    await withinMs(f.composition.onSessionShutdown(SESSION_A), "session shutdown")
    release()
    await f.composition.whenIdle()

    expect(child.aborts).toBe(1)
    expect(child.disposed).toBe(true)
    expect(f.composition.activeSessions()).toEqual([])
    expect(f.specs).toHaveLength(1)
    expect(f.pi.messages).toEqual([])
    const lease = await acquireRecallWakeLease(locks, { maxConcurrent: 1, waitTimeoutMs: 0 })
    expect(await lease.release()).toBe(true)

    expect(
      (await wakesOf(f.context, SESSION_A)).map((record) => [
        record.wake,
        record.status,
        record.cause,
        record.diagnostic,
      ]),
    ).toEqual([[1, "cancelled", "shutdown", false]])
    expect(existsSync(kibitzerSidecarOwnerLockPath(locks, SESSION_A))).toBe(false)
    expect(existsSync(kibitzerSidecarSessionDir(f.context.identityPaths.recall, SESSION_A))).toBe(true)

    f.sessions.delete(SESSION_A)
    await f.dispatch("tool_call", { toolName: "read", input: { path: "charts/values.yaml" } }, SESSION_A, 3)
    await f.composition.whenIdle()
    expect(f.specs).toHaveLength(1)
    expect(f.composition.activeSessions()).toEqual([])
    expect(f.warnings).toEqual([])
  })
})
