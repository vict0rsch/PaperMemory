---
name: add-agent-harness
description: Add support for a new AI agent harness to PaperMemory's agent tools (`papermemory-mcp install` and `uninstall`). Use when someone wants PaperMemory to support, register with or detect a new coding agent, agent harness, IDE or MCP client beyond Claude Code, Codex, OpenCode, Cursor and Oh-My-Pi.
---

# Add an agent harness

Supporting an agent (a harness: a coding agent, IDE or MCP client) means five things: `install` detects it and offers it in the checklist, registers the MCP server `papermemory` in its configuration, the two shipped skills reach a folder it reads (or the docs say they cannot), `uninstall` removes exactly what `install` did, and tests and docs cover it. Nothing in the MCP server, the Native host or the extension changes per agent.

Read the [agent-access-development](../agent-access-development/SKILL.md) skill first: its invariants, version table, release checklist and verify list apply here, and this skill does not repeat them. Terms (Agent session, Paired client, Project folder): `CONTEXT.md` § Agent access.

## Research the agent first

Answer each question from the agent's own docs or installed code, and write the answers (with sources) in your PR description. Stop and ask the maintainer if one has no answer.

1. Where does it read MCP servers on macOS, user-wide (global) and per project? Give the exact paths.
2. In what format: JSON, JSONC (comments allowed), TOML, YAML? Under which key, and with which entry shape for a local stdio server (`command` plus `args`, or one `command` array, a `type` field)?
3. Does it have a CLI that adds and removes a user-wide MCP server (like `claude mcp add --scope user`)? What does its remove print when the server is not registered?
4. How can `install` detect it: a command on PATH, a folder under `~`, or both?
5. Does it send the MCP `roots` capability and answer `roots/list`? If not, does it start the server in the project folder (its working directory)?
6. Where does it read skills (`SKILL.md` folders) or AGENTS-style instructions? Does it read `~/.agents/skills/` or `~/.claude/skills/`?
7. What `clientInfo.name` does it send in MCP `initialize`? It must be stable across sessions and versions (see the client name under "What the code does today").

## What the code does today

