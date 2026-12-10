import { resolve } from "node:path";

import { isDirectoryPath, type WithLspClientOptions, withLspClient } from "./client-wrapper.js";
import { getMergedServers, warnIgnoredProjectEntry } from "./config-loader.js";
import { DEFAULT_MAX_DIAGNOSTICS, DEFAULT_MAX_REFERENCES, DEFAULT_MAX_SYMBOLS } from "./constants.js";
import { aggregateDiagnosticsForDirectory } from "./directory-diagnostics.js";
import {
	filterDiagnosticsBySeverity,
	formatDiagnostic,
	formatDocumentSymbol,
	formatLocation,
	formatSymbolInfo,
} from "./formatters.js";
import { LspServerLookupError } from "./errors.js";
import { inferExtensionFromDirectory } from "./infer-extension.js";
import { LspManager } from "./manager.js";
import type { Diagnostic, DocumentSymbol, Location, LocationLink, SeverityFilter, SymbolInfo } from "./types.js";
import { handleMissingDependencyError } from "./utils.js";

export const LSP_TOOL_NAMES = ["lsp_diagnostics", "lsp_goto_definition", "lsp_find_references", "lsp_symbols"] as const;
export type LspToolName = (typeof LSP_TOOL_NAMES)[number];

export interface ToolExecutionResult {
	content: string;
	metadata: Record<string, unknown>;
}

interface JsonSchema {
	[key: string]: unknown;
	type: string;
	description?: string;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	enum?: string[];
}

export interface LspTool {
	name: LspToolName;
	description: string;
	input: JsonSchema;
	execute(params: Record<string, unknown>, options: WithLspClientOptions): Promise<ToolExecutionResult>;
}

const objectSchema = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
	type: "object",
	properties,
	required,
});

function text(content: string, details: object): ToolExecutionResult {
	return { content, metadata: { ...details } };
}

function requireString(params: Record<string, unknown>, key: string): string {
	const value = params[key];
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`Missing required string parameter '${key}'`);
	}
	return value;
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
	const value = params[key];
	return typeof value === "string" ? value : undefined;
}

function requireNumber(params: Record<string, unknown>, key: string): number {
	const value = params[key];
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`Missing required number parameter '${key}'`);
	}
	return value;
}

