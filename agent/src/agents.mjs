import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { applyEdits, modify, parse } from "jsonc-parser";

import { mkdirRecorded, realPath, which, writeFileAtomic } from "./fsutil.mjs";

const FORMAT = { insertSpaces: true, tabSize: 2 };

function exists(p) {
    return fs.existsSync(p);
}

function run(cmd, args, { ignoreFailure = false } = {}) {
    try {
        execFileSync(cmd, args, { stdio: "pipe" });
    } catch (err) {
        if (!ignoreFailure) throw new Error(`\`${cmd} ${args.join(" ")}\` failed: ${err.message}`);
    }
}

// `<cmd> mcp remove` on uninstall: a missing CLI or a failed removal throws, except when the CLI
// says the server is not registered (already gone).
const NOT_REGISTERED_RE = /no mcp server|not found|not registered|does not exist|no such server/i;
function removeMcp(cmd, args) {
    if (!which(cmd)) throw new Error(`\`${cmd}\` is not on PATH, so its PaperMemory registration was not removed`);
    try {
        execFileSync(cmd, args, { stdio: "pipe" });
    } catch (err) {
        const out = `${err.stdout ?? ""}${err.stderr ?? ""}`;
        if (NOT_REGISTERED_RE.test(out)) return;
        throw new Error(`\`${cmd} ${args.join(" ")}\` failed: ${err.message}`);
    }
}

/** Atomic edit of a JSON config file, preserving its mode when it exists. */
function writeConfig(file, text) {
    const mode = exists(file) ? fs.statSync(file).mode & 0o777 : 0o600;
    writeFileAtomic(file, text, mode);
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
        throw new Error(`Cannot parse ${file}: ${err.message}`);
    }
}

// Cursor and Oh-My-Pi: { mcpServers: { papermemory: { command, args } } }.
function mcpServersJson(key, file) {
    return {
        register({ abs, state }) {
            const created = !exists(file);
            const json = created ? {} : readJson(file);
            if (created) mkdirRecorded(path.dirname(file), state);
            json.mcpServers = {
                ...json.mcpServers,
                papermemory: { command: `${abs}/papermemory-mcp`, args: ["serve"] },
            };
            writeConfig(file, JSON.stringify(json, null, 2) + "\n");
            return { file, created: created || (state.agents[key]?.created ?? false) };
        },
        unregister(record) {
            if (!exists(record.file)) return;
            const json = readJson(record.file);
            if (json.mcpServers) delete json.mcpServers.papermemory;
            const keys = Object.keys(json).filter((k) => k !== "mcpServers");
            const empty = Object.keys(json.mcpServers ?? {}).length === 0;
            if (record.created && keys.length === 0 && empty) {
                fs.rmSync(record.file);
            } else {
                writeConfig(record.file, JSON.stringify(json, null, 2) + "\n");
            }
        },
    };
}

function openCodeFile(home) {
    const dir = path.join(home, ".config", "opencode");
    const jsonc = path.join(dir, "opencode.jsonc");
    const json = path.join(dir, "opencode.json");
    return exists(jsonc) || !exists(json) ? jsonc : json;
}

export function agentDefs(home) {
    const cursor = mcpServersJson("cursor", path.join(home, ".cursor", "mcp.json"));
    const omp = mcpServersJson("omp", path.join(home, ".omp", "agent", "mcp.json"));
    return [
        {
            key: "claude",
            name: "Claude Code",
            detect: () => which("claude") !== null,
            register({ abs }) {
                run("claude", ["mcp", "remove", "--scope", "user", "papermemory"], { ignoreFailure: true });
                run("claude", ["mcp", "add", "--scope", "user", "papermemory", "--", `${abs}/papermemory-mcp`, "serve"]);
                return true;
            },
            unregister() {
                removeMcp("claude", ["mcp", "remove", "--scope", "user", "papermemory"]);
            },
        },
        {
            key: "codex",
            name: "Codex",
            detect: () => which("codex") !== null,
            register({ abs }) {
                run("codex", ["mcp", "remove", "papermemory"], { ignoreFailure: true });
                run("codex", ["mcp", "add", "papermemory", "--", `${abs}/papermemory-mcp`, "serve"]);
                return true;
            },
            unregister() {
                removeMcp("codex", ["mcp", "remove", "papermemory"]);
            },
        },
        {
            key: "opencode",
            name: "OpenCode",
            detect: () => which("opencode") !== null || exists(path.join(home, ".config", "opencode")),
            register({ abs, state }) {
                const file = openCodeFile(home);
                const created = !exists(file);
                if (created) mkdirRecorded(path.dirname(file), state);
                let text = created ? "{}\n" : fs.readFileSync(file, "utf8");
                const errors = [];
                parse(text, errors, { allowTrailingComma: true });
                if (errors.length) throw new Error(`Cannot parse ${file}`);
                const value = { type: "local", command: [`${abs}/papermemory-mcp`, "serve"] };
                text = applyEdits(text, modify(text, ["mcp", "papermemory"], value, { formattingOptions: FORMAT }));
                writeConfig(file, text);
                return { file, created: created || (state.agents.opencode?.created ?? false) };
            },
            unregister(record) {
                if (!exists(record.file)) return;
                let text = fs.readFileSync(record.file, "utf8");
                text = applyEdits(text, modify(text, ["mcp", "papermemory"], undefined, { formattingOptions: FORMAT }));
                const json = parse(text, [], { allowTrailingComma: true }) ?? {};
                const others = Object.keys(json).filter((k) => k !== "mcp");
                if (record.created && others.length === 0 && Object.keys(json.mcp ?? {}).length === 0) {
                    fs.rmSync(record.file);
                } else {
                    writeConfig(record.file, text);
                }
            },
        },
        {
            key: "cursor",
            name: "Cursor",
            detect: () => exists(path.join(home, ".cursor")),
            ...cursor,
        },
        {
            key: "omp",
            name: "Oh-My-Pi",
            detect: () => exists(path.join(home, ".omp")) || which("omp") !== null,
            ...omp,
        },
    ];
}