- `agentDefs(home)` in `agent/src/agents.mjs` returns one entry per agent: `key` (stored in `install.json`), `name` (shown to the user), `detect()`, `register({ abs, state })` and `unregister(record)`. `abs` is the resolved `~/.papermemory/bin`; every agent runs `${abs}/papermemory-mcp serve`, never `npx`.
- CLI agents (Claude Code, Codex) run `<cli> mcp remove` with `ignoreFailure: true`, then `<cli> mcp add ... -- ${abs}/papermemory-mcp serve` (helper `run`), and return `true`. Their `unregister` calls `removeMcp`, which throws when the CLI is not on PATH or fails, except when its output matches `NOT_REGISTERED_RE` (already gone).
- Config-file agents edit one file and return `{ file, created }`, all through the same helpers: `readConfig` (the file's text, or `{}` for a file to create, whose folders `mkdirRecorded` (`agent/src/fsutil.mjs`) makes and records), `editConfig` (`jsonc-parser` `modify` and `applyEdits` at the entry's path only, so comments, other entries, line endings and the file's indentation stay), `writeConfig` (atomic, keeps the file's mode) and `unregisterConfig`. Cursor and Oh-My-Pi share `mcpServersJson(key, file)` (`mcpServers.papermemory = { command, args: ["serve"] }`); OpenCode writes `mcp.papermemory`, in the file an earlier install wrote (`state.agents.opencode.file`) while it is there, so that no entry is left behind in the other one. `created` stays `true` across reinstalls of the same file (`state.agents[key]?.created`). A file `install` created goes on `uninstall` only when nothing else is left in it; otherwise only the `papermemory` entry goes. Folders it created are removed by `rmdirsIfEmpty` if empty.
- A config that cannot be parsed is never written, by `register` or `unregister`: `parseConfig` throws `Cannot parse <file>` on any `jsonc-parser` error, before any change. `install` then prints `Could not register with <name>: ...`, `uninstall` prints `Could not unregister <name>: ...` and keeps the agent recorded, and both exit 1.
- `install` (`agent/src/install.mjs`) builds `detected` from `agentDefs(home).filter((a) => a.detect())`. In a terminal it offers them in one `multiselect`, all ticked, labelled with `name`; `--yes` takes all; with no terminal it registers none and says so; `--dry-run` prints `Would offer to register PaperMemory with <name>`. Each `register` result goes to `state.agents[key]` and is saved at once; a throw prints the error, sets exit code 1, and the next agent still runs.
- `uninstall` calls `unregister(state.agents[key])` for each recorded key. A failure keeps that key in `install.json` so a rerun finishes the job.
- Skills are not per agent: `copySkill` writes `papermemory` and `papermemory-setup` to every folder in `skillDirs(home, name)` (`~/.agents/skills/<name>` and `~/.claude/skills/<name>`), each real file once. A `SKILL.md` already there is replaced, and `removeSkills` removes one (recorded in `state.files` or found in those folders), only when it is PaperMemory's by its content (`isOurs`): the marker `managed-by: papermemory-mcp` as a direct child of the frontmatter's one top-level `metadata:` mapping (`hasMarker`, a strict line check: never in a block scalar, a nested mapping, the body or a malformed frontmatter), or the bytes of a version shipped before the marker (`SHIPPED_SHA256`). A record alone proves nothing, since its path may now lead to another file; a file it cannot read is left alone.
- The client name: `serve` (`agent/src/serve.mjs`) sends `mcp.server.getClientVersion().name`, the `clientInfo.name` the agent sends, unchanged, in the pairing request, and uses it in its messages. The extension cleans it with `cleanClientName` (`src/shared/js/utils/agentOps.js`) when it pairs, and `credentialFile` names the credential file by the same cleaned name (its copy in `agent/src/libraries.mjs`; a file named by the raw name, from older agent tools, is renamed). Ownership (Own additions) follows the Paired client, so a name that changes with the agent's version makes the user pair again and loses Own additions.
- The Project folder (`resolveProjectFolder` in `serve.mjs`): the first `file://` MCP root if the client declares `roots` (waits up to 2 s), else `process.cwd()`. With no usable folder, `get_project` returns a `hint` to register PaperMemory in that client's per-project MCP configuration.

## Steps

1. Add an entry to the array `agentDefs` returns, after the last one. Choose a short lowercase `key` and never rename it later (`uninstall` finds old installs by it). Set `name` to the agent's product name as users know it.
   Check, from the repository root: `node -e 'import("./agent/src/agents.mjs").then(m => console.log(m.agentDefs("/nonexistent").map(a => a.key)))'` lists the new key once.
2. Write `detect()` from cheap checks only: `which("<cli>") !== null` and/or `exists(path.join(home, ...))`. Use only `home` (the parameter) and PATH; never `os.homedir()`, `/Applications` or another absolute path, and never run the agent.
   Check: `grep -n "homedir\|/Applications" agent/src/agents.mjs` prints nothing.
3. Write `register` by the agent's kind:
    - Its config is `{ "mcpServers": { name: { command, args } } }` in JSON (comments allowed or not): reuse `mcpServersJson("<key>", path.join(home, ...))` and spread it into the entry, as Oh-My-Pi does (worked example below).
    - Its config is JSON or JSONC of another shape: follow the OpenCode entry. Read it with `readConfig` (it throws `Cannot parse <file>` before any write, and makes and records the folders of a file to create), edit it with `editConfig` at the entry's path only, write it with `writeConfig`, and return `{ file, created: created || (state.agents.<key>?.created ?? false) }` (if the file can change between installs, keep the earlier `created` only for the same file, as OpenCode does).
    - It has a CLI for user-wide servers: follow the Claude Code and Codex entries. Run its remove with `ignoreFailure: true`, then its add with `${abs}/papermemory-mcp` and `serve`; return `true`.
    - Another format (TOML, YAML): stop and ask the maintainer. It needs a parser that keeps the user's file intact, which is a new dependency.
   Check: a second `install --yes` leaves the config byte-identical (the merge test of step 6 asserts it).
