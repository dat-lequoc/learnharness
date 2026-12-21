/**
 * Server composition seam for Google Antigravity via the official `agy` CLI
 * (`--output-format stream-json`, `agy models`, `agy usage`, and optional
 * `my-agy` profile isolation).
 */

import {
	ANTIGRAVITY_CHEAP_MODEL,
	ANTIGRAVITY_DEFAULT_LEVEL,
	ANTIGRAVITY_CLI_PROVIDER,
	ANTIGRAVITY_STRONG_MODEL,
	ANTIGRAVITY_VISION_MODEL,
} from "../core/contracts/antigravity-cli.ts";
import { CURRENT_SETTINGS_VERSION, type ModelsSettings } from "../core/settings.ts";
import { readSettings, writeSettings } from "../store/settings.ts";
import {
	antigravityConnected,
	fetchAntigravityQuota,
	getAntigravityStatus,
	refreshAntigravityModels,
	resolveDefaultAntigravitySlotIds,
	selectAntigravityProfile,
	setAntigravityEnabled,
} from "../agent/antigravity.ts";
import { initAuthEnv } from "./keys.ts";

export const ANTIGRAVITY_DEFAULT_SLOTS: ModelsSettings = {
	strong: {
		model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ANTIGRAVITY_STRONG_MODEL },
		thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
	},
	cheap: {
		model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ANTIGRAVITY_CHEAP_MODEL },
		thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
	},
	vision: {
		model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ANTIGRAVITY_VISION_MODEL },
		thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
	},
};

export function applyAntigravityDefaultSlots(): ModelsSettings {
	const current = readSettings() ?? { version: CURRENT_SETTINGS_VERSION };
	const ids = resolveDefaultAntigravitySlotIds();
	const models: ModelsSettings = {
		strong: {
			model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ids.strong },
			thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
		},
		cheap: {
			model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ids.cheap },
			thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
		},
		vision: {
			model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: ids.vision },
			thinkingLevel: ANTIGRAVITY_DEFAULT_LEVEL,
		},
	};
	writeSettings({ ...current, models });
	return models;
}

export async function antigravityStatus(options: { refreshQuota?: boolean; refreshModels?: boolean } = {}) {
	initAuthEnv();
	return getAntigravityStatus(options);
}

export {
	antigravityConnected,
	fetchAntigravityQuota,
	getAntigravityStatus,
	refreshAntigravityModels,
	selectAntigravityProfile,
	setAntigravityEnabled,
};
