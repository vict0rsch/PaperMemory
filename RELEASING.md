# Releasing

Two things get released:

- **The extension**, to the Chrome Web Store and Firefox Add-ons. Needed for any change users should receive in the extension.
- **The agent tools**, the npm package `papermemory-mcp` (`agent/`). Needed when something under `agent/` changed that users should receive: the MCP server, the Native host, the installer, the skills it ships.

A change can need one or both. When it needs both, follow [Releasing both together](#releasing-both-together).

## Agent tools release

Only the maintainer publishes: the npm name is owned by `vict0rsch`, and its `0.0.1` is a name placeholder, not a working release. Agents stop before step 5 unless the maintainer asks them to publish.

1. In `agent/`, run `npm version <x.y.z> --no-git-tag-version`, then set `HOST_VERSION` in `agent/host/host.mjs` to the same value, and the version and hash in `agent/test/fixtures/tool-surface.json` (step 2's `npm test` gives them).
2. Run `npm run build` at the root, then `cd agent && npm test`.
3. Run `node agent/test/e2e.chrome.mjs` and `node agent/test/e2e.firefox.mjs`. Each must print `OVERALL PASS`. Paper lookups (arXiv, DataCite, OpenReview) are answered from canned responses (`createNet` in `e2e.common.mjs`; Chrome: DevTools interception, Firefox: a test-build hook, `src/entrypoints/background.js`), so no run needs those sites. They end with a production build: `grep -rl pm-agent-test-auto-allow dist/chrome-mv3 dist/firefox-mv2` must print nothing.
4. In `agent/`, `npm pack --dry-run` must list `dist/cli.mjs`, `dist/host.mjs`, `skills/` and `README.md`.
5. Publish with `npm publish` in `agent/` (`prepublishOnly` builds). Users install `@latest`, so publish a prerelease with `--tag next`.
6. Check that `npm view papermemory-mcp version` prints the new version.

Which version values to change, and when, is in the [agent-access-development skill](.claude/skills/agent-access-development/SKILL.md) (§ Version values).

## Extension release

1. Bump `version` in the root `package.json`. `wxt.config.js` reads the manifest version from it, and the stores receive whatever the ref selected at dispatch holds.
2. Run `npm test` at the root (it builds Chrome first, then runs all test suites), and `npm run build` for the Chrome and Firefox production builds.
3. Run the manual `submit.yml` workflow (Actions, "Submit to stores") with `dry_run` left at `true`. It runs the test matrix, zips both browsers and validates the store credentials without uploading.
4. Run it again with `dry_run` set to `false`. `target` is `both` by default.
5. If one store fails and the other succeeds, run it again with `target` set to the failed store only.

Workflow inputs, the required secrets and local equivalents: [contributing.md § Submitting to the stores](contributing.md#submitting-to-the-stores-submityml).

## Releasing both together

1. Publish the agent tools ([steps 1 to 5](#agent-tools-release)).
2. Verify on npm: `npm view papermemory-mcp version` prints the new version.
3. Set `RECOMMENDED_AGENT_TOOLS_VERSION` in `src/background/agentAccess.js` to that published version (a plain `x.y.z`). Never before step 2: the extension would tell users to install a version that does not exist yet.
4. Do the [extension release](#extension-release).

When the change moves the protocol (`PROTOCOL_MIN`, `PROTOCOL_MAX`), follow the protocol rules in the [agent-access-development skill](.claude/skills/agent-access-development/SKILL.md) (§ Version values: incompatible change): ship the extension that accepts the new protocol version first (the stores update it by themselves), then the agent tools that speak it.
