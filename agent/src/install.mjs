import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { HOST_VERSION } from "../host/host.mjs";
import { SKILLS, agentDefs, copySkill, isSkillFile, removeSkills } from "./agents.mjs";
import { browserName, manifestTargets, writeManifests } from "./browsers.mjs";
import { rmdirsIfEmpty, writeFileAtomic } from "./fsutil.mjs";

const EXTENSION_ID_RE = /^[a-p]{32}$/;

function assertMac() {
    if (process.platform !== "darwin") {
        throw new Error("Windows/Linux are not supported yet");
    }
}

function parseFlags(args, options) {
    return parseArgs({ args, options, allowPositionals: false, strict: true }).values;
}

function homePaths() {
    const home = fs.realpathSync(os.homedir());
    const root = path.join(home, ".papermemory");
    return { home, root, bin: path.join(root, "bin"), stateFile: path.join(root, "install.json") };
}

function loadState(stateFile) {
    if (!fs.existsSync(stateFile)) return null;
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
}

function saveState(stateFile, state) {
    writeFileAtomic(stateFile, JSON.stringify(state, null, 2) + "\n", 0o600);
}

const shq = (s) => `'${s.replaceAll("'", "'\\''")}'`;

// Node discovery follows research/spike-findings.md (recorded node, Homebrew, nvm, Volta, fnm,
// PATH); the spike's test-only overrides are not shipped.
function wrapperScript(entry, recordedNode) {
    return `#!/bin/sh
# PaperMemory wrapper: finds a usable node (>= 18) and runs ${entry}.
bin="$(cd "$(dirname "$0")" && pwd)"
usable() {
  [ -x "$1" ] && "$1" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' >/dev/null 2>&1
}
NODE=
try() { [ -z "$NODE" ] && [ -n "$1" ] && usable "$1" && NODE="$1"; return 0; }
try ${shq(recordedNode)}
try /opt/homebrew/bin/node
try /usr/local/bin/node
try "$(ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -1)"
try "\${VOLTA_HOME:-$HOME/.volta}/bin/node"
try "$(ls -d "$HOME/Library/Application Support"/fnm/node-versions/v*/installation/bin/node 2>/dev/null | sort -V | tail -1)"
try "$(ls -d "$HOME"/.local/share/fnm/node-versions/v*/installation/bin/node 2>/dev/null | sort -V | tail -1)"
try "$(ls -d "$HOME"/.fnm/node-versions/v*/installation/bin/node 2>/dev/null | sort -V | tail -1)"
try "$(command -v node)"
mkdir -p "$HOME/.papermemory/logs"
if [ -z "$NODE" ]; then
  echo "$(date -u +%FT%TZ) no usable node (>= 18) found" >> "$HOME/.papermemory/logs/wrapper.log"
  exit 1
fi
echo "$(date -u +%FT%TZ) $NODE ${entry}" >> "$HOME/.papermemory/logs/wrapper.log"
exec "$NODE" "$bin/${entry}" "$@"
`;
}

function writeWrappers(bin, node) {
    writeFileAtomic(path.join(bin, "papermemory-host"), wrapperScript("host.mjs", node), 0o755);
    writeFileAtomic(path.join(bin, "papermemory-mcp"), wrapperScript("cli.mjs", node), 0o755);
}

// Build bin.new-<random>, then swap it in: bin -> bin.old-<random>, new -> bin, delete old.
function installBin({ bin, srcCli, srcHost, node }) {
    const suffix = crypto.randomBytes(6).toString("hex");
    const fresh = `${bin}.new-${suffix}`;
    fs.mkdirSync(fresh, { mode: 0o755 });
    try {
        fs.copyFileSync(srcCli, path.join(fresh, "cli.mjs"));
        fs.copyFileSync(srcHost, path.join(fresh, "host.mjs"));
        writeWrappers(fresh, node);
        if (fs.existsSync(bin)) {
            const old = `${bin}.old-${suffix}`;
            fs.renameSync(bin, old);
            fs.renameSync(fresh, bin);
            fs.rmSync(old, { recursive: true, force: true });
        } else {
            fs.renameSync(fresh, bin);
        }
    } catch (err) {
        fs.rmSync(fresh, { recursive: true, force: true });
        throw err;
    }
}

function createSalt(root) {
    try {
        fs.writeFileSync(path.join(root, "salt"), crypto.randomBytes(32), { flag: "wx", mode: 0o600 });
    } catch (err) {
        if (err.code !== "EEXIST") throw err;
    }
}

