# 폐쇄망에서 comment-checker 바이너리 준비

comment-checker 훅은 `@code-yeongyu/comment-checker` 0.8.2 의존성에서 바이너리를 찾는다. 네이티브 바이너리는 플랫폼별 선택 의존성 `@code-yeongyu/comment-checker-<os>-<cpu>`에 있다. 패키지 관리자는 기본으로 설치를 실행하는 머신의 플랫폼 패키지만 설치한다. 그래서 다른 OS나 CPU에서 만든 번들에는 대상 머신의 바이너리가 없다.

플랫폼 패키지가 없으면 `@code-yeongyu/comment-checker`의 postinstall 스크립트가 GitHub에서 바이너리를 받으려고 한다. 폐쇄망에서는 이 다운로드가 실패한다. 플러그인은 실행 중에 바이너리를 받지 않는다. 바이너리가 없으면 opencode 로그에 한 줄을 남기고 검사를 하지 않는다. 편집은 정상으로 계속된다.

## 방법 1: 대상 머신과 같은 OS와 CPU에서 번들을 만든다

대상 머신과 OS, CPU가 같은 머신에서 `bun install` 또는 `npm install`을 실행한다. 그 머신의 플랫폼 패키지가 설치된다. 그 다음에 번들을 만든다.

## 방법 2: 대상 플랫폼을 지정해 설치한다

다른 플랫폼의 머신에서 번들을 만들 때는 대상 OS와 CPU를 지정한다. 다음 예는 대상이 linux-x64이다.

npm:

```sh
npm install --os=linux --cpu=x64 --ignore-scripts
```

bun:

```sh
bun install --os linux --cpu x64
```

- 두 명령 모두 `node_modules/@code-yeongyu/comment-checker-linux-x64/bin/comment-checker`를 설치한다. linux-arm64 머신에서 두 명령을 실행해 확인했다.
- npm의 `--ignore-scripts`는 postinstall 다운로드를 막는다. bun은 신뢰하지 않는 패키지의 postinstall을 기본으로 실행하지 않는다.
- 플랫폼 패키지만 이름으로 설치하면(`npm install @code-yeongyu/comment-checker-linux-x64@0.8.2`, `bun add ...`) 동작하지 않는다. npm은 `notsup` 오류를 내고, bun은 지원하지 않는 플랫폼이라고 건너뛴다.
- 대상 플랫폼의 바이너리만 설치된다. 그래서 이 `node_modules`는 번들을 만드는 머신에서는 바이너리를 찾지 못할 수 있다.

## 방법 3: 바이너리를 직접 둔다

대상 머신에 바이너리를 두고 `OMO_COMMENT_CHECKER_BIN`에 그 절대 경로를 넣는다. 이 값은 다른 모든 위치보다 먼저 쓰인다. `PATH`에 `comment-checker`를 두어도 된다.

omo 공유 캐시(`~/.cache/oh-my-opencode/bin/comment-checker`)에 직접 둘 때는 같은 디렉터리에 `comment-checker.version` 파일을 두고 내용을 `0.8.0`으로 한다. 이 파일이 없거나 내용이 다르면 플러그인은 캐시의 바이너리를 쓰지 않는다. omo와 같은 규칙이다.
