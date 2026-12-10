export interface LspServerConfig {
	id: string;
	command: string[];
	extensions: string[];
	disabled?: boolean;
	env?: Record<string, string>;
	initialization?: Record<string, unknown>;
}

export interface ResolvedServer {
	id: string;
	command: string[];
	extensions: string[];
	priority: number;
	env?: Record<string, string>;
	initialization?: Record<string, unknown>;
}

export interface ServerLookupInfo {
	id: string;
	command: string[];
	extensions: string[];
}

export type ServerLookupResult =
	| { status: "found"; server: ResolvedServer }
	| { status: "not_configured"; extension: string; availableServers: string[] }
	| { status: "not_installed"; server: ServerLookupInfo; installHint: string };

export interface Position {
	line: number;
	character: number;
}

export interface Range {
	start: Position;
	end: Position;
}

export interface Location {
	uri: string;
	range: Range;
}

export interface LocationLink {
	targetUri: string;
	targetRange: Range;
	targetSelectionRange: Range;
	originSelectionRange?: Range;
}

export interface SymbolInfo {
	name: string;
	kind: number;
	location: Location;
	containerName?: string;
}

export interface DocumentSymbol {
	name: string;
	kind: number;
	range: Range;
	selectionRange: Range;
	children?: DocumentSymbol[];
}

export interface Diagnostic {
	range: Range;
	severity?: number;
	code?: string | number;
	source?: string;
	message: string;
}

export type SeverityFilter = "error" | "warning" | "information" | "hint" | "all";
