import type { Diagnostic } from "./types.js";

const DEADLINE_MS = 3_000;
const QUIET_MS = 250;
const PULL_RETRY_MS = 250;

export interface DiagnosticsClock {
	readonly now: () => number;
	readonly schedule: (delay: number, callback: () => void) => () => void;
}

export const diagnosticsClock: DiagnosticsClock = {
	now: () => performance.now(),
	schedule(delay, callback) {
		const timer = setTimeout(callback, delay);
		return () => clearTimeout(timer);
	},
};

export interface DiagnosticPublish {
	readonly uri: string;
	readonly items: Diagnostic[];
	readonly version?: number;
}

export type DiagnosticsResult =
	| { readonly kind: "fresh"; readonly items: Diagnostic[] }
	| { readonly kind: "freshness_timeout"; readonly message: string };

interface Pull {
	readonly supported: () => boolean;
	readonly request: (signal: AbortSignal) => Promise<Diagnostic[] | undefined>;
}

interface PullReply {
	readonly version: number;
	readonly items: Diagnostic[] | undefined;
}

export class DocumentDiagnostics {
	private version = 0;
	private generation = 0;
	private publishFloor = 0;
	private latest?: { readonly items: Diagnostic[]; readonly at: number; readonly generation: number; readonly version?: number };
	private readonly listeners = new Set<() => void>();

	constructor(private readonly clock: DiagnosticsClock) {}

	advance(): number {
		this.version += 1;
		// 버전 없는 알림과 이전 편집을 구분할 기준을 저장한다.
		this.publishFloor = this.generation;
		this.wake();
		return this.version;
	}

	publish(publish: DiagnosticPublish): void {
		const generation = ++this.generation;
		if (publish.version !== undefined && publish.version !== this.version) return;
		this.latest = { ...publish, at: this.clock.now(), generation };
		this.wake();
	}

	private wake(): void {
		for (const listener of this.listeners) listener();
	}

	private wait(delay: number, signal: AbortSignal): Promise<void> {
		return new Promise((resolve) => {
			const finish = () => {
				cancel();
				this.listeners.delete(finish);
				signal.removeEventListener("abort", finish);
				resolve();
			};
			const cancel = this.clock.schedule(delay, finish);
			this.listeners.add(finish);
			signal.addEventListener("abort", finish, { once: true });
		});
	}

	async collect(filePath: string, pull: Pull, signal?: AbortSignal): Promise<DiagnosticsResult> {
		const deadline = this.clock.now() + DEADLINE_MS;
		let nextPull = this.clock.now();
		let pending: Promise<PullReply> | undefined;
		const scope = new AbortController();
		const active = signal ? AbortSignal.any([scope.signal, signal]) : scope.signal;
		try {
			while (true) {
				active.throwIfAborted();
				const now = this.clock.now();
				const version = this.version;
				const publish = this.latest;
				const current = publish && (publish.version === undefined
					? publish.generation > this.publishFloor
					: publish.version === version) ? publish : undefined;
				// 기한 안에 받은 알림은 기한이 되면 조용한 시간이 끝나기 전에도 반환한다.
				const readyAt = current && current.at <= deadline
					? Math.min(deadline, current.at + (current.version === undefined ? QUIET_MS : 0))
					: Infinity;
				if (current && now >= readyAt) return { kind: "fresh", items: current.items };
				const supported = pull.supported();
				if (now >= deadline) {
					if (!supported && this.generation === 0) return { kind: "fresh", items: [] };
					return { kind: "freshness_timeout", message: `No fresh diagnostics received for ${filePath} within ${DEADLINE_MS}ms.` };
				}

				if (!pending && supported && now >= nextPull) {
					nextPull = now + PULL_RETRY_MS;
					pending = pull.request(active).then((items) => ({ version, items }));
				}
				const wakeAt = Math.min(deadline, readyAt, pending || !supported ? Infinity : nextPull);
				const waiting = new AbortController();
				try {
					const activity = this.wait(wakeAt - now, AbortSignal.any([active, waiting.signal]));
					const reply = await (pending ? Promise.race([pending, activity.then(() => undefined)]) : activity);
					if (reply !== undefined) {
						pending = undefined;
						active.throwIfAborted();
						if (reply.items !== undefined && reply.version === this.version && this.clock.now() <= deadline) {
							return { kind: "fresh", items: reply.items };
						}
					}
				} finally {
					waiting.abort();
				}
			}
		} finally {
			scope.abort();
		}
	}
}
