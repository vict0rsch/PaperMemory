import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { applyEdits, modify, parse } from "jsonc-parser";

import { mkdirRecorded, realPath, which, writeFileAtomic } from "./fsutil.mjs";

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

/** A config file's JSON (comments and trailing commas allowed). Throws `Cannot parse <file>` on any error, so that
 * nothing is written to a file that cannot be read whole. */
function parseConfig(file, text) {
    const errors = [];
    const json = parse(text, errors, { allowTrailingComma: true });
    if (errors.length) throw new Error(`Cannot parse ${file}`);
    return json;
}

/** `text` with the value at `keys` set, or removed when `value` is undefined. The rest stays as it is: comments,
 * other entries, line endings, and the file's indentation (tabs, or the spaces of its first indented line). */
function editConfig(text, keys, value) {
    const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? "  ";
    const formattingOptions =
        indent[0] === "\t" ? { insertSpaces: false } : { insertSpaces: true, tabSize: indent.length };
    return applyEdits(text, modify(text, keys, value, { formattingOptions }));
}

/** The text of the config file to register in, checked by parseConfig; `{}` for a file to create, whose missing
 * folders are made and recorded. */
function readConfig(file, state) {
    if (!exists(file)) {
        mkdirRecorded(path.dirname(file), state);
        return "{}\n";
    }
    const text = fs.readFileSync(file, "utf8");
    parseConfig(file, text);
    return text;
}

/** Uninstall: remove PaperMemory's entry, at [parent, "papermemory"], from `record.file`. The file goes only when
 * install created it and nothing else is left. A file that cannot be parsed throws before any change. */
function unregisterConfig(record, parent) {
    if (!exists(record.file)) return;
    const text = fs.readFileSync(record.file, "utf8");
    const json = parseConfig(record.file, text);
    const edited = json?.[parent]?.papermemory === undefined ? text : editConfig(text, [parent, "papermemory"]);
    const rest = parseConfig(record.file, edited) ?? {};
    const empty = Object.keys(rest).every((k) => k === parent) && Object.keys(rest[parent] ?? {}).length === 0;
    if (record.created && empty) {
        fs.rmSync(record.file);
    } else if (edited !== text) {
        writeConfig(record.file, edited);
    }
}

