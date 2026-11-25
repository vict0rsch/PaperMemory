import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "jsonc-parser";

import { hasMarker } from "../src/agents.mjs";

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(PKG, "dist", "cli.mjs");
const SKILLS = ["papermemory", "papermemory-setup"];
const skillSource = (name) => fs.readFileSync(path.join(PKG, "skills", name, "SKILL.md"));
// The papermemory skill as installs copied it before the marker existed (agent/skill/SKILL.md at 71a16e6).
const LEGACY = fs.readFileSync(path.join(PKG, "test", "fixtures", "papermemory-71a16e6.md"));
const CHROME_ID = "hmebhknlgddhfbbdhgplnillngljgmdi";
const FIREFOX_ID = "{ff9cbac9-82ff-4e2b-96ae-ae0845aa85f5}";
const tmpRoot = fs.realpathSync(os.tmpdir());
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }))); // temp dirs made by these tests

function tempDir(prefix) {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, prefix)));
    assert.ok(d.startsWith(tmpRoot));
    dirs.push(d);
    return d;
}

// Fake agent CLIs that log their argv; `calls()` reads the log.
function fakeAgents(fakes, failing = []) {
    const fakeBin = tempDir("pmi-fakebin-");
    const log = path.join(tempDir("pmi-log-"), "calls.log");
    for (const name of fakes) {
        const fail = failing.includes(name) ? `[ "$2" = remove ] && { echo boom >&2; exit 1; }\n` : "";
        fs.writeFileSync(
            path.join(fakeBin, name),
            `#!/bin/sh\n{ echo ${name}; for a in "$@"; do echo "$a"; done; echo --; } >> "${log}"\n${fail}`,
            { mode: 0o755 },
        );
    }
    return { fakeBin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "") };
}

// Every run uses a temp HOME and a PATH that holds only fakes plus /usr/bin:/bin.
function runCli(home, args, { fakes = [], input = "", failing = [] } = {}) {
    assert.ok(home.startsWith(tmpRoot));
    const { fakeBin, calls } = fakeAgents(fakes, failing);
    const res = spawnSync(process.execPath, [CLI, ...args], {
        env: { HOME: home, PATH: `${fakeBin}:/usr/bin:/bin` },
        input,
        encoding: "utf8",
    });
    return { ...res, calls: calls() };
}

// The same in a 100x50 pseudo-terminal: macOS `script`, fed through `cat` (it needs a pipe, not Node's socket).
// Types `keys` once the list of agents is shown; `script` exits with the CLI's status.
function runTty(home, args, keys, { fakes = [] } = {}) {
    assert.ok(home.startsWith(tmpRoot));
    const { fakeBin, calls } = fakeAgents(fakes);
    const env = [`HOME=${home}`, `PATH=${fakeBin}:/usr/bin:/bin`, "TERM=xterm-256color"];
    const cli = ["/bin/sh", "-c", 'stty cols 100 rows 50 && exec "$@"', "sh", "/usr/bin/env", "-i", ...env, process.execPath, CLI, ...args];
    const child = spawn("/bin/sh", ["-c", 'cat | /usr/bin/script -q /dev/null "$@"', "sh", ...cli], { detached: true });
    const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 20_000); // this test's processes only
    let out = "";
    child.stdout.on("data", (chunk) => {
        const shown = out.includes("Enter confirms");
        out += chunk;
        if (!shown && out.includes("Enter confirms")) child.stdin.end(keys);
    });
    return new Promise((resolve) => {
        child.on("close", (status) => {
            clearTimeout(timer);
            resolve({ status, out, calls: calls() });
        });
    });
}

function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        out.push(p.slice(dir.length));
        if (e.isDirectory()) walk(p, out);
    }
    return out.sort();
}

// Every path under `dir`, relative to it, with what it holds: a file's bytes, a link's target, or "dir".
function snapshot(dir, rel = "", out = {}) {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const r = path.join(rel, e.name);
        if (e.isSymbolicLink()) {
            out[r] = `-> ${fs.readlinkSync(path.join(dir, r))}`;
        } else if (e.isDirectory()) {
            out[r] = "dir";
            snapshot(dir, r, out);
        } else {
            out[r] = fs.readFileSync(path.join(dir, r)).toString("base64");
        }
    }
    return out;
}

const support = (home, ...rest) => path.join(home, "Library", "Application Support", ...rest);
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const bins = (home) => path.join(home, ".papermemory", "bin");

test("manifests, wrappers, salt, reinstall and uninstall in a temp HOME", () => {
    const home = tempDir("pmi-home-");
    fs.mkdirSync(support(home, "Google", "Chrome"), { recursive: true });
    fs.mkdirSync(support(home, "Mozilla"), { recursive: true });
    const extra = "a".repeat(32);
    const before = walk(home);

    const res = runCli(home, ["install", "--extension-id", extra]);
    assert.equal(res.status, 0, res.stderr);

    const chrome = read(support(home, "Google", "Chrome", "NativeMessagingHosts", "org.papermemory.agent.json"));
    assert.deepEqual(chrome.allowed_origins, [`chrome-extension://${CHROME_ID}/`, `chrome-extension://${extra}/`]);
    assert.equal(chrome.path, path.join(bins(home), "papermemory-host"));
    assert.equal(chrome.name, "org.papermemory.agent");
    assert.equal(chrome.type, "stdio");
    const ff = read(support(home, "Mozilla", "NativeMessagingHosts", "org.papermemory.agent.json"));
    assert.deepEqual(ff.allowed_extensions, [FIREFOX_ID]);
    assert.equal(ff.allowed_origins, undefined);
    assert.ok(!fs.existsSync(support(home, "Chromium")));

    for (const n of ["papermemory-host", "papermemory-mcp"]) {
        assert.equal(fs.statSync(path.join(bins(home), n)).mode & 0o777, 0o755);
    }
    // The wrapper finds node with a minimal PATH and runs cli.mjs (no command -> usage, exit 2).
    const run = spawnSync(path.join(bins(home), "papermemory-mcp"), [], {
        env: { HOME: home, PATH: "/usr/bin:/bin" },
        encoding: "utf8",
    });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /Usage: papermemory-mcp/);

    const saltFile = path.join(home, ".papermemory", "salt");
    const salt = fs.readFileSync(saltFile);
    assert.equal(salt.length, 32);
    assert.equal(fs.statSync(saltFile).mode & 0o777, 0o600);

    assert.equal(runCli(home, ["install"]).status, 0);
    assert.ok(salt.equals(fs.readFileSync(saltFile)));
    assert.deepEqual(fs.readdirSync(path.join(home, ".papermemory")).filter((n) => n.startsWith("bin.")), []);
    assert.equal(read(path.join(home, ".papermemory", "install.json")).extensionIds[0], extra);
    for (const d of [".agents", ".claude"]) {
        for (const name of SKILLS) {
            const f = path.join(home, d, "skills", name, "SKILL.md");
            assert.ok(fs.readFileSync(f).equals(skillSource(name)), f);
        }
    }

    // Removes both skills, like everything else install created.
    assert.equal(runCli(home, ["uninstall", "--purge"]).status, 0);
    assert.deepEqual(walk(home), before);
});

