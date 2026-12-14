// senpi omo-senpi `components/memory/receipts-port.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - facts 영수증과 공통 쓰기만 남긴다.
// - memory-core 의존성이 있는 경우 실제 모듈에서 가져온다.
import { appendMemoryReceiptOnce, type MemoryReceiptEvent, type MemoryReceiptInput } from "../core/receipts/receipts"

export interface MemoryReceiptsPort {
  append(runtimeDir: string, input: MemoryReceiptInput): Promise<boolean>
}

export const DEFAULT_RECEIPTS_PORT: MemoryReceiptsPort = { append: appendMemoryReceiptOnce }

export type ReceiptWarn = (message: string, fields: Readonly<Record<string, unknown>>) => void

interface ReceiptExtra {
  readonly sha?: string
  readonly reason?: string
  readonly detail?: string
}

/**
 * Writes one receipt after the durable artifact it describes. The artifact is the source of truth and
 * the receipt is the readable view, so a failed write is reported and never fails the run.
 */
export async function emitMemoryReceipt(
  runtimeDir: string,
  input: MemoryReceiptInput,
  port: MemoryReceiptsPort = DEFAULT_RECEIPTS_PORT,
  warn?: ReceiptWarn,
): Promise<void> {
  try {
    await port.append(runtimeDir, input)
  } catch (error) {
    warn?.("memory receipt write failed; the run's own artifact still records its outcome", {
      kind: input.kind,
      event: input.event,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

export function factsReceipt(batchId: string, event: MemoryReceiptEvent, extra: ReceiptExtra = {}): MemoryReceiptInput {
  return { kind: "facts", batchId, trigger: "settle", event, ...defined(extra) }
}

function defined(extra: ReceiptExtra): ReceiptExtra {
  return {
    ...(extra.sha === undefined ? {} : { sha: extra.sha }),
    ...(extra.reason === undefined ? {} : { reason: extra.reason }),
    ...(extra.detail === undefined ? {} : { detail: extra.detail }),
  }
}
