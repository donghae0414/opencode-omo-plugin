// senpi omo-senpi `components/memory/worker/entry-renderers.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: NoticeSpec의 텍스트와 의미상 톤을 검사한다. TUI의 배경, 폭, ANSI 서식, 접힘 검사는 제외한다.
import { describe, expect, test } from "bun:test"

import { renderReflectionCompletionEntry, type ReflectionCompletionRecord } from "../../../src/memory/worker/completion"
import { renderReflectionHealthEntry, type ReflectionHealthEntry } from "../../../src/memory/worker/health-alert"
import type { ReflectionRecap } from "../../../src/memory/worker/reflection-recap"

function completion(over: Partial<ReflectionCompletionRecord> = {}): ReflectionCompletionRecord {
  return {
    schemaVersion: 1,
    runId: "reflection-run-2",
    identity: "project-a1b2c3d4",
    category: "quick",
    conversationIds: ["conversation-a"],
    trigger: "step-count",
    outcome: "merged",
    startedAt: "2026-08-13T09:00:00.000Z",
    finishedAt: "2026-08-13T09:01:12.000Z",
    delivery: { status: "consumed" },
    ...over,
  }
}

describe("memory reflection entry rendering", () => {
  test("#given a persisted enriched entry #building the notice #then the report and historical attribution appear in their respective fields", () => {
    const data: ReflectionCompletionRecord & { readonly recap: ReflectionRecap } = {
      ...completion(),
      recap: {
        schemaVersion: 1,
        key: "synthetic",
        identity: "project-a1b2c3d4",
        runId: "reflection-run-2",
        startedAt: "2026-08-13T09:00:00.000Z",
        finishedAt: "2026-08-13T09:01:12.000Z",
        conversationIds: ["conversation-a", "conversation-b"],
        mergedCommitSha: "a".repeat(40),
        filesChanged: 1,
        changedPaths: ["reference/synthetic.md"],
        report: {
          status: "available",
          text: "# RECAP_SENTINEL\n한국어\n- detail\nEXPANDED_ONLY\n",
          preview: "# RECAP_SENTINEL\n한국어\n- detail",
          sourceTruncated: true,
        },
      },
    }
    const notice = renderReflectionCompletionEntry({ data })
    expect(notice?.why).toContain("RECAP_SENTINEL")
    expect(JSON.stringify(notice)).not.toContain("EXPANDED_ONLY")
    expect(notice?.expandedLine).toContain("reference/synthetic.md")
    expect(notice?.expandedLine).toContain("conversation-b")
    expect(renderReflectionCompletionEntry({ data: { ...data, outcome: "failed" } })).toBeUndefined()
  })
  describe("#given a completed reflection", () => {
    test("#when the outcome merged #then it reads as a remembered notice in the memory accent", () => {
      const notice = renderReflectionCompletionEntry({ data: completion() })
      expect(notice).toEqual({
        title: "● Remembered · on reflection",
        tone: "accent",
        why: "Kept what this session taught.",
        extra: [],
        expandedLine: "from conversation-a",
      })
    })

    test("#when merge metadata is present #then the stats line is visible and dim", () => {
      const notice = renderReflectionCompletionEntry({
        data: completion({ filesChanged: 3, mergedCommitSha: "9f2c1ab7d3e4f5a6", durationMs: 72_000 }),
      })
      expect(notice).toMatchObject({
        title: "● Remembered · on reflection",
        tone: "accent",
        why: "Kept what this session taught.",
        extra: [{ text: "3 files changed · commit 9f2c1ab", tone: "dim" }],
      })
    })

    test("#when merge metadata is present #then expandedLine names the source conversation", () => {
      const notice = renderReflectionCompletionEntry({
        data: completion({ filesChanged: 3, mergedCommitSha: "9f2c1ab7d3e4f5a6", durationMs: 72_000 }),
      })
      expect(notice?.expandedLine).toBe("from conversation-a")
    })

    test("#when the report opens with the persona's summary item #then its first sentence is the why line", () => {
      const data: ReflectionCompletionRecord & { readonly recap: ReflectionRecap } = {
        ...completion(),
        recap: {
          schemaVersion: 1,
          key: "synthetic",
          identity: "project-a1b2c3d4",
          runId: "reflection-run-2",
          startedAt: "2026-08-13T09:00:00.000Z",
          finishedAt: "2026-08-13T09:01:12.000Z",
          conversationIds: ["conversation-a"],
          mergedCommitSha: "616af1ae9ca8b00bfbff798cff48047f79bc0c4a",
          filesChanged: 1,
          changedPaths: ["reference/tooling/staged-deletion-gates.md"],
          report: {
            status: "available",
            text: "1. **Summary**: Reviewed the captured step-count transcript for the browser-guidance migration. The durable learning was a verification pattern.\n2. **Memory changes**:\n   - Created `reference/tooling/staged-deletion-gates.md`\n",
            preview: "1. **Summary**: Reviewed the captured step-count transcript",
            sourceTruncated: false,
          },
        },
      }

      const notice = renderReflectionCompletionEntry({ data })
      expect(notice).toEqual({
        title: "● Remembered · on reflection",
        tone: "accent",
        why: "Reviewed the captured step-count transcript for the browser-guidance migration.",
        extra: [{ text: "1 file changed · commit 616af1a", tone: "dim" }],
        expandedLine: "reference/tooling/staged-deletion-gates.md · from conversation-a",
      })
    })

    test.each(["no_changes", "failed", "timed_out", "merge_conflict", "parent_dirty", "dirty_uncommitted"] as const)(
      "#when the outcome is %s #then nothing draws in the transcript",
      (outcome) => {
        const component = renderReflectionCompletionEntry({
          data: completion({ outcome, reason: "child_exit", detail: "merge refused", durationMs: 4300 }),
        })

        expect(component).toBeUndefined()
      },
    )

  })

  describe("#given a reflection failure streak", () => {
    const health: ReflectionHealthEntry = {
      schemaVersion: 1,
      identity: "project-a1b2c3d4",
      streak: 4,
      fingerprint: "child_exit:merge refused",
      lastReason: "child_exit",
      lastDetail: "merge refused",
      sinceISO: "2026-08-12T22:15:00.000Z",
      recommendation: "Commit or stash the memory worktree, then rerun /memory reflect.",
    }

    test("#when building the alert #then it is error toned and leads with the remediation", () => {
      const notice = renderReflectionHealthEntry({ data: health })
      expect(notice).toEqual({
        title: "✗ Memory reflection failing · 4 runs in a row",
        tone: "error",
        why: "Commit or stash the memory worktree, then rerun /memory reflect.",
        extra: [],
        expandedLine: "reason child_exit · merge refused · since 2026-08-12T22:15:00.000Z · identity project-a1b2c3d4",
      })
    })

    test("#when the recommendation is a fragment #then the why line is a full sentence", () => {
      const notice = renderReflectionHealthEntry({ data: { ...health, recommendation: "run /login <provider>" } })

      expect(notice?.why).toBe("Run /login <provider>.")
    })
  })

})
