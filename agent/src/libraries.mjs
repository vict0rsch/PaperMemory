import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { MAX_MESSAGE_BYTES, socketPathFor } from "../host/host.mjs";

export const PROTOCOL_MIN = 1;
export const PROTOCOL_MAX = 1;

const DEFAULT_TIMEOUT_MS = 15_000;
const LONG_TIMEOUT_MS = 130_000;
const PROBE_TIMEOUT_MS = 3_000;
const LONG_OPS = new Set([
    "pair",
    "add_paper",
    "attach_paper",
    "add_tags",
    "append_note",
    "flag_for_deletion",
    "delete_paper",
]);

function sockDir() {
    return path.join(os.homedir(), ".papermemory", "sock");
}

/** An error the agent reads as `<code>: <message>` (serve.mjs): PaperMemory's own words, never a system's. */
export class OpError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

export function opError(code, message) {
    return new OpError(code, message);
}

// One request per connection: connect, write one NDJSON line, read one line.
function requestOnSocket(sockPath, op, args, auth, { protocol, timeoutMs }) {
    return new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        const socket = net.connect(sockPath);
        let buf = Buffer.alloc(0);
        let settled = false;
        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            fn(value);
        };
        const timer = setTimeout(
            () => finish(reject, opError("timeout", `PaperMemory did not answer ${op} in time`)),
            timeoutMs,
        );
        socket.on("connect", () => {
            const req = { id, op, args: args ?? {} };
            if (auth) req.auth = auth;
            if (protocol !== undefined) req.protocol = protocol;
            socket.write(JSON.stringify(req) + "\n");
        });
        socket.on("data", (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            const nl = buf.indexOf(0x0a);
            if (nl < 0) {
                if (buf.length > MAX_MESSAGE_BYTES) finish(reject, opError("internal", "reply too large"));
                return;
            }
            let reply;
            try {
                reply = JSON.parse(buf.subarray(0, nl).toString("utf8"));
            } catch {
                return finish(reject, opError("internal", "invalid reply from PaperMemory"));
            }
            if (reply.ok) return finish(resolve, reply.result);
            const e = reply.error || {};
            const err = opError(e.code || "internal", e.message || "PaperMemory returned an error");
            // why PaperMemory refuses a client: a code and when it was revoked, which serve.mjs puts in words
            if (e.code === "unauthorized") Object.assign(err, { why: e.why, revokedAt: e.revokedAt });
            finish(reject, err);
        });
        socket.on("error", (err) => finish(reject, err));
        socket.on("close", () =>
            finish(
                reject,
                opError(
                    "not-connected",
                    "connection closed before a reply: the browser quit, or Agent access was turned off. Check that the browser is open with Agent access on; a change you asked for may have been made, so check before trying it again",
                ),
            ),
        );
    });
}

