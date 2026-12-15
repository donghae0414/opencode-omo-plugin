import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { waitFor } from "./e43.ts"
import { SEED } from "./e44.ts"
import { memoryPaths, readJson } from "./dream-support.ts"

// E50은 runtime retention을 실제 서버에서 확인한다(omo memory-maintenance.ts, memory-retention-pass.ts, memory-core retention/reflection-runs.ts).
// 서버를 시작하기 전에 identity runtime에 reflection run 세 개를 심는다(`memory.runtime.retention_days` 기본 7일).
// - run 5: 20일 전에 merge로 끝난 run. 보존 기간이 지났으므로 지운다.
// - run 6: 19일 전에 merge로 끝난 run. 끝난 run 중 가장 새로우므로 anchor로 남긴다(omo reflection-runs.ts의 newest 규칙).
// - run 7: 끝난 기록(`final.json`)이 없는 run이다. 살아 있는 프로세스나 active 예약은 없다. 끝나지 않은 run이므로 남긴다.
// 첫 사용자 입력(bind) 30초 뒤에 maintenance가 repo pack과 retention을 한 번 실행한다. run 5만 지워지고 `runtime/maintenance.json`에
// retention 시각이 남는다.
// 끝난 run 5와 6에는 그때 reconcile이 쓴 표지(`reconciled.json`)도 심는다. 표지가 없으면 이번 세션의 reconcile이 표지를 새로 쓰고
// (omo #12355, `worker/run-reconciliation.ts` `markReconciled`), retention은 run 디렉터리 안의 가장 새 mtime으로 나이를 보므로
// (`core/retention/policy.ts` `idleSince`) 그 run을 7일 더 둔다. 이것은 omo와 같은 동작이다. 실제 설치에서 끝난 run은 끝난 직후의 pass가
// 표지를 쓰므로, 표지를 심은 상태가 "20일 전에 끝나고 그때 reconcile된 run"이다.
export const E50_OPTIONS = {
  memory: { reflection: { trigger: { step_count: 0 } } },
}

const DAY = 24 * 60 * 60 * 1000

function plantRun(runs: string, runId: string, finishedDaysAgo: number | undefined) {
  const dir = join(runs, runId)
  mkdirSync(dir, { recursive: true })
  if (finishedDaysAgo === undefined) {
    writeFileSync(join(dir, "ledger.json"), JSON.stringify({ runId, kind: "reflection", trigger: "manual" }))
    return
  }
  const at = new Date(Date.now() - finishedDaysAgo * DAY)
  writeFileSync(join(dir, "final.json"), JSON.stringify({ runId, outcome: "merged", finishedAt: at.toISOString() }))
  utimesSync(join(dir, "final.json"), at, at)
  // `run-reconciliation.ts`의 표지 형식(version 2)이다. 상태 파일마다 inode, 크기, 나노초 mtime과 ctime이고 없는 파일은 null이다.
  const state = Object.fromEntries(["ledger.json", "final.json", "abandoned.json", "quarantined.json"].map((file) => {
    const path = join(dir, file)
    if (!existsSync(path)) return [file, null]
    const info = statSync(path, { bigint: true })
    return [file, `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`]
  }))
  writeFileSync(join(dir, "reconciled.json"), JSON.stringify({ version: 2, runId, state }), { mode: 0o600 })
  for (const path of [join(dir, "reconciled.json"), dir]) utimesSync(path, at, at)
}

export async function e50(host: QaHost) {
  // given
  const paths = memoryPaths(host)
  const runs = join(paths.reflection, "runs")
  plantRun(runs, "reflection-run-5", 20)
  plantRun(runs, "reflection-run-6", 19)
  plantRun(runs, "reflection-run-7", undefined)
  const a = await host.createSession()
  await host.plugin()

  // when: 첫 사용자 입력이 세션을 bind하고 maintenance를 예약한다
  await host.prompt(a, SEED)

  // then: 30초 뒤의 retention이 만료된 run만 지운다
  await waitFor(paths.reflection, () => (existsSync(join(runs, "reflection-run-5")) ? undefined : true), host.options.signal)
  const kept = ["reflection-run-6", "reflection-run-7"].filter((runId) => existsSync(join(runs, runId)))
  host.observations.kept = kept
  check(kept.length === 2, `retention removed a run it must keep: kept ${kept.join(", ")}`)
  const stamp = await waitFor(paths.runtime, () => {
    const value = readJson(join(paths.runtime, "maintenance.json"))
    return value?.retentionAt === undefined ? undefined : value
  }, host.options.signal)
  host.observations.maintenance = stamp
}
