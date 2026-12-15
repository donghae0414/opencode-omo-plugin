import { describe, expect, test } from "bun:test"
import type { NoticeSpec } from "../../../src/memory/worker/notice-box"
import {
  renderKibitzerGateEntry,
  renderKibitzerNudgedEntry,
  renderKibitzerUnavailableEntry,
  type KibitzerGateRecord,
  type KibitzerUnavailableRecord,
} from "../../../src/memory/kibitzer/notice"

// 바꾼 점: senpi renderer는 TUI 상자를 돌려주고 omo 테스트는 그 상자를 그린 줄을 본다. 이 플러그인의 renderer는 `NoticeSpec`을 돌려준다.
// `draw`가 senpi 상자와 같은 순서로 줄을 만든다: 제목, why, extra 줄, 그리고 펼친 상태에서만 detail 줄. 검사하는 문구는 omo와 같다.
function draw(spec: NoticeSpec | undefined, expanded: boolean): { render(width: number): string[] } | undefined {
  if (spec === undefined) return undefined
  const lines = [
    spec.title,
    spec.why,
    ...(spec.extra ?? []).map((line) => line.text),
    ...(expanded && spec.expandedLine !== undefined ? [spec.expandedLine] : []),
  ]
  return { render: (_width: number) => lines }
}

function entry<T>(data: T): { readonly data: T } {
  return { data }
}

describe("kibitzer gate notice", () => {
  test("#given a dropped deadline gate record #when rendered #then nothing is drawn", () => {
    const record: KibitzerGateRecord = { version: 1, status: "dropped", cause: "deadline", candidateCount: 2 }
    expect(draw(renderKibitzerGateEntry(entry(record)), false)).toBeUndefined()
  })

  test("#given a skipped gate record #when rendered #then the why line names recalled memory candidates", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "skipped",
      cause: "quick_category_unavailable",
      candidateCount: 2,
      consecutiveFailures: 3,
    }
    const component = draw(renderKibitzerGateEntry(entry(record)), false)
    expect(component?.render(120).join("\n")).toContain(
      "Kibitzer could not judge the recalled memory candidates for the previous turn.",
    )
  })

  test("#given a failed gate record #when rendered #then the why line names recalled memory candidates", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "failed",
      cause: "child_failed",
      candidateCount: 2,
      consecutiveFailures: 3,
    }
    const component = draw(renderKibitzerGateEntry(entry(record)), false)
    expect(component?.render(120).join("\n")).toContain(
      "Kibitzer failed while judging the recalled memory candidates for the previous turn.",
    )
  })

  test("#given a persistent failed gate record #when rendered #then the notice gives an actionable settings hint", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "failed",
      cause: "child_failed",
      candidateCount: 2,
      consecutiveFailures: 3,
    }
    const component = draw(renderKibitzerGateEntry(entry(record)), false)
    expect(component?.render(120).join("\n")).toContain("check Kibitzer model/provider settings")
  })

  test("#given a resident sidecar gate record (wake number, no runId) #when rendered #then it draws the actionable notice without a run line", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "failed",
      cause: "child_failed_upstream",
      model: "omo-mock/mock-1",
      candidateCount: 2,
      reason: "503 overloaded",
      consecutiveFailures: 3,
      wake: 7,
    }
    const rendered = draw(renderKibitzerGateEntry(entry(record)), false)?.render(120).join("\n")
    expect(rendered).toContain("Kibitzer gate failed")
    expect(rendered).toContain("503 overloaded")
    expect(rendered).toContain("after 3 consecutive failures; check Kibitzer model/provider settings")
    expect(rendered).not.toContain("run ")
  })

  test("#given a stored one-shot gate record carrying a runId #when rendered by the resident renderer #then the run line still shows", () => {
    const legacy = {
      version: 1,
      status: "failed",
      cause: "child_failed",
      candidateCount: 1,
      reason: "broken",
      runId: "run-3",
      consecutiveFailures: 3,
    }
    const rendered = draw(renderKibitzerGateEntry(entry(legacy as KibitzerGateRecord)), false)
      ?.render(120)
      .join("\n")
    expect(rendered).toContain("run run-3")
    expect(rendered).toContain("after 3 consecutive failures")
  })

  test("#given a persistent failure record naming its model and recall category #when rendered #then it names both and the setting that fixes it", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "failed",
      cause: "child_failed",
      model: "devin/swe-2-low",
      category: "quick",
      candidateCount: 1,
      reason: "Devin stream error permission_denied: an internal error occurred",
      consecutiveFailures: 3,
      wake: 3,
    }
    const rendered = draw(renderKibitzerGateEntry(entry(record)), false)?.render(160).join("\n")
    expect(rendered).toContain('last failed model: devin/swe-2-low (memory recall category "quick")')
    expect(rendered).toContain(
      "after 3 consecutive failures; set categories.quick.model (or memory.recall.category) in omo.json to a model that answers",
    )
    expect(rendered).not.toContain("check Kibitzer model/provider settings")
  })

  test("#given a malformed stored category #when rendered #then the notice keeps the generic settings hint instead of a broken fix line", () => {
    for (const category of ["", "quick\nextra", "x".repeat(129), 42]) {
      const record = {
        version: 1,
        status: "failed",
        cause: "child_failed",
        model: "devin/swe-2-low",
        category,
        candidateCount: 1,
        consecutiveFailures: 3,
      }
      const rendered = draw(renderKibitzerGateEntry(entry(record as KibitzerGateRecord)), false)
        ?.render(160)
        .join("\n")
      expect(rendered).toContain("last failed model: devin/swe-2-low")
      expect(rendered).toContain("after 3 consecutive failures; check Kibitzer model/provider settings")
    }
  })

  test("#given a failed record below the notice threshold (an isolated failure) #when rendered #then nothing is drawn", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "failed",
      cause: "child_failed",
      candidateCount: 2,
      wake: 1,
    }
    expect(draw(renderKibitzerGateEntry(entry(record)), false)).toBeUndefined()
  })
})

