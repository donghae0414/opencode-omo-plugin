# 메모리

플러그인은 에이전트에게 senpi의 영구 메모리 코어를 줍니다. 전체 기능 목록과 설정은 [README](../../README.md)에 있습니다.

## 개요

메모리 코어는 세 부분입니다. 메모리 identity마다 markdown 노트의 git 저장소가 하나 있습니다. `memory` 도구가 이 저장소를 고칩니다. 노트는 시스템 프롬프트에 투영됩니다.

코드는 senpi memory-core의 이식입니다([NOTICE.md](../../NOTICE.md) 참고). 그래서 저장소 구조, 파일 형식, 도구 텍스트, 규칙이 senpi와 같습니다.

## 동작

- **위치.** 노트는 `~/.opencode-omo/memory/agents/<id>/repo`에 있습니다. 플러그인은 senpi의 `~/.omo/memory`를 읽거나 쓰지 않습니다. 첫 쓰기 전에는 디스크에 아무것도 만들지 않습니다.
- **identity.** `memory.agent: "auto"`이면, id는 세션 디렉터리 이름의 slug와 그 절대 경로 SHA-256의 처음 16진수 8자리입니다. 예: `my-app-1a2b3c4d`. `memory.auto_identity: "git"`이면, 연결된 모든 git worktree가 메인 체크아웃의 id를 씁니다. 다른 `memory.agent` 값은 이름 있는 identity입니다. 세션은 처음 묶인 identity를 유지합니다.
- **`memory` 도구.** 명령: `create`, `str_replace`, `insert`, `delete`, `rename`, `update_description`, `apply_patch`. 변경 하나는 git 커밋 하나입니다. 커밋에는 trailer `Omo-Writer`, `Omo-Session`, `Omo-Turn`, `Omo-Claim-Source`가 붙습니다. `source: "user"` 쓰기는 조건 하나를 만족할 때만 사용자 출처를 유지합니다. `user_quote`가 바로 앞 제안에 대한 사용자의 답 전체여야 합니다(`yes`나 `네` 같은 짧은 승인). 한 세션의 호출은 하나씩 실행합니다. 쓰기 잠금이 프로세스끼리 겹치지 않게 합니다.
- **오래된 읽기.** 에이전트가 `read`로 메모리 파일을 읽은 뒤 쓰기 전에 그 파일이 바뀌면, 쓰기는 `changed since your read`로 실패합니다.
- **투영.** 요청마다 시스템 파트 하나가 붙습니다. 이 파트에는 `system/` 아래 파일과 다른 파일의 목록이 있습니다. 세션은 첫 요청의 바이트를 다음 압축이나 `/recompile`까지 유지합니다. 그래서 쓰기는 프롬프트 캐시를 바꾸지 않습니다. 새 세션은 새 노트를 봅니다.
- **알림.** 다음 경우에 에이전트는 사용자의 다음 메시지와 함께 숨은 `<memory_notice>`를 받습니다.
  - 세션 프롬프트가 고정된 뒤 다른 작성자가 메모리를 바꾼 경우
  - 노트의 `expires` 시간이 지난 경우
  - 사용자의 메시지 `memory.nudge.every_user_turns`개가 메모리 저장 없이 온 경우

  압축 뒤에는 알림의 첫 줄이 에이전트에게 알립니다. 그 줄은 이전 메시지 몇 개가 라이브 컨텍스트에서 압축되어 빠졌는지 말합니다. senpi와 같습니다. 플러그인은 자기가 본 압축마다 유지 경계 앞의 메시지를 셉니다(recall이 꺼져 있어도 셉니다). 개수가 0이면 이 줄을 뺍니다. 플러그인이 세션의 압축을 보지 못했어도 뺍니다(예: 플러그인 이전의 세션, 또는 fork).
