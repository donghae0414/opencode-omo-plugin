// oh-my-openagent 4cda6c98f2까지의 수정(32dd432e43)에 포함된 live bind 테스트를 이식했다.
import { expect, onTestFinished, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { buildIdentityPaths } from "../../src/memory/core/identity/layout"
import { createMemoryReflectionLive } from "../../src/memory/reflection-live"
import { recordReflectionCompletion } from "../../src/memory/worker/completion"

test("session bind warns once for three all-dropped completions that happened offline", async () => {
  const root = await mkdtemp(join(tmpdir(), "reflection-live-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const identity = "agent-test"
  const identityPaths = buildIdentityPaths(root, identity)
  const context = { identity, identityPaths, durableRoot: identityPaths.root }
  const dir = join(context.identityPaths.reflection, "completions")
  const now = Date.parse("2026-09-09T12:00:00.000Z")
  const sessionId = "reflection-recipient"
  for (const index of [1, 2, 3]) {
    const at = new Date(now - index * 1000).toISOString()
    await recordReflectionCompletion(dir, {
      schemaVersion: 1,
      runId: `offline-${index}`,
      identity: context.identity,
      category: "quick",
      conversationIds: [],
      trigger: "manual",
      outcome: "no_changes",
      droppedCount: 1,
      dropReason: "frontmatter",
      startedAt: at,
      finishedAt: at,
      delivery: { status: "pending" },
    })
  }
  const warnings: string[] = []
  const drops: string[] = []
  const wiring = createMemoryReflectionLive({
    now: () => now,
    notify: async (recipient, notice) => {
      if (recipient !== sessionId || notice.variant !== "warning") return
      if (notice.title === "memory reflection") warnings.push(notice.message)
      else drops.push(notice.title)
    },
  })

  await wiring.bind(sessionId, context)
  await wiring.bind(sessionId, context)

  expect(warnings).toEqual(["Memory reflection dropped every entry in 3 runs in a row."])
  expect(drops).toEqual(Array<string>(3).fill("Reflection dropped 1 memory entry"))
})