describe("kibitzer nudged recollection", () => {
  test("#given a nudged record #when rendered #then the title is the single Kibitzer", () => {
    const component = draw(renderKibitzerNudgedEntry(entry({ version: 1, nudges: [{ path: "a.md", hint: "Use it." }], via: "steer" })), false)
    const rendered = component?.render(120).join("\n")
    expect(rendered).toContain("✦ Kibitzer !")
    expect(rendered).toContain("recalled memory: Use it.")
    expect(rendered).toContain("a.md")
  })

  test("#given a nudged record from an opener-era producer #when rendered #then the stored opener is ignored for the unified title", () => {
    const component = draw(renderKibitzerNudgedEntry(entry({ version: 1, nudges: [{ path: "a.md", hint: "Use it." }], via: "steer", opener: "Come to think of it —" })), false)
    const rendered = component?.render(120).join("\n")
    expect(rendered).toContain("✦ Kibitzer !")
    expect(rendered).not.toContain("Come to think of it")
    expect(rendered).toContain("recalled memory: Use it.")
  })

  test("#given an invalid stored opener #when rendered #then the notice still draws the unified title", () => {
    for (const opener of ["x".repeat(41), "Oh,\u001b[31m right —", "two\nlines —", 7, ""]) {
      const component = draw(renderKibitzerNudgedEntry(entry({ version: 1, nudges: [{ path: "a.md", hint: "Use it." }], opener })), false)
      const rendered = component?.render(120).join("\n")
      expect(rendered).toContain("✦ Kibitzer !")
      expect(rendered).toContain("recalled memory: Use it.")
    }
  })

  test("#given a second nudge #when rendered #then the extra hint continues the recollection", () => {
    const component = draw(renderKibitzerNudgedEntry(entry({
        version: 1,
        nudges: [
          { path: "a.md", hint: "Use it." },
          { path: "b.md", hint: "Also this." },
        ],
        via: "wake",
      })), false)
    const rendered = component?.render(120).join("\n")
    expect(rendered).toContain("recalled memory: Use it.")
    expect(rendered).toContain("recalled memory: Also this.")
  })

  test("#given any provenance #when rendered #then no provenance line is shown", () => {
    for (const via of ["steer", "wake", "prompt", "bogus"]) {
      const component = draw(renderKibitzerNudgedEntry(entry({ version: 1, nudges: [{ path: "a.md", hint: "Use it." }], via })), false)
      expect(component?.render(120).join("\n")).not.toContain("via ")
    }
  })

  test("#given an expanded nudged record #when rendered #then the stored-memory caveat is available", () => {
    const record = { version: 1, nudges: [{ path: "a.md", hint: "Use it." }] }
    expect(draw(renderKibitzerNudgedEntry(entry(record)), false)?.render(120).join("\n")).not.toContain(
      "not current state",
    )
    expect(draw(renderKibitzerNudgedEntry(entry(record)), true)?.render(120).join("\n")).toContain(
      "it is a hint, not current state",
    )
  })
})

