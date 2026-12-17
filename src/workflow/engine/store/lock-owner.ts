// omo packages/senpi-task/src/store/lock-owner.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진과 어댑터가 쓰는 선언만 옮겼다.
import { readFileSync } from "node:fs"
import { hostname } from "node:os"
import { getPidLiveness as pidLiveness, startIdentitiesConflict } from "../../../memory/core/locks/process-identity"

// omo platform/native-process.ts의 Linux 분기이다. 다른 플랫폼에서는 동기 FFI를 쓰지 않는다.
function linuxStatFields(pid: number): readonly string[] | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    return stat
      .slice(stat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/)
  } catch {
    return null
  }
}

function readProcessStartIdentity(pid: number): string | null {
  const ticks = process.platform === "linux" ? linuxStatFields(pid)?.[19] : undefined
  return ticks === undefined ? null : `linux-proc-start-ticks:${ticks}`
}

export interface LockOwner {
  readonly pid: number
  /** `unavailable` when the holder could not read its own start identity, or wrote a legacy lock. */
  readonly startIdentity: string
  /** undefined for a legacy lock (written before owners carried a host); it is this host's. */
  readonly hostname: string | undefined
  readonly token: string
}

const UNAVAILABLE = "unavailable"
const OWN_IDENTITY_RETRY_FIRST_MS = 1_000
const OWN_IDENTITY_RETRY_MAX_MS = 60_000

/**
 * This process's start identity: a success is kept for the process lifetime (a live pid is never
 * reused), a failed read is retried after a doubling backoff capped at one minute, so one transient
 * failure does not leave every later lock without the identity that lets others prove this holder dead.
 */
export function createOwnStartIdentity(read: () => string | null, now: () => number): () => string {
  let known: string | undefined
  let retryAt = 0
  let backoffMs = OWN_IDENTITY_RETRY_FIRST_MS
  return () => {
    if (known !== undefined) return known
    const at = now()
    if (at < retryAt) return UNAVAILABLE
    const identity = read()
    if (identity !== null) {
      known = identity
      return identity
    }
    retryAt = at + backoffMs
    backoffMs = Math.min(backoffMs * 2, OWN_IDENTITY_RETRY_MAX_MS)
    return UNAVAILABLE
  }
}

const ownStartIdentity = createOwnStartIdentity(() => readProcessStartIdentity(process.pid), Date.now)

/** The body a holder writes: `pid`, acquisition time and token first, as every earlier build wrote them. */
export function formatLockBody(token: string): string {
  return `${process.pid}\n${Date.now()}\n${token}\n${ownStartIdentity()}\n${hostname()}\n`
}

/** undefined when the body is not a complete lock (a holder that died between create and write). */
export function parseLockOwner(body: string): LockOwner | undefined {
  const lines = body.split("\n")
  const [pidText, acquiredAt, token, startIdentity, host] = lines
  if (pidText === undefined || !/^[1-9]\d*$/.test(pidText)) return undefined
  if (acquiredAt === undefined || !/^\d+$/.test(acquiredAt)) return undefined
  if (token === undefined || token.length === 0) return undefined
  // A legacy body ends after the token; anything else must carry both owner fields.
  const legacy = lines.length === 4 && lines[3] === ""
  if (legacy) return { pid: Number(pidText), startIdentity: UNAVAILABLE, hostname: undefined, token }
  if (startIdentity === undefined || startIdentity.length === 0 || host === undefined || host.length === 0)
    return undefined
  return { pid: Number(pidText), startIdentity, hostname: host, token }
}

export function isLockOwnerProvenDead(owner: LockOwner): boolean {
  if (owner.hostname !== undefined && owner.hostname !== hostname()) return false
  const liveness = pidLiveness(owner.pid)
  if (liveness === "dead") return true
  if (liveness === "unknown" || owner.startIdentity === UNAVAILABLE) return false
  const actual = readProcessStartIdentity(owner.pid)
  return actual !== null && startIdentitiesConflict(owner.startIdentity, actual)
}

// Identities from different readers (schemes) are never compared: a mismatch proves death, so an
// incomparable pair must read as "no conflict" and the owner keeps its lock.