- **쓰기 줄과 읽기 줄.** 커밋되거나 거부된 `memory` 쓰기마다 TUI 토스트가 하나 나옵니다. 토스트는 senpi의 알림 텍스트를 씁니다. 예: `● Remembered · 2nd entry today`. 이 토스트를 끄려면 `memory.write_notice.enabled`를 `false`로 둡니다. 메모리 노트의 `read`가 성공하면, read 행 아래에 `↳ Loaded <path>` 줄이 붙습니다. Code Mode 스크립트 안에서는 TUI의 `execute` 행이 이 줄을 보여 주지 않습니다. 웹 앱과 데스크톱 앱은 보여 줍니다.

  아래는 TUI 화면입니다(`bun run qa:tui-memory`로 캡처했습니다). 쓰기 토스트, `session.verbosity: "high"`일 때의 read 행, Code Mode 스크립트 안의 read 순서입니다.

  <img src="../../docs/images/memory-write-toast.png" alt="토스트 Remembered, 2nd entry today: system/qa-build.md에 5줄 추가, system 3.4K 주입, 전체 8.1K, 파일 7개, 마지막 항목 방금" width="600">

  <img src="../../docs/images/memory-read-loaded.png" alt="행 Explored 1 read, 메모리 노트 system/qa-build.md의 Read, 그 아래 Loaded system/qa-build.md" width="568">

  <img src="../../docs/images/memory-read-codemode.png" alt="Code Mode 스크립트 안에서 노트 경로가 있는 execute 행과 read 행, Loaded 줄 없음" width="568">

- **권한.** 세션 디렉터리 밖의 파일에 대해 opencode는 `external_directory`를 확인하고 다음에 `read`를 확인합니다. 각 확인은 사용자의 권한 설정을 따릅니다(빈 `permission: {}`이면 `external_directory`는 이미 허용입니다). 플러그인은 한 경우만 바꿉니다. 세션 자신의 `read` 호출에 대한 확인이 `ask`를 돌려주고, 대상의 실제 경로가 세션에 묶인 메모리 저장소 안에 있으면, 플러그인은 `ask`를 `allow`로 바꿉니다. 저장소 안 폴더의 디렉터리 목록도 여기에 들어갑니다. senpi는 자기 메모리를 읽기 전에 묻지 않기 때문입니다.

  플러그인은 처음 확인할 때 저장소의 실제 경로를 고정합니다. 대상의 심볼릭 링크를 풉니다. 대상이 아직 없으면 가장 가까운 기존 부모의 링크를 풉니다. 다음은 `ask`로 남습니다: 저장소 밖으로 풀리는 대상, 깨진 링크, `.git` 폴더(senpi처럼 대소문자와 관계없음). `deny`, 다른 모든 도구(쓰기 포함), 다른 모든 경로는 사용자의 설정대로 남습니다.
- **합의.** `system/agreements.md`는 사용자와의 지속적인 작업 합의를 적은 장부입니다. 합의마다 깨진 횟수도 적습니다. 턴이 정상으로 끝나면, 플러그인은 대화의 새 부분을 큐에 넣습니다. `memory.facts.debounce_settles` 턴(`4`)마다 숨은 `memory-facts` 서브에이전트가 자식 세션에서 큐의 대화를 읽습니다. 서브에이전트는 오래 갈 사실과 정정을 `record_fact`와 `record_agreement`로 기록합니다. 플러그인은 그것을 커밋하고 자식 세션을 지웁니다.

  이름 있는 사람에 대한 사실은 그 사람의 기록으로 갑니다(`people/<slug>/card.md`와 `people/<slug>/observations.md`. 사용자 자신의 카드는 `system/human.md`입니다). 다른 사실은 `notes/facts/<YYYY-MM>.md`로 갑니다. `memory.people.enabled: false`이면 모든 사실이 `notes/facts/`로 갑니다. 추출기는 `memory.facts.model`을 씁니다. 없으면 `categories.quick` 모델을 씁니다. 그것도 없으면 세션의 모델을 씁니다.

  합의가 `memory.agreements.needs_human_threshold`번(`3`) 깨지면, 에이전트는 멈추고 사용자에게 물으라는 알림을 받습니다. TUI는 경고를 한 번 보여 줍니다. `/agreements`는 사용자의 합의를 보여 줍니다. `/agreements add [--project] <text>`는 사용자의 말로 합의 하나를 기록합니다. `/agreements ack <id>`는 그 횟수를 0으로 되돌립니다. `/agreements drop <id>`는 합의를 지웁니다. 출력은 TUI 알림입니다.
- **명령.** 출력은 TUI 알림입니다. 오류는 명령 오류로 보여 줍니다.