describe("kibitzer unavailable notice", () => {
  test("#given a dead-chain record #when rendered #then a non-error notice names the category, the unconnected providers and both fixes", () => {
    const record: KibitzerUnavailableRecord = {
      version: 1,
      category: "quick",
      cause: "category_unavailable",
      missingProviders: ["chatgpt-subscription", "openai"],
    }
    const rendered = draw(renderKibitzerUnavailableEntry(entry(record)), false)?.render(120).join("\n")
    expect(rendered).toContain("⚠")
    expect(rendered).toContain("quick")
    expect(rendered).toContain("chatgpt-subscription")
    expect(rendered).toContain("/login")
    expect(rendered).toContain("memory.recall.category")
    expect(rendered).toContain("categories.quick.model")
    // Not a failure escalation: no gate framing, no streak language.
    expect(rendered).not.toContain("gate failed")
    expect(rendered).not.toContain("consecutive failures")
  })

  test("#given a beyond-category record #when rendered #then the notice explains the pinning refusal and points at the config fix", () => {
    const record: KibitzerUnavailableRecord = { version: 1, category: "quick", cause: "beyond_category" }
    const rendered = draw(renderKibitzerUnavailableEntry(entry(record)), false)?.render(120).join("\n")
    expect(rendered).toContain("⚠")
    expect(rendered).toContain("quick")
    expect(rendered).toContain("memory.recall.category")
  })

  test("#given a beyond-category record carrying the chain's providers #when rendered #then the /login fix names them", () => {
    const record: KibitzerUnavailableRecord = {
      version: 1,
      category: "quick",
      cause: "beyond_category",
      missingProviders: ["kimi-coding", "chatgpt-subscription"],
    }
    const rendered = draw(renderKibitzerUnavailableEntry(entry(record)), false)?.render(120).join("\n")
    expect(rendered).toContain("kimi-coding")
    expect(rendered).toContain("/login")
  })

  test("#given a malformed stored record #when rendered #then nothing is drawn", () => {
    for (const data of [
      undefined,
      null,
      "quick",
      { version: 2, category: "quick", cause: "category_unavailable" },
      { version: 1, cause: "category_unavailable" },
      { version: 1, category: "", cause: "category_unavailable" },
      { version: 1, category: "quick", cause: "start_failed" },
      { version: 1, category: "quick", cause: "category_unavailable", missingProviders: "openai" },
    ]) {
      expect(draw(renderKibitzerUnavailableEntry(entry(data)), false)).toBeUndefined()
    }
  })

  test("#given a stored record with overlong fields #when rendered #then the fields are bounded", () => {
    const record = {
      version: 1,
      category: "x".repeat(200),
      cause: "category_unavailable",
      missingProviders: ["p".repeat(200)],
    }
    const rendered = draw(renderKibitzerUnavailableEntry(entry(record)), false)?.render(120).join("\n")
    expect(rendered).toBeDefined()
    expect(rendered).not.toContain("x".repeat(200))
    expect(rendered).not.toContain("p".repeat(200))
  })
})