// Cursor and Oh-My-Pi: { mcpServers: { papermemory: { command, args } } }, in JSON that may hold comments.
function mcpServersJson(key, file) {
    return {
        register({ abs, state }) {
            const created = !exists(file);
            const text = readConfig(file, state);
            const value = { command: `${abs}/papermemory-mcp`, args: ["serve"] };
            writeConfig(file, editConfig(text, ["mcpServers", "papermemory"], value));
            return { file, created: created || (state.agents[key]?.created ?? false) };
        },
        unregister: (record) => unregisterConfig(record, "mcpServers"),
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
                // The file an earlier install wrote, while it is there: choosing again could leave its entry behind.
                const recorded = state.agents.opencode?.file;
                const file = recorded && exists(recorded) ? recorded : openCodeFile(home);
                const created = !exists(file);
                const text = readConfig(file, state);
                const value = { type: "local", command: [`${abs}/papermemory-mcp`, "serve"] };
                writeConfig(file, editConfig(text, ["mcp", "papermemory"], value));
                return { file, created: created || (file === recorded && (state.agents.opencode?.created ?? false)) };
            },
            unregister: (record) => unregisterConfig(record, "mcp"),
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

// SHA-256 of every version of the shipped skills, so that a copy from before the marker existed is recognized too.
// Made with, for each skill, `git log --follow --format=%H --name-only -- agent/skills/<name>/SKILL.md` on the
// agentic-integrations branch, then `git show <commit>:<path> | shasum -a 256` (papermemory was agent/skill/SKILL.md
// until fb20be8; every installer copied the file byte for byte). Versions since 714f770 carry the marker, so the
// list need not grow.
const SHIPPED_SHA256 = {
    papermemory: [
        "1d39c938f1ebcf3e383af38e89f9965595e1d747a52fed154dbeb082ce3be93f", // 714f770
        "8a02cfb2efb3fb336c7730adb51a5b3f7dda8cfa305e727993a8c4a184f16a14", // 6ba896f
        "072daf5304becc04867f57e17ba89eb926fd43414b7388e01c5c061a81aed0e6", // aa8e40c
        "8e0cffdac90067c4f61654fefd98ac89f42fd6f568dd2e92752b2d1dd3fb6eb1", // 3c7234c
        "c232d477f08addbc7c0145a2a6448309d7eec8faa09cef85e99d8d689569d5d1", // 0c6e644
        "46abbf404c4457436783bbbc4ac59d1557fe30d07903cf99c1edaf2c0eccefe5", // ed3f49d
        "7862a362e71fd316e283249544f7f33afd8b4a13c732756119fbbb20eed3f5d6", // fd99872
        "b975b8a8309dc8bcae8e0b7bdfba1b84d0eb3a11a6e7c5f5680abd95e90e0017", // fb20be8
        "d490cab9089238625fc4050df2f885b353c77a358b8c5a6be35292c2342ac5a9", // e2fd477
        "20c601e730a9cff39e57df4a3b9e5ffb9d4f0dd22045552110c911fb4d360aea", // 71a16e6
        "8c5f47d72c247aa4b5e2567d6d78cd040f0bd6f3d483c52738c86444686b3852", // 7141c7c
    ],
    "papermemory-setup": [
        "13211b45ed7fd6398e8ae8d4eb7f87202c88c5089b4711da3ce9d0ae80c4d82d", // 714f770
        "753060050777f8c45c91df63afe84e9a81f04a6a3d29e75820d7f44241ffd28e", // 4d89d97
        "b4615e82c8d58ca294fff6513ec60a70ae7b57b824c6c7b96e3b2ef6092215ba", // 3c7234c
        "c8d7aa1045a3e825f4ecb526faa7369593aa94714e1888d06f2212d3afe6e1ad", // 0c6e644
        "f798ea053d7b63312859e01af726a83761a18921e44167b1dc6f2ffef1b0e56c", // 57ef89d
        "4e88aceedf33f27a5ca24a82cc87f42ebc26613d1e216b6323b3ce01ed0144d6", // ed3f49d
        "a146b05466375bc205d45f4b04efb6400a4e3aea8e0f7a33a2481d7047f7d7a4", // fb20be8
    ],
};

const MARKER_RE = /^(["']?)managed-by\1: +(["']?)papermemory-mcp\2 *$/;

/**
 * Whether a SKILL.md's text carries PaperMemory's marker: in its frontmatter (from a first line `---` to the next line
 * `---`), a top-level `metadata:` mapping whose direct child is `managed-by: papermemory-mcp` (key and value may be
 * quoted). A line indented deeper than metadata's first child (a nested mapping, a block scalar), the body, or a
 * malformed frontmatter never counts. A plain line check: only the shape PaperMemory writes needs recognizing, and
 * whatever it does not recognize is left alone.
 */
export function hasMarker(text) {
    const lines = text.split("\n");
    const end = lines.indexOf("---", 1);
    if (lines[0] !== "---" || end < 0) return false;
    const frontmatter = lines.slice(1, end);
    const start = frontmatter.findIndex((line) => /^metadata: *$/.test(line));
    // a second metadata key would replace the first one
    if (start < 0 || frontmatter.some((line, i) => i !== start && /^metadata *:/.test(line))) return false;
    let indent;
    for (const line of frontmatter.slice(start + 1)) {
        if (/^ *(#.*)?$/.test(line)) continue; // blank or a comment
        const own = /^ */.exec(line)[0].length;
        if (own === 0) break; // the next top-level key (or a tab: not YAML indentation)
        indent ??= own;
        if (own === indent && MARKER_RE.test(line.slice(own))) return true;
    }
    return false;
}

/** Whether `file` is PaperMemory's `name` skill by its content: the marker, or the bytes of a version it shipped. A
 * file it cannot read is not. A record in install.json is no proof: the path may now lead to another file. */
function isOurs(file, name) {
    try {
        const bytes = fs.readFileSync(file);
        const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
        return hasMarker(bytes.toString("utf8")) || (SHIPPED_SHA256[name] ?? []).includes(sha256);
    } catch {
        return false;
    }
}

/** The symlink that a skill folder, or its SKILL.md, is: install and uninstall never go through one. */
function linkIn(dir) {
    return [dir, path.join(dir, "SKILL.md")].find((p) => lstat(p)?.isSymbolicLink());
}

function writeSkill({ dir, name, real, skillSource, state }) {
    const link = linkIn(dir);
    if (link) return { dir, status: "symlink", link };
    if (lstat(real) && !isOurs(real, name)) return { dir, status: "foreign" };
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
 * same folder through symlinks. A SKILL.md already there is replaced only when it is ours by its content (isOurs).
 * Returns { dir, status } per folder, in skillDirs order: "written", "same" (the file written for another folder),
 * "foreign" (a file that is not ours), "symlink" (with `link`) or "failed" (with `error`). A folder whose file another
 * folder already left alone is not repeated.
 */
export function copySkill({ home, name, skillSource, state }) {
    const dirs = skillDirs(home, name);
    const first = new Map(); // real file -> status of the first folder that reached it
    const outcomes = new Map();
    // Folders behind a symlink last: they count only when another folder writes the same file.
    for (const dir of [...dirs.filter((d) => !linkIn(d)), ...dirs.filter((d) => linkIn(d))]) {
        const real = realPath(path.join(dir, "SKILL.md"));
        if (first.has(real)) {
            if (first.get(real) === "written") outcomes.set(dir, { dir, status: "same" });
            continue;
        }
        const outcome = writeSkill({ dir, name, real, skillSource, state });
        first.set(real, outcome.status);
        outcomes.set(dir, outcome);
    }
    return dirs.filter((d) => outcomes.has(d)).map((d) => outcomes.get(d));
}

/**
 * Remove the SKILL.md files that are ours by their content (isOurs), among those install.json records (resolved) and
 * those in the skill folders. Never through a symlinked skill folder or SKILL.md, each real file once, never another
 * file. Returns the names of the skills removed, the files that could not be ({ file, error }), and the recorded
 * files left alone because they are not ours (`foreign`).
 */
export function removeSkills({ home, state }) {
    const recorded = state.files.filter(isSkillFile);
    const found = SKILLS.flatMap((name) => skillDirs(home, name)).map((dir) => path.join(dir, "SKILL.md"));
    const seen = new Set();
    const removed = new Set();
    const failed = [];
    const foreign = [];
    for (const file of [...recorded, ...found]) {
        const real = realPath(file);
        if (linkIn(path.dirname(file)) || seen.has(real) || !lstat(real)) continue;
        seen.add(real);
        const name = path.basename(path.dirname(real));
        if (!isOurs(real, name)) {
            if (recorded.includes(file)) foreign.push(file);
            continue;
        }
        try {
            fs.rmSync(real);
            removed.add(name);
        } catch (error) {
            failed.push({ file, error });
        }
    }
    return { removed: [...removed], failed, foreign };
}

function lstat(p) {
    try {
        return fs.lstatSync(p);
    } catch {
        return null;
    }
}