| 명령 | 하는 일 |
|---|---|
| `/memory [adopt \| doctor [--json] \| unlock <lock path> [--force]]` | 커밋된 노트를 보여 줍니다. 도구 밖에서 한 편집을 커밋합니다. 저장소를 검사합니다. 남은 git 잠금을 지웁니다 |
| `/memfs <status\|init\|sync\|repair\|reset\|backup\|restore\|diff\|tokens>` | 저장소를 살피고 관리합니다. `reset`에는 `--force`가 필요하고 먼저 백업을 씁니다. `restore`에는 백업 이름이 필요합니다 |
| `/memory-init` | 저장소를 만들고 에이전트에게 첫 노트를 쓰라고 합니다(senpi의 `/init`. opencode의 `/init`은 AGENTS.md를 씁니다) |
| `/remember <text>` | 에이전트에게 텍스트를 저장하라고 합니다 |
| `/recompile` | 다음 요청에서 프롬프트의 메모리 부분을 최신 노트로 다시 만듭니다 |
| `/memory-repository <set\|unset\|status\|push> [url]` | 푸시 전용 미러 remote를 설정합니다. 플러그인은 `push`와 `/memfs sync`에서만 푸시합니다. 커밋마다 푸시하지 않습니다 |
| `/facts [retry [--conversation <id>]]` | 사실 추출기의 큐와 실패를 보여 줍니다. 보류된 묶음을 다시 시도합니다 |
| `/sleeptime` | 해석된 reflection, nudge, facts, dream, people, soul 설정을 보여 줍니다 |
| `/reflect [--recent N \| --conversation <ids>] [focus]` | 백그라운드 reflection 실행을 지금 시작합니다 |
| `/dream [--auto \| --recent N \| --conversation <ids> \| --from transcript:<path>] [--to <doc>] [focus]` | 여러 대화를 합치는 백그라운드 dream 실행을 지금 시작합니다 |
| `/search <query> [--include-hidden]` | 지난 세션의 대화를 검색합니다. 결과에는 번호, 세션, 시간, 역할, 일치를 `**`로 감싼 발췌, 메시지 id가 있습니다. `--include-hidden`은 보관된 세션을 더합니다. 플러그인의 내부 세션은 나오지 않습니다. TUI에서는 결과 목록이 스크롤 패널로 열립니다. `memory.enabled: false`에서도 동작합니다 |
| `/people [<name>] [--all] [--ask "<question>"]` | 사람 명단과 관계 그래프를 보여 줍니다. 또는 한 사람의 카드와 관찰을 보여 줍니다(수준마다 최신 20개. `--all`은 모두). 또는 그 사람의 기록과 지난 대화로 질문 하나에 답합니다. 증거가 없으면 `--ask`는 모른다고 답합니다 |
| `/palace` | 세션 메모리의 비공개 HTML 뷰어를 만듭니다(핵심 노트, 다른 노트, 커밋 기록, reflection 실행, 사람). 위치는 `~/.opencode-omo/memory/agents/<id>/runtime/viewers/palace-<time>.html`(`0600`)입니다. 서버 로그에는 항상 경로가 남습니다. 서버 환경이 원격이 아니면(`TMUX`, `SSH_CONNECTION`, `SSH_TTY`, `SSH_CLIENT`가 없으면) 서버가 `open`, `start`, `xdg-open`으로 파일을 엽니다. 원격이거나 여는 프로그램이 실패하면 TUI가 경로를 보여 줍니다. 모델에는 아무것도 가지 않습니다 |
| `/doctor [--json] [--fix [--dry-run]]` | 메모리 상태 검사를 실행하고 스킬 파일에 없는 `name:`을 고칩니다. `--fix`는 살아 있는 실행이 잡지 않은 reflection 잠금을 풉니다. `--dry-run`은 풀 잠금만 보여 줍니다. 스킬 파일의 `name:` 수정은 omo처럼 그래도 씁니다 |

