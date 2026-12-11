import { delimiter } from "node:path";

import { reportBestEffortCleanupError } from "./cleanup-errors.js";
import { REQUEST_TIMEOUT_MS, STOP_HARD_KILL_TIMEOUT_MS, STOP_SIGKILL_GRACE_MS } from "./constants.js";
import type { DiagnosticPublish } from "./diagnostic-freshness.js";
import { LspConnectionClosedError, LspProcessExitedError, LspRequestTimeoutError } from "./errors.js";
import { JsonRpcConnection } from "./json-rpc-connection.js";
import { type SpawnedProcess, spawnProcess } from "./process.js";
import { getAdditionalPathBases } from "./server-installation.js";
import type { Diagnostic, ResolvedServer } from "./types.js";

interface ConfigurationItem {
	section?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConfigurationItems(params: unknown): ConfigurationItem[] {
	if (!isRecord(params) || !Array.isArray(params["items"])) return [];
	const items: ConfigurationItem[] = [];
	for (const item of params["items"]) {
		if (!isRecord(item)) continue;
		const section = item["section"];
		items.push(section === undefined || typeof section !== "string" ? {} : { section });
	}
	return items;
}

function parseDiagnosticsParams(params: unknown): DiagnosticPublish | undefined {
	if (!isRecord(params) || typeof params["uri"] !== "string" || !Array.isArray(params["diagnostics"])) return;
	const version = params["version"];
	if (version !== undefined && (typeof version !== "number" || !Number.isInteger(version))) return;
	return { uri: params["uri"], items: params["diagnostics"].filter(isDiagnostic), version };
}

export class LspClientTransport {
	protected proc: SpawnedProcess | null = null;
	protected connection: JsonRpcConnection | null = null;
	protected readonly stderrBuffer: string[] = [];
	protected processExited = false;

	constructor(
		protected readonly root: string,
		protected readonly server: ResolvedServer,
	) {}

	pid(): number | undefined {
		return this.proc?.pid;
	}

	command(): string[] {
		return [...this.server.command];
	}

	async start(): Promise<void> {
		const env: Record<string, string | undefined> = {
			...process.env,
			...this.server.env,
		};
		const pathValue = process.platform === "win32" ? (env["PATH"] ?? env["Path"] ?? "") : (env["PATH"] ?? "");
		const spawnPath = [pathValue, ...getAdditionalPathBases(this.root)].filter(Boolean).join(delimiter);
		if (process.platform === "win32" && env["Path"] !== undefined) {
			env["Path"] = spawnPath;
		}
		env["PATH"] = spawnPath;

		this.proc = spawnProcess(this.server.command, {
			cwd: this.root,
			env,
		});
		this.startStderrReading();

		await new Promise<void>((resolve) => setTimeout(resolve, 100));

		if (this.proc.exitCode !== null) {
			const stderr = this.stderrBuffer.join("\n");
			throw new LspProcessExitedError(this.server.id, this.root, this.proc.exitCode, stderr.slice(-2000));
		}

		this.attachConnection(this.proc.stdout, this.proc.stdin);
	}

	protected attachConnection(reader: NodeJS.ReadableStream, writer: NodeJS.WritableStream): void {
		this.connection = new JsonRpcConnection(reader, writer);
		this.connection.onNotification("textDocument/publishDiagnostics", (params) => {
			const diagnosticsParams = parseDiagnosticsParams(params);
			if (diagnosticsParams) this.onDiagnosticPublish(diagnosticsParams);
		});

		this.connection.onRequest("workspace/configuration", (params) => {
			const items = parseConfigurationItems(params);
			return items.map((item) => {
				if (item.section === "json") return { validate: { enable: true } };
				return {};
			});
		});

		this.connection.onRequest("client/registerCapability", () => null);
		this.connection.onRequest("window/workDoneProgress/create", () => null);

		this.connection.onClose(() => {
			this.processExited = true;
		});

		this.connection.onError((error) => {
			reportBestEffortCleanupError("connection error notification", error);
		});

		this.connection.listen();
	}

	protected startStderrReading(): void {
		if (!this.proc) return;
		this.proc.stderr.setEncoding("utf-8");
		this.proc.stderr.on("data", (chunk: string) => {
			this.stderrBuffer.push(chunk);
			if (this.stderrBuffer.length > 100) {
				this.stderrBuffer.shift();
			}
		});
	}

