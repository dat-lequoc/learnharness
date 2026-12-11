import * as fs from "node:fs/promises";
import * as path from "node:path";

export const dynamic = "force-dynamic";

export interface UploadedFileMetadata {
	name: string;
	path: string;
	size: number;
	type: string;
}

/**
 * Sanitize an uploaded filename so it lands directly under /tmp/<safeName>
 * without path traversal or control characters.
 */
export function sanitizeUploadFilename(rawName: string, fallbackIndex = 0): string {
	const base = path
		.basename(rawName || "")
		.replace(/[\x00-\x1f/\\]+/g, "_")
		.replace(/^\.+/, "")
		.trim();
	return base || `upload-${Date.now()}-${fallbackIndex}`;
}

export async function saveUploadedFiles(
	files: readonly File[],
	targetDir = "/tmp",
): Promise<UploadedFileMetadata[]> {
	await fs.mkdir(targetDir, { recursive: true });
	const saved: UploadedFileMetadata[] = [];
	for (let i = 0; i < files.length; i++) {
		const file = files[i]!;
		const safeName = sanitizeUploadFilename(file.name, i);
		const destPath = path.join(/* turbopackIgnore: true */ targetDir, safeName);
		const bytes = new Uint8Array(await file.arrayBuffer());
		await fs.writeFile(destPath, bytes);
		saved.push({
			name: file.name || safeName,
			path: destPath,
			size: bytes.byteLength,
			type: file.type || "application/octet-stream",
		});
	}
	return saved;
}

export async function POST(request: Request) {
	try {
		const form = await request.formData();
		const entries = [...form.getAll("files"), ...form.getAll("file")].filter(
			(f): f is File => f instanceof File,
		);
		if (entries.length === 0) {
			return Response.json({ files: [] as UploadedFileMetadata[], error: "no files provided" }, { status: 400 });
		}
		const saved = await saveUploadedFiles(entries, "/tmp");
		return Response.json({ files: saved });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ files: [] as UploadedFileMetadata[], error: message }, { status: 500 });
	}
}