- **dream.** 플러그인은 다음 경우에도 dream을 시작합니다: 세션이 `memory.dream.idle_minutes` 동안 쉴 때, opencode 서버가 멈출 때, `system/` 노트가 `compile_warn_tokens`의 80%를 넘을 때. opencode 세션을 dream하려면 그 세션 ID를 줍니다: `/dream --conversation <session id>`. `--from transcript:<path>`는 senpi 세션 JSONL 파일만 받습니다. `opencode session export`의 JSON은 받지 않습니다.

- **사람.** `--ask`는 opencode가 플러그인에 주는 대화를 검색합니다. 압축된 세션에서는 마지막 압축 뒤의 메시지만 해당합니다.

- **recall.** `memory.recall.enabled`(기본값 켜짐)이면, 숨은 도우미 에이전트 kibitzer가 각 메인 세션을 따라 읽습니다. kibitzer는 해당하는 메모리 노트를 에이전트에게 알립니다. kibitzer는 메인 세션마다 내부 opencode 세션 하나에서 실행합니다(에이전트 `memory-kibitzer`, 부모 없음). 플러그인은 이 세션을 다른 플러그인과 `/search`에서 숨깁니다. 사용자가 메인 세션을 지우거나 서버를 멈추면 이 세션을 지웁니다.

  노트 색인에 아직 판단하지 않은 일치가 있으면, 사용자의 프롬프트나 도구 호출이 kibitzer를 깨웁니다. kibitzer는 자기 도구 다섯 개로 노트를 읽습니다. 힌트는 최대 `memory.recall.max_items`개만 받아들입니다. 받아들인 힌트는 숨은 `<recalled-memory>` 메시지로 에이전트에게 갑니다. 사용자의 다음 메시지와 함께 가거나, 실행 중인 턴의 다음 도구 결과 뒤에 갑니다. 힌트는 스스로 턴을 시작하지 않습니다. 압축은 아직 전달하지 않은 힌트를 버립니다.

  kibitzer의 모델은 카테고리 `memory.recall.category`(기본값 `quick`)에서 처음 연결된 모델입니다. 다른 설정(`max_items`, `event_caps`, `sidecar_max_tokens`, `max_concurrent_wakes`, `tool_budget`, `query_expansion`)과 그 기본값은 senpi와 같습니다. `memory.agents.<id>.recall`이 identity 하나에 대해 이 설정을 덮어씁니다.
- **recall 감사 파일.** 플러그인은 메인 세션마다 두 파일을 `~/.opencode-omo/memory/agents/<id>/recall/sidecars/<session>/`에 둡니다. `wakes.ndjson`에는 깨어남마다 한 줄이 있습니다(상태, 개수, 시간, 받아들인 힌트). `child.jsonl`에는 kibitzer의 대화 전체가 쓴 그대로 있습니다. senpi의 자식 세션 파일과 같습니다. 디렉터리는 비공개입니다(`0700`, 파일 `0600`). 각 파일은 1 MiB에서 더 자라지 않습니다. 살아 있는 세션이 갖지 않은 디렉터리는 7일 뒤에 지웁니다.

- **프로젝트 메모리.** 세션 디렉터리 안의 프로젝트는 자기 메모리 identity를 가질 수 있습니다(하위 디렉터리, 또는 git 작업 트리 밖에서 연결해 들인 디렉터리). 성공한 `read`, `edit`, `write`가 그곳의 파일을 건드리면(Code Mode 안에서도), 다음이 됩니다.
  - 에이전트는 그 프로젝트의 커밋된 노트를 읽을 수 있습니다. 루트, `.git`, `system/`은 읽을 수 없습니다. `grep`, `glob`, 쓰기로도 안 됩니다. 그 노트에는 권한 프롬프트가 나오지 않습니다.
  - recall은 가장 최근에 건드린 프로젝트 세 개의 노트도 고려합니다.

  프로젝트마다 첫 접촉은 그 도구 결과에 노트 목록 블록 하나를 붙입니다: `[Project memory: <dir>]`. 사용자도 TUI에서 이 블록을 봅니다. Code Mode 안의 접촉은 그것을 실행한 `execute` 호출의 결과에 블록을 붙입니다. 압축 뒤에는 블록이 다시 나옵니다. `memory.project_scope.nudge`와 `.recall`이 블록과 recall 입력을 끕니다. 둘 다 끄면 프로젝트 노트를 읽을 수 없습니다. 읽기 접근은 사용자가 세션을 지우거나 서버를 멈추면 끝납니다.

