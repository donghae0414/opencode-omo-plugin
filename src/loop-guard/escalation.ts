// senpi builtin/loop-guard/escalation.ts(fd94da8ccd)에서 옮겼다.
// 수정: senpi는 `tool_execution_start`에서 호출을 기록하고 `tool_call`에서 그 호출 ID로 결정을 찾는다. opencode는 두 단계가
// 같은 `execute.before` 훅에 있다. 그래서 호출 ID 표와 턴 끝 정리 대신 기록을 바로 넘긴다. 결정 규칙은 원본과 같다.

import type { LoopGuardDetection } from "./detectors.ts"
import { IDENTICAL_BLOCK_NOTICE_THRESHOLD, IDENTICAL_HARD_STOP_BLOCK_THRESHOLD } from "./policy.ts"
import type { ToolCallRecord } from "./tracker.ts"

export type IdenticalEscalationDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "block"; readonly toolName: string; readonly blockedCallCount: number }
  | {
    readonly kind: "hardStop"
    readonly toolName: string
    readonly blockedCallCount: number
    readonly announce: boolean
  }

interface IdenticalLoopEpisode {
  fingerprint: string
  toolName: string
  admittedNoticeCount: number
  activateBlockAfterAttempt: boolean
  blockActive: boolean
  blockedCallCount: number
  hardStopAnnounced: boolean
}

const ALLOW_DECISION = { kind: "allow" } as const

/**
 * 같은 호출 반복의 단계를 정한다. identical 리마인더가 두 번 받아들여진 뒤 다음 같은 호출은 한 번 더 실행되고,
 * 그 뒤의 같은 호출은 막힌다. 막힌 호출이 3개가 되면 턴을 끊는다(hardStop). 다른 호출이 오면 처음부터 다시 센다.
 */
export class IdenticalLoopEscalation {
  private episode: IdenticalLoopEpisode | undefined

  /** 새 호출을 본다. 진행 중인 반복과 다른 호출이면 반복을 지우고 true를 돌려준다. */
  observeAttempt(record: ToolCallRecord): boolean {
    const patternChanged = this.episode !== undefined && this.episode.fingerprint !== record.signature
    if (patternChanged) this.episode = undefined
    return patternChanged
  }

  observeNotice(detection: LoopGuardDetection): void {
    if (detection.kind !== "identical") return
    if (this.episode === undefined || this.episode.fingerprint !== detection.fingerprint) {
      this.episode = {
        fingerprint: detection.fingerprint,
        toolName: detection.toolName,
        admittedNoticeCount: 0,
        activateBlockAfterAttempt: false,
        blockActive: false,
        blockedCallCount: 0,
        hardStopAnnounced: false,
      }
    }
    this.episode.admittedNoticeCount++
    if (this.episode.admittedNoticeCount >= IDENTICAL_BLOCK_NOTICE_THRESHOLD) this.episode.activateBlockAfterAttempt = true
  }

  consumeToolCall(attempt: ToolCallRecord): IdenticalEscalationDecision {
    if (this.episode === undefined || this.episode.fingerprint !== attempt.signature) return ALLOW_DECISION
    if (!this.episode.blockActive) {
      if (this.episode.activateBlockAfterAttempt) {
        this.episode.activateBlockAfterAttempt = false
        this.episode.blockActive = true
      }
      return ALLOW_DECISION
    }
    this.episode.blockedCallCount++
    if (this.episode.blockedCallCount >= IDENTICAL_HARD_STOP_BLOCK_THRESHOLD) {
      const announce = !this.episode.hardStopAnnounced
      this.episode.hardStopAnnounced = true
      return { kind: "hardStop", toolName: this.episode.toolName, blockedCallCount: this.episode.blockedCallCount, announce }
    }
    return { kind: "block", toolName: this.episode.toolName, blockedCallCount: this.episode.blockedCallCount }
  }
}