4. Write `unregister(record)` as the reverse of `register`, removing only the `papermemory` entry: config file, `unregisterConfig(record, "<key holding the entry>")` (it returns if `record.file` is gone, throws `Cannot parse <file>` before any change, and deletes the file only if `record.created` and nothing else is left); CLI, call `removeMcp("<cli>", [...])`. If the CLI's "not registered" message does not match `NOT_REGISTERED_RE`, extend the regex and test it.
   Check: the uninstall assertions of step 6 pass.
5. Skills: if the agent reads `~/.agents/skills/` or `~/.claude/skills/`, change nothing. If it reads another folder, stop and ask the maintainer before you add it to `skillDirs`: that folder would be written for every user, with or without the agent, and the hard-coded `--dry-run` line in `install`, `docs/agents.md` ("What the installer creates") and `system-architecture.md` § Agent access name the two folders. If it reads no skills, say so in `docs/agents.md`.
   Check: `grep -n "agents/skills" agent/src/install.mjs docs/agents.md system-architecture.md` matches `skillDirs`.
6. Test in `agent/test/install.test.mjs`, with `tempDir("pmi-home-")` as HOME and `runCli` or `runTty` only:
    - Config file: add the agent to the test "agent registration: argv of claude/codex, OpenCode, Cursor and OMP merges" (pre-existing file with another server, an old `papermemory` entry, and a comment if the format allows one; after install, the entry points to `${abs}/papermemory-mcp`; a second `install --yes` leaves the file byte-identical; after `uninstall --purge`, the other server and the comment remain and `walk(home)` equals the start), and its home folder to "created config files are removed on uninstall".
    - Config file: add the agent's file to the test "a config that cannot be parsed is never written: install and uninstall leave it as it is" (`install --yes` and `uninstall` exit 1 with `Could not register with <name>` and `Could not unregister <name>`, and leave the file byte-identical).
    - CLI: pass `fakes: ["<cli>"]` and assert the exact argv in `res.calls`. `fakeAgents` fails on `"$2" = remove`; adapt it if the CLI's remove has another argv shape.
   Check: `cd agent && npm test` passes (it builds `dist/cli.mjs` first; the tests run the built CLI).
7. Do not add the agent to the end-to-end tests. `install` in `agent/test/e2e.common.mjs` runs `install --yes` in an empty temp HOME with a PATH that has no agent CLI, and asserts `state.agents` is `{}`; a `detect` that is true there would register the agent and fail them.
   Check: `T=$(mktemp -d) && HOME=$T PATH=/usr/bin:/bin:/usr/sbin:/sbin "$(command -v node)" agent/dist/cli.mjs install --dry-run` prints no `Would offer to register` line.
8. Add the agent wherever the agents are listed:
    - `docs/agents.md`: the intro sentence, "Before you start" (the agent bullet and the "What is tested" row), the detection list in Step 1, "What the installer creates", a "Check the install" tab, "Start a new agent session in your project folder", and "Which folder is the project" if the agent is not started from the project folder.
    - `agent/README.md` (first line), `docs/adr/0002-native-messaging-hub-for-agent-access.md` (Context list), `src/entrypoints/options/index.html` (the "Local AI agents" card text, and the `data-k` search words of its "Enable Agent access" row, with their list in the test "finds Enable Agent access by the name of each agent" of `test/test-options.js`).
    - `research/implementation-plan.md`: Step 6's per-agent list, and the Projects paragraph that says which agents are verified to answer `roots/list`.
    - `agent/skills/papermemory-setup/SKILL.md`: add the agent's read-only list command (if it has one) next to `claude mcp list`, `codex mcp list`.
   Check: every hit of `git grep -n "Oh-My-Pi\|opencode"` that lists the agents also names the new one.
