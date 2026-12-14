// senpi omo-senpi `components/memory/bind-reconcile-log.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"

import { LockContentionError } from "../../src/memory/core/locks/acquire-core.ts"

import type { ComponentLogger } from "../../src/memory/component-logger.ts"
import { logBindReconcileFailure } from "../../src/memory/bind-reconcile-log.ts"

type LoggedCall = {
  readonly level: "info" | "warn" | "error"
  readonly message: string
  readonly details: unknown
}

function collectingLogger(): { readonly logger: ComponentLogger; readonly calls: LoggedCall[] } {
  const calls: LoggedCall[] = []
  return {
    logger: {
      info: (message, details) => calls.push({ level: "info", message, details }),
      warn: (message, details) => calls.push({ level: "warn", message, details }),
      error: (message, details) => calls.push({ level: "error", message, details }),
    },
    calls,
  }
}

describe("logBindReconcileFailure", () => {
  test("#given reflection lock contention #when bind-time reconcile fails #then it logs a recoverable skip", () => {
    const { logger, calls } = collectingLogger()
    logBindReconcileFailure(logger, new LockContentionError("/locks/reflection-scheduler.lock", null))
    expect(calls).toEqual([
      {
        level: "info",
        message: "memory bind-time reconcile skipped",
        details: {
          reason: "reflection lock contention",
          lockPath: "/locks/reflection-scheduler.lock",
        },
      },
    ])
  })

  test("#given the session was replaced mid-bind #when bind-time reconcile fails #then it logs a recoverable skip", () => {
    const { logger, calls } = collectingLogger()
    logBindReconcileFailure(
      logger,
      new Error(
        "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload().",
      ),
    )
    expect(calls).toEqual([
      {
        level: "info",
        message: "memory bind-time reconcile skipped",
        details: { reason: "session replaced before the bind completed" },
      },
    ])
  })

  test("#given an unexpected failure #when bind-time reconcile fails #then warn severity is kept", () => {
    const { logger, calls } = collectingLogger()
    logBindReconcileFailure(logger, new TypeError("boom"))
    expect(calls).toEqual([
      {
        level: "warn",
        message: "memory bind-time reconcile failed",
        details: { error: "TypeError: boom" },
      },
    ])
  })
})
