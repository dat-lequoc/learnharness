import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "lh-codex-catalog-"));
const stateDir = join(root, ".my-codex");
const licenseFile = join(stateDir, "profiles", "default", "home", ".ch-relay", "license.key");
mkdirSync(join(stateDir, "profiles", "default", "home", ".ch-relay"), { recursive: true });
writeFileSync(join(stateDir, "default"), "default\n", { mode: 0o600 });
process.env.LH_DATA_DIR = join(root, "data");
process.env.MY_CODEX_STATE = stateDir;
process.env.LH_CODEX_RELAY_URL = "http://relay.test/v1";
delete process.env.LH_CODEX_RELAY_LICENSE_FILE;
process.env.OPENROUTER_API_KEY ??= "test-key-openrouter-catalog";

const { catalogProviders, modelCatalog, validateModelsSettings } = await import("../src/server/model-catalog.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { isSubscriptionModel, subscriptionLabel } = await import("../src/core/prices.ts");
const { CODEX_PROVIDER } = await import("../src/agent/codex-relay.ts");

after(() => rmSync(root, { recursive: true, force: true }));

test("Codex models federate only while a my-codex relay license exists", () => {
	writeFileSync(licenseFile, "lk_test\n", { mode: 0o600 });
	const provider = catalogProviders().find((entry) => entry.id === CODEX_PROVIDER);
	assert.ok(provider && provider.keyPresent);
	assert.equal(providerKeyPresent(CODEX_PROVIDER), true);
	const models = modelCatalog().models.filter((entry) => entry.provider === CODEX_PROVIDER);
	assert.ok(models.some((entry) => entry.id === "gpt-6.2-sol"));
	assert.equal(validateModelsSettings({ strong: { model: { provider: CODEX_PROVIDER, id: "gpt-6.2-sol" } } }).ok, true);
	assert.equal(subscriptionLabel(CODEX_PROVIDER + ":gpt-6.2-sol"), "OpenAI Codex");
	assert.equal(isSubscriptionModel(CODEX_PROVIDER + ":gpt-6.2-sol"), true);

	rmSync(licenseFile, { force: true });
	const missing = catalogProviders().find((entry) => entry.id === CODEX_PROVIDER);
	assert.ok(missing && !missing.keyPresent);
	assert.equal(providerKeyPresent(CODEX_PROVIDER), false);
	assert(!modelCatalog().models.some((entry) => entry.provider === CODEX_PROVIDER));
	assert.equal(validateModelsSettings({ strong: { model: { provider: CODEX_PROVIDER, id: "gpt-6.2-sol" } } }).ok, true, "saved Codex pins stay editable while the license is missing");
});
