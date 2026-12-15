// omo 원본 omo-senpi `components/memory/commands/search.test.ts`(oh-my-openagent 2253abb938)를 이식했다. 여섯 시험의 기대값은 같다.
// 바꾼 점: senpi 세션 JSONL 파일 대신 가짜 opencode 서버의 세션과 메시지를 쓴다(`--include-hidden`의 hidden은 `.archived` 대신 `time.archived`).
// 알림은 `notices`에, 명령 오류는 결과의 `error`에 있다. 내부 작업 세션 제외, provider 오류 구분, 묶이지 않은 세션 시험을 더했다.
// TUI가 결과 목록을 스크롤 패널로 보이게 하는 `kind` 표시의 시험도 더했다(오너 결정 Q10).
import { describe, expect, test } from "bun:test"
import type { Notice } from "../../../src/goal/notice.ts"
import { internalSessionMetadata } from "../../../src/internal-session.ts"
import { OpencodeSessionProvider } from "../../../src/memory/core/search/opencode-session-provider"
import type { TranscriptProvider } from "../../../src/memory/core/search/engine"
import { runSearch } from "../../../src/memory/commands/search.ts"
import type { MemoryCommandDeps } from "../../../src/memory/commands/shared.ts"
import { readSettings } from "../../../src/options.ts"
import { createFakeServerContext, type SessionInfo } from "../../helpers/fake-context.ts"

const SESSION = "search-command-session"

function session(id: string, updated: number, extra: Readonly<Record<string, unknown>> = {}): SessionInfo {
  return { id, title: id, time: { created: updated, updated, busy: updated, idle: updated }, ...extra } as unknown as SessionInfo
}

type Message = { readonly id: string; readonly role: "user" | "assistant"; readonly text: string; readonly timestamp: string }

function addSession(host: ReturnType<typeof createFakeServerContext>, id: string, messages: readonly Message[], extra: Readonly<Record<string, unknown>> = {}): void {
  host.setSession(id, session(id, Date.parse(messages[0]!.timestamp), extra))
  host.setMessages(id, messages.map((message) => message.role === "user"
    ? { id: message.id, type: "user", text: message.text, time: { created: Date.parse(message.timestamp) } }
    : { id: message.id, type: "assistant", content: [{ type: "text", text: message.text }], time: { created: Date.parse(message.timestamp) } }) as never)
}

function setup(transcripts?: () => Promise<TranscriptProvider>) {
  const host = createFakeServerContext()
  addSession(host, "sess-a", [
    { id: "msg-1", role: "user", text: "how do I run the linter before committing", timestamp: "2026-08-01T10:00:01.000Z" },
    { id: "msg-2", role: "assistant", text: "run bun run lint first, then commit", timestamp: "2026-08-01T10:00:02.000Z" },
  ])
  addSession(host, "sess-b", [{ id: "msg-9", role: "user", text: "tabs versus spaces preference", timestamp: "2026-08-02T09:00:00.000Z" }])
  addSession(host, "sess-hidden", [{ id: "msg-h", role: "user", text: "linter notes from a hidden session", timestamp: "2026-08-03T09:00:00.000Z" }],
    { time: { created: 1, updated: 2, archived: 2 } })
  addSession(host, "sess-internal", [{ id: "msg-i", role: "user", text: "linter notes from a kibitzer session", timestamp: "2026-08-03T10:00:00.000Z" }],
    { metadata: internalSessionMetadata("memory-kibitzer") })
  const notices: Notice[] = []
  const warnings: unknown[] = []
  const deps: MemoryCommandDeps = {
    settings: readSettings({ memory: {} }, (problem) => { throw new Error(problem) }).memory,
    // 묶이지 않은 세션이다. /search는 identity와 무관하므로 이래도 동작해야 한다.
    sessions: { get: async () => undefined },
    session: createFakeServerContext().context.session,
    notify: async (_sessionID, notice) => void notices.push(notice),
    bustPromptCache: () => {},
    transcripts: {
      load: transcripts ?? (() => OpencodeSessionProvider.load(host.context.session)),
      warn: (error) => void warnings.push(error),
    },
  }
  return { host, deps, notices, warnings }
}