// Plain lines (no prompt, no ANSI) unless `styled`. @clack/prompts is loaded only then, so never in `serve`, which
// imports this module.
async function makeUi(styled) {
    if (!styled) {
        return {
            intro: (title) => console.log(title),
            step: (msg) => console.log(msg),
            info: (msg) => console.log(msg),
            warn: (msg) => console.log(msg),
            error: (msg) => console.error(msg),
            note: (msg, title) => console.log(`\n${title}\n${msg}\n`),
            outro: (msg) => console.log(msg),
            fail: (msg) => console.error(msg),
        };
    }
    const p = await import("@clack/prompts");
    return {
        p,
        intro: (title) => p.intro(title),
        step: (msg) => p.log.success(msg),
        info: (msg) => p.log.info(msg),
        warn: (msg) => p.log.warn(msg),
        error: (msg) => p.log.error(msg),
        note: (msg, title) => p.note(msg, title),
        outro: (msg) => p.outro(msg),
        fail: (msg) => p.cancel(msg),
    };
}

/** "a", "a and b", "a, b and c" */
function and(list) {
    return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? "");
}

const tilde = (home, p) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

// One line per group of skills installed in the same folders, then what was left alone or failed.
function reportSkills(ui, home, skills) {
    const installed = new Map(); // folders -> skill names
    const problems = []; // [ui method, message]
    for (const { name, source, outcomes } of skills) {
        const here = outcomes.filter((o) => o.status === "written" || o.status === "same");
        if (here.length) {
            const same = here.some((o) => o.status === "same") ? " (the same folder)" : "";
            const where = and(here.map((o) => tilde(home, path.dirname(o.dir)))) + same;
            installed.set(where, [...(installed.get(where) ?? []), name]);
        }
        for (const { dir, status, link, error } of outcomes) {
            const dest = path.join(dir, "SKILL.md");
            const yourself = `The ${name} skill would go in ${dest}; copy ${source} there yourself if you want it.`;
            if (status === "foreign") {
                problems.push(["warn", `Left ${dest} alone: a file we did not create is already there. ${yourself}`]);
            } else if (status === "symlink") {
                problems.push(["warn", `Left ${link} alone: it is a symlink. ${yourself}`]);
            } else if (status === "failed") {
                problems.push(["error", `Could not install the ${name} skill in ${dest}: ${error.message}`]);
            }
        }
    }
    for (const [where, names] of installed) {
        ui.step(`Installed the ${and(names)} skill${names.length > 1 ? "s" : ""} in ${where}`);
    }
    for (const [method, message] of problems) ui[method](message);
    if (problems.some(([method]) => method === "error")) process.exitCode = 1;
}

function nextSteps({ browsers, extensionIds }) {
    const where = browsers.length ? ` in ${and(browsers)}` : "";
    return [
        extensionIds.length
            ? `1. Enable or reload PaperMemory in chrome://extensions\n   (ID ${extensionIds.join(", ")}).`
            : "1. Enable the PaperMemory extension in your browser, or reload it.",
        `2. In PaperMemory's options, section Agent access, turn on\n   "Enable Agent access"${where}.`,
        "3. Start a new agent session.",
        '4. Ask the agent to "connect to PaperMemory".',
    ].join("\n");
}

