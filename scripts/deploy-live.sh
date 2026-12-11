#!/usr/bin/env bash
set -euo pipefail

# Atomic release deployment for learnharness.service:
# Builds into .next/standalone without touching the running release in .deploy/current,
# copies into a timestamped .deploy/release-<ts>, atomically swaps .deploy/current,
# restarts systemd, verifies health, and prunes old releases (keeping the latest 2).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY_ROOT="$ROOT/.deploy"
TS="$(date -u +%Y%m%d-%H%M%S)"
RELEASE_DIR="$DEPLOY_ROOT/release-$TS"
CURRENT_LINK="$DEPLOY_ROOT/current"
SERVICE="learnharness.service"

cd "$ROOT"

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
	echo "[deploy] building .next/standalone (live release untouched)..."
	rm -rf .next/standalone
	npm run build
	node scripts/build-server.mjs
	node scripts/smoke-server.mjs
fi

if [[ ! -f "$ROOT/.next/standalone/server.js" ]]; then
	echo "[deploy] ERROR: .next/standalone/server.js not found" >&2
	exit 1
fi

mkdir -p "$DEPLOY_ROOT"
echo "[deploy] staging release -> $RELEASE_DIR"
cp -a "$ROOT/.next/standalone" "$RELEASE_DIR"

if [[ "${FORCE_RESTART:-0}" != "1" ]]; then
	echo "[deploy] waiting for active turns and background jobs on :3480 to finish before restart..."
	node -e '
const deadline = Date.now() + 180_000;
async function isIdle() {
	try {
		const [chatsRes, actRes] = await Promise.all([
			fetch("http://127.0.0.1:3480/api/chats"),
			fetch("http://127.0.0.1:3480/api/activity"),
		]);
		if (!chatsRes.ok || !actRes.ok) return true;
		const { chats = [] } = await chatsRes.json();
		const act = await actRes.json();
		const busyChats = chats.filter((c) => c.busy || c.compacting);
		const busyJobs = (act.jobs?.length || 0) + (act.extractions?.length || 0);
		if (busyChats.length === 0 && busyJobs === 0) return true;
		console.log(`[deploy] active turns=${busyChats.length} jobs=${busyJobs}; waiting 2s...`);
		return false;
	} catch {
		return true; // service not running yet
	}
}
(async () => {
	while (Date.now() < deadline) {
		if (await isIdle()) process.exit(0);
		await new Promise((r) => setTimeout(r, 2000));
	}
	console.error("[deploy] timed out after 180s waiting for active turns to finish (set FORCE_RESTART=1 to override)");
	process.exit(1);
})();
'
fi

echo "[deploy] atomically switching $CURRENT_LINK -> $RELEASE_DIR"
ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"

echo "[deploy] restarting $SERVICE"
systemctl --user daemon-reload
systemctl --user restart "$SERVICE"
sleep 2
systemctl --user is-active --quiet "$SERVICE"

echo "[deploy] pruning old releases (keeping latest 2)..."
ACTIVE_TARGET="$(readlink -f "$CURRENT_LINK")"
mapfile -t RELEASES < <(ls -1dt "$DEPLOY_ROOT"/release-* 2>/dev/null || true)
COUNT=0
for dir in "${RELEASES[@]}"; do
	COUNT=$((COUNT + 1))
	REAL_DIR="$(readlink -f "$dir")"
	if [[ "$COUNT" -gt 2 && "$REAL_DIR" != "$ACTIVE_TARGET" ]]; then
		echo "[deploy] removing old release: $dir"
		rm -rf "$dir"
	fi
done

echo "[deploy] live release active: $ACTIVE_TARGET"
