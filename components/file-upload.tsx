"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileIcon, Loader2Icon, PaperclipIcon, UploadIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface UploadedFile {
	id: string;
	name: string;
	path: string;
	size: number;
	type: string;
}

/**
 * Combine the composer's typed text with any uploaded /tmp file paths.
 * When the learner sends files with no typed text, the /tmp paths themselves
 * form the message so the agent can immediately inspect them.
 */
export function formatMessageWithUploads(
	text: string,
	files: readonly Pick<UploadedFile, "path">[],
): string {
	if (files.length === 0) return text;
	const pathsBlock =
		files.length === 1
			? `Uploaded file: ${files[0]!.path}`
			: `Uploaded files:\n${files.map((f) => `- ${f.path}`).join("\n")}`;
	const trimmed = text.trim();
	return trimmed ? `${trimmed}\n\n${pathsBlock}` : pathsBlock;
}

export async function uploadFilesToTmp(
	files: readonly File[],
	fetchLike: typeof fetch = fetch,
): Promise<UploadedFile[]> {
	const form = new FormData();
	for (const file of files) {
		form.append("files", file);
	}
	const res = await fetchLike("/api/uploads", {
		method: "POST",
		body: form,
	});
	let body: { files?: Array<{ name: string; path: string; size: number; type: string }>; error?: string } | null = null;
	try {
		body = (await res.json()) as { files?: Array<{ name: string; path: string; size: number; type: string }>; error?: string };
	} catch {
		throw new Error(`Upload failed (HTTP ${res.status})`);
	}
	if (!res.ok || !body || !Array.isArray(body.files)) {
		throw new Error(body?.error || `Upload failed (HTTP ${res.status})`);
	}
	return body.files.map((f, idx) => ({
		id: `${Date.now()}-${idx}-${f.path}`,
		name: f.name,
		path: f.path,
		size: f.size,
		type: f.type,
	}));
}

function hasFilesInDataTransfer(dt: DataTransfer | null | undefined): boolean {
	if (!dt) return false;
	if (dt.files && dt.files.length > 0) return true;
	if (dt.types) {
		const types = Array.from(dt.types);
		if (types.includes("Files") || types.includes("application/x-moz-file")) return true;
	}
	if (dt.items && Array.from(dt.items).some((item) => item.kind === "file")) return true;
	return false;
}

function extractFilesFromDataTransfer(dt: DataTransfer | null | undefined): File[] {
	if (!dt) return [];
	if (dt.files && dt.files.length > 0) {
		return Array.from(dt.files);
	}
	if (dt.items && dt.items.length > 0) {
		const out: File[] = [];
		for (const item of Array.from(dt.items)) {
			if (item.kind === "file") {
				const f = item.getAsFile();
				if (f) out.push(f);
			}
		}
		return out;
	}
	return [];
}

const handledDropEvents = new WeakSet<Event>();

export function useFileAttachments(opts: { windowDrop?: boolean } = {}) {
	const windowDrop = opts.windowDrop ?? true;
	const [files, setFiles] = useState<UploadedFile[]>([]);
	const filesRef = useRef<UploadedFile[]>([]);
	const [uploading, setUploading] = useState(false);
	const [draggingOver, setDraggingOver] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const addFiles = useCallback(async (incoming: FileList | File[] | null) => {
		const list = incoming ? Array.from(incoming) : [];
		if (list.length === 0) return;
		setUploading(true);
		setError(null);
		try {
			const uploaded = await uploadFilesToTmp(list);
			const next = [...filesRef.current, ...uploaded];
			filesRef.current = next;
			setFiles(next);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setUploading(false);
		}
	}, []);

	const removeFile = useCallback((id: string) => {
		const next = filesRef.current.filter((f) => f.id !== id);
		filesRef.current = next;
		setFiles(next);
	}, []);

	const clearFiles = useCallback(() => {
		filesRef.current = [];
		setFiles([]);
		setError(null);
	}, []);

	// Window-wide drag-and-drop so dropping a file anywhere on the page
	// (over the graph, conversation, question dock, or textarea) uploads it to /tmp.
	useEffect(() => {
		if (!windowDrop || typeof window === "undefined") return;
		let dragDepth = 0;

		const onDragEnter = (e: DragEvent) => {
			if (!hasFilesInDataTransfer(e.dataTransfer)) return;
			e.preventDefault();
			dragDepth++;
			setDraggingOver(true);
		};

		const onDragOver = (e: DragEvent) => {
			if (!hasFilesInDataTransfer(e.dataTransfer)) return;
			e.preventDefault();
			if (e.dataTransfer) {
				e.dataTransfer.dropEffect = "copy";
			}
			setDraggingOver(true);
		};

		const onDragLeave = (e: DragEvent) => {
			dragDepth = Math.max(0, dragDepth - 1);
			if (dragDepth === 0 || e.relatedTarget === null) {
				dragDepth = 0;
				setDraggingOver(false);
			}
		};

		const onDragEnd = () => {
			dragDepth = 0;
			setDraggingOver(false);
		};

		const onDrop = (e: DragEvent) => {
			dragDepth = 0;
			setDraggingOver(false);
			const dropped = extractFilesFromDataTransfer(e.dataTransfer);
			if (dropped.length === 0) return;
			e.preventDefault();
			e.stopPropagation();
			if (handledDropEvents.has(e)) return;
			handledDropEvents.add(e);
			void addFiles(dropped);
		};

		window.addEventListener("dragenter", onDragEnter, true);
		window.addEventListener("dragover", onDragOver, true);
		window.addEventListener("dragleave", onDragLeave, true);
		window.addEventListener("dragend", onDragEnd, true);
		window.addEventListener("drop", onDrop, true);
		return () => {
			window.removeEventListener("dragenter", onDragEnter, true);
			window.removeEventListener("dragover", onDragOver, true);
			window.removeEventListener("dragleave", onDragLeave, true);
			window.removeEventListener("dragend", onDragEnd, true);
			window.removeEventListener("drop", onDrop, true);
		};
	}, [windowDrop, addFiles]);

	const handlePaste = useCallback(
		(e: React.ClipboardEvent) => {
			const pastedFiles = extractFilesFromDataTransfer(e.clipboardData);
			if (pastedFiles.length > 0) {
				if (!e.clipboardData.getData("text/plain")) {
					e.preventDefault();
				}
				void addFiles(pastedFiles);
			}
		},
		[addFiles],
	);

	const handleDragOver = useCallback((e: React.DragEvent) => {
		if (hasFilesInDataTransfer(e.dataTransfer)) {
			e.preventDefault();
			e.stopPropagation();
			if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
			setDraggingOver(true);
		}
	}, []);

	const handleDrop = useCallback(
		(e: React.DragEvent) => {
			setDraggingOver(false);
			const dropped = extractFilesFromDataTransfer(e.dataTransfer);
			if (dropped.length > 0) {
				e.preventDefault();
				e.stopPropagation();
				if (handledDropEvents.has(e.nativeEvent)) return;
				handledDropEvents.add(e.nativeEvent);
				void addFiles(dropped);
			}
		},
		[addFiles],
	);

	return {
		files,
		filesRef,
		uploading,
		draggingOver,
		error,
		setError,
		addFiles,
		removeFile,
		clearFiles,
		handlePaste,
		handleDragOver,
		handleDrop,
	};
}

