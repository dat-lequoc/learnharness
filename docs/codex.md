# OpenAI Codex (my-codex ch-relay)

LearnHarness can use the OpenAI Codex models through the licensed ch-relay API
published by a **my-codex** shared container. LearnHarness sends requests to that
local relay using the active my-codex profile's license key. This route does not
read or refresh the host Codex CLI login (`~/.codex/auth.json`).

## Set up

1. Have a my-codex profile with a valid license and ChatGPT login (for example
   `my-codex new` / `my-codex login`).
2. Start the shared container on **the machine running the LearnHarness server**,
   under the same OS user:

   ```sh
   my-codex up
   ```

   It publishes ch-relay at `http://127.0.0.1:11506/v1` by default. If the
   container was created with a different `MY_CODEX_RELAY_PORT`, set
   `LH_CODEX_RELAY_URL` for the LearnHarness server (the URL must end in `/v1`).
3. Open **Settings → Providers → External CLI → OpenAI Codex** and click
   **Check again**. A working route says `Connected via my-codex relay`.
4. Select one of the `openai-codex` models for a session or model slot.

## Configuration

| Setting | Default |
| --- | --- |
| Relay URL | `http://127.0.0.1:11506/v1`, overridden by `LH_CODEX_RELAY_URL` |
| my-codex state directory | `~/.my-codex`, overridden by `MY_CODEX_STATE` |
| Profile | the profile named in `~/.my-codex/default`, overridden by `LH_CODEX_RELAY_PROFILE` |
| License file | `~/.my-codex/profiles/<profile>/home/.ch-relay/license.key`, overridden by `LH_CODEX_RELAY_LICENSE_FILE` |

The license is read server-side at request time; it is never sent to the
browser. Changing the relay URL or restarting the shared container requires
restarting the LearnHarness server. Recreating a shared container (for example
`my-codex down && my-codex up`) is required after upgrading my-codex or changing
`MY_CODEX_RELAY_PORT`.

## Credentials and billing

- LearnHarness sends the license key as the bearer token only to the local
  ch-relay endpoint. The relay uses the ChatGPT login in the profile and enforces
  the profile's license.
- LearnHarness labels these turns as `OpenAI Codex` subscription usage rather
  than estimating API-key dollars. OpenAI's plan limits and terms still apply, and
  conversation context goes through ch-relay to OpenAI.
- The host `~/.codex/auth.json` is not used by this route. Manage the profile's
  login, quota and license with my-codex (`my-codex login`, `my-codex auth`,
  `my-codex quota`, `my-codex license`).
- If the license is missing or rejected, requests fail with a my-codex relay
  error. LearnHarness does not fall back to host Codex login or an API key.
- Transient ch-relay upstream failures (HTTP 502, `upstream_unreachable`) are
  retried twice automatically on the Codex route. If the error persists, retry
  later or restart the relay.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Status says no license found | Create a my-codex profile or set `LH_CODEX_RELAY_LICENSE_FILE`; check `~/.my-codex/default`. |
| Status says the relay is unreachable | Run `my-codex up` on the server machine. Confirm the shared container is the default profile and `my-codex admin` works. |
| Status says the license was rejected | Validate the profile license (`my-codex license`), then `my-codex down && my-codex up`. |
| Provider/models absent from the picker | The license file must be readable when the catalog is read; use **Check again** in Providers. |
| Requests fail with a my-codex relay error | Check `my-codex up`, the profile login (`my-codex auth`), and the container logs. Restart LearnHarness if `LH_CODEX_RELAY_URL` changed. |
