// opencode 2.5.1 실측: `opencode run --format json`은 모델 또는 인증 정보가 없으면 stdout에
// `provider.no-route` 오류를 한 줄 출력하고 종료 코드 1로 끝난다.
export function modelNoRoute(model: string): string {
  return JSON.stringify({
    type: "error",
    timestamp: 1_784_000_000_000,
    sessionID: "ses_model_miss_fixture",
    error: { type: "provider.no-route", message: `Model unavailable: ${model}` },
  }) + "\n"
}
