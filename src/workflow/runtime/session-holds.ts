// senpi packages/coding-agent/src/core/engine-turn-hold.ts와 run-holds.ts (senpi 3ae3e5a018)의 세션 hold 기록을 opencode 세션에 맞췄다.
// senpi는 이 기록을 세션 파일에 두고, hold가 생기거나 풀리면 `session_hold_changed`를 보낸다. omo의 run-pause bridge가 그것을 받는다.
// opencode에는 이 기록이 없으므로 플러그인이 세션마다 둔다. 서버를 다시 시작해도 남아야 하므로 `ctx.storage`의
// `workflow-hold:<sessionID>` 키에 둔다(AGENTS.md 상태 저장 규칙 2).
// 옮긴 것은 omo가 읽는 부분뿐이다: 사용자 Stop(`session_hold`), run 울타리(`run_fence`), 부모 run이 멈춘 자식의 hold(`inherited_hold`),
// 멈춘 자식에 맡긴 입력(guidance). senpi의 unattended hold, 알림 기록, 깨우기 보류는 옮기지 않았다.
import type { Plugin } from "@opencode/plugin"
import type { EngineHoldInputResult, EnginePauseState, ObservedHold, RunPauseOwner, RunRef } from "../engine/pause/ports"

type HoldKind = "session_hold" | "run_fence" | "inherited_hold"
type Hold = { readonly kind: HoldKind; readonly key: string; readonly data?: Readonly<Record<string, unknown>> }
type HeldInput = {
  readonly inputId: string
  readonly revision: number
  readonly text: string
  readonly entryId: string
  readonly delivered: boolean
}
type Ledger = { readonly pauseSeq: number; readonly holds: readonly Hold[]; readonly inputs: readonly HeldInput[] }
type InheritedData = { readonly parentSessionId: string; readonly runRef: RunRef; readonly highWater: number }

export type SessionHoldChange = EnginePauseState & { readonly change: "paused" | "resumed" }
export type InheritResult = { readonly childSeq: number } | { readonly refused: "wrong_parent" }
export type ReleaseInheritedResult =
  | { readonly released: true; readonly otherHoldLive: boolean }
  | { readonly released: false; readonly reason: "stale" | "wrong_parent" | "not_held" }

export const SESSION_HOLD_KEY_PREFIX = "workflow-hold:"
const INHERITED_KEY = "inherited_hold"
const EMPTY: Ledger = { pauseSeq: 0, holds: [], inputs: [] }
const fenceKey = (runRef: RunRef): string => `run_fence:${runRef.kind}:${runRef.id}`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isRunRef(value: unknown): value is RunRef {
  return isRecord(value) && typeof value["id"] === "string" &&
    (value["kind"] === "dag" || value["kind"] === "task" || value["kind"] === "workpool" || value["kind"] === "team")
}

function decodeLedger(value: unknown): Ledger | undefined {
  if (!isRecord(value) || typeof value["pauseSeq"] !== "number" || !Array.isArray(value["holds"])) return undefined
  const holds = value["holds"].filter((hold): hold is Hold => isRecord(hold) && typeof hold["key"] === "string" &&
    (hold["kind"] === "session_hold" || hold["kind"] === "run_fence" || hold["kind"] === "inherited_hold"))
  const inputs = Array.isArray(value["inputs"]) ? value["inputs"].filter((input): input is HeldInput => isRecord(input) &&
    typeof input["inputId"] === "string" && typeof input["revision"] === "number" && typeof input["text"] === "string" &&
    typeof input["entryId"] === "string" && typeof input["delivered"] === "boolean") : []
  return { pauseSeq: value["pauseSeq"], holds, inputs }
}

function inheritedData(hold: Hold | undefined): InheritedData | undefined {
  const data = hold?.data
  if (data === undefined || typeof data["parentSessionId"] !== "string" || typeof data["highWater"] !== "number") return undefined
  return isRunRef(data["runRef"])
    ? { parentSessionId: data["parentSessionId"], runRef: data["runRef"], highWater: data["highWater"] }
    : undefined
}