// Renderer cases moved from recall-notice.test.ts, where they stayed after the renderers moved here.

describe("renderKibitzerNudgedEntry", () => {
  test("#given malformed nudges #when rendered #then nothing is drawn", () => {
    expect(
      draw(renderKibitzerNudgedEntry({ data: { version: 1, nudges: [] } } as never), false),
    ).toBeUndefined()
    expect(
      draw(renderKibitzerNudgedEntry({ data: { version: 1, nudges: [{ path: "a", hint: 4 }] } } as never), false),
    ).toBeUndefined()
    expect(
      draw(renderKibitzerNudgedEntry({ data: null } as never), false),
    ).toBeUndefined()
  })

  test.each([
    "No stored memory clears the bar for this planning step; the transcript already contains the full methodology, QA approach, and rollout.",
    "This memory covers OAuth login prompts and remote-test helpers, not the goal continuation timer delay.",
  ])("#given a meta hint %s #when rendered #then nothing is drawn", (hint) => {
    const record = { version: 1, nudges: [{ path: "memory/a.md", hint }] }
    expect(
      draw(renderKibitzerNudgedEntry({ data: record } as never), false),
    ).toBeUndefined()
  })

  test.each([
    "The fix is on senpi main, not the extension.",
    "senpi monitors have a verified two-flag desync where registry.paused can remain set.",
    "The regression test does not cover Windows process cleanup.",
    "The outage is unrelated to the database migration.",
  ])("#given a factual hint %s #when rendered #then it remains renderable", (hint) => {
    const record = { version: 1, nudges: [{ path: "memory/a.md", hint }] }
    expect(
      draw(renderKibitzerNudgedEntry({ data: record } as never), false),
    ).toBeDefined()
  })

  test("#given a multiline hint #when rendered #then nothing is drawn", () => {
    const multiline = { version: 1, nudges: [{ path: "memory/a.md", hint: "first\nsecond" }] }
    expect(
      draw(renderKibitzerNudgedEntry({ data: multiline } as never), false),
    ).toBeUndefined()
  })

  test("#given a hint that normalizes to nothing or exceeds the gate budget #when rendered #then nothing is drawn", () => {
    const blank = { version: 1, nudges: [{ path: "memory/a.md", hint: "   \u001b[31m\t" }] }
    expect(
      draw(renderKibitzerNudgedEntry({ data: blank } as never), false),
    ).toBeUndefined()
    const overlong = { version: 1, nudges: [{ path: "memory/a.md", hint: "x".repeat(201) }] }
    expect(
      draw(renderKibitzerNudgedEntry({ data: overlong } as never), false),
    ).toBeUndefined()
    const atBudget = { version: 1, nudges: [{ path: "memory/a.md", hint: "y".repeat(200) }] }
    expect(
      draw(renderKibitzerNudgedEntry({ data: atBudget } as never), false),
    ).toBeDefined()
  })
})

describe("renderKibitzerGateEntry", () => {
  test("#given a skipped gate #when rendered #then it uses the warning notice", () => {
    const record: KibitzerGateRecord = {
      version: 1,
      status: "skipped",
      cause: "quick_category_unavailable",
      candidateCount: 2,
      consecutiveFailures: 3,
    }
    const component = draw(renderKibitzerGateEntry({ data: record } as never), false)
    expect(component).toBeDefined()
    expect(component!.render(120).join("\\n")).toContain("Kibitzer gate skipped")
  })

  test("#given a null or count-malformed gate record #when rendered #then nothing is drawn and nothing throws", () => {
    for (const data of [
      null,
      { version: 1, status: "skipped", cause: "x" },
      { version: 1, status: "skipped", cause: "x", candidateCount: "2" },
      { version: 1, status: "skipped", cause: "x", candidateCount: Number.NaN },
      { version: 1, status: "skipped", cause: "x", candidateCount: Number.POSITIVE_INFINITY },
      { version: 1, status: "skipped", cause: "x", candidateCount: 1.5 },
      { version: 1, status: "failed", cause: "x", candidateCount: -1 },
    ]) {
      expect(() => draw(renderKibitzerGateEntry({ data } as never), false)).not.toThrow()
      expect(draw(renderKibitzerGateEntry({ data } as never), false)).toBeUndefined()
    }
  })
})

