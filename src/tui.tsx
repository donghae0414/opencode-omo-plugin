import { Plugin } from "@opencode/plugin/tui"
import type { Warn } from "./hooks.ts"
import { createTodoFeed } from "./tui/feed.ts"
import { TodoSidebar } from "./tui/sidebar.tsx"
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
    return () => {
      feed.dispose()
      workflow.dispose()
    }
  },
})