function localSeq(hold: Hold): number | undefined {
  const seq = hold.data?.["localSeq"]
  return typeof seq === "number" ? seq : undefined
}

/** run 울타리 하나만으로는 세션이 멈추지 않는다(senpi#3811). */
const pausing = (holds: readonly Hold[]) => holds.some((hold) => hold.kind !== "run_fence")

export class SessionHolds {
  readonly #ledgers = new Map<string, Ledger>()
  /** `session_paused`를 보냈고 아직 `session_resumed`를 보내지 않은 세션이다. 다시 읽은 멈춘 기록도 멈춘 것으로 센다. */
  readonly #open = new Set<string>()
  readonly #writes = new Map<string, Promise<void>>()

  constructor(
    private readonly storage: Pick<Plugin.Context["storage"], "get" | "set" | "remove" | "scan">,
    private readonly onChange: (sessionId: string, change: SessionHoldChange) => void,
    private readonly warn: (error: unknown) => void,
    /** 멈춤 기록(`pause/<sessionID>.json`)이 있는 세션이다. 그 기록은 이 기록의 순번을 보므로, 빈 기록도 지우지 않는다. */
    private readonly retained: (sessionId: string) => boolean,
  ) {}

  /** 이전 프로세스가 남긴 기록을 읽는다. 플러그인을 등록할 때 한 번 부른다. */
  async load(): Promise<void> {
    for (let after: string | undefined;;) {
      const page = await this.storage.scan({ prefix: SESSION_HOLD_KEY_PREFIX, after })
      for (const entry of page.entries) {
        const ledger = decodeLedger(entry.value)
        if (ledger === undefined) continue
        const sessionId = entry.key.slice(SESSION_HOLD_KEY_PREFIX.length)
        this.#ledgers.set(sessionId, ledger)
        if (pausing(ledger.holds)) this.#open.add(sessionId)
      }
      if (!page.next) break
      after = page.next
    }
  }

