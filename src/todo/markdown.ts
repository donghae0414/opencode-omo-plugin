// Markdown rendering for the phased todo model.
//
// Ported and adapted from senpi's todotools markdown.ts, itself from oh-my-pi's `packages/coding-agent/src/tools/todo.ts`
// (MIT — see NOTICE.md). Phases render as `# <name>` headings and tasks as checklist rows whose marker encodes status:
// `[ ]` pending, `[/]` in_progress, `[x]` completed, `[-]` abandoned.

import { DEFAULT_INIT_PHASE, type TodoPhase, type TodoStatus } from "./state.ts";

const STATUS_TO_MARKER: Record<TodoStatus, string> = {
	pending: " ",
	in_progress: "/",
	completed: "x",
	abandoned: "-",
};

export function phasesToMarkdown(phases: readonly TodoPhase[]): string {
	if (phases.length === 0) return `# ${DEFAULT_INIT_PHASE}\n`;
	const out: string[] = [];
	for (const [index, phase] of phases.entries()) {
		if (index > 0) out.push("");
		out.push(`# ${phase.name}`);
		for (const task of phase.tasks) out.push(`- [${STATUS_TO_MARKER[task.status]}] ${task.content}`);
	}
	return `${out.join("\n")}\n`;
}