	private isConnectionClosedError(error: unknown): error is Error {
		if (!(error instanceof Error)) {
			return false;
		}
		const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
		return (
			code === "ERR_STREAM_DESTROYED" ||
			/connection closed|connection is disposed|stream was destroyed/i.test(error.message)
		);
	}

	protected onDiagnosticPublish(_publish: DiagnosticPublish): void {}

	protected async sendRequest<T>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
		if (!this.connection) throw new Error("LSP client not started");

		if (this.processExited || (this.proc && this.proc.exitCode !== null)) {
			const stderrTail = this.stderrBuffer.slice(-10).join("\n");
			throw new LspProcessExitedError(
				this.server.id,
				this.root,
				this.proc?.exitCode ?? null,
				stderrTail || undefined,
			);
		}

		const timeout = new AbortController();
		const timeoutHandle = setTimeout(() => {
			const stderrTail = this.stderrBuffer.slice(-5).join("\n");
			timeout.abort(new LspRequestTimeoutError(method, stderrTail || undefined));
		}, REQUEST_TIMEOUT_MS);
		const active = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;

		try {
			return await this.connection.sendRequest<T>(method, params, active);
		} catch (error) {
			if (signal?.aborted) signal.throwIfAborted();
			if (this.processExited || (this.proc && this.proc.exitCode !== null)) {
				throw new LspProcessExitedError(
					this.server.id,
					this.root,
					this.proc?.exitCode ?? null,
					this.stderrBuffer.slice(-10).join("\n") || undefined,
				);
			}
			if (this.isConnectionClosedError(error)) {
				throw new LspConnectionClosedError(this.server.id, this.root, error.message);
			}
			throw error;
		} finally {
			clearTimeout(timeoutHandle);
		}
	}

	protected sendNotification(method: string): Promise<void>;
	protected sendNotification(method: string, params: unknown): Promise<void>;
	protected async sendNotification(method: string, ...args: [] | [unknown]): Promise<void> {
		if (!this.connection) return;
		if (this.processExited || (this.proc && this.proc.exitCode !== null)) return;
		try {
			if (args.length === 0) {
				await this.connection.sendNotification(method);
			} else {
				await this.connection.sendNotification(method, args[0]);
			}
		} catch (error) {
			if (this.isConnectionClosedError(error)) {
				throw new LspConnectionClosedError(this.server.id, this.root, error.message);
			}
			throw error;
		}
	}

	isAlive(): boolean {
		return this.proc !== null && !this.processExited && this.proc.exitCode === null;
	}

	async stop(): Promise<void> {
		if (this.connection) {
			try {
				await this.sendRequest<null>("shutdown");
			} catch (error) {
				reportBestEffortCleanupError("shutdown request", error);
			}
			try {
				await this.sendNotification("exit");
			} catch (error) {
				reportBestEffortCleanupError("exit notification", error);
			}
			try {
				this.connection.dispose();
			} catch (error) {
				reportBestEffortCleanupError("connection dispose", error);
			}
			this.connection = null;
		}

		const proc = this.proc;
		if (proc) {
			this.proc = null;
			let exitedBeforeTimeout = false;
			try {
				proc.kill();
				let timeoutId: NodeJS.Timeout | undefined;
				const timeoutPromise = new Promise<void>((resolve) => {
					timeoutId = setTimeout(resolve, STOP_HARD_KILL_TIMEOUT_MS);
				});
				await Promise.race([
					proc.exited
						.then(() => {
							exitedBeforeTimeout = true;
						})
						.finally(() => {
							if (timeoutId) clearTimeout(timeoutId);
						}),
					timeoutPromise,
				]);
				if (!exitedBeforeTimeout) {
					try {
						proc.kill("SIGKILL");
						await Promise.race([
							proc.exited,
							new Promise<void>((resolve) => setTimeout(resolve, STOP_SIGKILL_GRACE_MS)),
						]);
					} catch (error) {
						reportBestEffortCleanupError("hard process kill", error);
					}
				}
			} catch (error) {
				reportBestEffortCleanupError("process stop", error);
			}
		}

		this.processExited = true;
	}
}

function isDiagnostic(value: unknown): value is Diagnostic {
	return isRecord(value) && isRange(value["range"]) && typeof value["message"] === "string";
}

function isRange(value: unknown): value is Diagnostic["range"] {
	return isRecord(value) && isPosition(value["start"]) && isPosition(value["end"]);
}

function isPosition(value: unknown): value is Diagnostic["range"]["start"] {
	return isRecord(value) && typeof value["line"] === "number" && typeof value["character"] === "number";
}
