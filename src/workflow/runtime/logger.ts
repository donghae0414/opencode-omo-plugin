export type ComponentLogger = {
  readonly info: (message: string, context?: Readonly<Record<string, unknown>>) => void
  readonly warn: (message: string, context?: Readonly<Record<string, unknown>>) => void
  readonly error: (message: string, context?: Readonly<Record<string, unknown>>) => void
}
