// ES Module imports
import { CREDENTIAL_KEYS } from "@pmu/config.js";
import { logError } from "@pmu/functions.js";
import { isPaper, addOrUpdatePaper } from "@pmu/paper.js";
import { knownPaperPages, sourceFromIs } from "@pmu/sources/index.js";
import { urlToDoi, resolveDoi } from "@pmu/urls.js";

// Agent access ingest (see CONTEXT.md § Agent access): a paper a Paired client adds
// goes through the same Detect → Parse → Store pipeline as a visited page. On Chrome
// it runs in the offscreen document agentIngest.html, whose storage calls the
// background makes for it (filtered by filterStorageRequest) and whose Memory writes
// are operations sent to the background's queue, like a page's (memoryOp); on
// Firefox, in the background page.

// storage keys the offscreen document never reads, besides the Agent access keys
// (`agent*`): credentials, sync state, backups
const HIDDEN_KEYS = [
    ...CREDENTIAL_KEYS,
    "syncId",
    "syncState",
    "syncTest",
    "sync",
    "weeklyBackups",
    "papersBackup",
    "uploadBackup",
    "memoryRecovery",
];
// the only storage key the offscreen document writes (its Memory writes are queue
// operations)
const WRITABLE_KEYS = ["urlHashToId"];

const ISSUES_URL = "https://github.com/vict0rsch/PaperMemory/issues";
const SITES_URL = "https://papermemory.org/features/#venues";

// Why an agent's add_paper added no paper: a fixed code (`code`) and a message that says
// what happened and what to do next. PaperMemory writes it from the site's name, the HTTP
// status and the Source's displayName only, never from a page's, an API's or an error's
// own text: a site writes some, and the agent reads the message
const FAILURES = {
    "rate-limited": ({ site }) =>
        `${site} is rate-limiting PaperMemory (HTTP 429). Wait a minute, then add papers one at a time.`,
    refused: ({ site, status }) =>
        `${site} refused PaperMemory's request (HTTP ${status}). Ask the user to open the paper's page in their browser: if PaperMemory saves it, find it with search_papers and attach it with attach_paper.`,
    "not-found": ({ site }) => `${site} has no such paper (HTTP 404). Check the URL.`,
    "site-error": ({ site, status }) =>
        `${site} did not answer${status ? ` (HTTP ${status})` : ""}. Try again later.`,
    "parse-failed": ({ site }) =>
        `its parser for ${site} could not read the paper. This is likely a PaperMemory bug: tell the user, who can report it with this URL at ${ISSUES_URL}.`,
    "write-failed": () =>
        "it could not be saved. Try once more; if it fails again, tell the user.",
    "deleted-meanwhile": () =>
        "it was deleted from the user's Memory while you were adding it. Ask the user before adding it again.",
    internal: () =>
        `an unexpected error happened inside PaperMemory. Tell the user; if it keeps happening, they can report it at ${ISSUES_URL}.`,
};
const UNSUPPORTED = {
    "unsupported-url": `PaperMemory cannot read papers from this page. Give the paper's page on a supported site (${SITES_URL}), such as its arXiv or publisher page, or its DOI.`,
    // a DOI, resolved to a page no Source supports (`resolvedUrl`)
    "doi-page": `PaperMemory cannot read papers from the page this DOI leads to. Give the paper's page on a supported site (${SITES_URL}), such as its arXiv page.`,
    "doi-unresolved":
        "DOI could not be resolved: doi.org does not know it, or could not be reached. Check the DOI, or give the paper's page instead.",
};

/**
 * An agent's add that stored no paper, as the agent reads it
 * @param {string} code Why: a key of FAILURES
 * @param {object} [context] {site, status}: the site's name, the HTTP status it answered
 * @returns {object} {status: "failed", code, message}
 */
export const addFailure = (code, { site, status } = {}) => ({
    status: "failed",
    code,
    message: `PaperMemory could not add this paper: ${FAILURES[code]({ site, status })}`,
});

/**
 * Add a paper from its URL for a Paired client: the pipeline's first write carries the
 * agent's tags, Project membership and Provenance, which the Memory's queue adds to the
 * paper as stored (Provenance only to a paper that write creates; a paper already stored
 * is only attached).
 * @param {object} job {url, tags, provenance, projectHash}: `url` may be a DOI (urlToDoi),
 * whose registered page is added as if it were `url`
 * @returns {Promise<object>} {status, id?, resolvedUrl?, code?, message?}: `stored` (new
 * paper) or `already-present`, with the paper's id; `unsupported-url` if no Source detects
 * the URL (for a DOI, `resolvedUrl`: the page it resolved to), or if the DOI could not be
 * resolved (code `doi-unresolved`); else `failed` (addFailure), when the Source's site
 * did not give the paper, its parse failed, the write failed, the stored paper it found
 * was deleted meanwhile, or anything else went wrong (`internal`)
 */
export const ingest = async ({ url, tags, provenance, projectHash }) => {
    let is = {};
    try {
        const doi = urlToDoi(url);
        if (doi) {
            url = await resolveDoi(doi);
            if (!url)
                return {
                    status: "unsupported-url",
                    code: "doi-unresolved",
                    message: UNSUPPORTED["doi-unresolved"],
                };
        }
        is = await isPaper(url, true);
        if (!Object.keys(knownPaperPages).some((source) => is[source] === true)) {
            const code = "unsupported-url";
            return doi
                ? {
                      status: code,
                      code,
                      message: UNSUPPORTED["doi-page"],
                      resolvedUrl: url,
                  }
                : { status: code, code, message: UNSUPPORTED[code] };
        }
        const r = await addOrUpdatePaper({
            url,
            is,
            store: true,
            agent: { tags, provenance, projectHash },
            doi,
        });
        await r.done;
        const saved = await r.saving;
        // not written, or the stored paper it found was deleted meanwhile: not added
        if (!saved.ok) return addFailure("write-failed");
        if (saved.result?.missing) return addFailure("deleted-meanwhile");
        return { status: r.isNew ? "stored" : "already-present", id: r.id };
    } catch (error) {
        logError("[agentIngest]", error);
        // the Source's code (sourceError), or its parse failed (makePaper); never the
        // error's text
        return addFailure(error?.agentReason ?? "internal", {
            site: error?.site ?? sourceFromIs(is)?.displayName,
            status: error?.status,
        });
    }
};

/**
 * Filter a storage call of the offscreen document before the background makes it:
 * a `get` reads neither credentials, sync state, backups, nor Agent access
 * keys (they are reported absent); a `set` writes only `urlHashToId` (other keys, such
 * as `papers`, are dropped, and the call still completes).
 * @param {string} op "get" or "set"
 * @param {string|string[]|object} keysOrItems The key(s) to get, or the items to set
 * @returns {string[]|object|null} The keys to read, the items to write, or null for
 * another op
 */
export const filterStorageRequest = (op, keysOrItems) => {
    if (op === "get") {
        const keys =
            typeof keysOrItems === "string"
                ? [keysOrItems]
                : Array.isArray(keysOrItems)
                  ? keysOrItems
                  : [];
        return keys.filter(
            (key) =>
                typeof key === "string" &&
                !HIDDEN_KEYS.includes(key) &&
                !key.startsWith("agent"),
        );
    }
    if (op === "set") {
        const items = keysOrItems ?? {};
        return Object.fromEntries(
            WRITABLE_KEYS.filter((key) => Object.hasOwn(items, key)).map((key) => [
                key,
                items[key],
            ]),
        );
    }
    return null;
};
