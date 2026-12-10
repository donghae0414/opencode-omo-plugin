// Ported and adapted from oh-my-pi's todo tool (MIT License).
// Copyright (c) 2025 Mario Zechner
// Copyright (c) 2025-2026 Can Bölük
// https://github.com/can1357/oh-my-pi

import { fuzzyResolvePhase, fuzzyResolveTask } from "./fuzzy.ts";
import {
	clonePhases,
	DEFAULT_INIT_PHASE,
	findPhaseByName,
	findTaskByContent,
	type TaskHit,
	type TodoCompletionTransition,
	type TodoItem,
	type TodoOpEntry,
	type TodoPhase,
	type TodoStatus,
} from "./state.ts";

export function normalizeInProgressTask(phases: TodoPhase[]): void {
	const orderedTasks = phases.flatMap((phase) => phase.tasks);
	if (orderedTasks.length === 0) return;

	const inProgressTasks = orderedTasks.filter((task) => task.status === "in_progress");
	if (inProgressTasks.length > 1) {
		for (const task of inProgressTasks.slice(1)) task.status = "pending";
	}

	if (inProgressTasks.length > 0) return;

	const firstPendingTask = orderedTasks.find((task) => task.status === "pending");
	if (firstPendingTask) firstPendingTask.status = "in_progress";
}

/** Return the active task, preferring an in-progress item over the first pending item. */
export function nextActionableTask(phases: readonly TodoPhase[]): TodoItem | undefined {
	let firstPending: TodoItem | undefined;
	for (const phase of phases) {
		for (const task of phase.tasks) {
			if (task.status === "in_progress") return task;
			if (!firstPending && task.status === "pending") firstPending = task;
		}
	}
	return firstPending;
}

export function getCompletionTransitions(
	previous: readonly TodoPhase[],
	updated: readonly TodoPhase[],
): TodoCompletionTransition[] {
	const previousStatuses = new Map<string, TodoStatus>();
	for (const phase of previous) {
		for (const task of phase.tasks) previousStatuses.set(`${phase.name}\u0000${task.content}`, task.status);
	}

	const transitions: TodoCompletionTransition[] = [];
	for (const phase of updated) {
		for (const task of phase.tasks) {
			if (task.status !== "completed") continue;
			const previousStatus = previousStatuses.get(`${phase.name}\u0000${task.content}`);
			if (previousStatus && previousStatus !== "completed") {
				transitions.push({ phase: phase.name, content: task.content });
			}
		}
	}
	return transitions;
}

function taskNotFound(phases: readonly TodoPhase[], content: string, suggestion?: string): string {
	if (/^task-\d+$/.test(content)) {
		return `Task "${content}" not found. Tasks are referenced by content, not by IDs: pass the task's full text from the previous result.`;
	}
	const totalTasks = phases.reduce((sum, phase) => sum + phase.tasks.length, 0);
	const hint = totalTasks === 0 ? " (todo list is empty: was it replaced or not yet created?)" : "";
	return `Task "${content}" not found${hint}${suggestion ? ` Did you mean "${suggestion}"?` : ""}`;
}

/**
 * Without `corrections` only an exact match resolves. With it, a unique case/whitespace-insensitive
 * match resolves and records an `[auto-matched]` note, and a miss suggests the closest task.
 */
export function resolveTaskOrError(
	phases: TodoPhase[],
	content: string | undefined,
	errors: string[],
	corrections?: string[],
): TaskHit | undefined {
	if (!content) {
		errors.push("Missing task content");
		return undefined;
	}
	if (!corrections) {
		const hit = findTaskByContent(phases, content);
		if (!hit) errors.push(taskNotFound(phases, content));
		return hit;
	}

	const resolution = fuzzyResolveTask(phases, content);
	if (resolution.hit) {
		if (resolution.corrected) {
			corrections.push(
				`[auto-matched] task "${content}" -> "${resolution.hit.task.content}": pass the exact text from the previous todo result next time`,
			);
		}
		return resolution.hit;
	}

	const exactMatches = phases.flatMap((phase) => phase.tasks.filter((task) => task.content === content).map(() => phase));
	if (exactMatches.length > 1) {
		const phaseNames = [...new Set(exactMatches.map((phase) => phase.name))].map((name) => `"${name}"`);
		errors.push(
			`Task "${content}" is ambiguous: duplicate task text exists in phases ${phaseNames.join(", ")}. Use /todo to make the task text unique.`,
		);
		return undefined;
	}
	errors.push(taskNotFound(phases, content, resolution.suggestion));
	return undefined;
}

export function resolvePhaseOrError(
	phases: TodoPhase[],
	name: string | undefined,
	errors: string[],
	corrections?: string[],
): TodoPhase | undefined {
	if (!name) {
		errors.push("Missing phase name");
		return undefined;
	}
	if (!corrections) {
		const phase = findPhaseByName(phases, name);
		if (!phase) errors.push(`Phase "${name}" not found`);
		return phase;
	}

	const resolution = fuzzyResolvePhase(phases, name);
	if (resolution.hit) {
		if (resolution.corrected) {
			corrections.push(
				`[auto-matched] phase "${name}" -> "${resolution.hit.name}": pass the exact text from the previous todo result next time`,
			);
		}
		return resolution.hit;
	}
	if (phases.filter((phase) => phase.name === name).length > 1) {
		errors.push(`Phase "${name}" is ambiguous: duplicate phase names exist. Use /todo to make the phase name unique.`);
		return undefined;
	}
	const suggestion = resolution.suggestion ? ` Did you mean "${resolution.suggestion}"?` : "";
	errors.push(`Phase "${name}" not found${suggestion}`);
	return undefined;
}