  async settled(): Promise<void> {
    await Promise.all(this.#writes.values())
  }

  sessions(): readonly string[] {
    return [...this.#ledgers.keys()]
  }

  getPauseState(sessionId: string): EnginePauseState {
    const { pauseSeq, holds } = this.#ledger(sessionId)
    return { pauseSeq, holds: holds.map((hold) => ({ ...hold })) }
  }

  isHeld(sessionId: string): boolean {
    return pausing(this.#ledger(sessionId).holds)
  }

  /** 사용자 Stop이다. Stop마다 기록 하나이므로 첫 Stop이 남아 있어도 두 번째 Stop은 순번을 올린다. */
  stamp(sessionId: string): void {
    const seq = this.#ledger(sessionId).pauseSeq + 1
    this.#add(sessionId, { kind: "session_hold", key: `session_hold:${seq}`, data: { localSeq: seq } })
  }

  /**
   * 사람의 입력이 멈춘 세션의 hold를 푼다(senpi `engine-turn-hold.ts`의 `releaseAll("input")`). 사용자 Stop과 그 Stop이 건 run 울타리를
   * 모두 푼다. 부모 run이 건 hold(`inherited_hold`)는 그 run의 Resume만 푼다(senpi#3811). 멈추지 않은 세션에서는 아무것도 풀지 않는다.
   */
  releaseAll(sessionId: string): void {
    if (!this.isHeld(sessionId)) return
    this.#release(sessionId, this.#ledger(sessionId).holds.filter((hold) => hold.kind !== "inherited_hold").map((hold) => hold.key))
  }

  fence(sessionId: string, runRef: RunRef): void {
    this.#add(sessionId, { kind: "run_fence", key: fenceKey(runRef), data: { runRef } })
  }

  releaseFences(sessionId: string, runRefs: readonly RunRef[]): void {
    this.#release(sessionId, runRefs.map(fenceKey))
  }

  holdsWake(sessionId: string, runRef: RunRef): boolean {
    return this.#ledger(sessionId).holds.some((hold) => hold.key === fenceKey(runRef))
  }

  inheritedOwner(sessionId: string): InheritedData | undefined {
    return inheritedData(this.#ledger(sessionId).holds.find((hold) => hold.key === INHERITED_KEY))
  }

  inherit(sessionId: string, owner: RunPauseOwner): InheritResult {
    const current = this.inheritedOwner(sessionId)
    if (current !== undefined && current.parentSessionId !== owner.parentSessionId) return { refused: "wrong_parent" }
    const highWater = Math.max(current?.highWater ?? 0, owner.parentPauseSeq)
    // 올라간 멈춤은 hold 기록을 그 자리에서 바꾼다. 세션은 멈춘 상태를 잠시도 벗어나지 않는다(senpi#3944).
    this.#add(sessionId, {
      kind: "inherited_hold",
      key: INHERITED_KEY,
      data: { parentSessionId: owner.parentSessionId, runRef: owner.runRef, highWater },
    }, current !== undefined)
    return { childSeq: this.#ledger(sessionId).pauseSeq }
  }

  observe(sessionId: string, parentSessionId: string): ObservedHold {
    return { held: this.inheritedOwner(sessionId)?.parentSessionId === parentSessionId, childSeq: this.#ledger(sessionId).pauseSeq }
  }

  releaseInherited(sessionId: string, request: {
    readonly parentSessionId: string
    readonly parentPauseSeq: number
    readonly childSeqCutoff: number
  }): ReleaseInheritedResult {
    const owner = this.inheritedOwner(sessionId)
    if (owner === undefined) return { released: false, reason: "not_held" }
    if (owner.parentSessionId !== request.parentSessionId) return { released: false, reason: "wrong_parent" }
    if (request.parentPauseSeq !== owner.highWater) return { released: false, reason: "stale" }
    const direct = this.#ledger(sessionId).holds.filter((hold) => hold.kind === "session_hold")
    const observed = direct.filter((hold) => (localSeq(hold) ?? Number.POSITIVE_INFINITY) <= request.childSeqCutoff)
    this.#release(sessionId, [INHERITED_KEY, ...observed.map((hold) => hold.key)])
    return { released: true, otherHoldLive: direct.length > observed.length }
  }

  /**
   * 취소한 노드 세션에서 부모 run이 건 hold를 푼다. senpi는 취소한 in-process 자식 세션을 닫으므로 그 hold도 같이 없어진다.
   * opencode 노드 세션은 남고, 그 run의 Resume은 끝난 노드를 다시 열지 않는다. 그래서 여기서 푼다.
   */
  dropInherited(sessionId: string): void {
    this.#release(sessionId, [INHERITED_KEY])
  }

  /** 멈춘 자식에 맡긴 입력이다. Resume이 자식을 다시 시작할 때 전달한다. */
  holdInput(sessionId: string, parentSessionId: string, input: Omit<HeldInput, "entryId" | "delivered">): EngineHoldInputResult {
    if (this.inheritedOwner(sessionId)?.parentSessionId !== parentSessionId)
      throw new Error(`session ${sessionId} is not held by ${parentSessionId}`)
    const ledger = this.#ledger(sessionId)
    const existing = ledger.inputs.find((entry) => entry.inputId === input.inputId)
    if (existing?.delivered === true) return { kind: "already_delivered", revision: existing.revision }
    if (existing !== undefined && existing.revision !== input.revision)
      return { kind: "input_id_conflict", heldRevision: existing.revision }
    if (existing !== undefined) return { kind: "held", entryId: existing.entryId, duplicate: true }
    const entryId = `held:${input.inputId}:${input.revision}`
    this.#write(sessionId, { ...ledger, inputs: [...ledger.inputs, { ...input, entryId, delivered: false }] })
    return { kind: "held", entryId, duplicate: false }
  }

  /** 아직 전달하지 않은 맡긴 입력을 돌려주고 전달한 것으로 적는다. */
  takeInputs(sessionId: string): readonly string[] {
    const ledger = this.#ledger(sessionId)
    const pending = ledger.inputs.filter((input) => !input.delivered)
    if (pending.length > 0) this.#write(sessionId, { ...ledger, inputs: ledger.inputs.map((input) => ({ ...input, delivered: true })) })
    return pending.map((input) => input.text)
  }

  forget(sessionId: string): void {
    if (!this.#ledgers.has(sessionId)) return
    this.#ledgers.delete(sessionId)
    this.#open.delete(sessionId)
    this.#persist(sessionId, undefined)
  }

  #ledger(sessionId: string): Ledger {
    return this.#ledgers.get(sessionId) ?? EMPTY
  }

  #add(sessionId: string, hold: Hold, replace = false): void {
    const ledger = this.#ledger(sessionId)
    const current = ledger.holds.find((entry) => entry.key === hold.key)
    if (current !== undefined && !replace) return
    const next: Ledger = {
      ...ledger,
      pauseSeq: ledger.pauseSeq + 1,
      holds: [...ledger.holds.filter((entry) => entry.key !== hold.key), hold],
    }
    this.#write(sessionId, next)
    // run 울타리 하나만으로는 세션이 멈추지 않으므로 `session_paused`를 보내지 않는다(senpi#3811). 다른 hold는 이미 멈춘
    // 동안에도 그 순번을 알린다. Resume이 그 순번을 쓴다(senpi#6900).
    if (hold.kind !== "run_fence" && current === undefined && pausing(next.holds)) {
      this.#open.add(sessionId)
      this.onChange(sessionId, { change: "paused", ...this.getPauseState(sessionId) })
    }
  }

  #release(sessionId: string, keys: readonly string[]): void {
    const ledger = this.#ledger(sessionId)
    const present = new Set(keys.filter((key) => ledger.holds.some((hold) => hold.key === key)))
    if (present.size === 0) return
    const next: Ledger = { ...ledger, holds: ledger.holds.filter((hold) => !present.has(hold.key)) }
    const open = this.#open.has(sessionId)
    this.#write(sessionId, next)
    // 멈춤은 `session_paused`를 몇 번 알렸든 끝날 때 `session_resumed`를 한 번 보낸다(senpi#6900). 멈춤보다 오래 남는
    // 울타리는 아무것도 다시 시작하지 않는다(senpi#3811).
    if (open && !pausing(next.holds)) {
      this.#open.delete(sessionId)
      this.onChange(sessionId, { change: "resumed", pauseSeq: next.pauseSeq, holds: next.holds.map((hold) => ({ ...hold })) })
    }
  }

  // hold와 맡긴 입력이 모두 비면 기록을 지운다. 저장소에 서버 재시작 뒤에 필요한 상태만 둔다(AGENTS.md 상태 저장 규칙 2).
  // 멈춤 기록이 있는 세션은 순번을 0부터 다시 세면 새 Stop이 그 기록보다 낮은 순번이 되므로 남긴다.
  #write(sessionId: string, ledger: Ledger): void {
    if (ledger.holds.length === 0 && ledger.inputs.length === 0 && !this.retained(sessionId)) return this.forget(sessionId)
    this.#ledgers.set(sessionId, ledger)
    this.#persist(sessionId, ledger)
  }

  // 메모리의 기록이 기준이다. 저장은 세션마다 차례로 한다. 실패하면 알리고, 다음 쓰기가 최신 기록을 다시 쓴다.
  #persist(sessionId: string, ledger: Ledger | undefined): void {
    const key = SESSION_HOLD_KEY_PREFIX + sessionId
    const previous = this.#writes.get(sessionId) ?? Promise.resolve()
    const next = previous.then(() => ledger === undefined
      ? this.storage.remove(key)
      : this.storage.set(key, JSON.parse(JSON.stringify(ledger)))).catch(this.warn)
    this.#writes.set(sessionId, next)
    void next.then(() => {
      if (this.#writes.get(sessionId) === next) this.#writes.delete(sessionId)
    })
  }
}
