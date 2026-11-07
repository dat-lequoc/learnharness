import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { isDestructiveCommand } from "../src/core/access-mode.ts";
import {
	createExecTools,
	listPendingBashConfirmations,
	resolvePendingBashConfirmation,
} from "../src/agent/tools/exec-tools.ts";
import { AccessModeControl, BashConfirmBanner } from "../components/access-mode-control.tsx";

describe("isDestructiveCommand", () => {
	it("allows plain sudo and non-destructive commands without confirmation", () => {
		assert.deepEqual(isDestructiveCommand("ls -la /tmp"), { destructive: false });
		assert.deepEqual(isDestructiveCommand("sudo apt-get update"), { destructive: false });
		assert.deepEqual(isDestructiveCommand("sudo systemctl status nginx"), { destructive: false });
		assert.deepEqual(isDestructiveCommand("git status && git diff"), { destructive: false });
	});

	it("flags rm, sudo rm, rmdir, git reset --hard, and git clean -f for confirmation", () => {
		assert.deepEqual(isDestructiveCommand("rm -rf /tmp/test"), {
			destructive: true,
			reason: "rm",
		});
		assert.deepEqual(isDestructiveCommand("sudo rm -f /tmp/test"), {
			destructive: true,
			reason: "sudo rm",
		});
		assert.deepEqual(isDestructiveCommand("sudo -u root rm /tmp/test"), {
			destructive: true,
			reason: "sudo rm",
		});
		assert.deepEqual(isDestructiveCommand("cd /tmp && rm foo.txt"), {
			destructive: true,
			reason: "rm",
		});
		assert.deepEqual(isDestructiveCommand("git reset --hard HEAD~1"), {
			destructive: true,
			reason: "git reset --hard",
		});
		assert.deepEqual(isDestructiveCommand("git clean -fd"), {
			destructive: true,
			reason: "git clean -f",
		});
	});
});

describe("createExecTools & bash confirmation gate", () => {
	it("returns empty toolset in read-only mode and bash/write/edit in workspace-write & full-access", () => {
		assert.deepEqual(Object.keys(createExecTools({ chatId: "c1", accessMode: "read-only" })), []);
		assert.deepEqual(
			Object.keys(createExecTools({ chatId: "c1", accessMode: "workspace-write" })).sort(),
			["bash", "edit", "write"],
		);
		assert.deepEqual(
			Object.keys(createExecTools({ chatId: "c1", accessMode: "full-access" })).sort(),
			["bash", "edit", "write"],
		);
	});

	it("runs non-destructive bash commands immediately without confirmation", async () => {
		const tools = createExecTools({ chatId: "c_exec", accessMode: "full-access" });
		const res = await tools.bash!.execute("call_1", { command: "echo hello-full-access" });
		const text = (res.content[0] as { text: string }).text;
		assert.match(text, /hello-full-access/);
		assert.match(text, /\[exit code: 0\]/);
	});

	it("pauses destructive commands (rm) until user confirms Allow or Deny", async () => {
		const tmpFile = path.join("/tmp", `lh-confirm-test-${Date.now()}.txt`);
		await fs.writeFile(tmpFile, "to be deleted", "utf-8");

		const tools = createExecTools({ chatId: "c_confirm", accessMode: "full-access" });

		// 1. Test Deny: file must remain on disk
		const denyPromise = tools.bash!.execute("call_deny", { command: `rm -f ${tmpFile}` });
		await new Promise((r) => setTimeout(r, 20));
		const pendingDeny = listPendingBashConfirmations("c_confirm");
		assert.equal(pendingDeny.length, 1);
		assert.equal(pendingDeny[0]!.id, "call_deny");
		assert.equal(pendingDeny[0]!.reason, "rm");
		resolvePendingBashConfirmation("call_deny", "deny");
		const denyRes = await denyPromise;
		assert.match((denyRes.content[0] as { text: string }).text, /denied by the user/);
		const stillExists = await fs.stat(tmpFile).then(() => true, () => false);
		assert.equal(stillExists, true, "file is untouched when user denies rm");

		// 2. Test Allow: file is deleted after confirmation
		const allowPromise = tools.bash!.execute("call_allow", { command: `rm -f ${tmpFile}` });
		await new Promise((r) => setTimeout(r, 20));
		const pendingAllow = listPendingBashConfirmations("c_confirm");
		assert.equal(pendingAllow.length, 1);
		assert.equal(pendingAllow[0]!.id, "call_allow");
		resolvePendingBashConfirmation("call_allow", "allow");
		const allowRes = await allowPromise;
		assert.match((allowRes.content[0] as { text: string }).text, /\[exit code: 0\]/);
		const existsAfterAllow = await fs.stat(tmpFile).then(() => true, () => false);
		assert.equal(existsAfterAllow, false, "file is removed after user confirms Allow");
	});
});

describe("AccessModeControl & BashConfirmBanner UI", () => {
	it("renders the Full access pill trigger and confirmation banner", () => {
		const pillHtml = renderToStaticMarkup(<AccessModeControl />);
		assert.ok(pillHtml.includes('data-testid="access-mode-trigger"'));
		assert.match(pillHtml, /Full access/);

		const bannerHtml = renderToStaticMarkup(
			<BashConfirmBanner
				initialPending={[
					{
						id: "call_rm_1",
						chatId: "c1",
						command: "sudo rm -rf /tmp/old-build",
						workdir: "/home/nightfury",
						reason: "sudo rm",
						createdAt: new Date().toISOString(),
					},
				]}
			/>,
		);
		assert.ok(bannerHtml.includes('data-testid="bash-confirm-card"'));
		assert.match(bannerHtml, /Confirm destructive command \(sudo rm\)/);
		assert.match(bannerHtml, /sudo rm -rf \/tmp\/old-build/);
		assert.ok(bannerHtml.includes('data-testid="bash-confirm-allow"'));
		assert.ok(bannerHtml.includes('data-testid="bash-confirm-deny"'));
	});
});
