# ulw_loop

omo의 ulw-loop 엔진을 `ulw_loop` 도구 하나로 제공합니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 도구

- `ulw_loop` 도구는 `operation`과 `args`를 받습니다.
- 결과는 omo SDK와 같은 `{ ok, operation, result, nextActions }` 형식입니다.
- 에이전트는 도구를 직접 호출할 수 있습니다. Code Mode `execute` 스크립트에서도 호출할 수 있습니다.
- `checkpoint`는 세션의 목표에서 driver goal을 가져옵니다. [목표](../goal/README.md)를 참고합니다.
- 이 도구로 모든 루프 단계를 실행하는 스킬은 번들 스킬 `ulw-loop`입니다. [번들 스킬](../../skills/README.md)을 참고합니다.

## 저장 위치

- 세션마다 계획은 `.opencode-omo/ulw-loop/<session>/`에 있습니다.
- 세션마다 증거는 `.opencode-omo/evidence/ulw/<session>/`에 있습니다.

## 증거 정리

세션이 시작하면, 플러그인은 `.opencode-omo/evidence/`에서 30일보다 오래된 증거 폴더를 지웁니다. omo와 같습니다. 기간은 `evidence_retention_days`로 정합니다(아래 설정 참고).

## 계속 진행 메시지와 리마인더

- 턴이 끝날 때 세션의 계획에 끝나지 않은 목표가 있으면, 플러그인은 omo의 ulw-loop 계속 진행 메시지를 보냅니다.
- 연속으로 최대 8번 보냅니다.
- 세션의 `task` 자식 세션이 실행 중이면 보내지 않습니다.
- 세션이 실행 중일 때 사용자가 보낸 프롬프트는 omo의 ulw-loop 리마인더를 받습니다.
- 계획과 목표가 둘 다 활성이면, 프롬프트 아래 상태 줄에 `⚡ <spinner> ultraworking`이 나옵니다.
- [ulw-execute 계속 진행](../ulw-execute/README.md)이 작업을 이어가는 동안에는 ulw-loop 계속 진행 메시지가 꺼집니다.

## 설정

| 키 | 기본값 | 효과 |
|----|--------|------|
| `ulw_loop` | `true` | omo의 `omo-senpi-ulw-loop-disabled`입니다. `false`는 ulw-loop 계속 진행 메시지, ulw-loop 프롬프트 리마인더, `ultraworking` 상태 줄을 끕니다. `ulw_loop` 도구는 그대로 있습니다. |
| `evidence_retention_days` | `30` | omo의 `evidence.retention_days`입니다. 세션이 시작하면, `.opencode-omo/evidence/`의 폴더(와 `.opencode-omo/evidence/ulw/`의 각 세션 폴더) 중 가장 새 파일이 이 값보다 오래된 폴더를 지웁니다. 정리는 서버 프로세스 하나에서 디렉터리마다 한 번 실행합니다. 자식 세션에서는 실행하지 않습니다. 링크는 링크로 지웁니다. 링크를 따라가지 않습니다. 홈 디렉터리의 세션은 아무것도 지우지 않습니다. omo의 `.omo/evidence/`는 절대 건드리지 않습니다. `0`은 정리를 끕니다. 잘못된 값은 보고 없이 정리를 끕니다. omo도 설정을 읽지 못하면 정리를 건너뛰기 때문입니다. |

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다.
