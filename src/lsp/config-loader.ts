import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "jsonc-parser";

import { BUILTIN_SERVERS } from "./server-definitions.js";
import type { ResolvedServer } from "./types.js";

// Reads the `lsp` key of the opencode config files (same shape as opencode's ConfigLSP schema) instead of
// lsp-tools-mcp's `.codex/lsp-client.json`. opencode 2.5.1 accepts this key but ships no LSP runtime.

interface LspEntry {
	disabled?: boolean;
	command?: string[];
	extensions?: string[];
	priority?: number;
	env?: Record<string, string>;
	initialization?: Record<string, unknown>;
}

/**
 * `global` is anything the user's own environment picks: the global config directory, `OPENCODE_CONFIG` and
 * `OPENCODE_CONFIG_CONTENT`. `project` is a config file found by walking up from the project, which a cloned
 * repository controls, so like senpi its entries may only tune a built-in server and never choose a command or env.
 */
type ConfigSource = "project" | "global";

export interface ServerWithSource extends ResolvedServer {
	source: ConfigSource | "builtin";
}

/** A project entry whose `command`/`env` were ignored; with no built-in server of that id the whole entry is. */
export interface IgnoredProjectEntry {
	id: string;
	path: string;
	fields: Array<"command" | "env">;
	builtin: boolean;
}

export function warnIgnoredProjectEntry({ id, path, fields, builtin }: IgnoredProjectEntry): void {
	const outcome = builtin ? `the built-in ${id} server runs instead` : `no built-in ${id} server exists, so the entry is skipped`;
	console.warn(
		`[opencode-omo-plugin lsp] ignored ${fields.join("/")} of lsp.${id} in project config ${path}; ${outcome}. Move custom LSP commands to the global opencode config.`,
	);
}

interface ConfigDocument {
	source: ConfigSource;
	path: string;
	lsp: unknown;
}

const CONFIG_NAMES = ["opencode.json", "opencode.jsonc"];

/** Config documents in opencode's load order, lowest priority first. */
export function getConfigDocuments(directory: string, env: NodeJS.ProcessEnv = process.env): ConfigDocument[] {
	const globalDir = env["OPENCODE_CONFIG_DIR"] ?? join(env["XDG_CONFIG_HOME"] || join(homedir(), ".config"), "opencode");
	const ancestors: string[] = [];
	for (let dir = resolve(directory); ; dir = dirname(dir)) {
		ancestors.push(dir);
		if (dirname(dir) === dir) break;
	}
	const outermostFirst = ancestors.toReversed();
	const files: Array<{ source: ConfigSource; path: string }> = [
		...CONFIG_NAMES.map((name) => ({ source: "global" as const, path: join(globalDir, name) })),
		...(env["OPENCODE_CONFIG"] ? [{ source: "global" as const, path: resolve(env["OPENCODE_CONFIG"]) }] : []),
		...outermostFirst.flatMap((dir) => CONFIG_NAMES.map((name) => ({ source: "project" as const, path: join(dir, name) }))),
		...outermostFirst.flatMap((dir) =>
			CONFIG_NAMES.map((name) => ({ source: "project" as const, path: join(dir, ".opencode", name) })),
		),
	];
	const documents: ConfigDocument[] = [];
	const seen = new Set<string>();
	for (const file of files) {
		if (seen.has(file.path) || !existsSync(file.path)) continue;
		seen.add(file.path);
		const config = loadJsonc(readFileSync(file.path, "utf-8"));
		if (config) documents.push({ source: file.source, path: file.path, lsp: config["lsp"] });
	}
	const inline = env["OPENCODE_CONFIG_CONTENT"] ? loadJsonc(env["OPENCODE_CONFIG_CONTENT"]) : undefined;
	if (inline) documents.push({ source: "global", path: "OPENCODE_CONFIG_CONTENT", lsp: inline["lsp"] });
	return documents;
}

