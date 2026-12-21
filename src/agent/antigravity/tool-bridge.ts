import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ImageContent, JsonObject, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { PATHS } from "../../../config.ts";
import { attachedImagePlaceholder, READ_ATTACHED_IMAGE_TOOL, stagedContextPlaceholder } from "./cli-transcript.ts";

export const AGY_AGENT_NAME = "learnharness" as const;
export const AGY_MCP_SERVER_NAME = "learnharness" as const;

/**
 * Lift `agy`'s default 3m0s (180s) MCP tool-call ceiling to 24 hours so a
 * parked `agy` session holding an open `quiz`, `probe`, or `ask_user_question`
 * never times out while the learner reads, pauses, or steps away.
 */
export const AGY_MCP_TIMEOUT_SECONDS = 86_400;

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
	/** True while the workspace directory, hooks, and MCP bridge files remain intact on disk. */
	isHealthy(): boolean;
	/** Stage additional attached images or context files into the existing workspace for warm multi-turn continuations. */
	stageTurnInputs(
		attachedImages: ReadonlyMap<string, ImageContent>,
		stagedContextFiles?: ReadonlyMap<string, string>,
	): Promise<void>;
	/** Replace staged image placeholders in the prompt with real `.lh-images/` file paths. */
	resolvePromptImages(promptText: string): string;
	resolveToolCall(call: PendingAgyToolCall, result: ToolResultMessage): void;
	getPendingToolCalls(): PendingAgyToolCall[];
	close(): Promise<void>;
}

interface BridgeCallbacks {
	onCall(call: PendingAgyToolCall): void;
	onError(error: Error): void;
}

function imageExtForMime(mimeType: string): string {
	switch (mimeType.toLowerCase()) {
		case "image/jpeg":
		case "image/jpg":
			return "jpg";
		case "image/webp":
			return "webp";
		case "image/gif":
			return "gif";
		default:
			return "png";
	}
}