test("--user-data-dir writes <dir>/NativeMessagingHosts and --dry-run writes nothing", () => {
    const home = tempDir("pmi-home-");
    const udd = path.join(tempDir("pmi-udd-"), "profile");
    const dry = runCli(home, ["install", "--dry-run", "--user-data-dir", udd]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Would copy the papermemory and papermemory-setup skills/);
    assert.deepEqual(walk(home), []);
    assert.ok(!fs.existsSync(udd));

    assert.equal(runCli(home, ["install", "--user-data-dir", udd]).status, 0);
    const m = read(path.join(udd, "NativeMessagingHosts", "org.papermemory.agent.json"));
    assert.deepEqual(m.allowed_origins, [`chrome-extension://${CHROME_ID}/`]);
    assert.equal(runCli(home, ["uninstall", "--purge"]).status, 0);
    assert.ok(!fs.existsSync(udd));
    assert.deepEqual(walk(home), []);
});

test("rejects a malformed --extension-id", () => {
    const home = tempDir("pmi-home-");
    const res = runCli(home, ["install", "--extension-id", "x/../y"]);
    assert.equal(res.status, 1);
    assert.deepEqual(walk(home), []);
});

test("selfheal rewrites a deleted wrapper and a changed manifest from the local copy", () => {
    const home = tempDir("pmi-home-");
    fs.mkdirSync(support(home, "Google", "Chrome"), { recursive: true });
    assert.equal(runCli(home, ["install"]).status, 0);
    const wrapper = path.join(bins(home), "papermemory-host");
    const manifest = support(home, "Google", "Chrome", "NativeMessagingHosts", "org.papermemory.agent.json");
    const good = fs.readFileSync(manifest, "utf8");
    fs.rmSync(wrapper);
    fs.writeFileSync(manifest, "{}");
    const res = runCli(home, ["selfheal"]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.statSync(wrapper).mode & 0o777, 0o755);
    assert.equal(fs.readFileSync(manifest, "utf8"), good);
});

test("wrapper falls back to nvm node when the recorded node is gone", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install"]).status, 0);
    const w = path.join(bins(home), "papermemory-mcp");
    fs.writeFileSync(w, fs.readFileSync(w, "utf8").replace(process.execPath, "/nonexistent/node"), { mode: 0o755 });
    const nvm = path.join(home, ".nvm", "versions", "node", "v99.0.0", "bin");
    fs.mkdirSync(nvm, { recursive: true });
    fs.writeFileSync(path.join(nvm, "node"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
    const run = spawnSync(w, [], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(run.status, 2, run.stderr);
    assert.match(fs.readFileSync(path.join(home, ".papermemory", "logs", "wrapper.log"), "utf8"), /cli\.mjs/);
});

test("agent registration: argv of claude/codex, OpenCode, Cursor and OMP merges", () => {
    const home = tempDir("pmi-home-");
    const abs = bins(home);
    fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
    const oc = path.join(home, ".config", "opencode", "opencode.jsonc");
    fs.writeFileSync(oc, `{\n  // keep me\n  "mcp": {\n    "other": { "type": "local", "command": ["x"] }\n  }\n}\n`);
    const cursor = path.join(home, ".cursor", "mcp.json");
    const omp = path.join(home, ".omp", "agent", "mcp.json");
    const old = { mcpServers: { other: { command: "y" }, papermemory: { command: "npx", args: ["-y", "papermemory-mcp"] } } };
    for (const f of [cursor, omp]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, JSON.stringify(old, null, 2) + "\n");
    }
    const before = walk(home);

    const res = runCli(home, ["install", "--yes"], { fakes: ["claude", "codex"] });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(
        res.calls,
        [
            "claude", "mcp", "remove", "--scope", "user", "papermemory", "--",
            "claude", "mcp", "add", "--scope", "user", "papermemory", "--", `${abs}/papermemory-mcp`, "serve", "--",
            "codex", "mcp", "remove", "papermemory", "--",
            "codex", "mcp", "add", "papermemory", "--", `${abs}/papermemory-mcp`, "serve", "--",
        ].join("\n") + "\n",
    );

    const text = fs.readFileSync(oc, "utf8");
    assert.match(text, /\/\/ keep me/);
    const cfg = parse(text);
    assert.deepEqual(cfg.mcp.papermemory, { type: "local", command: [`${abs}/papermemory-mcp`, "serve"] });
    assert.deepEqual(cfg.mcp.other, { type: "local", command: ["x"] });
    assert.equal(cfg.servers, undefined);
    assert.equal(cfg.mcp.servers, undefined);
    for (const f of [cursor, omp]) {
        const c = read(f);
        assert.deepEqual(c.mcpServers.papermemory, { command: `${abs}/papermemory-mcp`, args: ["serve"] });
        assert.deepEqual(c.mcpServers.other, { command: "y" });
    }

    // A second install leaves each config byte-identical.
    const installed = [oc, cursor, omp].map((f) => fs.readFileSync(f, "utf8"));
    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude", "codex"] }).status, 0);
    assert.deepEqual([oc, cursor, omp].map((f) => fs.readFileSync(f, "utf8")), installed);

    const un = runCli(home, ["uninstall", "--purge"], { fakes: ["claude", "codex"] });
    assert.equal(un.status, 0, un.stderr);
    assert.equal(
        un.calls,
        "claude\nmcp\nremove\n--scope\nuser\npapermemory\n--\ncodex\nmcp\nremove\npapermemory\n--\n",
    );
    assert.deepEqual(parse(fs.readFileSync(oc, "utf8")), { mcp: { other: { type: "local", command: ["x"] } } });
    assert.match(fs.readFileSync(oc, "utf8"), /\/\/ keep me/);
    assert.notEqual(fs.readFileSync(oc, "utf8"), "");
    for (const f of [cursor, omp]) {
        const c = read(f);
        assert.equal(c.mcpServers.papermemory, undefined);
        assert.deepEqual(c.mcpServers.other, { command: "y" });
    }
    assert.deepEqual(walk(home), before);
});

test("without a terminal and without --yes, install asks nothing and registers no agent", () => {
    const home = tempDir("pmi-home-");
    const res = runCli(home, ["install"], { fakes: ["claude", "codex"], input: "y\ny\n" });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.calls, "");
    assert.doesNotMatch(res.stdout, /\x1b|Register PaperMemory with|\[y\/N\]/);
    assert.match(
        res.stdout,
        /^Did not register PaperMemory with Claude Code and Codex: there is no terminal to ask in\. .* add --yes /m,
    );
    assert.deepEqual(read(path.join(home, ".papermemory", "install.json")).agents, {});
});

