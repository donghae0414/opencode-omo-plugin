// senpi `omo-senpi/src/components/memory/wiring-static.ts:279-292`와 `commands/doctor-runtime.ts:83-106`
// (oh-my-openagent 4cda6c98f2)의 명령 동작을 검사한다.
// 바꾼 점:
// - opencode 명령 입력과 알림을 사용한다. 잠금 파일은 임시 identity에 둔다.
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { utimes } from "node:fs/promises"
import { join } from "node:path"
import { runDoctor } from "../../../src/memory/commands/doctor"
import { runDoctorReflectionLockFix } from "../../../src/memory/commands/doctor-lock-fix"
import { CommandOutput, type MemoryCommandDeps } from "../../../src/memory/commands/shared"
import { identityContext } from "../../../src/memory/context"
import { readSettings } from "../../../src/options"
import type { Notice } from "../../../src/goal/notice"
import { fixture, NOW, SESSION, writeRepo } from "./fixture"

async function fixtureWithTornLock() {
  const { identity, paths, seedRepo, sessions } = await fixture()
  await seedRepo()
  const active = writeRepo(paths.reflection, "active.lock", "{")
  const old = new Date(NOW - 2 * 60 * 60 * 1000)
  await utimes(active, old, old)
  const notices: Notice[] = []
  const deps: MemoryCommandDeps = {
    sessions,
    settings: readSettings({}, (problem) => { throw new Error(problem) }).memory,
    notify: async (_sessionID, notice) => { notices.push(notice) },
    session: { prompt: async () => { throw new Error("doctor must not prompt") } },
    bustPromptCache: () => {},
    now: () => NOW,
    reflectionLockFix: async (sessionID, { dryRun }) => {
      const bound = await sessions.get(sessionID)
      if (bound === undefined) return []
      return runDoctorReflectionLockFix(identityContext(bound), {
        dryRun, settle: async () => {}, probe: { now: () => NOW },
      })
    },
  }
  const run = (args: string) => runDoctor(deps, new CommandOutput(deps, SESSION, "/doctor"), SESSION, args)
  return { active, identity, notices, run }
}

test("/doctor --fix --dry-run previews a torn reservation without moving it", async () => {
  const { active, identity, notices, run } = await fixtureWithTornLock()

  await run("--fix --dry-run")

  expect(existsSync(active)).toBe(true)
  expect(notices.at(-1)?.message.split("\n").filter((line) => line.startsWith("[fix]"))).toEqual([
    `[fix] WOULD FIX ${identity} active.lock run unknown (lock-torn)`,
  ])
})

test("/doctor --fix moves a torn reservation and reports the bound identity", async () => {
  const { active, identity, notices, run } = await fixtureWithTornLock()

  await run("--fix")

  expect(existsSync(active)).toBe(false)
  expect(notices.at(-1)?.message.split("\n").filter((line) => line.startsWith("[fix]"))).toEqual([
    `[fix] FIXED ${identity} active.lock run unknown (lock-torn)`,
    `[fix] INFO ${identity} locks reclaimed 0, kept 0`,
  ])
})

test("/doctor refuses --dry-run without --fix", async () => {
  const { run } = await fixtureWithTornLock()

  await expect(run("--dry-run")).rejects.toThrow("usage: /doctor [--json] [--fix [--dry-run]]")
})
