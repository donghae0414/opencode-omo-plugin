// senpi omo-senpi `components/memory/facts-in-process-launch.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 실행 포트에 모델, 도구와 취소를 전달하고 실행 디렉터리의 기록은 플러그인에서 관리한다.
// - senpi 세션, 대체 모델, 온보딩 텍스트와 단일 초과 입력은 쓰지 않는다.
// - 실행 중 오류가 나도 도구를 비활성화한다.
import { join } from "node:path"
import { serializeFactsPayload } from "../core/facts/payload-cap"
import { chmod, writeFile } from "../core/fs/resilient"
import { getProcessStartIdentity } from "../core/locks/process-identity"
import { createFactsAgreementTool } from "./facts-agreement-tool"
import { FACTS_AGREEMENTS_FILENAME } from "./facts-agreements"
import { createFactsRecordTool, payloadExchanges } from "./facts-record-tool"
import type { FactsExtractorRunnerOptions, FactsLaunchInput, FactsLaunchOutcome } from "./facts-runner-types"
import { updateRunLedger, writeRunJsonAtomic, type RunOutcome } from "../worker/run-artifacts"

type RunInput = Pick<FactsLaunchInput, "runId" | "runDir" | "payload" | "model" | "thinking" | "deadlineMs"> & {
  readonly signal: AbortSignal
  readonly launch: FactsExtractorRunnerOptions["launch"]
}

export async function launchFactsRun(input: RunInput): Promise<boolean> {
  const { runId, runDir, model, deadlineMs, signal } = input
  const payload = { ...input.payload, agreementEventVersion: 1 as const }
  const payloadText = serializeFactsPayload(payload)
  const payloadPath = join(runDir, "facts-payload.json")
  const extractionPath = join(runDir, "extraction.jsonl")
  const agreementsPath = payload.agreements === undefined ? undefined : join(runDir, FACTS_AGREEMENTS_FILENAME)
  const tool = createFactsRecordTool({ extractionPath, exchanges: payloadExchanges(payload) })
  const agreementTool = agreementsPath === undefined ? undefined : createFactsAgreementTool({
    extractionPath: agreementsPath,
    knownIds: new Set(payload.agreements?.map((item) => item.id)),
    payload,
  })
  const tools = agreementTool === undefined ? [tool] : [tool, agreementTool]
  const deactivate = (): void => {
    for (const record of tools) record.deactivate()
  }
  let cancel: (() => void) | undefined
  const abort = (): void => {
    deactivate()
    cancel?.()
  }
  const onCancel = (register: () => void): void => {
    cancel = register
    if (signal.aborted) register()
  }
  signal.addEventListener("abort", abort, { once: true })
  let result: FactsLaunchOutcome
  try {
    await chmod(payloadPath, 0o600).catch((error: unknown) => {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
    })
    await writeFile(payloadPath, payloadText, { encoding: "utf8", mode: 0o600 })
    await chmod(payloadPath, 0o400)
    await writeFile(extractionPath, "", { encoding: "utf8", mode: 0o600 })
    if (agreementsPath !== undefined) await writeFile(agreementsPath, "", { encoding: "utf8", mode: 0o600 })
    await updateRunLedger(join(runDir, "ledger.json"), {
      attempt: 1,
      model,
      pid: process.pid,
      processStart: await getProcessStartIdentity(process.pid),
      // childPid is intentionally absent: this run is owned by the parent process. Reconciliation
      // therefore treats a missing child identity as unknown liveness and abandons, not fails.
    })
    if (signal.aborted) return true
    result = await input.launch({
      runId, runDir, payload, payloadText, extractionPath, tools, model, deadlineMs, oversized: false, onCancel,
      ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
      ...(agreementsPath === undefined ? {} : { agreementsPath }),
    })
    if (signal.aborted || (result.status === "failed" && result.cause === "cancelled")) return true
    const timedOut = result.status === "failed" && result.cause === "deadline"
    const outcome: RunOutcome = {
      version: 1,
      runId,
      attempt: 1,
      finishedAt: new Date().toISOString(),
      childExit: { code: timedOut ? null : result.status === "completed" ? 0 : 1, signal: null },
      timedOut,
    }
    await writeRunJsonAtomic(join(runDir, "outcome.json"), outcome)
  } finally {
    deactivate()
    signal.removeEventListener("abort", abort)
  }
  if (result.status === "failed" && result.cause === "session_create_failed") {
    throw new Error(`No facts model candidate launched; tried: ${model}`)
  }
  return false
}