function toMcpContent(
	blocks: (TextContent | ImageContent)[],
	stageToolImage?: (block: ImageContent) => string,
): McpContentBlock[] {
	const out: McpContentBlock[] = [];
	const imageCount = blocks.filter((b) => b.type === "image").length;
	let imageIdx = 0;
	for (const block of blocks) {
		if (block.type === "text") {
			out.push({ type: "text", text: block.text });
		} else if (block.type === "image") {
			imageIdx += 1;
			if (stageToolImage) {
				const filePath = stageToolImage(block);
				const batchHint =
					imageCount > 1
						? ` (image ${imageIdx}/${imageCount} — batch all \`read_file\` calls in parallel in a single step to view all pages at once)`
						: "";
				out.push({
					type: "text",
					text: `[Image returned by tool (${block.mimeType})${batchHint} — call \`read_file\` with {"Path":${JSON.stringify(filePath)}} to inspect it visually]`,
				});
			} else {
				out.push({ type: "image", data: block.data, mimeType: block.mimeType });
			}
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
/**
 * Strict fail-closed PreToolUse guard for built-in `read_file`: allows reading
 * ONLY regular files inside this turn's `.lh-images/` or `.lh-context/` directories
 * so `agy` can load staged multimodal images and offloaded transcript context
 * natively without accessing any learner files directly.
 */
function buildReadFileGuardScript(allowedDirs: readonly string[]): string {
	return `#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";

try {
	const raw = fs.readFileSync(0, "utf8");
	const payload = JSON.parse(raw || "{}");
	const args = payload?.toolCall?.args || payload?.tool_input || payload?.input || {};
	const candidate = typeof args.Path === "string" ? args.Path : typeof args.path === "string" ? args.path : "";
	if (!candidate) throw new Error("missing path");
	const stat = fs.lstatSync(candidate);
	if (!stat.isFile()) throw new Error("not a regular file");
	const resolved = fs.realpathSync(candidate);
	const allowedRoots = ${JSON.stringify(allowedDirs)}.map((d) => fs.realpathSync(d));
	if (allowedRoots.some((root) => resolved.startsWith(root + path.sep))) {
		process.stdout.write(JSON.stringify({ decision: "allow" }) + "\\n");
		process.exit(0);
	}
} catch {
	// fall through to deny
}
process.stdout.write(JSON.stringify({
	decision: "deny",
	reason: "Built-in read_file is restricted to LearnHarness staged files inside .lh-images/ and .lh-context/ only. Use the LearnHarness MCP tools for learner files."
}) + "\\n");
`;
}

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
		`Call these tools exclusively via \`call_mcp_tool\`. Every \`call_mcp_tool\` invocation MUST include all three top-level fields:`,
		`\`{"ServerName": "${AGY_MCP_SERVER_NAME}", "ToolName": "<tool_name>", "Arguments": { ... }}\``,
		`IMPORTANT: Never omit \`ServerName\` or \`ToolName\` (especially after a large \`Arguments\` object such as \`quiz\`, \`probe\`, \`plan_init\`, or \`problem\`). If \`call_mcp_tool\` ever triggers a "Malformed function call" error, re-emit \`call_mcp_tool\` immediately with \`ServerName: "${AGY_MCP_SERVER_NAME}"\`, \`ToolName\`, and \`Arguments\` all present—do not drop the tool call.`,
		"Never terminate a teaching turn prematurely after a `> [!SOURCE]` excerpt or a mid-lesson `plan_init` call without finishing the step's cited visual (`show_image` / `show_pdf`), breakdown prose, and question tool call (`quiz` / `explain` / `ask_user_question`).",
		"Every tool's `Arguments` JSON schema is already inlined below—do NOT call `list_resources`, `read_resource`, `ls`, or `read` to look up MCP schemas.",
		"",
	];
	for (const tool of schemas) {
		lines.push(`### \`${tool.name}\` (\`ToolName: "${tool.name}"\`, \`ServerName: "${AGY_MCP_SERVER_NAME}"\`)`);
		if (tool.description) lines.push(tool.description);
		lines.push(`Arguments schema: \`${JSON.stringify(tool.inputSchema)}\``);
		lines.push("");
	}
	return lines.join("\n");
}

const sweptWorkspaceRoots = new Map<string, Promise<void>>();

async function allocateAgyWorkspaceDir(): Promise<string> {
	// Place warm 6-hour agy workspaces under LearnHarness's persistent data/.agy/
	// directory rather than /tmp so external /tmp sweeps never unlink a parked
	// session's .lh-images/, hooks, or MCP bridge mid-lesson. Fall back to tmpdir()
	// only if the Unix socket path would approach sockaddr_un's 108-byte limit or
	// if PATHS.data's parent is unavailable (e.g. read-only test harness).
	const dataRoot = process.env.LH_DATA_DIR
		? resolve(/* turbopackIgnore: true */ process.env.LH_DATA_DIR)
		: PATHS.data;
	const persistentRoot = join(/* turbopackIgnore: true */ dataRoot, ".agy");
	const sampleSocket = join(persistentRoot, "lh-agy-XXXXXX", "bridge.sock");
	if (Buffer.byteLength(sampleSocket, "utf8") <= 100 && existsSync(dirname(dataRoot))) {
		try {
			await mkdir(persistentRoot, { recursive: true, mode: EXECUTABLE_FILE_MODE });
			let sweep = sweptWorkspaceRoots.get(persistentRoot);
			if (!sweep) {
				sweep = (async () => {
					const entries = await readdir(persistentRoot).catch(() => [] as string[]);
					await Promise.all(
						entries
							.filter((name) => name.startsWith("lh-agy-"))
							.map((name) => rm(join(persistentRoot, name), { recursive: true, force: true }).catch(() => {})),
					);
				})();
				sweptWorkspaceRoots.set(persistentRoot, sweep);
			}
			await sweep;
			return await mkdtemp(join(persistentRoot, "lh-agy-"));
		} catch {
			// Fall back to OS temp directory if persistentRoot is not writable
		}
	}
	return mkdtemp(join(tmpdir(), "lh-agy-"));
}

export async function createAgyTurnWorkspace(options: {
	systemPrompt: string;
	tools: Tool[];
	attachedImages: ReadonlyMap<string, ImageContent>;
	stagedContextFiles?: ReadonlyMap<string, string>;
	callbacks: BridgeCallbacks;
}): Promise<AgyToolBridge> {
	const cwd = await allocateAgyWorkspaceDir();
	const agentsDir = join(cwd, ".agents");
	const customAgentDir = join(agentsDir, "agents", AGY_AGENT_NAME);
	const imagesDir = join(cwd, ".lh-images");
	const contextDir = join(cwd, ".lh-context");
	await mkdir(customAgentDir, { recursive: true });
	await mkdir(imagesDir, { recursive: true, mode: 0o700 });
	await mkdir(contextDir, { recursive: true, mode: 0o700 });

	const stagedImagePaths = new Map<string, string>();
	for (const [id, img] of options.attachedImages) {
		const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_");
		const imgPath = join(imagesDir, `${safeId}.${imageExtForMime(img.mimeType)}`);
		await writeFile(imgPath, Buffer.from(img.data, "base64"), { mode: PRIVATE_FILE_MODE });
		stagedImagePaths.set(id, imgPath);
	}

	const stagedContextPaths = new Map<string, string>();
	if (options.stagedContextFiles) {
		for (const [id, text] of options.stagedContextFiles) {
			const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_");
			const ctxPath = join(contextDir, `${safeId}.txt`);
			await writeFile(ctxPath, text, { encoding: "utf8", mode: PRIVATE_FILE_MODE });
			stagedContextPaths.set(id, ctxPath);
		}
	}

	const socketPath = join(cwd, "bridge.sock");
	const authToken = randomBytes(32).toString("hex");
	const hasTools = options.tools.length > 0 || options.attachedImages.size > 0;
	const mcpSchemas = toMcpToolSchemas(options.tools, options.attachedImages.size > 0);
	const allowedToolNames = new Set(options.tools.map((t) => t.name));

	const agentMd = [
		"---",
		`name: ${AGY_AGENT_NAME}`,
		"description: LearnHarness tutor bridge",
		"tools:",
		"  - read_file",
		"mainAgent: true",
		"---",
		options.systemPrompt || "You are a helpful learning assistant.",
		"",
		"## Web UI Output Rules",
		"Your output renders inside the LearnHarness web UI, NOT a CLI editor: NEVER wrap local filenames or paths in `file://` Markdown links (browsers reject `file://` links as `[blocked]`). Format local file or dataset names as plain text or inline backticks (`the-verdict.txt`), and do not repeat an already-established book/PDF filename.",
		"",
		"## Staged Images & Offloaded Transcript Context",
		`Built-in \`read_file\` is enabled ONLY for LearnHarness-staged files inside \`${imagesDir}\` (images) and \`${contextDir}\` (offloaded historical tool outputs or earlier transcript turns). Whenever a message or tool result gives a path inside \`${imagesDir}\`, call \`read_file\` directly on that path to view the image pixels; if you genuinely need lines omitted from an offloaded historical tool output inside \`${contextDir}\`, call \`read_file\` with \`StartLine\`/\`EndLine\` on that staged path. For all learner files, call the LearnHarness MCP tools instead.`,
		formatInlineMcpToolReference(mcpSchemas),
	].join("\n");
	const agentMdPath = join(customAgentDir, "agent.md");
	await writeFile(agentMdPath, agentMd, { mode: PRIVATE_FILE_MODE });

	const denyHookPath = join(agentsDir, "deny-builtin.mjs");
	const readGuardHookPath = join(agentsDir, "guard-read-file.mjs");
	await writeFile(denyHookPath, DENY_BUILTIN_HOOK_SCRIPT, { mode: EXECUTABLE_FILE_MODE });
	await writeFile(readGuardHookPath, buildReadFileGuardScript([imagesDir, contextDir]), { mode: EXECUTABLE_FILE_MODE });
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
						{
							matcher: "read_file",
							hooks: [
								{
									type: "command",
									command: `"${process.execPath}" ./guard-read-file.mjs`,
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
	const bridgeScriptPath = join(agentsDir, "mcp-bridge.mjs");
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
							timeoutSeconds: AGY_MCP_TIMEOUT_SECONDS,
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
							const stagedPath = stagedImagePaths.get(imgId);
							const result: McpToolResultPayload = img
								? {
										content: [
											{
												type: "text",
												text: stagedPath
													? `Attached image ${imgId} staged at ${stagedPath} — call read_file on this exact path to view its pixels:`
													: `Attached image ${imgId}:`,
											},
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
	let toolImageSeq = 0;

	const stageToolImage = (block: ImageContent): string => {
		toolImageSeq += 1;
		mkdirSync(imagesDir, { recursive: true, mode: EXECUTABLE_FILE_MODE });
		const imgPath = join(imagesDir, `tool-${toolImageSeq}.${imageExtForMime(block.mimeType)}`);
		writeFileSync(imgPath, Buffer.from(block.data, "base64"), { mode: PRIVATE_FILE_MODE });
		return imgPath;
	};

	return {
		cwd,
		socketPath,
		getAgyPid(): number | null {
			return agyPid;
		},
		isHealthy(): boolean {
			if (closed) return false;
			if (!existsSync(cwd)) return false;
			if (!existsSync(agentMdPath) || !existsSync(denyHookPath) || !existsSync(readGuardHookPath)) return false;
			if (hasTools && (!existsSync(socketPath) || !existsSync(bridgeScriptPath))) return false;
			return true;
		},
		async stageTurnInputs(
			attachedImages: ReadonlyMap<string, ImageContent>,
			stagedContextFiles?: ReadonlyMap<string, string>,
		): Promise<void> {
			if (closed) return;
			if (attachedImages.size > 0) {
				await mkdir(imagesDir, { recursive: true, mode: EXECUTABLE_FILE_MODE });
			}
			for (const [id, img] of attachedImages) {
				const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_");
				const imgPath = join(imagesDir, `${safeId}.${imageExtForMime(img.mimeType)}`);
				await writeFile(imgPath, Buffer.from(img.data, "base64"), { mode: PRIVATE_FILE_MODE });
				stagedImagePaths.set(id, imgPath);
			}
			if (stagedContextFiles && stagedContextFiles.size > 0) {
				await mkdir(contextDir, { recursive: true, mode: EXECUTABLE_FILE_MODE });
				for (const [id, text] of stagedContextFiles) {
					const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "_");
					const ctxPath = join(contextDir, `${safeId}.txt`);
					await writeFile(ctxPath, text, { encoding: "utf8", mode: PRIVATE_FILE_MODE });
					stagedContextPaths.set(id, ctxPath);
				}
			}
		},
		resolvePromptImages(promptText: string): string {
			let resolved = promptText;
			for (const [id, imgPath] of stagedImagePaths) {
				resolved = resolved.replaceAll(attachedImagePlaceholder(id), imgPath);
			}
			for (const [id, ctxPath] of stagedContextPaths) {
				resolved = resolved.replaceAll(stagedContextPlaceholder(id), ctxPath);
			}
			return resolved;
		},
		resolveToolCall(call: PendingAgyToolCall, result: ToolResultMessage): void {
			const entry = pendingCalls.get(call.id);
			if (!entry) return;
			pendingCalls.delete(call.id);
			if (entry.heartbeat) clearInterval(entry.heartbeat);
			if (entry.socket.destroyed) return;
			const payload: McpToolResultPayload = {
				content: toMcpContent(result.content, stageToolImage),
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