test("--yes registers every agent found and prints plain lines, writing only in the temp HOME", () => {
    const home = tempDir("pmi-home-");
    fs.mkdirSync(support(home, "Google", "Chrome"), { recursive: true });
    fs.mkdirSync(support(home, "Mozilla"), { recursive: true });
    fs.mkdirSync(path.join(home, ".cursor"));
    const id = "b".repeat(32);
    const res = runCli(home, ["install", "--yes", "--extension-id", id], { fakes: ["claude", "codex"] });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, "");
    assert.doesNotMatch(res.stdout, /\x1b/);
    const lines = res.stdout.split("\n");
    const { version } = read(path.join(PKG, "package.json"));
    assert.equal(lines[0], `papermemory-mcp ${version}`);
    for (const line of [
        `Installed the PaperMemory host in ${bins(home)}`,
        "Wrote the host manifest for Chrome and Firefox",
        "Registered PaperMemory with Claude Code",
        "Registered PaperMemory with Codex",
        "Registered PaperMemory with Cursor",
        "Installed the papermemory and papermemory-setup skills in ~/.agents/skills and ~/.claude/skills",
        "Next steps",
        `   (ID ${id}).`,
        '   "Enable Agent access" in Chrome and Firefox.',
        '4. Ask the agent to "connect to PaperMemory".',
        "PaperMemory's agent tools are installed",
    ]) {
        assert.ok(lines.includes(line), line);
    }
    const state = read(path.join(home, ".papermemory", "install.json"));
    assert.deepEqual(Object.keys(state.agents).sort(), ["claude", "codex", "cursor"]);
    for (const p of [...state.files, ...state.dirs]) assert.ok(p.startsWith(home + path.sep), p);
});

test("in a terminal, all agents found start ticked and only those left ticked are registered", { timeout: 30_000 }, async () => {
    const home = tempDir("pmi-home-");
    // down to Codex, untick it, confirm
    const res = await runTty(home, ["install"], "\x1b[B \r", { fakes: ["claude", "codex"] });
    assert.equal(res.status, 0, res.out);
    assert.match(res.out, /Registered PaperMemory with Claude Code/);
    assert.match(res.out, /Next steps/);
    assert.match(res.calls, /^claude\nmcp\nadd\n/m);
    assert.doesNotMatch(res.calls, /^codex$/m);
    assert.deepEqual(Object.keys(read(path.join(home, ".papermemory", "install.json")).agents), ["claude"]);
});

for (const [keys, name] of [
    ["\x03", "Ctrl-C"],
    ["\x1b", "Esc"],
]) {
    test(`in a terminal, cancelling the list of agents (${name}) changes nothing and exits 1`, { timeout: 30_000 }, async () => {
        const home = tempDir("pmi-home-");
        fs.mkdirSync(support(home, "Google", "Chrome"), { recursive: true });
        fs.mkdirSync(path.join(home, ".cursor"));
        fs.writeFileSync(path.join(home, ".cursor", "mcp.json"), '{\n  "mcpServers": {}\n}\n');
        // An earlier install: its record, copy, manifest, Cursor entry and skills must stay as they are.
        assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude"] }).status, 0);
        const before = snapshot(home);
        const res = await runTty(home, ["install"], keys, { fakes: ["claude"] });
        assert.equal(res.status, 1, res.out);
        assert.match(res.out, /Install cancelled: nothing was changed/);
        assert.equal(res.calls, "");
        assert.deepEqual(snapshot(home), before);
    });
}

test("created config files are removed on uninstall", () => {
    const home = tempDir("pmi-home-");
    fs.mkdirSync(path.join(home, ".omp"));
    fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
    const before = walk(home);
    assert.equal(runCli(home, ["install", "--yes"]).status, 0);
    assert.ok(fs.existsSync(path.join(home, ".omp", "agent", "mcp.json")));
    assert.ok(fs.existsSync(path.join(home, ".config", "opencode", "opencode.jsonc")));
    assert.equal(runCli(home, ["uninstall", "--purge"]).status, 0);
    assert.deepEqual(walk(home), before);
});