/** Send one op to a Library. `opts.protocol` is the negotiated version; `opts.timeoutMs` overrides the default. */
export function request(libraryId, op, args, auth, opts = {}) {
    const timeoutMs =
        opts.timeoutMs ?? (LONG_OPS.has(op) ? LONG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    const sockPath = socketPathFor(os.homedir(), libraryId);
    return requestOnSocket(sockPath, op, args, auth, { protocol: opts.protocol, timeoutMs }).catch((err) => {
        // its socket failed (e.g. ECONNREFUSED: the browser quit since it was listed)
        if (err instanceof OpError) throw err;
        throw opError(
            "not-connected",
            "this PaperMemory library is no longer connected: PaperMemory needs the browser open with Agent access on in its options page (see https://papermemory.org/agents/#troubleshooting)",
        );
    });
}

/** Live Libraries, probed with `hello` (never polled); stale sockets are unlinked (only if still the probed file).
 * `hooks.beforeUnlink(sockPath)` is a test seam between the probe and the unlink. */
export async function listLibraries(hooks = {}) {
    let names;
    try {
        names = fs.readdirSync(sockDir()).filter((n) => n.endsWith(".sock"));
    } catch {
        return [];
    }
    const probes = names.map(async (name) => {
        const sockPath = path.join(sockDir(), name);
        let probed = null;
        try {
            probed = fs.lstatSync(sockPath);
        } catch {
            return null; // gone
        }
        try {
            const h = await requestOnSocket(sockPath, "hello", {}, null, {
                timeoutMs: PROBE_TIMEOUT_MS,
            });
            // a socket that is not the canonical one of the id it announces (the one requests use) is not this Library's
            if (socketPathFor(os.homedir(), h.libraryId) !== sockPath) return null;
            // not the `paperCount` an older extension announces: only a paired client gets it (list_libraries)
            return {
                libraryId: h.libraryId,
                label: h.label,
                browser: h.browser,
                protocolMin: h.protocolMin,
                protocolMax: h.protocolMax,
                recommendedToolsVersion: h.recommendedToolsVersion, // absent from older extensions
            };
        } catch (err) {
            if (err.code === "ECONNREFUSED" || err.code === "ENOENT") {
                try {
                    await hooks.beforeUnlink?.(sockPath);
                    const now = fs.lstatSync(sockPath);
                    if (now.isSocket() && now.dev === probed.dev && now.ino === probed.ino) {
                        fs.unlinkSync(sockPath);
                    }
                } catch {
                    // already gone
                }
            }
            return null;
        }
    });
    return (await Promise.all(probes)).filter(Boolean);
}

/** `auto` needs exactly one live Library; otherwise `arg` is a libraryId or a unique prefix of one. */
export async function resolveLibrary(arg = "auto") {
    const libs = await listLibraries();
    const labels = libs.map((l) => `${l.label} (${l.libraryId})`).join(", ");
    if (arg === "auto") {
        if (libs.length === 0) {
            throw opError(
                "not-connected",
                "no PaperMemory library is connected: PaperMemory needs a browser open with Agent access on in its options page (see https://papermemory.org/agents/#troubleshooting)",
            );
        }
        if (libs.length > 1) {
            throw opError("bad-args", `several PaperMemory libraries are connected, name one: ${labels}`);
        }
        return libs[0];
    }
    const matches = libs.filter((l) => l.libraryId.startsWith(arg));
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) {
        throw opError("not-connected", `no connected PaperMemory library matches "${arg}"; connected: ${labels || "none"}`);
    }
    throw opError("bad-args", `"${arg}" matches several PaperMemory libraries: ${labels}`);
}

/** Highest protocol version both sides support, or a `protocol-mismatch` error naming the side to update. */
export function negotiate(hello) {
    if (hello.protocolMax < PROTOCOL_MIN) {
        throw opError("protocol-mismatch", "Update the PaperMemory extension");
    }
    if (hello.protocolMin > PROTOCOL_MAX) {
        throw opError(
            "protocol-mismatch",
            "Run `npx -y papermemory-mcp@latest install`",
        );
    }
    return Math.min(hello.protocolMax, PROTOCOL_MAX);
}

/** Whether `version` is older than `than`, by major.minor.patch only: a prerelease or build suffix is ignored
 * (0.2.0-beta.1 counts as 0.2.0), and what is not a version is never older, so no update is announced unless sure. */
export function isOlderVersion(version, than) {
    const parse = (v) => typeof v === "string" && /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v)?.slice(1).map(Number);
    const a = parse(version);
    const b = parse(than);
    if (!a || !b) return false;
    const i = a.findIndex((n, k) => n !== b[k]);
    return i >= 0 && a[i] < b[i];
}

/** A client's name as PaperMemory pairs, keeps and shows it: a copy of `cleanClientName` in
 * src/shared/js/utils/agentOps.js (the two packages cannot share code; test/test-agent-ops.js checks that both give
 * the same names). Without control, format or other invisible characters, each run of whitespace or blank fillers as
 * one space, trimmed, in NFC, and at most 64 characters (code points). */
export function cleanClientName(name) {
    return [
        ...name
            .replace(/[\u115f\u1160\u2800\u3164\uffa0\u{1d159}]/gu, " ")
            .replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
            .replace(/\s+/gu, " ")
            .trim()
            .normalize("NFC"),
    ]
        .slice(0, 64)
        .join("");
}

export async function libraries() {
    process.stdout.write(JSON.stringify(await listLibraries(), null, 2) + "\n");
}