senpi의 데스크톱 동기화는 이식하지 않았습니다([docs/senpi-parity.md](../../docs/senpi-parity.md) 참고).

## 설정

`memory`는 omo의 `memory` 키입니다. `memory.enabled: false`이면 투영을 없앱니다. `memory` 도구는 senpi처럼 남습니다. 그때 모든 호출은 senpi의 "no memory identity bound" 오류를 돌려줍니다.

| 키 | 기본값 | 효과 |
|---|---|---|
| `memory.enabled` | `true` | `false`이면 투영을 없앱니다. |
| `memory.agent` | `"auto"` | 메모리 identity. `"auto"`는 경로에서 id를 만듭니다. 다른 값은 이름 있는 identity입니다. |
| `memory.auto_identity` | `"path"` | `"git"`이면 연결된 git worktree가 메인 체크아웃의 id를 씁니다. |
| `memory.projection.max_entries_per_directory` | `0` | 투영 목록의 디렉터리당 항목 수 한도. |
| `memory.projection.max_bytes` | `40960` | 투영의 바이트 한도. |
| `memory.compile_warn_tokens` | `30000` | 투영 크기 경고 기준. `system/` 노트가 이 값의 80%를 넘으면 dream을 시작합니다. |
| `memory.facts.enabled` | `true` | 사실 추출기를 켭니다. |
| `memory.facts.debounce_settles` | `4` | 추출기가 실행하는 턴 간격. |
| `memory.facts.model` | 없음 | 추출기의 모델. 없으면 `categories.quick` 모델, 그다음 세션의 모델입니다. |
| `memory.agreements.enabled` | `true` | 합의 장부를 켭니다. |
| `memory.agreements.needs_human_threshold` | `3` | 에이전트가 멈추고 사용자에게 묻는 깨짐 횟수. |
| `memory.agreements.max_items` | `64` | 합의 최대 개수. |
| `memory.nudge.enabled` | `true` | 저장 리마인더 알림을 켭니다. |
| `memory.nudge.every_user_turns` | `10` | 저장 없이 이만큼 사용자 메시지가 오면 알립니다. |
| `memory.reflection.enabled` | `true` | reflection 실행을 켭니다. |
| `memory.reflection.trigger.step_count` | `25` | reflection을 시작하는 단계 수. |
| `memory.reflection.trigger.on_compaction` | `true` | 압축 때 reflection을 시작합니다. |
| `memory.reflection.merge` | `"auto"` | reflection 결과의 병합 방식. |
| `memory.reflection.category` | `"quick"` | reflection 모델의 카테고리. |
| `memory.reflection.timeout_minutes` | `15` | reflection 실행의 제한 시간(분). |
| `memory.reflection.max_concurrent_runs` | `1` | 동시 reflection 실행 수. |
| `memory.reflection.sandbox` | `"auto"` | reflection 실행의 샌드박스. |
| `memory.soul.edit_notice` | `true` | soul 편집 알림을 켭니다. |
| `memory.write_notice.enabled` | `true` | `false`이면 `memory` 쓰기 토스트를 끕니다. |
| `memory.dream.enabled` | `true` | dream 실행을 켭니다. |
| `memory.dream.idle_minutes` | `30` | 세션이 이만큼 쉬면 dream을 시작합니다. |
| `memory.dream.min_hours_between` | `24` | dream 사이의 최소 시간. |
| `memory.dream.shutdown_launch` | `true` | 서버가 멈출 때 dream을 시작합니다. |
| `memory.dream.auto_select_max` | `5` | `--auto`가 고르는 최대 대화 수. |
| `memory.dream.auto_select_max_chars` | `150000` | `--auto`가 고르는 최대 문자 수. |
| `memory.runtime.retention_days` | `7` | runtime 파일 보존 일수. |
| `memory.runtime.abandoned_journal_days` | `14` | 버려진 journal 보존 일수. |
| `memory.runtime.completions_days` | `30` | 완료 기록 보존 일수. |
| `memory.runtime.pass_budget_ms` | `60000` | runtime 정리 한 번의 시간 예산(밀리초). |
| `memory.runtime.discard_unreflected_journals` | `false` | reflection하지 않은 journal을 버립니다. |
| `memory.runtime.max_bytes` | `2147483648` (2 GiB) | runtime 디렉터리의 최대 크기. |
| `memory.people.enabled` | `true` | `false`이면 모든 사실이 `notes/facts/`로 갑니다. |
| `memory.people.max_entries` | `40` | 사람 항목 최대 수. |
| `memory.people.max_entry_chars` | `200` | 사람 항목 최대 문자 수. |
| `memory.recall.enabled` | `true` | kibitzer recall을 켭니다. |
| `memory.recall.max_items` | `2` | 깨어남마다 받아들이는 최대 힌트 수. |
| `memory.recall.category` | `"quick"` | kibitzer 모델의 카테고리. |
| `memory.recall.event_caps.tool_args` | `400` | kibitzer에게 주는 도구 인자의 길이 한도. |
| `memory.recall.event_caps.result_head` | `600` | kibitzer에게 주는 도구 결과 앞부분의 길이 한도. |
| `memory.recall.event_caps.assistant` | `1500` | kibitzer에게 주는 어시스턴트 텍스트의 길이 한도. |
| `memory.recall.event_caps.prompt` | `4000` | kibitzer에게 주는 프롬프트의 길이 한도. |
| `memory.recall.sidecar_max_tokens` | `48000` | kibitzer 세션의 최대 토큰. |
| `memory.recall.max_concurrent_wakes` | `2` | 동시 깨어남 수. |
| `memory.recall.tool_budget` | `8` | 깨어남마다 kibitzer의 도구 호출 수. |
| `memory.recall.query_expansion` | `false` | 질의 확장을 켭니다. |
| `memory.project_scope.nudge` | `true` | `false`이면 프로젝트 메모리 블록을 끕니다. |
| `memory.project_scope.recall` | `true` | `false`이면 프로젝트 recall 입력을 끕니다. |
| `memory.search.enabled` | `true` | 플러그인은 이 값을 읽고 검사만 합니다. 지금 효과는 없습니다. omo도 이 값으로 동작을 바꾸지 않습니다. |
| `memory.agents.<identity>` | `{}` | identity 하나의 덮어쓰기: `reflection`, `soul`, `nudge`, `facts`, `dream`, `runtime`, `people`, `recall`, `search`, `write_notice`. |
| `exclude_models` | `[]` | omo의 `exclude_models`. memory 모델 사다리(reflection, facts)의 모든 단에서 이 모델을 뺍니다. 아래 설명을 봅니다. |