export function getTaskTargets(
	phases: TodoPhase[],
	entry: TodoOpEntry,
	errors: string[],
	corrections?: string[],
): TodoItem[] {
	if (entry.task) {
		const hit = resolveTaskOrError(phases, entry.task, errors, corrections);
		return hit ? [hit.task] : [];
	}
	if (entry.phase) {
		const phase = resolvePhaseOrError(phases, entry.phase, errors, corrections);
		return phase ? [...phase.tasks] : [];
	}
	return phases.flatMap((phase) => phase.tasks);
}

export function initPhases(entry: TodoOpEntry, errors: string[], corrections?: string[]): TodoPhase[] {
	const list =
		entry.list ??
		(entry.items && entry.items.length > 0
			? [{ phase: entry.phase ?? DEFAULT_INIT_PHASE, items: entry.items }]
			: undefined);
	if (!list) {
		errors.push("Missing list for init operation");
		return [];
	}

	const phases: TodoPhase[] = [];
	const phasesByName = new Map<string, TodoPhase>();
	const seenTasks = new Set<string>();
	for (const listEntry of list) {
		if (listEntry.items.length === 0) errors.push(`Phase "${listEntry.phase}" has no tasks in init list`);
		let phase = phasesByName.get(listEntry.phase);
		if (phase) {
			corrections?.push(`[auto-corrected] merged duplicate phase "${listEntry.phase}" in init list`);
		} else {
			phase = { name: listEntry.phase, tasks: [] };
			phasesByName.set(listEntry.phase, phase);
			phases.push(phase);
		}
		for (const content of listEntry.items) {
			if (seenTasks.has(content)) {
				corrections?.push(`[auto-corrected] kept first duplicate task "${content}" in init list`);
				continue;
			}
			seenTasks.add(content);
			phase.tasks.push({ content, status: "pending" });
		}
	}

	return phases;
}

export function appendItems(
	phases: TodoPhase[],
	entry: TodoOpEntry,
	errors: string[],
	corrections?: string[],
): TodoPhase[] {
	if (!entry.items || entry.items.length === 0) {
		errors.push("Missing items for append operation");
		return phases;
	}

	const seen = new Set<string>();
	let hasDuplicate = false;
	for (const content of entry.items) {
		if (seen.has(content) || findTaskByContent(phases, content)) {
			errors.push(`Task "${content}" already exists`);
			hasDuplicate = true;
		}
		seen.add(content);
	}
	if (hasDuplicate) return phases;

	let phaseName = entry.phase;
	if (!phaseName) {
		const activeTask = nextActionableTask(phases);
		const activePhase = activeTask ? phases.find((phase) => phase.tasks.includes(activeTask)) : undefined;
		phaseName = activePhase?.name ?? phases[phases.length - 1]?.name ?? DEFAULT_INIT_PHASE;
		corrections?.push(`[auto-corrected] append had no phase; used "${phaseName}"`);
	}

	let phase = findPhaseByName(phases, phaseName);
	if (!phase) {
		phase = { name: phaseName, tasks: [] };
		phases.push(phase);
	}

	for (const content of entry.items) phase.tasks.push({ content, status: "pending" });
	return phases;
}

export function removeTasks(
	phases: TodoPhase[],
	entry: TodoOpEntry,
	errors: string[],
	corrections?: string[],
): TodoPhase[] {
	if (entry.task) {
		const hit = resolveTaskOrError(phases, entry.task, errors, corrections);
		if (!hit) return phases;
		hit.phase.tasks = hit.phase.tasks.filter((candidate) => candidate !== hit.task);
		return phases;
	}
	if (entry.phase) {
		const phase = resolvePhaseOrError(phases, entry.phase, errors, corrections);
		if (!phase) return phases;
		phase.tasks = [];
		return phases;
	}
	for (const phase of phases) phase.tasks = [];
	return phases;
}

export function applyEntry(
	phases: TodoPhase[],
	entry: TodoOpEntry,
	errors: string[],
	corrections?: string[],
): TodoPhase[] {
	switch (entry.op) {
		case "init":
			return initPhases(entry, errors, corrections);
		case "start": {
			const hit = resolveTaskOrError(phases, entry.task, errors, corrections);
			if (!hit) return phases;
			for (const phase of phases) {
				for (const candidate of phase.tasks) {
					if (candidate.status === "in_progress" && candidate !== hit.task) candidate.status = "pending";
				}
			}
			hit.task.status = "in_progress";
			return phases;
		}
		case "done":
			for (const task of getTaskTargets(phases, entry, errors, corrections)) task.status = "completed";
			return phases;
		case "drop":
			for (const task of getTaskTargets(phases, entry, errors, corrections)) task.status = "abandoned";
			return phases;
		case "rm":
			return removeTasks(phases, entry, errors, corrections);
		case "append":
			return appendItems(phases, entry, errors, corrections);
		case "view":
			return phases;
	}
}

export function applyParams(
	phases: TodoPhase[],
	params: TodoOpEntry,
	corrections?: string[],
): { phases: TodoPhase[]; errors: string[] } {
	if (params.op === "view") return { phases, errors: [] };
	const original = clonePhases(phases);
	const errors: string[] = [];
	const next = applyEntry(phases, params, errors, corrections);
	if (errors.length > 0) return { phases: original, errors };
	normalizeInProgressTask(next);
	return { phases: next, errors };
}

export function applyOpsToPhases(
	currentPhases: readonly TodoPhase[],
	ops: readonly TodoOpEntry[],
): { phases: TodoPhase[]; errors: string[] } {
	const errors: string[] = [];
	let next = clonePhases(currentPhases);
	for (const op of ops) next = applyEntry(next, op, errors);
	if (errors.length > 0) return { phases: clonePhases(currentPhases), errors };
	normalizeInProgressTask(next);
	return { phases: next, errors };
}
