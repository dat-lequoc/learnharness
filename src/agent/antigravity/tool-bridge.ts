import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImageContent, JsonObject, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { READ_ATTACHED_IMAGE_TOOL } from "./transcript.ts";

export const AGY_AGENT_NAME = "learnharness" as const;
export const AGY_MCP_SERVER_NAME = "learnharness" as const;

const PROGRESS_HEARTBEAT_MS = 30_000;
const PRIVATE_FILE_MODE = 0o600;
const EXECUTABLE_FILE_MODE = 0o700;

export interface PendingAgyToolCall {
	id: string;
	name: string;
	arguments: JsonObject;
	rpcId: string | number;
	progressToken?: string | number;
}

interface McpContentBlock {
	type: "text" | "image";
	text?: string;
	data?: string;
	mimeType?: string;
}

interface McpToolResultPayload {
	content: McpContentBlock[];
	isError?: boolean;
}

export interface AgyToolBridge {
	cwd: string;
	socketPath: string;
	/** User-owned PID of the `agy.bin` parent that spawned `mcp-bridge.mjs` (when connected). */
	getAgyPid(): number | null;
	resolveToolCall(call: PendingAgyToolCall, result: ToolResultMessage): void;
	getPendingToolCalls(): PendingAgyToolCall[];
	close(): Promise<void>;
}

interface BridgeCallbacks {
	onCall(call: PendingAgyToolCall): void;
	onError(error: Error): void;
}

function toMcpContent(blocks: (TextContent | ImageContent)[]): McpContentBlock[] {
	const out: McpContentBlock[] = [];
	for (const block of blocks) {
		if (block.type === "text") {
			out.push({ type: "text", text: block.text });
		} else if (block.type === "image") {
			out.push({ type: "image", data: block.data, mimeType: block.mimeType });
		}
	}
	if (out.length === 0) out.push({ type: "text", text: "" });
	return out;
}

function toMcpToolSchemas(tools: Tool[], hasAttachedImages: boolean): Array<{ name: string; description: string; inputSchema: unknown }> {
	const schemas: Array<{ name: string; description: string; inputSchema: unknown }> = tools.map((tool) => ({
		name: tool.name,
		description: tool.description,
		inputSchema: JSON.parse(JSON.stringify(tool.parameters)) as unknown,
	}));

	if (hasAttachedImages) {
		schemas.push({
			name: READ_ATTACHED_IMAGE_TOOL,
			description: "Inspect an image attached to the learner's message or transcript by its image ID (e.g. 'img-1').",
			inputSchema: {
				type: "object",
				properties: {
					id: { type: "string", description: "Attached image ID such as 'img-1'." },
				},
				required: ["id"],
			},
		});
	}

	return schemas;
}

/**
 * Self-contained zero-dependency Node.js stdio MCP server spawned by `agy`.
 * Connects back to LearnHarness over a mode-0600 Unix domain socket in the
 * per-turn temp directory (works seamlessly across `my-agy` Gluetun `nsenter -n`
 * network namespaces because the host filesystem `/tmp` is shared).
 */