describe("renderKibitzerGateEntry reason and runId", () => {
  const renderGate = (data: unknown, width = 120): string => {
    const component = draw(renderKibitzerGateEntry({ data } as never), false)
    expect(component).toBeDefined()
    return component!.render(width).join("\n")
  }

  test("#given a failed gate with a valid reason and runId #when rendered #then the dim reason and run lines follow the title", () => {
    const output = renderGate({
      version: 1,
      status: "failed",
      cause: "child_failed",
      reason: "provider failed",
      runId: "run-123",
      candidateCount: 2,
      consecutiveFailures: 3,
    })
    expect(output).toContain("Kibitzer gate failed")
    expect(output).toContain("provider failed")
    expect(output).toContain("run run-123")
  })

  test("#given a failed gate whose reason is multiline, overlong or secret-like #when rendered #then the notice is drawn without the reason line", () => {
    for (const [reason, fragment] of [
      ["line1\nline2", "line1"],
      ["x".repeat(161), "x".repeat(161)],
      ["Authorization: Bearer sk-live-abcdefghijklmnop", "Bearer"],
    ] as const) {
      const output = renderGate({
        version: 1,
        status: "failed",
        cause: "child_failed",
        reason,
        candidateCount: 2,
        consecutiveFailures: 3,
      })
      expect(output).toContain("Kibitzer gate failed")
      expect(output).not.toContain(fragment)
    }
  })

  test("#given a persistent skipped gate record without reason #when rendered #then the output includes the actionable settings hint", () => {
    const component = draw(renderKibitzerGateEntry({
        data: {
          version: 1,
          status: "skipped",
          cause: "quick_category_unavailable",
          candidateCount: 2,
          consecutiveFailures: 3,
        },
      } as never), false)
    const output = component?.render(120).join("\n")
    expect(output).toContain("Kibitzer gate skipped")
    expect(output).toContain("check Kibitzer model/provider settings")
  })

  test("#given a failed gate with an invalid reason but a valid runId #when rendered #then the title and the run line are drawn and the reason line is absent", () => {
    const output = renderGate({
      version: 1,
      status: "failed",
      cause: "child_failed",
      reason: "line1\nline2",
      runId: "safe-123",
      candidateCount: 1,
      consecutiveFailures: 3,
    })
    expect(output).toContain("Kibitzer gate failed")
    expect(output).toContain("run safe-123")
    expect(output).not.toContain("line1")
  })

  test("#given a reason of exactly 160 characters and one of 161 #when rendered #then the first is drawn and the second is omitted", () => {
    const exact = "x".repeat(160)
    expect(
      renderGate(
        {
          version: 1,
          status: "failed",
          cause: "child_failed",
          reason: exact,
          candidateCount: 1,
          consecutiveFailures: 3,
        },
        300,
      ),
    ).toContain(exact)
    expect(
      renderGate(
        {
          version: 1,
          status: "failed",
          cause: "child_failed",
          reason: "x".repeat(161),
          candidateCount: 1,
          consecutiveFailures: 3,
        },
        300,
      ),
    ).not.toContain("x".repeat(161))
  })

  test("#given a reason containing CR/LF or a bearer token #when rendered #then the line is omitted while the title remains", () => {
    for (const reason of ["line1\r\nline2", "Authorization: Bearer sk-live-abcdefghijklmnop"]) {
      const output = renderGate({
        version: 1,
        status: "failed",
        cause: "child_failed",
        reason,
        candidateCount: 1,
        consecutiveFailures: 3,
      })
      expect(output).toContain("Kibitzer gate failed")
      expect(output).not.toContain("line1")
      expect(output).not.toContain("Bearer")
    }
  })
})
