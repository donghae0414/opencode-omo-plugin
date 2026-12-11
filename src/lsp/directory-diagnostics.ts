import { existsSync, lstatSync, readdirSync, type Stats } from "node:fs";
import { extname, join, resolve } from "node:path";
import { findWorkspaceRoot, formatServerLookupError, type WithLspClientOptions } from "./client-wrapper.js";
import { DEFAULT_MAX_DIAGNOSTICS, DEFAULT_MAX_DIRECTORY_FILES } from "./constants.js";
import { LspInvalidPathError, LspServerLookupError } from "./errors.js";
import { filterDiagnosticsBySeverity, formatDiagnostic } from "./formatters.js";
import { findServerForExtension } from "./server-resolution.js";
import type { Diagnostic, SeverityFilter } from "./types.js";

const SKIP_DIRECTORIES = new Set(["node_modules", ".git", "dist", "build", ".next", "out"]);
const DIRECTORY_CONCURRENCY = 4;

interface FileDiagnostic {
	filePath: string;
	diagnostic: Diagnostic;
}

interface DirectoryDiagnosticsOptions {
	readonly signal?: AbortSignal;
}

function isAbortError(error: unknown): boolean {
	if (error instanceof DOMException && error.name === "AbortError") return true;
	return error instanceof Error && error.name === "AbortError";
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (!signal?.aborted) return;
	if (signal.reason instanceof Error) throw signal.reason;
	throw new DOMException("Aborted", "AbortError");
}

export function collectFilesWithExtension(
	dir: string,
	extension: string,
	maxFiles: number,
	options: DirectoryDiagnosticsOptions = {},
): string[] {
	const files: string[] = [];
	const { signal } = options;

	function walk(currentDir: string): void {
		throwIfAborted(signal);
		if (files.length >= maxFiles) return;

		let entries: string[] = [];
		try {
			entries = readdirSync(currentDir);
		} catch {
			return;
		}

		for (const entry of entries) {
			throwIfAborted(signal);
			if (files.length >= maxFiles) return;

			const fullPath = join(currentDir, entry);

			let stat: Stats | undefined;
			try {
				stat = lstatSync(fullPath);
			} catch {
				continue;
			}

			if (!stat || stat.isSymbolicLink()) continue;

			if (stat.isDirectory()) {
				if (!SKIP_DIRECTORIES.has(entry)) {
					walk(fullPath);
				}
			} else if (stat.isFile() && extname(fullPath) === extension) {
				files.push(fullPath);
			}
			throwIfAborted(signal);
		}
	}

	walk(dir);
	throwIfAborted(signal);
	return files;
}

export async function aggregateDiagnosticsForDirectory(
	options: WithLspClientOptions,
	directory: string,
	extension: string,
	severity?: SeverityFilter,
	maxFiles: number = DEFAULT_MAX_DIRECTORY_FILES,
): Promise<string> {
	const { signal } = options;
	throwIfAborted(signal);
	const signalOptions: DirectoryDiagnosticsOptions = signal === undefined ? {} : { signal };
	if (!extension.startsWith(".")) {
		throw new LspInvalidPathError(
			`Extension must start with a dot (e.g., ".ts", not "${extension}"). Use ".${extension}" instead.`,
		);
	}

	const absDir = resolve(directory);
	if (!existsSync(absDir)) {
		throw new LspInvalidPathError(`Directory does not exist: ${absDir}`);
	}

	const serverResult = findServerForExtension(extension, options.servers, options.directory);
	if (serverResult.status !== "found") {
		throw new LspServerLookupError(formatServerLookupError(serverResult), serverResult);
	}

	const server = serverResult.server;
	const allFiles = collectFilesWithExtension(absDir, extension, maxFiles + 1, signalOptions);
	const wasCapped = allFiles.length > maxFiles;
	const filesToProcess = allFiles.slice(0, maxFiles);
	throwIfAborted(signal);

	if (filesToProcess.length === 0) {
		return [
			`Directory: ${absDir}`,
			`Extension: ${extension}`,
			"Files scanned: 0",
			`No files found with extension "${extension}".`,
		].join("\n");
	}

	const root = findWorkspaceRoot(absDir);
	const manager = options.manager;
	const allDiagnostics: FileDiagnostic[] = [];
	const fileErrors: { file: string; error: string }[] = [];

	const client = await manager.getClient(root, server, signal);
	try {
		for (let start = 0; start < filesToProcess.length; start += DIRECTORY_CONCURRENCY) {
			throwIfAborted(signal);
			const batch = filesToProcess.slice(start, start + DIRECTORY_CONCURRENCY);
			const results = await Promise.allSettled(batch.map(async (file) => ({ file, result: await client.diagnostics(file, signal) })));
			throwIfAborted(signal);
			for (const [index, outcome] of results.entries()) {
				if (outcome.status === "rejected") {
					const error: unknown = outcome.reason;
					if (!(error instanceof Error) || isAbortError(error)) throw error;
					fileErrors.push({ file: batch[index], error: error.message });
				} else {
					const { file, result } = outcome.value;
					if (result.kind === "freshness_timeout") fileErrors.push({ file, error: result.message });
					else {
						const filtered = filterDiagnosticsBySeverity(result.items, severity);
						allDiagnostics.push(...filtered.map((diagnostic) => ({ filePath: file, diagnostic })));
					}
				}
			}
		}
	} finally {
		manager.releaseClient(root, server.id);
	}

	const displayDiagnostics = allDiagnostics.slice(0, DEFAULT_MAX_DIAGNOSTICS);
	const wasDiagCapped = allDiagnostics.length > DEFAULT_MAX_DIAGNOSTICS;

	const lines: string[] = [
		`Directory: ${absDir}`,
		`Extension: ${extension}`,
		`Files scanned: ${filesToProcess.length}${wasCapped ? ` (capped at ${maxFiles})` : ""}`,
		`Files with errors: ${fileErrors.length}`,
		`Total diagnostics: ${allDiagnostics.length}`,
	];

	if (fileErrors.length > 0) {
		lines.push("", "File processing errors:");
		for (const { file, error } of fileErrors) {
			lines.push(`  ${file}: ${error}`);
		}
	}

	if (displayDiagnostics.length > 0) {
		lines.push("");
		for (const { filePath, diagnostic } of displayDiagnostics) {
			lines.push(`${filePath}: ${formatDiagnostic(diagnostic)}`);
		}
		if (wasDiagCapped) {
			lines.push("", `... (${allDiagnostics.length - DEFAULT_MAX_DIAGNOSTICS} more diagnostics not shown)`);
		}
	}

	return lines.join("\n");
}
