// senpi builtin/loop-guard/notice.ts와 renderer.ts(fd94da8ccd)에서 옮겼다. 모델이 받는 텍스트는 원본과 같다.
// 수정: senpi 렌더러는 알림 상자에 제목, 이유, 펼친 줄을 그린다. opencode TUI는 synthetic 메시지의 `description` 한 줄만
// 보인다. 그래서 렌더러 제목만 `description`으로 쓴다.

import type { LoopGuardDetection } from "./detectors.ts"

const POLLING_TOOL_NAMES = new Set(["bash_output", "task_output"])

/** senpi agent 코어가 끊긴 턴의 호출에 주는 결과 텍스트이다(`createErrorToolResult("Operation aborted")`). */
export const LOOP_GUARD_ABORTED_CALL = "Operation aborted"

export function buildLoopGuardBlockReason(toolName: string, blockedCallCount: number): string {
  const recovery = POLLING_TOOL_NAMES.has(toolName)
    ? "Stop polling this target. If you need to wait for a change, arm a monitor or rely on a completion notification when this mode supports it; otherwise re-plan or choose a different tool."
    : "Reuse the existing result, stop repeating this call, and re-plan from the current goal or choose a different tool."
  return [
    `Loop guard blocked repeated call ${blockedCallCount} to \`${toolName}\` with arguments that already triggered two identical-call warnings.`,
    recovery,
  ].join(" ")
}

export function buildLoopGuardHardStopWarning(toolName: string, blockedCallCount: number): string {
  return `Loop guard interrupted the turn after blocking ${blockedCallCount} repeated calls to ${toolName}.`
}

export function buildLoopGuardHardStopSteer(toolName: string): string {
  return [
    `The loop guard stopped the previous turn because you kept calling \`${toolName}\` with arguments that had already been blocked.`,
    "Do not repeat that call. Re-plan from the current goal and use a different tool or deliberately changed arguments.",
  ].join(" ")
}

export function buildLoopGuardReminder(detection: LoopGuardDetection): string {
  switch (detection.kind) {
    case "identical": {
      const { toolName, count } = detection
      return [
        `<system-reminder>`,
        `LOOP GUARD - IDENTICAL TOOL CALLS: you called \`${toolName}\` ${count} times in a row with the EXACT same arguments. This is the tool-call stream, not consecutive text - another tool ran between these calls and it changed nothing about your plan. Re-issuing the same call returns the same result. Snap out of it:`,
        `- reuse the result you already received from this exact call;`,
        `- if you were re-checking for new output or state, switch to the monitor/watch tool or change one parameter deliberately (filter, offset, query);`,
        `- if nothing is actually changing, stop calling this tool, state what is blocking you, and try a different tool or ask the user.`,
        `Do not call \`${toolName}\` again with identical arguments.`,
        `</system-reminder>`,
      ].join("\n")
    }
    case "similar": {
      const { toolName, count, similarity } = detection
      const percent = Math.round(similarity * 100)
      return [
        `<system-reminder>`,
        `LOOP GUARD - NEAR-IDENTICAL TOOL CALLS: your last ${count} calls to \`${toolName}\` had arguments about ${percent}% identical (bigram similarity over canonical args). This may be legitimate batch work - or it may be a lazy loop that only LOOKS like progress. Attention check:`,
        `- if these calls target genuinely different inputs (distinct files, queries, offsets), continue deliberately - but consider batching or widening the scope instead of one call per tiny variation;`,
        `- if you are scanning output incrementally (reads, peeks, polls), widen the window once or use the monitor/watch tool rather than nudging parameters;`,
        `- if the results keep saying the same thing, change strategy now - a different tool, a wider query, or asking the user beats a sixth near-copy.`,
        `</system-reminder>`,
      ].join("\n")
    }
    case "cycle": {
      const { period, count, cycleTools } = detection
      const pattern = cycleTools.join(" -> ")
      return [
        `<system-reminder>`,
        `LOOP GUARD - REPEATING TOOL-CALL PATTERN: your recent tool calls repeat the cycle [${pattern}] ${count} times (period ${period}), with other calls possibly interleaved between repetitions. A fixed rotation usually means waiting, guessing, or searching without a discriminator:`,
        `- if this is a wait/poll rotation (spawn then peek, write then check), replace the rotation with the monitor/watch tool and react to the decisive event instead;`,
        `- if this is a search rotation, change ONE axis decisively: broader query, different tool, or a different source - repeating the same rotation at the same parameters will not find new information;`,
        `- if the cycle is genuinely progressing (each rotation moves distinct work forward), keep going - but say what each rotation accomplished so the next rotation can end.`,
        `</system-reminder>`,
      ].join("\n")
    }
  }
}

/** senpi 알림 렌더러의 제목 줄이다. TUI에 보이는 `description`이 된다. */
export function noticeTitle(detection: LoopGuardDetection): string {
  switch (detection.kind) {
    case "identical":
      return `⚠ Loop guard · identical calls ×${detection.count} (${detection.toolName})`
    case "similar":
      return `⚠ Loop guard · near-identical calls ×${detection.count} (${detection.toolName})`
    case "cycle":
      return `⚠ Loop guard · repeating pattern ×${detection.count} (period ${detection.period})`
  }
}

/** senpi escalation 렌더러의 제목 줄이다. */
export function escalationTitle(toolName: string): string {
  return `! Loop guard · turn interrupted (${toolName})`
}