9. Update `system-architecture.md` only if its agent list or skill folders change (today the diagram says "Claude Code, Codex, ..."). Otherwise state in the PR that no architecture update is needed.
10. Do not change `agent/package.json` `version` or `HOST_VERSION`: that happens at a release ([agent-access-development](../agent-access-development/SKILL.md) § Release checklist).
11. Verify by hand with the real agent, with the maintainer's OK, in a project folder: `node agent/dist/cli.mjs install` (see `agent/README.md` § Testing a development build), start the agent there, ask it to "connect to PaperMemory", call `get_project`, and note its `source` (`roots` or `cwd`) and the client name PaperMemory shows. Put both in the PR and in the "What is tested" row.

## Worked example: Oh-My-Pi

Oh-My-Pi reads `~/.omp/agent/mcp.json`, plain JSON with `mcpServers`, has an `omp` command, and its `~/.omp` folder exists once it has run. So its entry reuses the shared helper:

```js
const omp = mcpServersJson("omp", path.join(home, ".omp", "agent", "mcp.json"));
// ...
{
    key: "omp",
    name: "Oh-My-Pi",
    detect: () => exists(path.join(home, ".omp")) || which("omp") !== null,
    ...omp,
},
```

`mcpServersJson` gives it `register` and `unregister`. `register` reads the file (`readConfig`: `Cannot parse <file>` before anything is written; a missing file starts as `{}`, its folders made by `mkdirRecorded`), replaces only `mcpServers.papermemory`, and writes atomically:

```js
const created = !exists(file);
const text = readConfig(file, state);
const value = { command: `${abs}/papermemory-mcp`, args: ["serve"] };
writeConfig(file, editConfig(text, ["mcpServers", "papermemory"], value));
return { file, created: created || (state.agents[key]?.created ?? false) };
```

`install.json` then holds `"agents": { "omp": { "file": "<home>/.omp/agent/mcp.json", "created": true } }` when `install` created the file. `unregister` (`unregisterConfig(record, "mcpServers")`) deletes `mcpServers.papermemory`, and deletes the file only when `created` is true and no other key or server is left. Both go through `jsonc-parser`, so a user's comments, tabs, line endings and indentation stay. The tests "agent registration: argv of claude/codex, OpenCode, Cursor and OMP merges", "created config files are removed on uninstall" and "Cursor and Oh-My-Pi: comments, tabs, CRLF and spacing stay; ..." cover these paths; the docs list it under "Oh-My-Pi" in each place of step 8.

## Invariants

- Tests touch only temp dirs: HOME is `tempDir("pmi-home-")` and PATH is fake CLIs plus `/usr/bin:/bin` (`runCli`, `runTty`). Never run a real agent CLI, and never run `install` or `uninstall` in your real home without the maintainer's OK.
- The server is registered by the absolute path `${abs}/papermemory-mcp` with the argument `serve`, user-wide, with no `cwd`. The agent decides the working directory it starts the server in, so PaperMemory takes the Project folder from the agent's MCP roots first, and from that directory only when there are none. Never `npx`.
- `register` and `unregister` never write a config they cannot parse, and change nothing but the `papermemory` entry: other servers, other keys, comments and formatting stay.
- Registering twice gives the same result as once, byte for byte.
- `uninstall` reverses what `install.json` records for agents, and keeps a failed agent recorded. Skill files go by their content, not by the record: it removes a `SKILL.md` that is PaperMemory's even when unrecorded, and leaves a recorded one that is not (any more).
- Skill files: only through `copySkill` and `removeSkills`, which leave foreign files and symlinks alone.
- No secrets in code, tests, docs or the PR. The config entry holds a path and `serve`, nothing else.

## Done when

- [ ] The research answers (with sources) are in the PR description.
- [ ] `agentDefs` has the entry; `detect` uses only `home` and PATH.
- [ ] Install, reinstall and uninstall are tested in a temp HOME, including a config with another server, and an unparseable config for a config-file agent.
- [ ] `cd agent && npm test` passes.
- [ ] Every list of agents from step 8 names the new one; `uvx --with "mkdocs-material[imaging]" mkdocs build` passes; `system-architecture.md` updated or confirmed unchanged.
- [ ] No version change; the manual check of step 11 is recorded.
- [ ] The [agent-access-development](../agent-access-development/SKILL.md) verify list passes for what you touched.
