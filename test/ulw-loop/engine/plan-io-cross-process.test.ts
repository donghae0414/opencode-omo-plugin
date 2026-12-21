import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import type { UlwLoopPlan } from "../../../src/ulw-loop/engine/types.ts";

// 이식 변경: bun에는 vi.resetModules가 없다. 그래서 각 기록자를 따로 실행하는 bun 프로세스로 둔다. 테스트가 말하는 상황(상태 디렉터리만
// 공유하는 별도 CLI 프로세스)과 같다.
const EVIDENCE_MODULE = new URL("../../../src/ulw-loop/engine/evidence.ts", import.meta.url).pathname;
const WRITER_SCRIPT = `const [module, root, criterionId] = process.argv.slice(-3);
const { recordEvidence } = await import(module);
await recordEvidence(root, { goalId: "G001", criterionId, status: "pass", evidence: "proof " + criterionId }, { sessionId: "s1" });`;

const NOW = "2026-09-07T00:00:00.000Z";
const CRITERIA = ["C001", "C002", "C003"] as const;

let repoRoot: string;

beforeEach(async () => {
	repoRoot = await mkdtemp(join(tmpdir(), "ulw-cross-process-"));
	await mkdir(join(repoRoot, ".opencode-omo", "ulw-loop", "s1"), { recursive: true });
	await writeFile(join(repoRoot, ".opencode-omo", "ulw-loop", "s1", "goals.json"), `${JSON.stringify(plan(), null, 2)}\n`);
	await writeFile(join(repoRoot, ".opencode-omo", "ulw-loop", "s1", "ledger.jsonl"), "");
});

afterEach(async () => {
	await rm(repoRoot, { recursive: true, force: true });
});

function plan(): UlwLoopPlan {
	return {
		version: 1,
		evidenceLayoutVersion: 2,
		createdAt: NOW,
		updatedAt: NOW,
		briefPath: ".opencode-omo/ulw-loop/s1/brief.md",
		goalsPath: ".opencode-omo/ulw-loop/s1/goals.json",
		ledgerPath: ".opencode-omo/ulw-loop/s1/ledger.jsonl",
		codexGoalMode: "aggregate",
		activeGoalId: "G001",
		goals: [
			{
				id: "G001",
				title: "Goal one",
				objective: "Goal one",
				status: "in_progress",
				attempt: 1,
				createdAt: NOW,
				updatedAt: NOW,
				successCriteria: CRITERIA.map((id) => ({
					id,
					scenario: `scenario ${id}`,
					userModel: "happy",
					expectedEvidence: "evidence",
					essential: true,
					capturedEvidence: null,
					status: "pending",
				})),
			},
		],
	};
}

async function recordInSeparateProcess(criterionId: string): Promise<void> {
	const child = Bun.spawn([process.execPath, "-e", WRITER_SCRIPT, EVIDENCE_MODULE, repoRoot, criterionId], {
		stderr: "pipe",
	});
	const code = await child.exited;
	if (code !== 0) throw new Error(`writer ${criterionId} exited ${code}: ${await new Response(child.stderr).text()}`);
}

async function readPlanFile(): Promise<UlwLoopPlan> {
	return JSON.parse(await readFile(join(repoRoot, ".opencode-omo", "ulw-loop", "s1", "goals.json"), "utf8"));
}

async function readLedgerKinds(): Promise<readonly string[]> {
	const raw = await readFile(join(repoRoot, ".opencode-omo", "ulw-loop", "s1", "ledger.jsonl"), "utf8");
	return raw
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line).kind);
}

describe("record-evidence across independent module instances", () => {
	describe("#given three evidence writers that share only the state directory", () => {
		it("#when they record different criteria concurrently #then every criterion lands in goals.json", async () => {
			await Promise.all(CRITERIA.map((criterionId) => recordInSeparateProcess(criterionId)));

			const persisted = await readPlanFile();
			const statuses = persisted.goals[0]?.successCriteria.map((criterion) => criterion.status);
			expect(statuses).toEqual(["pass", "pass", "pass"]);
			expect(await readLedgerKinds()).toEqual(["evidence_captured", "evidence_captured", "evidence_captured"]);
		});
	});
});