async function invoke(harness: ReturnType<typeof setup>, args: string): Promise<{ readonly text: string; readonly level: "info" | "error" }> {
  return runSearch(harness.deps, SESSION, args).then(
    () => ({ text: harness.notices.at(-1)?.message ?? "", level: "info" as const }),
    (error: unknown) => ({ text: error instanceof Error ? error.message : String(error), level: "error" as const }),
  )
}

describe("/search", () => {
  test("#given sessions #when queried #then numbered results carry session id, date, role, snippet, and entry id", async () => {
    const harness = setup()

    const result = await invoke(harness, "linter")

    expect(result.text).toContain("1. session sess-a · 2026-08-01T10:00:01.000Z · user")
    expect(result.text).toContain("**linter**")
    expect(result.text).toContain("entry msg-1")
    expect(result.text).not.toContain("sess-hidden")
    expect(result.level).toBe("info")
    expect(harness.notices.at(-1)).toMatchObject({ variant: "info", title: "/search" })
  })

  test("#given a hidden session #when queried with --include-hidden #then hidden results appear", async () => {
    const result = await invoke(setup(), "linter --include-hidden")

    expect(result.text).toContain("sess-hidden")
  })

  test("#given internal kibitzer sessions #when queried with --include-hidden #then they never appear", async () => {
    const harness = setup()

    const plain = await invoke(harness, "linter")
    const included = await invoke(harness, "linter --include-hidden")

    expect(plain.text).not.toContain("sess-internal")
    expect(included.text).toContain("sess-hidden")
    expect(included.text).not.toContain("sess-internal")
    expect(included.text).not.toContain("kibitzer session")
  })

  test("#given no matching documents #when queried #then a no-results message is returned", async () => {
    const result = await invoke(setup(), "zzzznotfound")

    expect(result.text).toContain('No matches for "zzzznotfound"')
    expect(result.level).toBe("info")
  })

  test("#given matches #when queried #then the result list notice carries the search marker", async () => {
    const harness = setup()

    await invoke(harness, "linter")

    expect(harness.notices.at(-1)).toMatchObject({ variant: "info", title: "/search", kind: "search" })
  })

  test("#given no matching documents #when queried #then the one-line notice carries no marker", async () => {
    const harness = setup()

    await invoke(harness, "zzzznotfound")

    expect(harness.notices.at(-1)).toStrictEqual({ variant: "info", title: "/search", message: 'No matches for "zzzznotfound".' })
  })

  test("#given an empty query #when invoked #then a usage error is returned", async () => {
    const result = await invoke(setup(), "  ")

    expect(result.text).toContain("usage: /search <query>")
    expect(result.level).toBe("error")
  })

  test("#given a provider that cannot read sessions #when invoked #then a provider error is returned and logged, not the directory text", async () => {
    const harness = setup(async () => { throw new Error("session.list failed") })

    const result = await invoke(harness, "linter")

    expect(result.level).toBe("error")
    expect(result.text).toContain("could not read opencode sessions: session.list failed")
    expect(result.text).not.toContain("sessions directory")
    expect(harness.warnings).toHaveLength(1)
  })

  test("#given a transcript carrying an aws key #when searched #then the rendered snippet masks the key", async () => {
    const harness = setup()
    addSession(harness.host, "sess-secret", [
      { id: "msg-s1", role: "user", text: "my key is AKIAABCDEFGHIJKLMNOP please store it", timestamp: "2026-08-04T10:00:00.000Z" },
    ])

    const result = await invoke(harness, "AKIAABCDEFGHIJKLMNOP")

    expect(result.text).not.toContain("AKIAABCDEFGHIJKLMNOP")
    expect(result.text).toContain("***")
  })

  test("#given a quoted phrase #when queried #then only messages with the whole phrase match and it is highlighted", async () => {
    const result = await invoke(setup(), '"run the linter"')

    expect(result.text).toContain("1 result")
    expect(result.text).toContain("**run the linter**")
  })
})