/** The skills install copies, each from skills/<name>/SKILL.md in the package. */
export const SKILLS = ["papermemory", "papermemory-setup"];

export function skillDirs(home, name) {
    return [
        path.join(home, ".agents", "skills", name),
        path.join(home, ".claude", "skills", name),
    ];
}

export const isSkillFile = (file) => path.basename(file) === "SKILL.md";

// The shipped skills carry this in their frontmatter (`metadata` of the Agent Skills format): a SKILL.md with it is
// PaperMemory's, from this install or an older one, also when install.json does not list it.
const MARKER_RE = /^metadata:\n(?:[ \t]+.*\n)*?[ \t]+managed-by: papermemory-mcp\n/m;

function hasMarker(file) {
    try {
        const frontmatter = /^---\n([\s\S]*?\n)---\n/.exec(fs.readFileSync(file, "utf8"))?.[1];
        return MARKER_RE.test(frontmatter ?? "");
    } catch {
        return false;
    }
}

/** The symlink that a skill folder, or its SKILL.md, is: install and uninstall never go through one. */
function linkIn(dir) {
    return [dir, path.join(dir, "SKILL.md")].find((p) => lstat(p)?.isSymbolicLink());
}

function writeSkill({ dir, real, recorded, skillSource, state }) {
    const link = linkIn(dir);
    if (link) return { dir, status: "symlink", link };
    if (lstat(real) && !recorded.has(real) && !hasMarker(real)) return { dir, status: "foreign" };
    try {
        mkdirRecorded(path.dirname(real), state);
        writeFileAtomic(real, fs.readFileSync(skillSource), 0o644);
        // Record the real path, in place of older entries that resolve to it.
        state.files = [...state.files.filter((f) => realPath(f) !== real), real];
        return { dir, status: "written" };
    } catch (error) {
        return { dir, status: "failed", error };
    }
}

/**
 * Copy one skill to its folders (skillDirs), each real file once: ~/.agents/skills and ~/.claude/skills can be the
 * same folder through symlinks. A SKILL.md already there is replaced only when it is ours: recorded in state (an
 * older entry may resolve to it) or carrying the marker. Returns { dir, status } per folder, in skillDirs order:
 * "written", "same" (the file written for another folder), "foreign" (a file we did not create), "symlink" (with
 * `link`) or "failed" (with `error`). A folder whose file another folder already left alone is not repeated.
 */
export function copySkill({ home, name, skillSource, state }) {
    const dirs = skillDirs(home, name);
    const recorded = new Set(state.files.map(realPath));
    const first = new Map(); // real file -> status of the first folder that reached it
    const outcomes = new Map();
    // Folders behind a symlink last: they count only when another folder writes the same file.
    for (const dir of [...dirs.filter((d) => !linkIn(d)), ...dirs.filter((d) => linkIn(d))]) {
        const real = realPath(path.join(dir, "SKILL.md"));
        if (first.has(real)) {
            if (first.get(real) === "written") outcomes.set(dir, { dir, status: "same" });
            continue;
        }
        const outcome = writeSkill({ dir, real, recorded, skillSource, state });
        first.set(real, outcome.status);
        outcomes.set(dir, outcome);
    }
    return dirs.filter((d) => outcomes.has(d)).map((d) => outcomes.get(d));
}

/**
 * Remove the SKILL.md files that are ours: recorded in state (resolved), or carrying the marker in a skill folder.
 * Never through a symlinked skill folder or SKILL.md, each real file once, never another file. Returns the names of
 * the skills removed and the files that could not be ({ file, error }).
 */
export function removeSkills({ home, state }) {
    const marked = SKILLS.flatMap((name) => skillDirs(home, name))
        .map((dir) => path.join(dir, "SKILL.md"))
        .filter(hasMarker);
    const candidates = [...state.files.filter(isSkillFile), ...marked].filter((f) => !linkIn(path.dirname(f)));
    const seen = new Set();
    const removed = new Set();
    const failed = [];
    for (const file of candidates) {
        const real = realPath(file);
        if (seen.has(real) || !lstat(real)) continue;
        seen.add(real);
        try {
            fs.rmSync(real);
            removed.add(path.basename(path.dirname(real)));
        } catch (error) {
            failed.push({ file, error });
        }
    }
    return { removed: [...removed], failed };
}

function lstat(p) {
    try {
        return fs.lstatSync(p);
    } catch {
        return null;
    }
}
