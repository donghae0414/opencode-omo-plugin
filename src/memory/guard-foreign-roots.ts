// omo 원본 omo-senpi `components/memory/guard-foreign-roots.ts`(oh-my-openagent ceec5ecc4b)를 그대로 옮겼다.
import type * as nodePath from "node:path"

type PathApi = Pick<typeof nodePath, "isAbsolute" | "relative" | "resolve">

export type ForeignRootScan =
  | { readonly kind: "clear" }
  /** `area`에 호출한 쪽의 자기 루트가 아닌 항목이 있다. 그 항목 자체는 알리지 않는다. */
  | { readonly kind: "foreign"; readonly area: string }
  /** `area`를 없는 경로가 아닌 다른 이유로 읽지 못했다. 그래서 깨끗하다고 할 수 없다. */
  | { readonly kind: "unlisted"; readonly area: string }

/** 목록에 나온 디렉터리 항목 하나이다. 형식은 목록이 준 값이다(경로를 풀지 않음). */
export type AreaEntry = { readonly name: string; readonly isFile: boolean }

/**
 * 모든 memory 영역의 목록을 한 번씩 보고, 그 조상에서 시작한 걷기가 다른 identity에 닿을 수 있는지 정한다(omo #12301).
 * identity 루트는 디렉터리이므로 일반 파일(`.DS_Store`, `desktop.ini`)은 건너뛴다. 다른 항목은 자기 루트이거나 자기 루트를
 * 포함할 때만 자기 것이다. 아니면 형식(디렉터리, 링크, junction, 끊긴 링크, FIFO, 알 수 없음)과 상관없이 다른 identity이다.
 * 항목을 풀지 않으므로 자기 루트를 가리키는 링크도 다른 identity이다. 없는 영역에는 아무것도 없다. 다른 목록 오류는 막는 쪽이다.
 */
export function scanForeignRoots(
  areas: readonly string[],
  ownRoots: readonly string[],
  readEntries: (dir: string) => readonly AreaEntry[],
  path: PathApi,
): ForeignRootScan {
  for (const area of areas) {
    let entries: readonly AreaEntry[]
    try {
      entries = readEntries(area)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue
      return { kind: "unlisted", area }
    }
    const foreign = entries.some(
      (entry) => !entry.isFile && !ownRoots.some((own) => isWithin(path.resolve(area, entry.name), own, path)),
    )
    if (foreign) return { kind: "foreign", area }
  }
  return { kind: "clear" }
}

export function isWithin(root: string, target: string, path: PathApi): boolean {
  const rel = path.relative(root, target)
  // 맨 앞의 ".." 구성 요소만 루트 밖이다. 이름이 "..x"인 자식은 안이다(omo #15367).
  return rel === "" || (!/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel))
}
