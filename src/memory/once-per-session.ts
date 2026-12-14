// senpi omo-senpi `components/task/usage-guidance.ts`의 `createOncePerSessionGuard`(oh-my-openagent ceec5ecc4b)를 이식했다. 코드는 원문과 같다.
export function createOncePerSessionGuard(): (sessionId: string) => boolean {
  const seen = new Set<string>()
  return (sessionId: string): boolean => {
    if (seen.has(sessionId)) return false
    seen.add(sessionId)
    return true
  }
}
