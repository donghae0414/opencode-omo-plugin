// senpi omo-senpi `components/memory/soul-notice.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: TUI 컴포넌트 대신 NoticeSpec과 toast의 내용을 검사한다. TUI 배경, 패딩과 고정 보조 행 색은 제외했다.
import { describe, expect, test } from "bun:test"

import { noticeToast } from "../../src/memory/worker/notice-box.ts"

import { renderSoulUpdatedEntry } from "../../src/memory/soul-notice.ts"

const SOUL_COMMIT = {
  sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  subject: "rewrite my persona",
  affectedPaths: ["system/persona.md"],
}

function renderSoul(data: typeof SOUL_COMMIT) {
  const spec = renderSoulUpdatedEntry({ data })
  if (spec === undefined) throw new Error("expected soul notice")
  return spec
}

describe("renderSoulUpdatedEntry house notice contract", () => {
  test("#given a persona soul commit #when it renders collapsed #then it reads as remembering about myself and the why names the file", () => {
    // 실행
    const spec = renderSoul(SOUL_COMMIT)
    const toast = noticeToast(spec)

    // 확인
    expect(spec.title).toBe("● Remembered · about myself")
    expect(spec.why).toContain("system/persona.md")
    expect(toast.message).not.toContain(SOUL_COMMIT.sha)
  })

  test("#when it renders collapsed #then each affected path is a visible extra line and the detail is omitted", () => {
    // 실행
    const spec = renderSoul(SOUL_COMMIT)
    const toast = noticeToast(spec)

    // 확인
    expect(toast.title).toBe("● Remembered · about myself")
    expect(toast.message.split("\n")).toEqual(["The soul file system/persona.md changed.", "system/persona.md"])
    expect(toast.message).not.toContain(SOUL_COMMIT.sha)
    expect(toast.message).not.toContain(SOUL_COMMIT.subject)
  })

  test("#when it renders expanded #then the detail row carries the full sha and subject", () => {
    // 실행
    const spec = renderSoul(SOUL_COMMIT)

    // 확인
    expect(spec.expandedLine).toBe(`${SOUL_COMMIT.sha} · ${SOUL_COMMIT.subject}`)
    expect(spec.expandedLine).toContain(SOUL_COMMIT.sha)
  })

  test("#given persona and identity #when it renders #then the why names both soul files", () => {
    // 실행
    const spec = renderSoul({
      ...SOUL_COMMIT,
      affectedPaths: ["system/identity.md", "system/persona.md"],
    })

    // 확인
    expect(spec.why).toContain("system/persona.md")
    expect(spec.why).toContain("system/identity.md")
    expect(spec.extra?.map((line) => line.text)).toEqual(["system/identity.md", "system/persona.md"])
  })

  test("#given identity plus a non-soul path #when it renders #then the why names only the soul file", () => {
    // 실행
    const spec = renderSoul({
      ...SOUL_COMMIT,
      affectedPaths: ["system/identity.md", "reference/old-persona.md"],
    })

    // 확인
    expect(spec.why).toContain("system/identity.md")
    expect(spec.why).not.toContain("reference/old-persona.md")
    expect(spec.extra?.map((line) => line.text)).toEqual(["system/identity.md", "reference/old-persona.md"])
  })

  test("#when specified #then the title is accent and paths are dim", () => {
    const spec = renderSoul(SOUL_COMMIT)
    expect(spec.tone).toBe("accent")
    expect(spec.extra?.map((line) => line.tone)).toEqual(["dim"])
  })

  test("#given no record #when it renders #then it returns undefined", () => {
    expect(renderSoulUpdatedEntry({})).toBeUndefined()
  })
})