export async function install(args) {
    assertMac();
    const flags = parseFlags(args, {
        yes: { type: "boolean" },
        "dry-run": { type: "boolean" },
        "extension-id": { type: "string", multiple: true },
        "user-data-dir": { type: "string", multiple: true },
    });
    const extensionIds = flags["extension-id"] ?? [];
    for (const id of extensionIds) {
        if (!EXTENSION_ID_RE.test(id)) throw new Error(`Invalid --extension-id: ${id}`);
    }
    const userDataDirs = (flags["user-data-dir"] ?? []).map((d) => path.resolve(d));

    const { home, root, bin, stateFile } = homePaths();
    const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const srcCli = path.join(pkgRoot, "dist", "cli.mjs");
    const srcHost = path.join(pkgRoot, "dist", "host.mjs");
    const skillSource = (name) => path.join(pkgRoot, "skills", name, "SKILL.md");
    for (const f of [srcCli, srcHost, ...SKILLS.map(skillSource)]) {
        if (!fs.existsSync(f)) throw new Error(`Missing ${f}; run \`npx -y papermemory-mcp install\``);
    }
    const version = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")).version;

    const targets = manifestTargets(home, userDataDirs);
    const detected = agentDefs(home).filter((a) => a.detect());

    if (flags["dry-run"]) {
        console.log(`Would copy the host and CLI to ${bin}`);
        for (const t of targets) console.log(`Would write a host manifest in ${t.dir}`);
        for (const a of detected) console.log(`Would offer to register PaperMemory with ${a.name}`);
        console.log(`Would copy the ${SKILLS.join(" and ")} skills to ~/.agents/skills and ~/.claude/skills`);
        return;
    }

    const ui = await makeUi(!flags.yes && process.stdin.isTTY && process.stdout.isTTY);
    ui.intro(`papermemory-mcp ${HOST_VERSION}`);

    // Ask before changing anything, so that cancelling leaves everything as it was.
    let chosen = flags.yes ? detected : [];
    if (detected.length === 0) {
        ui.warn(`Found no agent to register (looked for ${and(agentDefs(home).map((a) => a.name))})`);
    } else if (ui.p) {
        const keys = await ui.p.multiselect({
            message: "Register PaperMemory with which agents? (Space toggles, Enter confirms)",
            options: detected.map((a) => ({ value: a.key, label: a.name })),
            initialValues: detected.map((a) => a.key),
            required: false,
        });
        if (ui.p.isCancel(keys)) {
            ui.fail("Install cancelled: nothing was changed");
            process.exitCode = 1;
            return;
        }
        chosen = detected.filter((a) => keys.includes(a.key));
    } else if (!flags.yes) {
        ui.info(
            `Did not register PaperMemory with ${and(detected.map((a) => a.name))}: there is no terminal to ask in. ` +
                "Run the install in a terminal, or add --yes to register them all.",
        );
    }

    const prev = loadState(stateFile);
    const state = {
        version,
        node: process.execPath,
        extensionIds: [...new Set([...(prev?.extensionIds ?? []), ...extensionIds])],
        userDataDirs: [...new Set([...(prev?.userDataDirs ?? []), ...userDataDirs])],
        files: prev?.files ?? [],
        dirs: prev?.dirs ?? [],
        manifests: prev?.manifests ?? [],
        agents: prev?.agents ?? {},
    };

    try {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        installBin({ bin, srcCli, srcHost, node: state.node });
        createSalt(root);
        ui.step(`Installed the PaperMemory host in ${bin}`);
        writeManifests(targets, { wrapperPath: path.join(bin, "papermemory-host"), extensionIds: state.extensionIds }, state);
        saveState(stateFile, state);
    } catch (err) {
        ui.fail(err.message);
        process.exitCode = 1;
        return;
    }
    const browsers = [...new Set(targets.map((t) => browserName(home, t.dir)))];
    if (browsers.length) ui.step(`Wrote the host manifest for ${and(browsers)}`);
    else ui.warn("Wrote no host manifest: found no browser. Install Chrome or Firefox, then run the install again.");

    for (const agent of chosen) {
        try {
            state.agents[agent.key] = agent.register({ abs: bin, state });
            saveState(stateFile, state);
            ui.step(`Registered PaperMemory with ${agent.name}`);
        } catch (err) {
            ui.error(`Could not register with ${agent.name}: ${err.message}`);
            process.exitCode = 1;
        }
    }

    const skills = SKILLS.map((name) => {
        const source = skillSource(name);
        return { name, source, outcomes: copySkill({ home, name, skillSource: source, state }) };
    });
    saveState(stateFile, state);
    reportSkills(ui, home, skills);

    ui.note(nextSteps({ browsers, extensionIds: state.extensionIds }), "Next steps");
    if (process.exitCode) ui.fail("Some steps failed (see above): fix them, then run the install again.");
    else ui.outro("PaperMemory's agent tools are installed");
}

const KEPT = ["salt", "clients"];
// The other names PaperMemory creates in ~/.papermemory: install (bin, install.json), the wrappers and the host (logs,
// sock).
const OWN = ["bin", "install.json", "logs", "sock"];

