import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { LspClientConnection } from "./connection.js";
import {
	DocumentDiagnostics, diagnosticsClock, type DiagnosticPublish, type DiagnosticsClock, type DiagnosticsResult,
} from "./diagnostic-freshness.js";
import { JsonRpcResponseError } from "./errors.js";
import { getLanguageId } from "./language-mappings.js";
import type {
	Diagnostic,
	DocumentSymbol,
	Location,
	LocationLink,
	ResolvedServer,
	SymbolInfo,
} from "./types.js";

interface OpenDocument {
	readonly text: string;
	readonly diagnostics: DocumentDiagnostics;
	readonly synchronized: Promise<void>;
}

export class LspClient extends LspClientConnection {
	private readonly documents = new Map<string, OpenDocument>();
	private pullSupported = true;

	constructor(root: string, server: ResolvedServer, private readonly clock: DiagnosticsClock = diagnosticsClock) {
		super(root, server);
	}

	protected override onDiagnosticPublish(publish: DiagnosticPublish): void {
		this.documents.get(publish.uri)?.diagnostics.publish(publish);
	}

	private synchronize(filePath: string): OpenDocument {
		const absPath = resolve(filePath);
		const uri = pathToFileURL(absPath).href;
		const text = readFileSync(absPath, "utf-8");

		const prior = this.documents.get(uri);
		if (prior?.text === text) return prior;

		const diagnostics = prior?.diagnostics ?? new DocumentDiagnostics(this.clock);
		const version = diagnostics.advance();
		const synchronized = prior
			? prior.synchronized.then(async () => {
				await this.sendNotification("textDocument/didChange", {
					textDocument: { uri, version },
					contentChanges: [{ text }],
				});
				await this.sendNotification("textDocument/didSave", { textDocument: { uri }, text });
			})
			: this.sendNotification("textDocument/didOpen", {
				textDocument: { uri, languageId: getLanguageId(extname(absPath)), version, text },
			});
		const document = { text, diagnostics, synchronized };
		this.documents.set(uri, document);
		return document;
	}

	async openFile(filePath: string): Promise<void> {
		await this.synchronize(filePath).synchronized;
	}

	async definition(
		filePath: string,
		line: number,
		character: number,
	): Promise<Location | LocationLink | Array<Location | LocationLink> | null> {
		const absPath = resolve(filePath);
		await this.openFile(absPath);
		return this.sendRequest<Location | LocationLink | Array<Location | LocationLink> | null>(
			"textDocument/definition",
			{
				textDocument: { uri: pathToFileURL(absPath).href },
				position: { line: line - 1, character },
			},
		);
	}

	async references(filePath: string, line: number, character: number, includeDeclaration = true): Promise<Location[]> {
		const absPath = resolve(filePath);
		await this.openFile(absPath);
		return this.sendRequest<Location[]>("textDocument/references", {
			textDocument: { uri: pathToFileURL(absPath).href },
			position: { line: line - 1, character },
			context: { includeDeclaration },
		});
	}

	async documentSymbols(filePath: string): Promise<Array<DocumentSymbol | SymbolInfo>> {
		const absPath = resolve(filePath);
		await this.openFile(absPath);
		return this.sendRequest<Array<DocumentSymbol | SymbolInfo>>("textDocument/documentSymbol", {
			textDocument: { uri: pathToFileURL(absPath).href },
		});
	}

	async workspaceSymbols(query: string): Promise<SymbolInfo[]> {
		return this.sendRequest<SymbolInfo[]>("workspace/symbol", { query });
	}

	async diagnostics(filePath: string, signal?: AbortSignal): Promise<DiagnosticsResult> {
		signal?.throwIfAborted();
		const absPath = resolve(filePath);
		const uri = pathToFileURL(absPath).href;
		const doc = this.synchronize(absPath);
		await doc.synchronized;
		return doc.diagnostics.collect(absPath, {
			supported: () => this.pullSupported,
			request: async (active) => {
				await this.documents.get(uri)?.synchronized;
				active.throwIfAborted();
				try {
					const result = await this.sendRequest<{ items?: Diagnostic[] } | null>(
						"textDocument/diagnostic", { textDocument: { uri } }, active,
					);
					return result?.items;
				} catch (error) {
					if (!(error instanceof JsonRpcResponseError)) throw error;
					if (error.code === -32601 || /unsupported|not supported|method not found|unknown request/i.test(error.message)) {
						this.pullSupported = false;
					}
					return undefined;
				}
			},
		}, signal);
	}
}