test("Cursor and Oh-My-Pi: comments, tabs, CRLF and spacing stay; a reinstall changes nothing; uninstall restores the file", () => {
    const home = tempDir("pmi-home-");
    const cursor = path.join(home, ".cursor", "mcp.json");
    const omp = path.join(home, ".omp", "agent", "mcp.json");
    const original = {
        [cursor]: '{\r\n\t// my servers\r\n\t"mcpServers": {\r\n\t\t"other": {\r\n\t\t\t"command": "y"\r\n\t\t}\r\n\t}\r\n}\r\n',
        [omp]: '{\n    /* mine */\n    "theme": "dark",\n    "mcpServers": {\n        "other": {\n            "command": "y"\n        }\n    }\n}\n',
    };
    for (const [f, text] of Object.entries(original)) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, text);
    }
    assert.equal(runCli(home, ["install", "--yes"]).status, 0);
    const installed = {};
    for (const f of [cursor, omp]) {
        installed[f] = fs.readFileSync(f, "utf8");
        const c = parse(installed[f]);
        assert.deepEqual(c.mcpServers.papermemory, { command: `${bins(home)}/papermemory-mcp`, args: ["serve"] });
        assert.deepEqual(c.mcpServers.other, { command: "y" });
    }
    assert.match(installed[cursor], /^\t\/\/ my servers\r$/m);
    assert.match(installed[cursor], /^\t\t"papermemory": \{\r$/m);
    assert.doesNotMatch(installed[cursor], /[^\r]\n|^ /m); // CRLF and tabs only
    assert.match(installed[omp], /^ {4}\/\* mine \*\/$/m);
    assert.match(installed[omp], /^ {8}"papermemory": \{$/m);

    assert.equal(runCli(home, ["install", "--yes"]).status, 0);
    for (const f of [cursor, omp]) assert.equal(fs.readFileSync(f, "utf8"), installed[f]);
    assert.equal(runCli(home, ["uninstall", "--purge"]).status, 0);
    for (const f of [cursor, omp]) assert.equal(fs.readFileSync(f, "utf8"), original[f]);
});

test("a config that cannot be parsed is never written: install and uninstall leave it as it is", () => {
    // OpenCode's file is created by install (created: true) or the user's (created: false).
    for (const created of [true, false]) {
        const home = tempDir("pmi-home-");
        const files = {
            OpenCode: path.join(home, ".config", "opencode", "opencode.jsonc"),
            Cursor: path.join(home, ".cursor", "mcp.json"), // the user's
            "Oh-My-Pi": path.join(home, ".omp", "agent", "mcp.json"), // created by install
        };
        fs.mkdirSync(path.dirname(files.OpenCode), { recursive: true });
        if (!created) fs.writeFileSync(files.OpenCode, '{\n  // mine\n  "theme": "dark"\n}\n');
        fs.mkdirSync(path.dirname(files.Cursor));
        fs.writeFileSync(files.Cursor, '{\n  "theme": "dark"\n}\n');
        fs.mkdirSync(path.join(home, ".omp"));
        assert.equal(runCli(home, ["install", "--yes"]).status, 0);
        const stateFile = path.join(home, ".papermemory", "install.json");
        assert.equal(read(stateFile).agents.opencode.created, created);

        // The user's edit leaves each file without its closing brace.
        const broken = {};
        for (const [name, f] of Object.entries(files)) {
            broken[name] = fs.readFileSync(f, "utf8").replace(/\}\n$/, "");
            fs.writeFileSync(f, broken[name]);
        }
        const un = runCli(home, ["uninstall"]);
        assert.equal(un.status, 1);
        for (const [name, f] of Object.entries(files)) {
            assert.ok(un.stderr.includes(`Could not unregister ${name}: Cannot parse ${f}`), un.stderr);
            assert.equal(fs.readFileSync(f, "utf8"), broken[name]);
        }
        assert.deepEqual(Object.keys(read(stateFile).agents).sort(), ["cursor", "omp", "opencode"]);

        const res = runCli(home, ["install", "--yes"]);
        assert.equal(res.status, 1);
        for (const [name, f] of Object.entries(files)) {
            assert.ok(res.stderr.includes(`Could not register with ${name}: Cannot parse ${f}`), res.stderr);
            assert.equal(fs.readFileSync(f, "utf8"), broken[name]);
        }
    }
});

test("OpenCode: a reinstall keeps using the file the first install wrote, while it is there", () => {
    const home = tempDir("pmi-home-");
    const json = path.join(home, ".config", "opencode", "opencode.json");
    const jsonc = path.join(home, ".config", "opencode", "opencode.jsonc");
    fs.mkdirSync(path.dirname(json), { recursive: true });
    fs.writeFileSync(json, '{\n  "theme": "dark"\n}\n');
    assert.equal(runCli(home, ["install", "--yes"]).status, 0);
    assert.equal(parse(fs.readFileSync(json, "utf8")).mcp.papermemory.type, "local");
    // The user then adds an opencode.jsonc, which a first install would choose.
    fs.writeFileSync(jsonc, "{\n  // mine\n}\n");
    const installed = fs.readFileSync(json, "utf8");
    assert.equal(runCli(home, ["install", "--yes"]).status, 0);
    assert.equal(fs.readFileSync(json, "utf8"), installed);
    assert.equal(fs.readFileSync(jsonc, "utf8"), "{\n  // mine\n}\n");
    assert.deepEqual(read(path.join(home, ".papermemory", "install.json")).agents.opencode, { file: json, created: false });

    assert.equal(runCli(home, ["uninstall", "--purge"]).status, 0);
    const cfg = parse(fs.readFileSync(json, "utf8"));
    assert.equal(cfg.theme, "dark");
    assert.equal(cfg.mcp.papermemory, undefined);
    assert.equal(fs.readFileSync(jsonc, "utf8"), "{\n  // mine\n}\n");
});

test("pre-existing skill files are left alone, not recorded, and survive uninstall", () => {
    const home = tempDir("pmi-home-");
    const mine = SKILLS.map((name) => path.join(home, ".agents", "skills", name, "SKILL.md"));
    const ours = SKILLS.map((name) => path.join(home, ".claude", "skills", name, "SKILL.md"));
    for (const f of mine) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, "user skill\n");
    }
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    const state = read(path.join(home, ".papermemory", "install.json"));
    SKILLS.forEach((name, i) => {
        assert.match(res.stdout, new RegExp(`Left .*\\.agents/skills/${name}/SKILL\\.md alone`));
        assert.equal(fs.readFileSync(mine[i], "utf8"), "user skill\n");
        assert.ok(!state.files.includes(mine[i]));
        assert.ok(state.files.includes(ours[i]));
        assert.ok(fs.readFileSync(ours[i]).equals(skillSource(name)));
    });

    // A reinstall still leaves them alone; our own copies, from an older version, are updated normally.
    for (const f of ours) fs.writeFileSync(f, "---\nname: x\nmetadata:\n  managed-by: papermemory-mcp\n---\nolder\n");
    assert.equal(runCli(home, ["install"]).status, 0);
    SKILLS.forEach((name, i) => {
        assert.equal(fs.readFileSync(mine[i], "utf8"), "user skill\n");
        assert.ok(fs.readFileSync(ours[i]).equals(skillSource(name)));
    });

    assert.equal(runCli(home, ["uninstall"]).status, 0);
    for (const f of mine) assert.equal(fs.readFileSync(f, "utf8"), "user skill\n");
    for (const f of ours) assert.ok(!fs.existsSync(f));
});

