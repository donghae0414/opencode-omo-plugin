// senpi model-core `runtime-fallback-error-shape.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 오류 메시지와 이름을 읽는 데 필요한 코드만 가져온다.
// - 주석을 한국어로 쓴다.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function getRecordValue(record: Record<string, unknown> | undefined, key: string): unknown {
  try {
    return record?.[key]
  } catch (cause) {
    // 입력의 Proxy 트랩이 속성 읽기 중에 오류를 던져도 이 함수 밖으로 전달하지 않는다.
    if (!(cause instanceof Error)) {
      void cause
    }
    return undefined
  }
}

function getNestedRecord(
  record: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  const value = getRecordValue(record, key)
  return isRecord(value) ? value : undefined
}

export function getRuntimeFallbackErrorMessage(error: unknown): string {
  if (!error) return ""
  if (typeof error === "string") return error.toLowerCase()

  if (!isRecord(error)) {
    try {
      return JSON.stringify(error).toLowerCase()
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error
      }
      return ""
    }
  }

  const data = getNestedRecord(error, "data")
  const nestedError = getNestedRecord(error, "error")
  const dataError = getNestedRecord(data, "error")
  const records = [data, nestedError, error, dataError].filter(
    (value): value is Record<string, unknown> => value !== undefined,
  )

  for (const record of records) {
    const message = getRecordValue(record, "message")
    if (typeof message === "string" && message.length > 0) {
      return message.toLowerCase()
    }
  }

  const name = getRecordValue(error, "name")
  if (typeof name === "string" && name.length > 0) {
    const nameColonMatch = name.match(/:\s*(.+)/)
    if (nameColonMatch) return nameColonMatch[1]?.trim().toLowerCase() ?? ""
  }

  try {
    return JSON.stringify(error).toLowerCase()
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error
    }
    return ""
  }
}

export function getRuntimeFallbackErrorName(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined

  const data = getNestedRecord(error, "data")
  const nestedError = getNestedRecord(error, "error")
  const dataError = getNestedRecord(data, "error")
  const records = [error, data, nestedError, dataError].filter(
    (value): value is Record<string, unknown> => value !== undefined,
  )

  for (const record of records) {
    const name = getRecordValue(record, "name")
    if (typeof name === "string" && name.length > 0) {
      return name
    }
  }

  return undefined
}
