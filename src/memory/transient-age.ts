// omo 원본 omo-senpi `components/memory/transient-age.ts`(oh-my-openagent ceec5ecc4b, omo #7765, #8412)를 그대로 옮겼다.
// 디렉터리 자신의 mtime은 바로 아래 항목만 따라간다. 그래서 트리를 걷되 깊이와 항목 수를 제한한다(sweep은 실제 memory를 걷지
// 않아야 한다). 판정에는 cutoff보다 새로운 mtime 하나만 필요하므로, 트리가 활성임을 보이는 첫 항목에서 멈춘다.
import { join } from "node:path"
import { readdir, stat } from "./core/fs/resilient"

/** 여섯 단계면 실행 루트의 transcript 잎(`agents/<id>/runtime/transcripts/<session>/*`)에 닿는다. */
export const MAX_AGE_DEPTH = 6
export const MAX_AGE_ENTRIES = 512

export interface AgeProbeEntry {
  readonly name: string
  readonly directory: boolean
}

export interface AgeProbeFs {
  list(path: string): Promise<readonly AgeProbeEntry[]>
  mtimeMs(path: string): Promise<number | undefined>
}

/**
 * - active: cutoff보다 새로운 mtime이 있다.
 * - idle: 읽을 수 있는 mtime이 모두 cutoff와 같거나 이전이다.
 * - unknown: 제한된 걷기에서 읽을 수 있는 mtime이 없었다. 없는 루트가 이 값이다.
 */
export type TreeActivity = "active" | "idle" | "unknown"

export const nodeAgeProbeFs: AgeProbeFs = {
  async list(path: string): Promise<readonly AgeProbeEntry[]> {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
  },
  async mtimeMs(path: string): Promise<number | undefined> {
    try {
      return (await stat(path)).mtimeMs
    } catch {
      return undefined
    }
  },
}

export async function probeTreeActivity(
  root: string,
  cutoffMs: number,
  depth: number = MAX_AGE_DEPTH,
  fs: AgeProbeFs = nodeAgeProbeFs,
): Promise<TreeActivity> {
  const rootMtime = await fs.mtimeMs(root)
  if (rootMtime !== undefined && rootMtime > cutoffMs) return "active"
  let dated = rootMtime !== undefined
  let budget = MAX_AGE_ENTRIES
  const pending: Array<{ readonly path: string; readonly depth: number }> = [{ path: root, depth }]
  while (pending.length > 0 && budget > 0) {
    const current = pending.pop()
    if (current === undefined) break
    let entries: readonly AgeProbeEntry[]
    try {
      entries = await fs.list(current.path)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (budget <= 0) break
      budget -= 1
      const child = join(current.path, entry.name)
      const stamp = await fs.mtimeMs(child)
      if (stamp !== undefined) {
        if (stamp > cutoffMs) return "active"
        dated = true
      }
      if (entry.directory && current.depth > 1) pending.push({ path: child, depth: current.depth - 1 })
    }
  }
  return dated ? "idle" : "unknown"
}