const isLink = (p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

// Remove the names directly under root that `remove` accepts. Never through a symlinked ~/.papermemory: it may lead
// to a folder that holds other files.
function clearRoot(root, remove) {
    if (!fs.existsSync(root) || isLink(root)) return;
    for (const name of fs.readdirSync(root)) {
        if (remove(name)) fs.rmSync(path.join(root, name), { recursive: true, force: true });
    }
}

// Plain uninstall keeps the salt and the agent keys so a reinstall resumes; --purge removes them. Without an install
// record (`recorded` false), ~/.papermemory may hold files PaperMemory did not create: only its own names go.
function finishUninstall(ui, root, purge, recorded) {
    if (isLink(root)) {
        ui.fail(
            "Left ~/.papermemory alone: it is a symlink, and uninstall removes nothing through one. " +
                `Remove PaperMemory's files there yourself: ${and(purge ? [...OWN, ...KEPT] : OWN)}.`,
        );
        process.exitCode = 1;
        return;
    }
    const existed = fs.existsSync(root);
    const ours = (name) => recorded || OWN.includes(name) || KEPT.includes(name);
    clearRoot(root, (name) => ours(name) && (purge || !KEPT.includes(name)));
    if (purge) {
        rmdirsIfEmpty([root]);
        const gone = !fs.existsSync(root);
        if (existed) ui.step(gone ? "Removed ~/.papermemory" : "Removed PaperMemory's files from ~/.papermemory");
    } else if (existed) {
        ui.step("Removed the agent tools from ~/.papermemory");
    }
    if (fs.existsSync(root) && fs.readdirSync(root).some((name) => !ours(name))) {
        ui.info("Left the other files in ~/.papermemory alone: PaperMemory did not create them.");
    }
    if (purge) {
        ui.info(
            "Agents you paired are still listed in PaperMemory's options \u2192 Agent access \u2192 Paired clients: revoke them there.",
        );
    } else if (KEPT.some((n) => fs.existsSync(path.join(root, n)))) {
        ui.info(
            "Kept your PaperMemory pairing keys and project salt in ~/.papermemory so a reinstall picks up where you left off. " +
                "Run `npx -y papermemory-mcp uninstall --purge` to remove them too.",
        );
    }
    ui.outro("Uninstalled PaperMemory agent access");
}

export async function uninstall(args) {
    assertMac();
    const { purge } = parseFlags(args, { purge: { type: "boolean" } });
    const { home, root, stateFile } = homePaths();
    const ui = await makeUi(process.stdin.isTTY && process.stdout.isTTY);
    ui.intro(`papermemory-mcp ${HOST_VERSION}`);
    const state = loadState(stateFile);
    if (!state) {
        const kept = purge ? "" : " (except the salt and agent keys)";
        ui.info(`No install record found; removing only PaperMemory's files in ~/.papermemory${kept}`);
        finishUninstall(ui, root, purge, false);
        return;
    }
    const left = [];
    const agents = {};
    for (const agent of agentDefs(home)) {
        if (!state.agents[agent.key]) continue;
        try {
            agent.unregister(state.agents[agent.key]);
            ui.step(`Removed PaperMemory from ${agent.name}`);
        } catch (err) {
            ui.error(`Could not unregister ${agent.name}: ${err.message}`);
            agents[agent.key] = state.agents[agent.key];
            left.push(`${agent.name} registration`);
        }
    }
    const files = [];
    const skills = removeSkills({ home, state });
    for (const { file, error } of skills.failed) {
        ui.error(`Could not remove ${file}: ${error.message}`);
        files.push(file);
        left.push(file);
    }
    for (const f of state.files.filter((f) => !isSkillFile(f))) {
        try {
            fs.rmSync(f, { force: true });
        } catch (err) {
            ui.error(`Could not remove ${f}: ${err.message}`);
            files.push(f);
            left.push(f);
        }
    }
    rmdirsIfEmpty(state.dirs);
    const browsers = state.manifests.filter((m) => !files.includes(m.file)).map((m) => browserName(home, path.dirname(m.file)));
    if (browsers.length) ui.step(`Removed the host manifest for ${and(browsers)}`);
    const removed = skills.removed;
    if (removed.length) ui.step(`Removed the ${and(removed)} skill${removed.length > 1 ? "s" : ""}`);
    // Recorded, but not ours (any more): left alone, and dropped from the record (only `files` is kept below).
    for (const file of skills.foreign) ui.warn(`Left ${file} alone: it is no longer a skill file we installed.`);
    if (left.length === 0) {
        finishUninstall(ui, root, purge, true);
        return;
    }
    // Keep only what remains, so a rerun finishes the cleanup; everything else under root goes
    // (except the salt and agent keys on a plain uninstall).
    saveState(stateFile, { ...state, agents, files, dirs: state.dirs.filter((d) => fs.existsSync(d)) });
    clearRoot(root, (name) => name !== "install.json" && (purge || !KEPT.includes(name)));
    ui.fail(`Not removed: ${left.join(", ")}. Fix the problem and run uninstall again.`);
    process.exitCode = 1;
}

export function selfheal(args, { quiet = false } = {}) {
    assertMac();
    parseFlags(args, {});
    const { root, bin, stateFile } = homePaths();
    const state = loadState(stateFile);
    if (!state) throw new Error("PaperMemory agent access is not installed; run `npx -y papermemory-mcp install`");
    for (const f of ["cli.mjs", "host.mjs"]) {
        if (!fs.existsSync(path.join(bin, f))) {
            throw new Error(`Missing ${path.join(bin, f)}; run \`npx -y papermemory-mcp@latest install\``);
        }
    }
    if (!fs.existsSync(state.node)) state.node = process.execPath;
    writeWrappers(bin, state.node);
    const targets = state.manifests.map((m) => ({ dir: path.dirname(m.file), firefox: m.firefox }));
    writeManifests(targets, { wrapperPath: path.join(bin, "papermemory-host"), extensionIds: state.extensionIds }, state);
    saveState(stateFile, state);
    if (!quiet) console.log(`Rewrote wrappers and host manifests from ${root}`);
}
