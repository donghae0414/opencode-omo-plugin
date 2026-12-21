import { Plugin } from "@opencode/plugin/tui"
import type { Warn } from "./hooks.ts"
import { createTodoFeed } from "./tui/feed.ts"
import { TodoSidebar } from "./tui/sidebar.tsx"
import { createTaskFeed, registerTaskKill, TaskAgents } from "./tui/tasks.tsx"
import { createUlwLoopFeed, UlwLoopStatusLine } from "./tui/ulw-loop-status.tsx"
import { createWorkflowFeed, WorkflowStatusLine } from "./tui/workflow-status.tsx"

const warn: Warn = (error) => console.warn("opencode-omo-plugin: tui event handler failed", error)

export default Plugin.define({
  id: "opencode-omo-plugin.tui",
  setup(context) {
    const feed = createTodoFeed(context, warn)
    // opencode's indicator under the prompt reads the goal's status through the compatible RPC; the sidebar block
    // adds what that indicator leaves out, the objective and the reason a held goal stopped.
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <TodoSidebar feed={feed} theme={context.theme} sessionID={props.sessionID} />,
    })
    // 살아 있는 workflow run의 진행 한 줄이다. run이 없으면 그리지 않는다.
    const workflow = createWorkflowFeed(context, warn)
    context.ui.slot({
      append: "prompt.footer.status",
      render: (props) => <WorkflowStatusLine feed={workflow} theme={context.theme} sessionID={props.sessionID} />,
    })
    // ulw-loop 계획이 활성이고 goal이 active인 동안의 `⚡ <spinner> ultraworking` 줄이다. workflow 줄 아래에 붙는다.
    const ulwLoop = createUlwLoopFeed(context, warn)
    context.ui.slot({
      append: "prompt.footer.status",
      render: (props) => <UlwLoopStatusLine feed={ulwLoop} theme={context.theme} sessionID={props.sessionID} />,
    })
    // omo side panel의 AGENTS 칸(이 세션의 task 자식)과 `/task-kill`이다.
    const tasks = createTaskFeed(context, warn)
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <TaskAgents feed={tasks} context={context} theme={context.theme} sessionID={props.sessionID} warn={warn} />,
    })
    registerTaskKill(context, tasks, warn)
    return () => {
      feed.dispose()
      workflow.dispose()
      ulwLoop.dispose()
      tasks.dispose()
    }
  },
})