const STDIO_MCP_BRIDGE_SCRIPT = `#!/usr/bin/env node
import * as net from "node:net";
import * as readline from "node:readline";

const socketPath = process.argv[2];
const authToken = process.env.LH_AGY_TOKEN || "";
if (!socketPath) {
	process.stderr.write("lh-agy-mcp-bridge: missing socketPath\\n");
	process.exit(2);
}

function writeJsonRpc(msg) {
	process.stdout.write(JSON.stringify(msg) + "\\n");
}

const pending = new Map();
let connected = false;
const outboundQueue = [];

const sock = net.createConnection(socketPath);
sock.setEncoding("utf8");

function sendToHost(payload) {
	const line = JSON.stringify(payload) + "\\n";
	if (connected) {
		sock.write(line);
	} else {
		outboundQueue.push(line);
	}
}

sock.on("connect", () => {
	connected = true;
	sock.write(JSON.stringify({ type: "hello", token: authToken, pid: process.pid, ppid: process.ppid }) + "\\n");
	while (outboundQueue.length > 0) {
		sock.write(outboundQueue.shift());
	}
});

let sockBuf = "";
sock.on("data", (chunk) => {
	sockBuf += chunk;
	let nl;
	while ((nl = sockBuf.indexOf("\\n")) >= 0) {
		const raw = sockBuf.slice(0, nl).trim();
		sockBuf = sockBuf.slice(nl + 1);
		if (!raw) continue;
		let msg;
		try {
			msg = JSON.parse(raw);
		} catch {
			continue;
		}
		if (msg.type === "list_result") {
			const waiter = pending.get(msg.rpcId);
			if (waiter) {
				pending.delete(msg.rpcId);
				writeJsonRpc({ jsonrpc: "2.0", id: msg.rpcId, result: { tools: msg.tools || [] } });
			}
		} else if (msg.type === "call_result") {
			const waiter = pending.get(msg.rpcId);
			if (waiter) {
				pending.delete(msg.rpcId);
				writeJsonRpc({ jsonrpc: "2.0", id: msg.rpcId, result: msg.result });
			}
		} else if (msg.type === "progress" && msg.progressToken !== undefined) {
			writeJsonRpc({
				jsonrpc: "2.0",
				method: "notifications/progress",
				params: {
					progressToken: msg.progressToken,
					progress: msg.progress ?? 1,
					message: "Waiting for LearnHarness tool result",
				},
			});
		}
	}
});

sock.on("close", () => {
	for (const [rpcId] of pending) {
		writeJsonRpc({
			jsonrpc: "2.0",
			id: rpcId,
			result: {
				content: [{ type: "text", text: "LearnHarness bridge closed." }],
				isError: true,
			},
		});
	}
	pending.clear();
});

sock.on("error", () => {
	process.exit(1);
});

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let msg;
	try {
		msg = JSON.parse(trimmed);
	} catch {
		return;
	}
	if (!msg || typeof msg !== "object") return;
	const id = msg.id;
	const method = msg.method;

	if (method === "initialize") {
		writeJsonRpc({
			jsonrpc: "2.0",
			id,
			result: {
				protocolVersion: msg.params?.protocolVersion || "2024-11-05",
				capabilities: { tools: {} },
				serverInfo: { name: "learnharness", version: "1.0.0" },
			},
		});
		return;
	}
	if (typeof method === "string" && method.startsWith("notifications/")) {
		return;
	}
	if (method === "ping") {
		if (id !== undefined) writeJsonRpc({ jsonrpc: "2.0", id, result: {} });
		return;
	}
	if (method === "tools/list") {
		pending.set(id, "list");
		sendToHost({ type: "list", rpcId: id });
		return;
	}
	if (method === "tools/call") {
		pending.set(id, "call");
		sendToHost({
			type: "call",
			rpcId: id,
			name: msg.params?.name || "",
			arguments: msg.params?.arguments && typeof msg.params.arguments === "object" ? msg.params.arguments : {},
			progressToken: msg.params?._meta?.progressToken,
		});
		return;
	}
	if (id !== undefined) {
		writeJsonRpc({ jsonrpc: "2.0", id, result: {} });
	}
});

rl.on("close", () => {
	try { sock.end(); } catch {}
	process.exit(0);
});
`;

/**
 * Lightweight PreToolUse hook that blocks any stray built-in `agy` tool so
 * LearnHarness keeps exclusive authority over tool execution. Only matched
 * against non-MCP built-ins (0ms overhead on normal LearnHarness MCP tools).
 */
const DENY_BUILTIN_HOOK_SCRIPT = `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
	decision: "deny",
	reason: "Built-in CLI tools are disabled in LearnHarness. Call only the declared LearnHarness MCP tools."
}) + "\\n");
`;

const BLOCKED_BUILTINS_MATCHER = [
	"manage_task",
	"list_resources",
	"read_resource",
	"run_command",
	"view_file",
	"write_to_file",
	"replace_file_content",
	"multi_replace_file_content",
	"grep_search",
	"find_by_name",
	"list_dir",
	"ask_question",
	"search_web",
	"read_url_content",
	"browser_.*",
	"invoke_subagent",
	"define_subagent",
	"schedule",
].join("|");

function constantTimeTokenMatch(expected: string, candidate: string): boolean {
	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(candidate, "utf8");
	return a.length === b.length && timingSafeEqual(a, b);
}

function formatInlineMcpToolReference(
	schemas: ReadonlyArray<{ name: string; description: string; inputSchema: unknown }>,
): string {
	if (schemas.length === 0) return "";
	const lines = [
		"",
		`## LearnHarness MCP Tools (ServerName: "${AGY_MCP_SERVER_NAME}")`,
		`Call these tools exclusively via \`call_mcp_tool\` with \`ServerName: "${AGY_MCP_SERVER_NAME}"\`, \`ToolName\`, and \`Arguments\`.`,
		"Every tool's complete parameter schema is already inlined below—do NOT call `list_resources`, `read_resource`, `ls`, or `read` to look up MCP schemas.",
		"",
	];
	for (const tool of schemas) {
		lines.push(`### \`${tool.name}\``);
		if (tool.description) lines.push(tool.description);
		lines.push(`Schema: \`${JSON.stringify(tool.inputSchema)}\``);
		lines.push("");
	}
	return lines.join("\n");
}

