// omo packages/senpi-task/src/manager/names.ts (oh-my-openagent 26b30fd7af)에서 task 도구가 쓰는 선언만 옮겼다.
// 옮긴 선언의 본문은 바꾸지 않았다. 쓰지 않는 선언과 클래스 멤버(isAvailable, bind, release, releaseTask, 저장소별 registry)는 옮기지 않았다.

export type NameRegistration = {
  readonly name: string
  readonly warning?: string
}

// Unique-per-parent name registry. A collision keeps the requested stem and appends the lowest free
// numeric suffix (-2, -3, ...), returning a warning so the caller can surface the rename.
export class NameRegistry {
  readonly #byParent = new Map<string, Map<string, string | undefined>>()

  register(parentSessionId: string, requested: string | undefined, fallback?: string): NameRegistration {
    const taken = this.#byParent.get(parentSessionId) ?? new Map<string, string | undefined>()
    this.#byParent.set(parentSessionId, taken)

    const desired = normalize(requested) ?? normalize(fallback) ?? `task-${taken.size + 1}`
    if (!taken.has(desired)) {
      taken.set(desired, undefined)
      return { name: desired }
    }

    let suffix = 2
    while (taken.has(`${desired}-${suffix}`)) suffix += 1
    const resolved = `${desired}-${suffix}`
    taken.set(resolved, undefined)
    return { name: resolved, warning: `Task name "${desired}" already exists in this session; using "${resolved}".` }
  }
}

function normalize(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}