test("symlinked skill dirs are not written through", () => {
    const home = tempDir("pmi-home-");
    fs.mkdirSync(path.join(home, ".agents", "skills"), { recursive: true });
    const links = SKILLS.map((name) => {
        const target = tempDir("pmi-target-");
        const link = path.join(home, ".agents", "skills", name);
        fs.symlinkSync(target, link);
        return { name, target, link };
    });
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    const files = read(path.join(home, ".papermemory", "install.json")).files;
    for (const { name, target, link } of links) {
        assert.match(res.stdout, new RegExp(`Left .*/${name} alone: it is a symlink`));
        assert.deepEqual(fs.readdirSync(target), []);
        assert.ok(!files.some((f) => f.startsWith(link + path.sep)));
    }
    assert.equal(runCli(home, ["uninstall"]).status, 0);
    for (const { target, link } of links) {
        assert.ok(fs.lstatSync(link).isSymbolicLink());
        assert.deepEqual(fs.readdirSync(target), []);
    }
});

test("uninstall does not delete through a recorded skill folder that became a symlink", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install"]).status, 0);
    // The user replaces PaperMemory's skill folder with a link to a folder of theirs.
    const dir = path.join(home, ".claude", "skills", "papermemory");
    const theirs = tempDir("pmi-target-");
    fs.writeFileSync(path.join(theirs, "SKILL.md"), "user skill\n");
    fs.rmSync(dir, { recursive: true });
    fs.symlinkSync(theirs, dir);
    const un = runCli(home, ["uninstall"]);
    assert.equal(un.status, 0, un.stderr);
    assert.ok(fs.lstatSync(dir).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(theirs, "SKILL.md"), "utf8"), "user skill\n");
    assert.ok(!fs.existsSync(path.join(home, ".agents", "skills", "papermemory", "SKILL.md")));
});

// ~/.claude/skills -> ~/.skills and ~/.agents/skills -> ../.skills, which holds a skill of the user's.
function sharedSkillsFolder(home) {
    const shared = path.join(home, ".skills");
    fs.mkdirSync(path.join(shared, "mine"), { recursive: true });
    fs.writeFileSync(path.join(shared, "mine", "SKILL.md"), "user skill\n");
    for (const d of [".claude", ".agents"]) fs.mkdirSync(path.join(home, d));
    fs.symlinkSync(shared, path.join(home, ".claude", "skills"));
    fs.symlinkSync(path.join("..", ".skills"), path.join(home, ".agents", "skills"));
    return shared;
}

const SAME_FOLDER =
    /^Installed the papermemory and papermemory-setup skills in ~\/\.agents\/skills and ~\/\.claude\/skills \(the same folder\)$/m;