`exclude_models`는 최상위 옵션이고 모델 이름 패턴의 목록입니다. 예: `["openai/gpt-6-luna"]`. `/`가 있는 패턴은 전체 선택자(`provider/model`)와도 비교합니다. `/`가 없는 패턴은 모델 ID와만 비교합니다. `*`는 모든 문자에 맞습니다. 대소문자는 구별하지 않습니다. 제외한 모델은 설정에 있어도 찾지 못한 모델로 처리합니다. 세션의 모델이 제외되었으면 facts 추출기는 그 모델을 물려받지 않습니다. 이 옵션은 memory 모델 선택에만 적용합니다.

옵션은 `opencode.json` `plugins` 항목의 `options`에 씁니다. 전체 기본값은 [README의 전체 설정](../../README.md#전체-설정)에 있습니다. 잘못된 값은 서버 로그에 보고하고 기본값을 씁니다.

## 한계

- 메모리 가드를 쓸 때는 opencode의 실험적 `machines` 플래그를 끕니다. 플래그가 켜지면 `cd` 도구가 세션의 작업 디렉터리를 바꾸고, 파일 도구가 `local:` 경로를 받습니다. 그래서 가드가 확인하는 경로와 도구가 여는 경로가 다를 수 있습니다.
- Windows에서 메모리 가드는 `\\?\C:\...`, `\\.\C:\...`, `\\?\UNC\server\share\...` 경로를 일반 드라이브 경로나 UNC 경로로 읽습니다. 관리 공유 경로(`\\localhost\C$\...`)와 볼륨 GUID 경로는 경로 텍스트로 확인하지 않습니다. 가드는 실제 Windows 기기에서 시험하지 않았습니다.
