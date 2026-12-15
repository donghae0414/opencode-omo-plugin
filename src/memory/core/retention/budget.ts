// senpi `memory-core/src/retention/budget.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - 플러그인 내부의 memory-core 모듈을 사용한다.
const RETENTION_STORES = [
  "runs",
  "completions",
  "reflection-sessions",
  "journals",
  "sidecars",
  "ledgers",
  "recall-runs",
] as const
export type RetentionStore = (typeof RETENTION_STORES)[number]

export interface RetentionCursor {
  readonly store: string
  readonly lastName?: string
}

export class PassBudget {
  private readonly startedAt: number
  private last: RetentionCursor | undefined
  stopped: RetentionCursor | undefined
  aborted = false
  private admittedAny = false

  constructor(
    private readonly now: () => number,
    private readonly budgetMs: number,
    private readonly signal: AbortSignal | undefined,
    private readonly resume: RetentionCursor | undefined,
  ) {
    this.startedAt = now()
  }

  skip(store: RetentionStore, name: string): boolean {
    if (this.resume === undefined) return false
    const resumeAt = RETENTION_STORES.indexOf(this.resume.store as RetentionStore)
    const here = RETENTION_STORES.indexOf(store)
    if (resumeAt < 0 || here > resumeAt) return false
    if (here < resumeAt) return true
    return this.resume.lastName !== undefined && name <= this.resume.lastName
  }

  admit(store: RetentionStore): boolean {
    if (!this.proceed(store)) return false
    if (this.admittedAny && this.now() - this.startedAt >= this.budgetMs) {
      this.stop(store)
      return false
    }
    this.admittedAny = true
    return true
  }

  proceed(store: RetentionStore): boolean {
    if (this.stopped !== undefined) return false
    if (this.signal?.aborted !== true) return true
    this.aborted = true
    this.stop(store)
    return false
  }

  private stop(store: RetentionStore): void {
    if (this.last !== undefined) this.stopped = this.last
    else if (
      this.resume !== undefined &&
      RETENTION_STORES.indexOf(this.resume.store as RetentionStore) >= RETENTION_STORES.indexOf(store)
    )
      this.stopped = this.resume
    else this.stopped = { store }
  }

  remainingMs(): number {
    return Math.max(0, this.budgetMs - (this.now() - this.startedAt))
  }

  done(store: RetentionStore, name: string): void {
    this.last = { store, lastName: name }
  }
}