test("a skills folder shared through symlinks gets each skill once, recorded by its real path", () => {
    const home = tempDir("pmi-home-");
    const shared = sharedSkillsFolder(home);
    const before = walk(home);

    const dry = runCli(home, ["install", "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Would copy the papermemory and papermemory-setup skills/);
    assert.deepEqual(walk(home), before);

    // The second install finds its own files through either folder.
    for (let i = 0; i < 2; i++) {
        const res = runCli(home, ["install"]);
        assert.equal(res.status, 0, res.stderr);
        assert.doesNotMatch(res.stdout, /Left /);
        assert.match(res.stdout, SAME_FOLDER);
    }
    const state = read(path.join(home, ".papermemory", "install.json"));
    assert.deepEqual(state.files.sort(), SKILLS.map((name) => path.join(shared, name, "SKILL.md")).sort());
    assert.deepEqual(state.dirs.sort(), SKILLS.map((name) => path.join(shared, name)).sort());
    for (const name of SKILLS) assert.ok(fs.readFileSync(path.join(shared, name, "SKILL.md")).equals(skillSource(name)));

    const un = runCli(home, ["uninstall", "--purge"]);
    assert.equal(un.status, 0, un.stderr);
    assert.equal(un.stderr, "");
    assert.equal(un.stdout.match(/^Removed the papermemory and papermemory-setup skills$/gm).length, 1);
    // The links, the shared folder and the user's skill stay.
    assert.deepEqual(walk(home), before);
    assert.equal(fs.readFileSync(path.join(shared, "mine", "SKILL.md"), "utf8"), "user skill\n");
});

// What an earlier installer left, recorded as ~/.agents/skills/<name>/SKILL.md: a papermemory copy of a version it
// shipped (without the marker), and a papermemory-setup file changed since, which is no longer PaperMemory's.
const CHANGED = "changed since, without the marker\n";
function olderInstall(home, shared) {
    const text = { papermemory: LEGACY, "papermemory-setup": CHANGED };
    for (const name of SKILLS) {
        fs.mkdirSync(path.join(shared, name));
        fs.writeFileSync(path.join(shared, name, "SKILL.md"), text[name]);
    }
    const files = SKILLS.map((name) => path.join(home, ".agents", "skills", name, "SKILL.md"));
    const state = { version: "0.0.9", node: process.execPath, extensionIds: [], userDataDirs: [], files, dirs: [], manifests: [], agents: {} };
    fs.mkdirSync(path.join(home, ".papermemory"));
    fs.writeFileSync(path.join(home, ".papermemory", "install.json"), JSON.stringify(state));
    return files;
}

test("a skill file an older install.json records is ours only when it is a version PaperMemory shipped", () => {
    const home = tempDir("pmi-home-");
    const shared = sharedSkillsFolder(home);
    const old = olderInstall(home, shared);
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    // the shipped version is replaced, and recorded by its real path in place of the older entry
    const real = path.join(shared, "papermemory", "SKILL.md");
    assert.ok(fs.readFileSync(real).equals(skillSource("papermemory")));
    const files = read(path.join(home, ".papermemory", "install.json")).files;
    assert.ok(files.includes(real));
    assert.ok(!files.includes(old[0]));
    assert.match(res.stdout, /^Installed the papermemory skill in ~\/\.agents\/skills and ~\/\.claude\/skills \(the same folder\)$/m);
    // the changed file is left alone, recorded or not
    assert.equal(fs.readFileSync(path.join(shared, "papermemory-setup", "SKILL.md"), "utf8"), CHANGED);
    assert.match(
        res.stdout,
        /^Left .*\/\.agents\/skills\/papermemory-setup\/SKILL\.md alone: a file we did not create is already there\./m,
    );

    // Uninstalling straight from such a record removes the shipped version only, and nothing of the user's.
    const other = tempDir("pmi-home-");
    const otherShared = sharedSkillsFolder(other);
    const otherOld = olderInstall(other, otherShared);
    const un = runCli(other, ["uninstall"]);
    assert.equal(un.status, 0, un.stderr);
    assert.ok(!fs.existsSync(path.join(otherShared, "papermemory", "SKILL.md")));
    assert.equal(fs.readFileSync(path.join(otherShared, "papermemory-setup", "SKILL.md"), "utf8"), CHANGED);
    assert.ok(un.stdout.includes(`Left ${otherOld[1]} alone: it is no longer a skill file we installed.`), un.stdout);
    assert.equal(fs.readFileSync(path.join(otherShared, "mine", "SKILL.md"), "utf8"), "user skill\n");
});

test("a recorded skill file that now leads to a file of the user's is neither replaced nor removed", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude"] }).status, 0);
    const stateFile = path.join(home, ".papermemory", "install.json");
    const recorded = path.join(home, ".claude", "skills", "papermemory", "SKILL.md");
    assert.ok(read(stateFile).files.includes(recorded));
    // The user then points ~/.claude/skills to a collection of theirs, which has its own papermemory skill.
    const collection = path.join(home, "collection");
    const theirs = path.join(collection, "papermemory", "SKILL.md");
    fs.mkdirSync(path.dirname(theirs), { recursive: true });
    fs.writeFileSync(theirs, "user skill\n");
    fs.rmSync(path.join(home, ".claude", "skills"), { recursive: true });
    fs.symlinkSync(collection, path.join(home, ".claude", "skills"));

    const res = runCli(home, ["install", "--yes"], { fakes: ["claude"] });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readFileSync(theirs, "utf8"), "user skill\n");
    assert.match(res.stdout, /^Left .*\/\.claude\/skills\/papermemory\/SKILL\.md alone: a file we did not create is already there\./m);

    // An uninstall that fails (claude) keeps a record: the user's file is reported, left alone and dropped from it.
    const bad = runCli(home, ["uninstall"], { fakes: ["claude"], failing: ["claude"] });
    assert.equal(bad.status, 1);
    assert.ok(bad.stdout.includes(`Left ${recorded} alone: it is no longer a skill file we installed.`), bad.stdout);
    assert.equal(fs.readFileSync(theirs, "utf8"), "user skill\n");
    assert.deepEqual(read(stateFile).files, []);
    const good = runCli(home, ["uninstall"], { fakes: ["claude"] });
    assert.equal(good.status, 0, good.stderr);
    assert.doesNotMatch(good.stdout, /Left /);
    assert.equal(fs.readFileSync(theirs, "utf8"), "user skill\n");
});

test("a skill file that cannot be read is left alone", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install"]).status, 0);
    const file = path.join(home, ".agents", "skills", "papermemory", "SKILL.md");
    fs.chmodSync(file, 0o000);
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^Left .*\/\.agents\/skills\/papermemory\/SKILL\.md alone: a file we did not create is already there\./m);
    const un = runCli(home, ["uninstall"]);
    assert.equal(un.status, 0, un.stderr);
    assert.ok(un.stdout.includes(`Left ${file} alone: it is no longer a skill file we installed.`), un.stdout);
    assert.ok(fs.existsSync(file));
    assert.ok(!fs.existsSync(path.join(home, ".claude", "skills", "papermemory", "SKILL.md")));
});

test("PaperMemory's marker counts only as a direct child of the frontmatter's top-level metadata mapping", () => {
    const frontmatter = (...lines) => ["---", "name: x", ...lines, "---", "body", ""].join("\n");
    for (const name of SKILLS) assert.ok(hasMarker(skillSource(name).toString()), name);
    for (const text of [
        frontmatter("metadata:", "  managed-by: papermemory-mcp"),
        frontmatter("metadata:", "    author: me", "", "    # ours", "    managed-by: papermemory-mcp"),
        frontmatter("metadata:", '  "managed-by": "papermemory-mcp"'),
        frontmatter("metadata:", "  managed-by: 'papermemory-mcp'"),
        frontmatter("metadata:", "  notes: |", "    text", "  managed-by: papermemory-mcp", "license: MIT"),
    ]) {
        assert.ok(hasMarker(text), text);
    }
    for (const text of [
        // in a block scalar
        frontmatter("description: |", "  metadata:", "    managed-by: papermemory-mcp"),
        frontmatter("metadata:", "  notes: |", "    managed-by: papermemory-mcp"),
        frontmatter("metadata: >-", "  managed-by: papermemory-mcp"),
        // nested deeper
        frontmatter("metadata:", "  other:", "    managed-by: papermemory-mcp"),
        frontmatter("metadata:", "  - managed-by: papermemory-mcp"),
        // in the body
        "---\nname: x\n---\nmetadata:\n  managed-by: papermemory-mcp\n",
        // malformed frontmatter
        "metadata:\n  managed-by: papermemory-mcp\n",
        "---\nname: x\nmetadata:\n  managed-by: papermemory-mcp\n",
        "\n---\nname: x\nmetadata:\n  managed-by: papermemory-mcp\n---\n",
        frontmatter("metadata:", "\tmanaged-by: papermemory-mcp"),
        frontmatter("metadata:", "  x: 1", " managed-by: papermemory-mcp"),
        frontmatter("metadata:", "  managed-by: \"papermemory-mcp'"),
        frontmatter("metadata:", "  managed-by: papermemory-mcp", "metadata:", "  managed-by: other"),
        // another value
        frontmatter("metadata:", "  managed-by: papermemory-mcp-fork"),
    ]) {
        assert.ok(!hasMarker(text), text);
    }
});