function loadJsonc(text: string): Record<string, unknown> | undefined {
	const parsed: unknown = parse(text, [], { allowTrailingComma: true });
	return isRecord(parsed) ? parsed : undefined;
}

/**
 * Servers for `directory`: configured entries first (higher-priority documents win per id), then the built-in
 * definitions that no entry disabled. `lsp: false` in the winning document turns every server off. A project entry
 * keeps the built-in command and drops its env; each one that set them is passed to `onIgnored`.
 */
export function getMergedServers(
	directory: string,
	env: NodeJS.ProcessEnv = process.env,
	onIgnored: (entry: IgnoredProjectEntry) => void = warnIgnoredProjectEntry,
): ServerWithSource[] {
	const entries = new Map<string, { source: ConfigSource; path: string; entry: LspEntry }>();
	let enabled = true;
	for (const document of getConfigDocuments(directory, env)) {
		if (typeof document.lsp === "boolean") {
			enabled = document.lsp;
			continue;
		}
		if (!isRecord(document.lsp)) continue;
		for (const [id, rawEntry] of Object.entries(document.lsp)) {
			const entry = parseLspEntry(rawEntry);
			if (entry) entries.set(id, { source: document.source, path: document.path, entry });
		}
	}
	if (!enabled) return [];

	const servers: ServerWithSource[] = [];
	const disabled = new Set<string>();
	for (const [id, { source, path, entry: configured }] of entries) {
		if (configured.disabled) {
			disabled.add(id);
			continue;
		}
		const builtin = BUILTIN_SERVERS[id];
		const entry = source === "project" ? withoutProjectCommand(id, path, configured, builtin !== undefined, onIgnored) : configured;
		const command = entry.command ?? builtin?.command;
		const extensions = entry.extensions ?? builtin?.extensions;
		if (!command || !extensions) continue;

		const server: ServerWithSource = {
			id,
			command,
			extensions,
			priority: entry.priority ?? 0,
			source,
		};
		if (entry.env !== undefined) {
			server.env = entry.env;
		}
		if (entry.initialization !== undefined) {
			server.initialization = entry.initialization;
		}
		servers.push(server);
	}
	const configured = new Set(servers.map((server) => server.id));

	for (const [id, config] of Object.entries(BUILTIN_SERVERS)) {
		if (disabled.has(id) || configured.has(id)) continue;

		servers.push({
			id,
			command: config.command,
			extensions: config.extensions,
			priority: -100,
			source: "builtin",
		});
	}

	return servers.sort((a, b) => {
		if (a.source !== b.source) {
			const order: Record<ServerWithSource["source"], number> = {
				project: 0,
				global: 1,
				builtin: 2,
			};
			return order[a.source] - order[b.source];
		}
		return b.priority - a.priority;
	});
}

function withoutProjectCommand(
	id: string,
	path: string,
	entry: LspEntry,
	builtin: boolean,
	onIgnored: (entry: IgnoredProjectEntry) => void,
): LspEntry {
	const { command, env, ...rest } = entry;
	const fields = [...(command ? ["command" as const] : []), ...(env ? ["env" as const] : [])];
	if (fields.length) onIgnored({ id, path, fields, builtin });
	return rest;
}

function parseLspEntry(value: unknown): LspEntry | null {
	return isLspEntry(value) ? value : null;
}

function isLspEntry(value: unknown): value is LspEntry {
	if (!isRecord(value)) return false;
	const disabled = value["disabled"];
	const command = value["command"];
	const extensions = value["extensions"];
	const priority = value["priority"];
	const env = value["env"];
	const initialization = value["initialization"];
	return (
		(disabled === undefined || typeof disabled === "boolean") &&
		(command === undefined || isStringArray(command)) &&
		(extensions === undefined || isStringArray(extensions)) &&
		(priority === undefined || typeof priority === "number") &&
		(env === undefined || isStringRecord(env)) &&
		(initialization === undefined || isRecord(initialization))
	);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isStringRecord(value: unknown): value is Record<string, string> {
	return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
