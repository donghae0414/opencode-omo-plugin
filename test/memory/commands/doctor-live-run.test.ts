// 리뷰 m6: `/doctor --fix`를 등록된 명령, 실제 reconcile(settle)과 실제 프로세스 확인으로 실행한다. 망가진 `active.lock`이 있어도
// supervisor가 살아 있는 run이 있으면 lock을 옮기지 않는다(omo `stale-lock-reaper.test.ts` case E와 같은 상태, supervisor는 이 테스트 프로세스).
import { expect, test } from "bun:test"
import { existsSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { validLedger, writeJson } from "../core/reflection/stale-lock-reaper.test-support"
import { fixture } from "./fixture"

const RUN = "reflection-run-7"

test("/doctor --fix keeps a torn reservation while a run's supervisor is alive and reports nothing fixed", async () => {
  // given
  const { command, paths, seedRepo } = await fixture()
  await seedRepo()
  const now = Date.now()
  const active = join(paths.reflection, "active.lock")
  const runDir = join(paths.reflection, "runs", RUN)
  writeJson(active, '{"runId":')
  writeJson(join(runDir, "ledger.json"), validLedger(RUN, {
    pid: process.pid,
    childPid: process.pid,
    startedAt: new Date(now - 9 * 60_000).toISOString(),
    hardDeadlineAt: now + 60 * 60_000,
    deadlineAt: now + 60 * 60_000 + 100,
  }))
  const twoHoursAgo = new Date(now - 2 * 60 * 60_000)
  utimesSync(active, twoHoursAgo, twoHoursAgo)
  utimesSync(runDir, twoHoursAgo, twoHoursAgo)

  // when
  const notice = await command("doctor", "--fix")

  // then
  expect(existsSync(active)).toBe(true)
  const fixLines = notice.message.split("\n").filter((line) => line.startsWith("[fix]"))
  expect(fixLines.length).toBeGreaterThan(0)
  expect(fixLines.some((line) => line.includes("FIXED") && line.includes("active.lock"))).toBe(false)
})