test("a SKILL.md with PaperMemory's marker is ours without a record; one without it is left alone", () => {
    const home = tempDir("pmi-home-");
    const at = (d, name) => path.join(home, d, "skills", name, "SKILL.md");
    const marked = "---\nname: papermemory\ndescription: older\nmetadata:\n  author: x\n  managed-by: papermemory-mcp\n---\nolder\n";
    // look-alikes: in a block scalar of the frontmatter's metadata, and in the body
    const unmarked =
        "---\nname: papermemory-setup\ndescription: mine\nmetadata:\n  notes: |\n    managed-by: papermemory-mcp\n---\n" +
        "metadata:\n  managed-by: papermemory-mcp\n";
    const files = { [at(".agents", "papermemory")]: marked, [at(".claude", "papermemory")]: marked, [at(".agents", "papermemory-setup")]: unmarked };
    for (const [f, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, text);
    }
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    const stateFile = path.join(home, ".papermemory", "install.json");
    const state = read(stateFile);
    for (const d of [".agents", ".claude"]) {
        assert.ok(fs.readFileSync(at(d, "papermemory")).equals(skillSource("papermemory")));
        assert.ok(state.files.includes(at(d, "papermemory")));
    }
    assert.equal(fs.readFileSync(at(".agents", "papermemory-setup"), "utf8"), unmarked);
    assert.ok(!state.files.includes(at(".agents", "papermemory-setup")));
    assert.match(res.stdout, /^Left .*\/\.agents\/skills\/papermemory-setup\/SKILL\.md alone: a file we did not create is already there\./m);
    assert.match(res.stdout, /^Installed the papermemory skill in ~\/\.agents\/skills and ~\/\.claude\/skills$/m);
    assert.match(res.stdout, /^Installed the papermemory-setup skill in ~\/\.claude\/skills$/m);

    // Uninstall also removes a marked copy that install.json does not list, and keeps the user's file.
    fs.writeFileSync(stateFile, JSON.stringify({ ...state, files: state.files.filter((f) => f !== at(".agents", "papermemory")) }));
    const un = runCli(home, ["uninstall"]);
    assert.equal(un.status, 0, un.stderr);
    for (const d of [".agents", ".claude"]) assert.ok(!fs.existsSync(at(d, "papermemory")));
    assert.equal(fs.readFileSync(at(".agents", "papermemory-setup"), "utf8"), unmarked);
});

test("a skill folder linked to the one written for the other folder is the same folder", () => {
    const home = tempDir("pmi-home-");
    const real = path.join(home, ".claude", "skills", "papermemory");
    const link = path.join(home, ".agents", "skills", "papermemory");
    fs.mkdirSync(real, { recursive: true });
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(real, link);
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /Left /);
    assert.match(res.stdout, /^Installed the papermemory skill in ~\/\.agents\/skills and ~\/\.claude\/skills \(the same folder\)$/m);
    assert.match(res.stdout, /^Installed the papermemory-setup skill in ~\/\.agents\/skills and ~\/\.claude\/skills$/m);
    assert.ok(fs.readFileSync(path.join(real, "SKILL.md")).equals(skillSource("papermemory")));
    assert.equal(runCli(home, ["uninstall"]).status, 0);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.ok(!fs.existsSync(path.join(real, "SKILL.md")));
});

test("uninstall keeps failed registrations in the record, exits 1, and a rerun finishes", () => {
    const home = tempDir("pmi-home-");
    const before = walk(home);
    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude", "codex"] }).status, 0);
    const stateFile = path.join(home, ".papermemory", "install.json");
    assert.deepEqual(Object.keys(read(stateFile).agents).sort(), ["claude", "codex"]);

    // claude's `mcp remove` fails, codex is not on PATH: both stay recorded.
    const bad = runCli(home, ["uninstall"], { fakes: ["claude"], failing: ["claude"] });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Not removed: .*Claude Code registration.*Codex registration/);
    const state = read(stateFile);
    assert.deepEqual(Object.keys(state.agents).sort(), ["claude", "codex"]);
    assert.deepEqual(state.files, []);
    assert.deepEqual(fs.readdirSync(path.join(home, ".papermemory")).sort(), ["install.json", "salt"]);
    for (const name of SKILLS) assert.ok(!fs.existsSync(path.join(home, ".agents", "skills", name, "SKILL.md")));

    // Only codex is fixed: claude stays recorded.
    const half = runCli(home, ["uninstall"], { fakes: ["claude", "codex"], failing: ["claude"] });
    assert.equal(half.status, 1);
    assert.deepEqual(Object.keys(read(stateFile).agents), ["claude"]);

    const good = runCli(home, ["uninstall", "--purge"], { fakes: ["claude"] });
    assert.equal(good.status, 0, good.stderr);
    assert.ok(!fs.existsSync(path.join(home, ".papermemory")));
    assert.deepEqual(walk(home), before);
});

test("uninstall treats a 'not registered' answer from the CLI as success", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["codex"] }).status, 0);
    const fakeBin = tempDir("pmi-fakebin-");
    fs.writeFileSync(path.join(fakeBin, "codex"), `#!/bin/sh\necho "No MCP server named 'papermemory' found." >&2\nexit 1\n`, { mode: 0o755 });
    const res = spawnSync(process.execPath, [CLI, "uninstall", "--purge"], { env: { HOME: home, PATH: `${fakeBin}:/usr/bin:/bin` }, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!fs.existsSync(path.join(home, ".papermemory")));
});

const KEPT_MSG =
    "Kept your PaperMemory pairing keys and project salt in ~/.papermemory so a reinstall picks up where you left off. Run `npx -y papermemory-mcp uninstall --purge` to remove them too.";