export async function createAgyTurnWorkspace(options: {
	systemPrompt: string;
	tools: Tool[];
	attachedImages: ReadonlyMap<string, ImageContent>;
	callbacks: BridgeCallbacks;
}): Promise<AgyToolBridge> {
	const cwd = await mkdtemp(join(tmpdir(), "lh-agy-"));
	const agentsDir = join(cwd, ".agents");
	const customAgentDir = join(agentsDir, "agents", AGY_AGENT_NAME);
	await mkdir(customAgentDir, { recursive: true });

	const socketPath = join(cwd, "bridge.sock");
	const authToken = randomBytes(32).toString("hex");
	const hasTools = options.tools.length > 0 || options.attachedImages.size > 0;
	const mcpSchemas = toMcpToolSchemas(options.tools, options.attachedImages.size > 0);
	const allowedToolNames = new Set(options.tools.map((t) => t.name));

	const agentMd = [
		"---",
		`name: ${AGY_AGENT_NAME}`,
		"description: LearnHarness tutor bridge",
		"tools: []",
		"mainAgent: true",
		"---",
		options.systemPrompt || "You are a helpful learning assistant.",
		formatInlineMcpToolReference(mcpSchemas),
	].join("\n");
	await writeFile(join(customAgentDir, "agent.md"), agentMd, { mode: PRIVATE_FILE_MODE });

	const denyHookPath = join(agentsDir, "deny-builtin.mjs");
	await writeFile(denyHookPath, DENY_BUILTIN_HOOK_SCRIPT, { mode: EXECUTABLE_FILE_MODE });
	await writeFile(
		join(agentsDir, "hooks.json"),
		JSON.stringify(
			{
				"learnharness-block-builtins": {
					enabled: true,
					PreToolUse: [
						{
							matcher: BLOCKED_BUILTINS_MATCHER,
							hooks: [
								{
									type: "command",
									command: `"${process.execPath}" ./deny-builtin.mjs`,
									timeout: 5,
								},
							],
						},
					],
				},
			},
			null,
			2,
		) + "\n",
		{ mode: PRIVATE_FILE_MODE },
	);

	let server: net.Server | null = null;
	let agyPid: number | null = null;
	const sockets = new Set<net.Socket>();
	const pendingCalls = new Map<
		string,
		{
			call: PendingAgyToolCall;
			socket: net.Socket;
			heartbeat?: NodeJS.Timeout;
		}
	>();

	if (hasTools) {
		const bridgeScriptPath = join(agentsDir, "mcp-bridge.mjs");
		await writeFile(bridgeScriptPath, STDIO_MCP_BRIDGE_SCRIPT, { mode: EXECUTABLE_FILE_MODE });
		await writeFile(
			join(agentsDir, "mcp_config.json"),
			JSON.stringify(
				{
					mcpServers: {
						[AGY_MCP_SERVER_NAME]: {
							command: process.execPath,
							args: [bridgeScriptPath, socketPath],
							env: { LH_AGY_TOKEN: authToken },
						},
					},
				},
				null,
				2,
			) + "\n",
			{ mode: PRIVATE_FILE_MODE },
		);

		server = net.createServer((socket) => {
			sockets.add(socket);
			socket.setEncoding("utf8");
			let authenticated = false;
			let buf = "";

			socket.on("close", () => {
				sockets.delete(socket);
			});

			socket.on("error", () => {
				sockets.delete(socket);
			});

			socket.on("data", (chunk: string) => {
				buf += chunk;
				let nl: number;
				while ((nl = buf.indexOf("\n")) >= 0) {
					const raw = buf.slice(0, nl).trim();
					buf = buf.slice(nl + 1);
					if (!raw) continue;
					let msg: Record<string, unknown>;
					try {
						msg = JSON.parse(raw) as Record<string, unknown>;
					} catch {
						continue;
					}

					if (!authenticated) {
						if (msg.type === "hello" && typeof msg.token === "string" && constantTimeTokenMatch(authToken, msg.token)) {
							authenticated = true;
							if (typeof msg.ppid === "number" && Number.isInteger(msg.ppid) && msg.ppid > 1) {
								agyPid = msg.ppid;
							}
							continue;
						}
						socket.destroy();
						return;
					}

					if (msg.type === "list") {
						socket.write(JSON.stringify({ type: "list_result", rpcId: msg.rpcId, tools: mcpSchemas }) + "\n");
						continue;
					}

					if (msg.type === "call") {
						const rpcId = msg.rpcId as string | number;
						const name = typeof msg.name === "string" ? msg.name : "";
						const rawArgs =
							typeof msg.arguments === "object" && msg.arguments !== null && !Array.isArray(msg.arguments)
								? (msg.arguments as JsonObject)
								: {};
						const progressToken =
							typeof msg.progressToken === "string" || typeof msg.progressToken === "number"
								? msg.progressToken
								: undefined;

						// Internal image inspection tool: resolve immediately without surfacing to Pi
						if (name === READ_ATTACHED_IMAGE_TOOL && options.attachedImages.size > 0) {
							const imgId = typeof rawArgs.id === "string" ? rawArgs.id.trim() : "";
							const img = options.attachedImages.get(imgId);
							const result: McpToolResultPayload = img
								? {
										content: [
											{ type: "text", text: `Attached image ${imgId}:` },
											{ type: "image", data: img.data, mimeType: img.mimeType },
										],
									}
								: {
										content: [
											{
												type: "text",
												text: `Unknown attached image "${imgId}". Available IDs: ${[...options.attachedImages.keys()].join(", ")}`,
											},
										],
										isError: true,
									};
							socket.write(JSON.stringify({ type: "call_result", rpcId, result }) + "\n");
							continue;
						}

						if (!allowedToolNames.has(name)) {
							socket.write(
								JSON.stringify({
									type: "call_result",
									rpcId,
									result: {
										content: [{ type: "text", text: `Unknown LearnHarness tool "${name}".` }],
										isError: true,
									},
								}) + "\n",
							);
							continue;
						}

						const call: PendingAgyToolCall = {
							id: `agy_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
							name,
							arguments: rawArgs,
							rpcId,
							progressToken,
						};

						let tick = 0;
						const heartbeat =
							progressToken !== undefined
								? setInterval(() => {
										if (socket.destroyed) return;
										tick++;
										socket.write(
											JSON.stringify({ type: "progress", progressToken, progress: tick }) + "\n",
										);
									}, PROGRESS_HEARTBEAT_MS)
								: undefined;
						heartbeat?.unref();

						pendingCalls.set(call.id, { call, socket, heartbeat });
						options.callbacks.onCall(call);
					}
				}
			});
		});

		await new Promise<void>((resolve, reject) => {
			server!.once("error", reject);
			server!.listen(socketPath, () => {
				server!.off("error", reject);
				resolve();
			});
		});
		await chmod(socketPath, PRIVATE_FILE_MODE).catch(() => {});
	}

	let closed = false;

	return {
		cwd,
		socketPath,
		getAgyPid(): number | null {
			return agyPid;
		},
		resolveToolCall(call: PendingAgyToolCall, result: ToolResultMessage): void {
			const entry = pendingCalls.get(call.id);
			if (!entry) return;
			pendingCalls.delete(call.id);
			if (entry.heartbeat) clearInterval(entry.heartbeat);
			if (entry.socket.destroyed) return;
			const payload: McpToolResultPayload = {
				content: toMcpContent(result.content),
				...(result.isError ? { isError: true } : {}),
			};
			entry.socket.write(JSON.stringify({ type: "call_result", rpcId: call.rpcId, result: payload }) + "\n");
		},
		getPendingToolCalls(): PendingAgyToolCall[] {
			return [...pendingCalls.values()].map((e) => e.call);
		},
		async close(): Promise<void> {
			if (closed) return;
			closed = true;
			for (const entry of pendingCalls.values()) {
				if (entry.heartbeat) clearInterval(entry.heartbeat);
				if (!entry.socket.destroyed) {
					try {
						entry.socket.write(
							JSON.stringify({
								type: "call_result",
								rpcId: entry.call.rpcId,
								result: {
									content: [{ type: "text", text: "Turn ended." }],
									isError: true,
								},
							}) + "\n",
						);
					} catch {
						// ignore write failure on shutdown
					}
				}
			}
			pendingCalls.clear();
			for (const sock of sockets) {
				try {
					sock.destroy();
				} catch {
					// ignore
				}
			}
			sockets.clear();
			if (server) {
				await new Promise<void>((resolve) => server!.close(() => resolve()));
				server = null;
			}
			await rm(cwd, { recursive: true, force: true }).catch(() => {});
		},
	};
}
