// omo 원본 omo-senpi `components/memory/transient-stranded.ts`(oh-my-openagent ceec5ecc4b, omo #8646)를 그대로 옮겼다.
import { basename, dirname, join } from "node:path"
import { existsSync, mkdir, readdir, rm, writeFile } from "./core/fs/resilient"
import type { TransientWarn } from "./transient-identity.ts"

/**
 * 옮길 수 없는(stranded) identity의 충돌은 끝난 상태이다. sweep은 있는 durable identity에 합치지 않는다. 그래서 한 번만 알리고
 * 그 뒤에는 세기만 한다. 알린 기록은 실행 안이 아니라 transient 영역의 이 점 이름 디렉터리에 둔다. sweep은 실행 루트 아래의
 * mtime으로 idle을 정하므로, 실행 안에 쓰면 실행이 활성으로 보여서 승격이 늦어진다. 점 이름 항목은 실행으로 보지 않는다.
 */
export const STRANDED_REPORTS_DIRNAME = ".stranded-reported"

const RECORD_SEPARATOR = "__"

/** 한 실행의 한 identity에 대한 기록이다: `<area>/.stranded-reported/<token>__<identity>`. */
export function strandedReportPath(runRoot: string, identity: string): string {
  return join(dirname(runRoot), STRANDED_REPORTS_DIRNAME, `${basename(runRoot)}${RECORD_SEPARATOR}${identity}`)
}

export async function reportStrandedOnce(input: {
  readonly from: string
  readonly to: string
  readonly record: string
  readonly warn?: TransientWarn
}): Promise<void> {
  if (existsSync(input.record)) return
  input.warn?.("omo-senpi memory transient run holds memory a durable identity already owns", {
    from: input.from,
    to: input.to,
    promotable: false,
    action: "merge or remove one of the two identity roots by hand; the sweep keeps both and reports this once",
  })
  try {
    await mkdir(dirname(input.record), { recursive: true })
    await writeFile(input.record, `${JSON.stringify({ from: input.from, to: input.to })}\n`)
  } catch (error) {
    input.warn?.("omo-senpi memory stranded-run report record write failed", {
      record: input.record,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 승격한 identity는 더 이상 stranded가 아니다. 그 기록도 지운다. */
export async function clearStrandedReport(record: string, warn?: TransientWarn): Promise<void> {
  try {
    await rm(record, { force: true })
  } catch (error) {
    warn?.("omo-senpi memory stranded-run report record cleanup failed", {
      record,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 없어진 실행(sweep이나 손으로 지움)의 기록을 지운다. */
export async function pruneStrandedReports(area: string, warn?: TransientWarn): Promise<void> {
  const reports = join(area, STRANDED_REPORTS_DIRNAME)
  let names: string[]
  try {
    names = await readdir(reports)
  } catch {
    return
  }
  for (const name of names) {
    const separator = name.indexOf(RECORD_SEPARATOR)
    if (separator <= 0 || existsSync(join(area, name.slice(0, separator)))) continue
    await clearStrandedReport(join(reports, name), warn)
  }
}
