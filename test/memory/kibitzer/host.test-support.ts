// 정규화한 사건과 내부 전달 계약을 검사한다. opencode 입력: packages/core/src/session/prompt.ts:42,
// 모델 문맥: packages/core/src/session/model-request.ts:640. 외부 세션을 깨우는 API는 사용하지 않는다.
import type { MemoryIdentityContext } from "../../../src/memory/context"
export type { MemoryIdentityContext }
export function createMemoryIdentityContext(input: Omit<MemoryIdentityContext, "durableRoot"> & { binding: unknown }): MemoryIdentityContext {
  return { ...input, durableRoot: input.identityPaths.root }
}
import { readSettings, type MemorySettings } from "../../../src/options"
import { createKibitzerEvents } from "../../../src/memory/kibitzer/hooks"
export const memorySettings = (overrides: Partial<MemorySettings> = {}) => ({ ...readSettings({}, () => {}).memory, ...overrides })
export const loadedMemoryConfig = (memory: MemorySettings) => ({ sources: [], config: { memory } })
export const beforeAgentStart = (prompt: string) => ({ type: "before_agent_start", prompt })
export const eventContext = (_entries: unknown[], sessionID: string) => ({ sessionID })
export class FakeExtensionAPI {
  private readonly bus = createKibitzerEvents()
  handlers: Array<{ event: string; options: unknown }> = []
  on(...args: Parameters<typeof this.bus.on>) {
    this.handlers.push({ event: args[0], options: args[2] })
    this.bus.on(...args)
  }
  emit = this.bus.emit
  async dispatch(event: string, payload: unknown, ctx: unknown) { return [await this.emit(event, payload, ctx)] }
  entries: {customType: string; data: unknown}[] = []
  messages: {message: {content: string}; options: unknown}[] = []
  appendEntry(customType: string, data: unknown) { this.entries.push({customType, data}) }
  sendMessage(message: {content: string}, options: unknown) { this.messages.push({message, options}) }
}
export { FakeExtensionAPI as MemoryFakeExtensionAPI }

// omo의 수동 대기열 단위 시험용이다. opencode에서는 열린 문맥 요청이 이 경계를 대신한다.
type Entry = { key: string; source: string; content: string; passive?: boolean; onFlushed?(): void }
export class IdleInjectionCoordinator {
  private queue = new Map<string, Entry>()
  constructor(private send: (entry: Entry) => void) {}
  pendingCount() { return this.queue.size }
  remove(key: string) { return this.queue.delete(key) }
  enqueue(entry: Entry) { this.queue.set(entry.key, entry) }
  flushOnIdle() {
    const entries = [...this.queue.values()]
    if (entries.every((entry) => entry.passive)) return 0
    this.queue.clear()
    this.send({ ...entries[0], content: entries.map((item) => item.content).join("\n") })
    for (const entry of entries) entry.onFlushed?.()
    return entries.length
  }
}
