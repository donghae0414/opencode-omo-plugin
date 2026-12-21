// omo `packages/omo-senpi/src/components/ulw-loop/sdk/session-toolkit.test.ts`와 `components/evidence-retention/index.test.ts`
// (oh-my-openagent 573e7885f6)를 옮겼다. env 대신 도구를 부른 세션과 그 세션의 디렉터리로 묶고, driver goal은 플러그인 goal 저장소에서 읽는다.
// 세션 시작은 opencode `session.created` 이벤트이다. env 대체 경고와 omo 설정 읽기 실패 테스트는 이 플러그인에 그 경로가 없어서 옮기지 않았다.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createGoalStore } from "../../src/goal/store.ts"
import { goalToolSnapshot } from "../../src/goal/tools.ts"
import { readSettings } from "../../src/options.ts"
import { registerUlwLoop } from "../../src/ulw-loop/register.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"
import type { ServerEvent, SessionInfo } from "../helpers/fake-context.ts"

const DAY_MS = 86_400_000
const NOW = Date.parse("2026-12-01T00:00:00.000Z")
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

let cwd: string
let home: string
let savedHome: string | undefined

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "ulw-loop-session-"))
  home = mkdtempSync(join(tmpdir(), "ulw-loop-home-"))
  savedHome = process.env.HOME
  process.env.HOME = home
})
afterEach(() => {
  process.env.HOME = savedHome
  rmSync(cwd, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

async function fixture(evidenceRetentionDays = 30) {
  const host = createFakeServerContext({ directory: cwd, startTime: NOW })
  for (const id of ["s", "t"]) host.setSession(id, { id, tokens, location: { directory: cwd } } as unknown as SessionInfo)
  const store = createGoalStore({ storage: host.context.storage, session: host.context.session, now: () => NOW })
  const logs: string[] = []
  const warnings: unknown[] = []
  await registerUlwLoop(host.context, {
    store, evidenceRetentionDays, now: () => NOW, log: (message) => void logs.push(message), warn: (error) => void warnings.push(error),
  })
  const call = async (operation: string, args?: object, sessionID = "s") => {
    const tool = host.tools().find((candidate) => candidate.name === "ulw_loop")
    if (!tool) throw new Error("ulw_loop was not registered")
    const result = await tool.execute({ operation, ...(args === undefined ? {} : { args }) },
      { sessionID, messageID: "m" } as Parameters<typeof tool.execute>[1])
    return JSON.parse(String(result.content))
  }
  const startSession = (sessionID: string, directory = cwd, parentID?: string) =>
    host.deliver({
      type: "session.created",
      data: { sessionID, location: { directory }, ...(parentID === undefined ? {} : { parentID }) },
    } as unknown as ServerEvent)
  return { host, store, call, logs, warnings, startSession }
}

const ledgerOf = (sessionID = "s") => readFileSync(join(cwd, ".opencode-omo", "ulw-loop", sessionID, "ledger.jsonl"), "utf8")
  .trim().split("\n").map((line) => JSON.parse(line))

describe("ulw_loop tool", () => {
  test("#given no plan #when status runs #then it returns a failure envelope without writes", async () => {
    const { call } = await fixture()
    expect(await call("status")).toMatchObject({ ok: false, operation: "status", error: { code: "ULW_LOOP_PLAN_MISSING" } })
    expect(existsSync(join(cwd, ".opencode-omo", "ulw-loop"))).toBe(false)
  })

  test("#given two sessions #when each creates goals #then each plan binds to its own session id and directory", async () => {
    const { call } = await fixture()
    expect((await call("create-goals", { brief: "- alpha goal" })).ok).toBe(true)
    expect((await call("create-goals", { brief: "- beta goal" }, "t")).ok).toBe(true)
    for (const id of ["s", "t"]) expect(existsSync(join(cwd, ".opencode-omo", "ulw-loop", id, "goals.json"))).toBe(true)
    expect(await call("status", undefined, "t")).toMatchObject({
      ok: true, operation: "status", result: { binding: { cwd, sessionId: "t", goalStoreKey: "goal:t" } },
    })
  })

  for (const explicit of [false, true]) {
    test(`#given a session goal #when checkpoint explicit=${explicit} #then the chosen snapshot reaches the ledger`, async () => {
      const { call, store } = await fixture()
      const { goal: stored } = await store.create("s", "store objective")
      const goal = explicit ? { objective: "explicit", status: "active" } : goalToolSnapshot(stored)
      expect((await call("create-goals", { brief: "- alpha goal\n- beta goal" })).ok).toBe(true)
      expect((await call("complete-goals")).ok).toBe(true)
      const goalId = "G001-alpha-goal"
      for (const criterionId of ["C001", "C002", "C003"])
        expect((await call("record-evidence", { goalId, criterionId, status: "pass", evidence: "proof" })).ok).toBe(true)
      const args = { goalId, status: "complete", evidence: "proof", ...(explicit ? { codexGoalJson: JSON.stringify({ goal }) } : {}) }
      expect((await call("checkpoint", args)).ok).toBe(true)
      expect(ledgerOf().map((entry) => entry.codexGoal)).toContainEqual({ goal })
    })
  }

  test("#given a session goal #when status runs #then result.driver reports the relation and a differing objective is warned once", async () => {
    const { call, store } = await fixture()
    expect((await call("create-goals", { brief: "- alpha goal\n- beta goal\n- gamma goal" })).ok).toBe(true)
    expect((await call("status")).result.driver).toEqual({ available: false })
    await store.create("s", "custom driver objective")
    expect((await call("status")).result.driver).toEqual({
      available: true, status: "active", objectiveMatchesPlan: false, objectiveAcknowledged: false,
    })
    const closeNext = async () => {
      const started = await call("complete-goals")
      const goalId = started.result.goal.id
      for (const criterionId of ["C001", "C002", "C003"])
        await call("record-evidence", { goalId, criterionId, status: "pass", evidence: "proof" })
      return call("checkpoint", { goalId, status: "complete", evidence: "proof" })
    }
    const first = await closeNext()
    const second = await closeNext()
    expect(first.ok && second.ok).toBe(true)
    expect(JSON.stringify(first.result)).toContain("driver_objective_differs")
    expect(JSON.stringify(second.result)).not.toContain("driver_objective_differs")
    expect([...first.nextActions, ...second.nextActions].join(" ")).not.toContain("create_goal")
    expect((await call("status")).result.driver).toEqual({
      available: true, status: "active", objectiveMatchesPlan: false, objectiveAcknowledged: true,
    })
    expect(JSON.stringify(ledgerOf())).toContain("custom driver objective")
  })

  test("#given no session goal #when review blockers are recorded #then the missing snapshot is an envelope", async () => {
    const { call } = await fixture()
    expect(await call("record-review-blockers", { goalId: "G001", title: "blocker", objective: "fix", evidence: "proof" }))
      .toMatchObject({ ok: false, operation: "record-review-blockers", error: { code: "ULW_LOOP_ARGUMENT_MISSING" } })
  })

  test("#given an unknown session #when the tool runs #then the binding failure is an envelope", async () => {
    const { call } = await fixture()
    expect(await call("status", undefined, "missing"))
      .toMatchObject({ ok: false, operation: "status", error: { code: "ULW_LOOP_ERROR" } })
  })

  test("#given help #when it runs #then the manifest names the tool call instead of the SDK import", async () => {
    const { call } = await fixture()
    const help = await call("help")
    expect(help).toMatchObject({ ok: true, operation: "help", result: { name: "ulw-loop", usage: { tool: "ulw_loop" } } })
  })
})

function evidenceFolder(root: string, name: string, days: number) {
  const dir = join(root, ".opencode-omo", "evidence", name)
  mkdirSync(dir, { recursive: true })
  const at = new Date(NOW - days * DAY_MS)
  writeFileSync(join(dir, "capture.txt"), "x\n")
  utimesSync(join(dir, "capture.txt"), at, at)
  utimesSync(dir, at, at)
  return dir
}

describe("evidence retention", () => {
  test("#given an old and a recent evidence folder #when a session starts #then only the old one is removed and logged", async () => {
    const old = evidenceFolder(cwd, "20261001-old", 45)
    const recent = evidenceFolder(cwd, "20261128-recent", 3)
    const { startSession, logs } = await fixture(30)
    await startSession("s")
    expect(existsSync(old)).toBe(false)
    expect(existsSync(recent)).toBe(true)
    expect(logs).toEqual(["evidence retention removed expired folders (30 days): .opencode-omo/evidence/20261001-old"])
  })

  test("#given omo's own .omo/evidence #when a session starts #then it is left untouched", async () => {
    const omoEvidence = join(cwd, ".omo", "evidence", "20261001-old")
    mkdirSync(omoEvidence, { recursive: true })
    const at = new Date(NOW - 45 * DAY_MS)
    utimesSync(omoEvidence, at, at)
    const { startSession, logs } = await fixture(30)
    await startSession("s")
    expect(existsSync(omoEvidence)).toBe(true)
    expect(logs).toEqual([])
  })

  test("#given a child session #when it starts #then nothing is swept", async () => {
    const old = evidenceFolder(cwd, "20261001-old", 45)
    const { startSession, logs } = await fixture(30)
    await startSession("child", cwd, "s")
    expect(existsSync(old)).toBe(true)
    expect(logs).toEqual([])
  })

  test("#given a swept directory #when another session starts there #then it is not swept again", async () => {
    const { startSession, logs } = await fixture(30)
    await startSession("s")
    const old = evidenceFolder(cwd, "20261001-old", 45)
    await startSession("t")
    expect(existsSync(old)).toBe(true)
    expect(logs).toEqual([])
  })

  test("#given a linked folder #when a session starts #then the link is judged by its own time and its target stays", async () => {
    const target = mkdtempSync(join(tmpdir(), "ulw-loop-target-"))
    try {
      writeFileSync(join(target, "keep.txt"), "x\n")
      mkdirSync(join(cwd, ".opencode-omo", "evidence"), { recursive: true })
      const link = join(cwd, ".opencode-omo", "evidence", "linked")
      symlinkSync(target, link)
      const old = new Date(NOW - 45 * DAY_MS)
      utimesSync(join(target, "keep.txt"), old, old)
      utimesSync(target, old, old)
      const { startSession } = await fixture(30)
      await startSession("s")
      expect(lstatSync(link).isSymbolicLink()).toBe(true)
      expect(existsSync(join(target, "keep.txt"))).toBe(true)
    } finally {
      rmSync(target, { recursive: true, force: true })
    }
  })

  test("#given retention 0 #when a session starts #then nothing is removed or logged", async () => {
    const old = evidenceFolder(cwd, "20200101-ancient", 2000)
    const { startSession, logs } = await fixture(0)
    await startSession("s")
    expect(existsSync(old)).toBe(true)
    expect(logs).toEqual([])
  })

  test("#given a session started in the home directory #when it starts #then the home .opencode-omo/evidence is left untouched", async () => {
    const homeEvidence = evidenceFolder(home, "20250101-expired", 400)
    const { startSession, logs } = await fixture(30)
    await startSession("s", home)
    expect(existsSync(homeEvidence)).toBe(true)
    expect(logs).toEqual([])
  })
})

describe("options", () => {
  const read = (options: object) => {
    const problems: string[] = []
    const settings = readSettings(options, (problem) => problems.push(problem))
    return { ulwLoop: settings.ulwLoop, days: settings.evidenceRetentionDays, problems }
  }

  test("#given no options #when read #then ulw_loop is on and evidence is kept 30 days as in omo", () => {
    expect(read({})).toEqual({ ulwLoop: true, days: 30, problems: [] })
    expect(read({ ulw_loop: false, evidence_retention_days: 0 })).toEqual({ ulwLoop: false, days: 0, problems: [] })
  })

  test("#given a malformed retention value #when read #then the sweep is off without a report, as omo skips it", () => {
    for (const value of [-1, 1.5, "30"])
      expect(read({ evidence_retention_days: value })).toEqual({ ulwLoop: true, days: 0, problems: [] })
    expect(read({ ulw_loop: "off" }).problems).toEqual(['option "ulw_loop" must be true or false'])
  })
})