export function AttachmentChips({
	files,
	uploading,
	draggingOver = false,
	error,
	onRemove,
	onDismissError,
}: {
	files: readonly UploadedFile[];
	uploading: boolean;
	draggingOver?: boolean;
	error: string | null;
	onRemove: (id: string) => void;
	onDismissError: () => void;
}) {
	if (files.length === 0 && !uploading && !draggingOver && !error) return null;
	return (
		<div
			data-testid="attachment-chips"
			className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2 pb-0.5"
		>
			{draggingOver && (
				<div
					data-testid="attachment-drop-hint"
					className="flex items-center gap-1.5 rounded-lg border border-dashed border-primary/60 bg-primary/10 px-2.5 py-1 font-ui text-xs text-foreground"
				>
					<UploadIcon className="size-3.5 text-primary" />
					<span>Drop files to upload to /tmp</span>
				</div>
			)}
			{files.map((f) => (
				<div
					key={f.id}
					data-testid="attachment-chip"
					title={f.path}
					className="flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-2.5 py-1 font-ui text-xs text-foreground"
				>
					<FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate max-w-[12rem] font-medium">{f.name}</span>
					<span className="truncate max-w-[14rem] text-[11px] text-muted-foreground">
						{f.path}
					</span>
					<button
						type="button"
						aria-label={`Remove ${f.name}`}
						onClick={() => onRemove(f.id)}
						className="ml-0.5 rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-3" />
					</button>
				</div>
			))}
			{uploading && (
				<div
					data-testid="attachment-uploading"
					className="flex items-center gap-1.5 rounded-lg border border-dashed border-border px-2.5 py-1 font-ui text-xs text-muted-foreground"
				>
					<Loader2Icon className="size-3.5 animate-spin" />
					<span>Uploading to /tmp…</span>
				</div>
			)}
			{error && (
				<div
					role="alert"
					className="flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-ui text-xs text-destructive"
				>
					<span className="truncate max-w-[18rem]">{error}</span>
					<button
						type="button"
						aria-label="Dismiss upload error"
						onClick={onDismissError}
						className="rounded-sm p-0.5 hover:bg-destructive/20"
					>
						<XIcon className="size-3" />
					</button>
				</div>
			)}
		</div>
	);
}

export function AttachFileButton({
	uploading,
	disabled,
	onPickFiles,
	size = "md",
}: {
	uploading?: boolean;
	disabled?: boolean;
	onPickFiles: (files: FileList | null) => void;
	size?: "sm" | "md";
}) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	return (
		<>
			<input
				ref={fileInputRef}
				type="file"
				multiple
				className="hidden"
				onChange={(e) => {
					onPickFiles(e.target.files);
					e.target.value = "";
				}}
			/>
			<button
				type="button"
				data-testid="attach-file-button"
				aria-label="Attach files"
				title="Upload file to /tmp"
				disabled={disabled || uploading}
				onClick={() => fileInputRef.current?.click()}
				className={cn(
					"flex shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer",
					size === "sm" ? "size-7 rounded-[6px]" : "size-10 rounded-[10px]",
				)}
			>
				{uploading ? <Loader2Icon className="size-4 animate-spin" /> : <PaperclipIcon className="size-4" />}
			</button>
		</>
	);
}
