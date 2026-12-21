import { Database } from "bun:sqlite"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

// 서버가 꺼져 있을 때 지운 세션의 plan 게이트 키(`plan-gate:`, `plan-review:`)를 시작할 때의 정리가 지우는지 실제 서버에서 본다.
// 삭제 이벤트로 지우지 못한 키(서버가 꺼져 있었거나 지우기가 실패함)와 같은 상태를 만들려고, 서버를 끈 동안 opencode DB의 `kv`
// 테이블에 키를 직접 넣는다. opencode core `plugin/host.ts`의 `storage`는 키 앞에 `plugin:<pluginID의 UTF-16 코드 4자리 16진수>:`를
// 붙이고, `kv/sql.ts`의 `kv` 테이블은 값을 JSON 텍스트로 둔다. 네임스페이스가 틀리면 정리가 아무 키도 지우지 않아서 확인이 실패한다.
const PLUGIN_ID = "opencode-omo-plugin"
const NAMESPACE = `plugin:${PLUGIN_ID.split("").map((char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("")}:`
const CONTRACT = "Review the work plan at /repo/.opencode-omo/plans/e88.md for contradictions and blocking issues."
const SWEEP_DEADLINE_MS = 30_000

function keysOf(host: QaHost, prefix: string) {
  const db = new Database(String(host.env.env.OPENCODE_DB), { readonly: true })
  try {
    const rows = db.query("SELECT key FROM kv WHERE key >= ? AND key < ? ORDER BY key").all(NAMESPACE + prefix, `${NAMESPACE + prefix}\uffff`) as { key: string }[]
    return rows.map((row) => row.key.slice(NAMESPACE.length))
  } finally {
    db.close()
  }
}

export async function e88(host: QaHost) {
  // given: 남는 세션 하나와 서버가 켜져 있을 때 지운 세션 하나
  await host.plugin()
  // opencode 세션 ID는 늦게 만든 것일수록 작다(core `session/search-index.ts`). gone을 먼저 만들면 각 접두사에서 gone 키가 마지막이다.
  // 정리는 키 순서로 보므로, gone 키가 없어졌으면 정리가 그 접두사의 live 키도 이미 판정했다. 그래서 아래 대기가 타이밍에 기대지 않는다.
  const gone = await host.createSession()
  const live = await host.createSession()
  await host.client.session.remove({ sessionID: gone.sessionID }, host.options)

  // when: 서버를 끈 동안 두 세션의 plan 게이트 키를 넣고 서버를 다시 시작한다
  const seeded = [`plan-gate:${gone.sessionID}`, `plan-gate:${live.sessionID}`, `plan-review:${gone.sessionID}`, `plan-review:${live.sessionID}`]
  host.observations.restart = await host.restart({ afterStop() {
    const db = new Database(String(host.env.env.OPENCODE_DB))
    try {
      const insert = db.query("INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?)")
      const now = Date.now()
      for (const key of seeded) {
        const value = key.startsWith("plan-review:") ? CONTRACT : { requested: ["ulw-plan"] }
        insert.run(NAMESPACE + key, JSON.stringify(value), now, now)
      }
    } finally {
      db.close()
    }
  } })
  host.observations.seeded = seeded
  await host.plugin()

  // then: 시작 정리가 지운 세션의 두 키만 지우고 남는 세션의 두 키는 둔다
  const end = Date.now() + SWEEP_DEADLINE_MS
  let left = keysOf(host, "plan-")
  while (left.some((key) => key.endsWith(gone.sessionID)) && Date.now() < end && !host.options.signal.aborted) {
    await Bun.sleep(100)
    left = keysOf(host, "plan-")
  }
  host.observations.keysAfterRestart = left
  check(!left.includes(`plan-review:${gone.sessionID}`), "startup cleanup kept the plan-review key of the deleted session")
  check(!left.includes(`plan-gate:${gone.sessionID}`), "startup cleanup kept the plan-gate key of the deleted session")
  check(left.includes(`plan-review:${live.sessionID}`) && left.includes(`plan-gate:${live.sessionID}`), "startup cleanup removed a key of the live session")
}
