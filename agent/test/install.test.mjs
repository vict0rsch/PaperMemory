import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "jsonc-parser";

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(PKG, "dist", "cli.mjs");
const SKILLS = ["papermemory", "papermemory-setup"];
const skillSource = (name) => fs.readFileSync(path.join(PKG, "skills", name, "SKILL.md"));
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

    assert.equal(runCli(home, ["install", "--yes"], { fakes: ["claude", "codex"] }).status, 0);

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

test("in a terminal, cancelling the list of agents changes nothing and exits 1", { timeout: 30_000 }, async () => {
    const home = tempDir("pmi-home-");
    fs.mkdirSync(support(home, "Google", "Chrome"), { recursive: true });
    const before = walk(home);
    const res = await runTty(home, ["install"], "\x03", { fakes: ["claude"] });
    assert.equal(res.status, 1, res.out);
    assert.match(res.out, /Install cancelled: nothing was changed/);
    assert.equal(res.calls, "");
    assert.deepEqual(walk(home), before);
});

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

    // A reinstall still leaves them alone; our own recorded copies are updated normally.
    for (const f of ours) fs.writeFileSync(f, "stale\n");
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

// What the earlier installer left: its copies, without the marker, recorded as ~/.agents/skills/<name>/SKILL.md.
function olderInstall(home, shared) {
    for (const name of SKILLS) {
        fs.mkdirSync(path.join(shared, name));
        fs.writeFileSync(path.join(shared, name, "SKILL.md"), "older copy, without the marker\n");
    }
    const files = SKILLS.map((name) => path.join(home, ".agents", "skills", name, "SKILL.md"));
    const state = { version: "0.0.9", node: process.execPath, extensionIds: [], userDataDirs: [], files, dirs: [], manifests: [], agents: {} };
    fs.mkdirSync(path.join(home, ".papermemory"));
    fs.writeFileSync(path.join(home, ".papermemory", "install.json"), JSON.stringify(state));
    return files;
}

test("entries of an older install.json that resolve to a skill file count as ours", () => {
    const home = tempDir("pmi-home-");
    const shared = sharedSkillsFolder(home);
    const old = olderInstall(home, shared);
    const res = runCli(home, ["install"]);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /Left /);
    assert.match(res.stdout, SAME_FOLDER);
    const files = read(path.join(home, ".papermemory", "install.json")).files;
    for (const name of SKILLS) {
        const real = path.join(shared, name, "SKILL.md");
        assert.ok(fs.readFileSync(real).equals(skillSource(name)));
        assert.ok(files.includes(real));
    }
    for (const f of old) assert.ok(!files.includes(f));

    // Uninstalling straight from such a record removes them too, and nothing of the user's.
    const other = tempDir("pmi-home-");
    olderInstall(other, sharedSkillsFolder(other));
    const un = runCli(other, ["uninstall"]);
    assert.equal(un.status, 0, un.stderr);
    for (const name of SKILLS) assert.ok(!fs.existsSync(path.join(other, ".skills", name, "SKILL.md")));
    assert.equal(fs.readFileSync(path.join(other, ".skills", "mine", "SKILL.md"), "utf8"), "user skill\n");
});

test("a SKILL.md with PaperMemory's marker is ours without a record; one without it is left alone", () => {
    const home = tempDir("pmi-home-");
    const at = (d, name) => path.join(home, d, "skills", name, "SKILL.md");
    const marked = "---\nname: papermemory\ndescription: older\nmetadata:\n  author: x\n  managed-by: papermemory-mcp\n---\nolder\n";
    // the marker in the body, not in the frontmatter
    const unmarked = "---\nname: papermemory-setup\ndescription: mine\n---\nmetadata:\n  managed-by: papermemory-mcp\n";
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

test("uninstall rejects unknown flags", () => {
    const home = tempDir("pmi-home-");
    assert.equal(runCli(home, ["install"]).status, 0);
    for (const flag of ["--yes", "--force"]) {
        const res = runCli(home, ["uninstall", flag]);
        assert.equal(res.status, 1);
    }
    assert.ok(fs.existsSync(path.join(home, ".papermemory", "install.json")));
});