function optionalNumber(params: Record<string, unknown>, key: string): number | undefined {
	const value = params[key];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalBoolean(params: Record<string, unknown>, key: string): boolean | undefined {
	const value = params[key];
	return typeof value === "boolean" ? value : undefined;
}

function isSeverityFilter(value: unknown): value is SeverityFilter {
	return value === "error" || value === "warning" || value === "information" || value === "hint" || value === "all";
}

function severityFilter(params: Record<string, unknown>): SeverityFilter {
	const value = params["severity"];
	if (isSeverityFilter(value)) return value;
	return "all";
}

function asDiagnosticArray(result: { items?: Diagnostic[] } | Diagnostic[] | null | undefined): Diagnostic[] {
	if (!result) return [];
	if (Array.isArray(result)) return result;
	return result.items ?? [];
}

function isDocumentSymbol(symbol: DocumentSymbol | SymbolInfo): symbol is DocumentSymbol {
	return "range" in symbol;
}

/** Why no server ran for the file, so a caller can tell an unknown file type from a server that is not installed. */
function availability(error: unknown): { availability?: { kind: "not_configured"; extension: string } | { kind: "not_installed"; serverId: string } } {
	if (!(error instanceof LspServerLookupError)) return {};
	const { lookup } = error;
	return {
		availability:
			lookup.status === "not_configured"
				? { kind: "not_configured", extension: lookup.extension }
				: { kind: "not_installed", serverId: lookup.server.id },
	};
}

/** Relative paths are taken from the opencode location directory, not the server process cwd. */
function filePathParam(params: Record<string, unknown>, options: WithLspClientOptions): string {
	return resolve(options.directory, requireString(params, "filePath"));
}

async function executeLspDiagnostics(
	params: Record<string, unknown>,
	options: WithLspClientOptions,
): Promise<ToolExecutionResult> {
	const filePath = filePathParam(params, options);
	const severity = severityFilter(params);

	try {
		if (isDirectoryPath(filePath)) {
			const extension = inferExtensionFromDirectory(filePath);
			if (!extension) {
				const message = `No supported source files found in directory: ${filePath}`;
				return text(message, {
					filePath,
					severity,
					mode: "directory",
					diagnostics: [],
					totalDiagnostics: 0,
					truncated: false,
					error: message,
					errorKind: "no_files",
				});
			}

			const output = await aggregateDiagnosticsForDirectory(options, filePath, extension, severity);
			return text(output, {
				filePath,
				severity,
				mode: "directory",
				diagnostics: [],
				totalDiagnostics: 0,
				truncated: false,
			});
		}

		const result = await withLspClient(filePath, async (client) => client.diagnostics(filePath), "diagnostics", options);
		const diagnostics = filterDiagnosticsBySeverity(asDiagnosticArray(result), severity);
		const total = diagnostics.length;
		const truncated = total > DEFAULT_MAX_DIAGNOSTICS;
		const limited = truncated ? diagnostics.slice(0, DEFAULT_MAX_DIAGNOSTICS) : diagnostics;
		const output =
			total === 0
				? "No diagnostics found"
				: [
						...(truncated ? [`Found ${total} diagnostics (showing first ${DEFAULT_MAX_DIAGNOSTICS}):`] : []),
						...limited.map(formatDiagnostic),
					].join("\n");
		return text(output, {
			filePath,
			severity,
			mode: "file",
			diagnostics: diagnostics.map((diagnostic) => ({ file: filePath, diagnostic })),
			totalDiagnostics: total,
			truncated,
		});
	} catch (error) {
		const message = handleMissingDependencyError(error);
		if (message) {
			return text(message, {
				filePath,
				severity,
				mode: "file",
				diagnostics: [],
				totalDiagnostics: 0,
				truncated: false,
				error: message,
				errorKind: "missing_dependency",
				...availability(error),
			});
		}
		throw error;
	}
}

async function executeLspGotoDefinition(
	params: Record<string, unknown>,
	options: WithLspClientOptions,
): Promise<ToolExecutionResult> {
	const filePath = filePathParam(params, options);
	const line = requireNumber(params, "line");
	const character = requireNumber(params, "character");

	try {
		const result = await withLspClient(
			filePath,
			async (client) => client.definition(filePath, line, character),
			"definition",
			options,
		);
		const locations: Array<Location | LocationLink> = !result ? [] : Array.isArray(result) ? result : [result];
		const details = { filePath, line, character, locations };
		if (locations.length === 0) return text("No definition found", details);
		return text(locations.map(formatLocation).join("\n"), details);
	} catch (error) {
		const message = handleMissingDependencyError(error);
		if (message) {
			return text(message, {
				filePath,
				line,
				character,
				locations: [],
				error: message,
				errorKind: "missing_dependency",
			});
		}
		throw error;
	}
}

async function executeLspFindReferences(
	params: Record<string, unknown>,
	options: WithLspClientOptions,
): Promise<ToolExecutionResult> {
	const filePath = filePathParam(params, options);
	const line = requireNumber(params, "line");
	const character = requireNumber(params, "character");
	const includeDeclaration = optionalBoolean(params, "includeDeclaration") ?? true;

	try {
		const result = await withLspClient(
			filePath,
			async (client) => client.references(filePath, line, character, includeDeclaration),
			"references",
			options,
		);
		const references = Array.isArray(result) ? result : [];
		const total = references.length;
		const truncated = total > DEFAULT_MAX_REFERENCES;
		const limited = truncated ? references.slice(0, DEFAULT_MAX_REFERENCES) : references;
		const details = {
			filePath,
			line,
			character,
			references,
			totalReferences: total,
			truncated,
		};
		if (total === 0) return text("No references found", details);
		const output = [
			...(truncated ? [`Found ${total} references (showing first ${DEFAULT_MAX_REFERENCES}):`] : []),
			...limited.map(formatLocation),
		].join("\n");
		return text(output, details);
	} catch (error) {
		const message = handleMissingDependencyError(error);
		if (message) {
			return text(message, {
				filePath,
				line,
				character,
				references: [],
				totalReferences: 0,
				truncated: false,
				error: message,
				errorKind: "missing_dependency",
			});
		}
		throw error;
	}
}

async function executeLspSymbols(
	params: Record<string, unknown>,
	options: WithLspClientOptions,
): Promise<ToolExecutionResult> {
	const filePath = filePathParam(params, options);
	const rawScope = optionalString(params, "scope") ?? "document";
	const scope = rawScope === "workspace" ? "workspace" : "document";
	const limit = Math.min(optionalNumber(params, "limit") ?? DEFAULT_MAX_SYMBOLS, DEFAULT_MAX_SYMBOLS);

	try {
		if (scope === "workspace") {
			const query = optionalString(params, "query");
			if (!query) {
				const message = "Error: 'query' is required for workspace scope";
				return text(message, {
					filePath,
					scope,
					symbols: [],
					totalSymbols: 0,
					truncated: false,
					error: message,
					errorKind: "missing_query",
				});
			}

			const symbols = await withLspClient(
				filePath,
				async (client) => client.workspaceSymbols(query),
				"workspaceSymbols",
				options,
			);
			return formatSymbolsResult(filePath, scope, symbols, limit, query);
		}

		const symbols = await withLspClient(
			filePath,
			async (client) => client.documentSymbols(filePath),
			"documentSymbols",
			options,
		);
		return formatSymbolsResult(filePath, scope, symbols, limit);
	} catch (error) {
		const message = handleMissingDependencyError(error);
		if (message) {
			const query = optionalString(params, "query");
			return text(message, {
				filePath,
				scope,
				symbols: [],
				totalSymbols: 0,
				truncated: false,
				error: message,
				errorKind: "missing_dependency",
				...(query === undefined ? {} : { query }),
			});
		}
		throw error;
	}
}

function formatSymbolsResult(
	filePath: string,
	scope: "document" | "workspace",
	symbols: Array<DocumentSymbol | SymbolInfo>,
	limit: number,
	query?: string,
): ToolExecutionResult {
	const total = symbols.length;
	const truncated = total > limit;
	const limited = truncated ? symbols.slice(0, limit) : symbols;
	const details = {
		filePath,
		scope,
		symbols,
		totalSymbols: total,
		truncated,
		...(query === undefined ? {} : { query }),
	};
	if (total === 0) return text("No symbols found", details);

	const lines: string[] = [];
	if (truncated) lines.push(`Found ${total} symbols (showing first ${limit}):`);
	const documentSymbols = limited.filter(isDocumentSymbol);
	if (documentSymbols.length === limited.length) {
		lines.push(...documentSymbols.map((symbol) => formatDocumentSymbol(symbol)));
	} else {
		lines.push(...limited.filter((symbol): symbol is SymbolInfo => !isDocumentSymbol(symbol)).map(formatSymbolInfo));
	}
	return text(lines.join("\n"), details);
}

export const LSP_TOOLS: readonly LspTool[] = [
	{
		name: "lsp_diagnostics",
		description: "Get errors, warnings, and hints for a source file or directory.",
		input: objectSchema(
			{
				filePath: { type: "string", description: "File or directory path to check." },
				severity: {
					type: "string",
					enum: ["error", "warning", "information", "hint", "all"],
					description: "Severity filter. Defaults to all.",
				},
			},
			["filePath"],
		),
		execute: executeLspDiagnostics,
	},
	{
		name: "lsp_goto_definition",
		description: "Find where a symbol is defined.",
		input: objectSchema(
			{
				filePath: { type: "string", description: "Source file containing the symbol." },
				line: { type: "number", description: "1-based line number." },
				character: { type: "number", description: "0-based column." },
			},
			["filePath", "line", "character"],
		),
		execute: executeLspGotoDefinition,
	},
	{
		name: "lsp_find_references",
		description: "Find references of a symbol across the workspace.",
		input: objectSchema(
			{
				filePath: { type: "string", description: "Source file containing the symbol." },
				line: { type: "number", description: "1-based line number." },
				character: { type: "number", description: "0-based column." },
				includeDeclaration: { type: "boolean", description: "Include the declaration. Defaults to true." },
			},
			["filePath", "line", "character"],
		),
		execute: executeLspFindReferences,
	},
	{
		name: "lsp_symbols",
		description: "List document symbols or search workspace symbols.",
		input: objectSchema(
			{
				filePath: { type: "string", description: "File path used as LSP context." },
				scope: {
					type: "string",
					enum: ["document", "workspace"],
					description: "Use document for file outline or workspace for project-wide search.",
				},
				query: { type: "string", description: "Workspace symbol query." },
				limit: { type: "number", description: "Maximum number of symbols to return." },
			},
			["filePath", "scope"],
		),
		execute: executeLspSymbols,
	},
];

/** One language-server pool per plugin instance; `stop` ends every server it started. */
export function createLspRuntime(directory: string, manager = new LspManager()) {
	// The config is re-read on every call, so each ignored project entry is reported once per plugin instance.
	const warned = new Set<string>();
	return {
		run(tool: LspTool, params: Record<string, unknown>, signal?: AbortSignal) {
			const servers = getMergedServers(directory, process.env, (ignored) => {
				const key = JSON.stringify([ignored.path, ignored.id, ignored.fields]);
				if (warned.has(key)) return;
				warned.add(key);
				warnIgnoredProjectEntry(ignored);
			});
			return tool.execute(params, { manager, servers, directory, ...(signal ? { signal } : {}) });
		},
		stop: () => manager.stopAll(),
	};
}
