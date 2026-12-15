// omo 원본 omo-senpi `components/memory/commands/people.ts`(oh-my-openagent 2253abb938)의 이름, 설명, 인자 힌트이다.
// 바꾼 점: omo는 palace sidecar를 처음 쓸 때 불러온다. 여기는 다른 memory 명령처럼 바로 import한다(번들만의 차이).
// 등록은 `./register.ts`가 한다.
export const PEOPLE_DESCRIPTION = "Show the people roster and relationship graph, one person's record, or ask about them."
export const PEOPLE_HINT = '[<name>] [--all] [--ask "<question>"]'

export { runPeopleCommand as runPeople } from "./people-runtime"