const PURGE_MSG =
    "Agents you paired are still listed in PaperMemory's options \u2192 Agent access \u2192 Paired clients: revoke them there.";

test("plain uninstall keeps the salt and agent keys, and a reinstall reuses them", () => {
    const home = tempDir("pmi-home-");
    const before = walk(home);
    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude"] }).status, 0);
    const root = path.join(home, ".papermemory");
    const salt = fs.readFileSync(path.join(root, "salt"));
    const keyFile = path.join(root, "clients", "lib-1", "key-1.json");
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, '{"secret":"x"}\n');
    fs.mkdirSync(path.join(root, "logs"), { recursive: true });
    fs.writeFileSync(path.join(root, "logs", "wrapper.log"), "log\n");
    const state = read(path.join(root, "install.json"));
    assert.ok(!state.files.some((f) => f.startsWith(path.join(root, "salt")) || f.startsWith(path.join(root, "clients"))));

    const un = runCli(home, ["uninstall"], { fakes: ["claude"] });
    assert.equal(un.status, 0, un.stderr);
    assert.match(un.stdout, /^Uninstalled PaperMemory agent access$/m);
    assert.ok(un.stdout.includes(KEPT_MSG));
    assert.ok(!un.stdout.includes("Paired clients"));
    assert.deepEqual(fs.readdirSync(root).sort(), ["clients", "salt"]);
    assert.ok(salt.equals(fs.readFileSync(path.join(root, "salt"))));
    assert.equal(fs.readFileSync(keyFile, "utf8"), '{"secret":"x"}\n');
    assert.ok(!fs.existsSync(path.join(home, ".agents", "skills", SKILLS[0])));
    assert.ok(!fs.existsSync(path.join(home, ".claude", "skills", SKILLS[0])));
    assert.match(un.calls, /claude\nmcp\nremove\n/);

    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude"] }).status, 0);
    assert.ok(salt.equals(fs.readFileSync(path.join(root, "salt"))));
    assert.equal(fs.readFileSync(keyFile, "utf8"), '{"secret":"x"}\n');

    const purge = runCli(home, ["uninstall", "--purge"], { fakes: ["claude"] });
    assert.equal(purge.status, 0, purge.stderr);
    assert.ok(purge.stdout.includes(PURGE_MSG));
    assert.ok(!purge.stdout.includes("Kept your"));
    assert.ok(!fs.existsSync(root));
    assert.deepEqual(walk(home), before);
});

test("uninstall removes nothing through a symlinked ~/.papermemory, with or without an install record", () => {
    const home = tempDir("pmi-home-");
    const shared = tempDir("pmi-shared-");
    fs.writeFileSync(path.join(shared, "notes.txt"), "mine\n");
    fs.symlinkSync(shared, path.join(home, ".papermemory"));
    assert.equal(runCli(home, ["install"]).status, 0);
    const kept = ["bin", "install.json", "notes.txt", "salt"];
    assert.deepEqual(fs.readdirSync(shared).sort(), kept);

    for (const args of [["uninstall"], ["uninstall", "--purge"]]) {
        const un = runCli(home, args);
        assert.equal(un.status, 1, un.stdout);
        assert.match(un.stderr, /^Left ~\/\.papermemory alone: it is a symlink, and uninstall removes nothing through one\./m);
        assert.ok(fs.lstatSync(path.join(home, ".papermemory")).isSymbolicLink());
        assert.deepEqual(fs.readdirSync(shared).sort(), kept);
        assert.equal(fs.readFileSync(path.join(shared, "notes.txt"), "utf8"), "mine\n");
    }
    // the skills, outside ~/.papermemory, went with the first run
    assert.ok(!fs.existsSync(path.join(home, ".agents", "skills", "papermemory", "SKILL.md")));

    fs.rmSync(path.join(shared, "install.json"));
    const un = runCli(home, ["uninstall", "--purge"]);
    assert.equal(un.status, 1);
    assert.match(un.stderr, /it is a symlink/);
    assert.deepEqual(fs.readdirSync(shared).sort(), ["bin", "notes.txt", "salt"]);
});

test("without an install record, uninstall removes only what PaperMemory creates in ~/.papermemory", () => {
    const home = tempDir("pmi-home-");
    const root = path.join(home, ".papermemory");
    for (const d of ["bin", "logs", "sock", "clients/lib-1", "other-tool"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    for (const f of ["salt", "notes.txt", "bin/cli.mjs", "clients/lib-1/key.json"]) fs.writeFileSync(path.join(root, f), "x\n");

    const un = runCli(home, ["uninstall"]);
    assert.equal(un.status, 0, un.stderr);
    assert.match(un.stdout, /^No install record found; removing only PaperMemory's files in ~\/\.papermemory \(except the salt and agent keys\)$/m);
    assert.match(un.stdout, /^Left the other files in ~\/\.papermemory alone: PaperMemory did not create them\.$/m);
    assert.deepEqual(fs.readdirSync(root).sort(), ["clients", "notes.txt", "other-tool", "salt"]);

    const purge = runCli(home, ["uninstall", "--purge"]);
    assert.equal(purge.status, 0, purge.stderr);
    assert.match(purge.stdout, /^Removed PaperMemory's files from ~\/\.papermemory$/m);
    assert.deepEqual(fs.readdirSync(root).sort(), ["notes.txt", "other-tool"]);

    // with only PaperMemory's names left, --purge removes the folder
    for (const n of ["notes.txt", "other-tool"]) fs.rmSync(path.join(root, n), { recursive: true });
    fs.mkdirSync(path.join(root, "logs"));
    const last = runCli(home, ["uninstall", "--purge"]);
    assert.equal(last.status, 0, last.stderr);
    assert.match(last.stdout, /^Removed ~\/\.papermemory$/m);
    assert.deepEqual(walk(home), []);
});

test("uninstall rejects unknown flags", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install"]).status, 0);
    for (const flag of ["--yes", "--force"]) {
        const res = runCli(home, ["uninstall", flag]);
        assert.equal(res.status, 1);
    }
    assert.ok(fs.existsSync(path.join(home, ".papermemory", "install.json")));
});
