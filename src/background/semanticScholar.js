// ES Module imports
import { getStorage, setStorage } from "@pmu/data.js";
import {
    MATCH_TIMEOUT,
    semanticScholarSearchUrl,
    semanticScholarMatch,
} from "@pmu/preprintMatching.js";
import { sha256Hex } from "@pmu/agentOps.js";
import { retryAfterMs } from "@pm/background/arxivMeta.js";

// The one place that talks to Semantic Scholar: every context's lookup comes here
// (`try-semantic-scholar`), and the options page's key check (its
// `PaperMemorySemanticScholarKeyCheck` port).
// It holds the user's Semantic Scholar API key (a Credential, see CONTEXT.md), sent as
// the `x-api-key` header. Keyed requests start at least 1 s apart (the key's own limit);
// keyless ones are not spaced. After a 429, no request for a minute (or Semantic
// Scholar's Retry-After, at most 10 min). A key answered 401/403 is retried once
// without the key, and marked rejected (no longer sent) only when that retry
// succeeds: the refusal was about the key. The queue and the block live in memory,
// like arxivMeta.js's; the rejected key's fingerprint (SHA-256) is in storage.

const S2_INTERVAL_MS = 1000;
const S2_COOLDOWN_MS = 60000;
const S2_MAX_COOLDOWN_MS = 600000;
const CHECK_URL =
    "https://api.semanticscholar.org/graph/v1/paper/arXiv:1706.03762?fields=title";
let s2Turn = Promise.resolve(); // the last keyed request's wait for its turn
let s2NextAt = 0; // the next keyed request waits until then
let s2BlockedUntil = 0; // after a 429: no request to Semantic Scholar until then

/** Whether the key can be sent as a header: printable ASCII, no spaces */
const isValidKey = (key) => typeof key === "string" && /^[\x21-\x7E]+$/.test(key);

/** The key to send: the stored one, unless it is not valid or was rejected, else "" */
const currentKey = async () => {
    const stored = await getStorage("semanticScholarKey");
    // the rejected key's fingerprint: another key saved since is not rejected
    const rejected = await getStorage("semanticScholarKeyRejected");
    return isValidKey(stored) && rejected !== (await sha256Hex(stored)) ? stored : "";
};

/**
 * One request to Semantic Scholar, as fetchJSONSoft answers: {data, status} (data null
 * on any failure, status undefined without an answer, "unreadable" for a 2xx whose body
 * cannot be read), plus the key it sent (usedKey).
 * It never rejects.
 * @param {string} url The API URL
 * @param {function} getKey Async; the key to send ("" for none), read again after the
 * wait for a turn
 * @param {object} options check: a key check, which ignores the 429 block (its own 429
 * sets it like any other)
 */
const send = async (url, getKey, { check = false } = {}) => {
    // while Semantic Scholar limits PaperMemory: no request, as if it answered 429 again
    if (!check && Date.now() < s2BlockedUntil) return { data: null, status: 429 };
    let key = await getKey();
    if (key) {
        // only the wait is chained: keyed requests start 1 s apart, not one at a time
        const turn = s2Turn.then(async () => {
            const wait = Math.max(0, s2NextAt - Date.now());
            await new Promise((resolve) => setTimeout(resolve, wait));
            // read again within the turn: a slow read never lets the next request overtake
            key = await getKey();
            s2NextAt = Date.now() + S2_INTERVAL_MS;
        });
        s2Turn = turn.catch(() => {});
        await turn;
    }
    // a 429 may have come during the wait
    if (!check && Date.now() < s2BlockedUntil) return { data: null, status: 429 };
    let response;
    try {
        response = await fetch(url, {
            headers: key ? { "x-api-key": key } : undefined,
            // a redirect would carry the key to another origin: no answer instead
            redirect: key ? "error" : undefined,
            signal: AbortSignal.timeout(MATCH_TIMEOUT),
        });
    } catch (e) {
        return { data: null, status: undefined, usedKey: key }; // no answer, or not in time
    }
    const status = response.status;
    if (status === 429) {
        const retryAfter = retryAfterMs(response.headers.get("Retry-After"));
        // a shorter cooldown never shortens a longer one
        s2BlockedUntil = Math.max(
            s2BlockedUntil,
            Date.now() +
                (retryAfter > 0
                    ? Math.min(retryAfter, S2_MAX_COOLDOWN_MS)
                    : S2_COOLDOWN_MS),
        );
        return { data: null, status, usedKey: key };
    }
    if (!response.ok) return { data: null, status, usedKey: key };
    try {
        return { data: await response.json(), status, usedKey: key };
    } catch (e) {
        // not an HTTP status: a failure, not an answer without a match
        return { data: null, status: "unreadable", usedKey: key };
    }
};

/**
 * A Semantic Scholar API answer, {data, status}, with the user's key when one is saved
 * @param {string} url The API URL
 * @returns {Promise<{data: object|null, status: number|string|undefined}>}
 */
export const semanticScholarFetch = async (url) => {
    const answer = await send(url, currentKey);
    // a 429 with a key is never retried without it
    if (answer.usedKey && [401, 403].includes(answer.status)) {
        const retry = await send(url, async () => "");
        // refused with the key, answered without it: the key is the problem (a 429,
        // timeout or 5xx on the retry says nothing about the key). Its fingerprint, only
        // while it is still the stored key: a key saved meanwhile is not marked, nor its
        // own rejection overwritten
        if (
            retry.status >= 200 &&
            retry.status < 300 &&
            (await getStorage("semanticScholarKey")) === answer.usedKey
        ) {
            await setStorage(
                "semanticScholarKeyRejected",
                await sha256Hex(answer.usedKey),
            );
        }
        return { data: retry.data, status: retry.status };
    }
    return { data: answer.data, status: answer.status };
};

/** The paper's Semantic Scholar match, as trySemanticScholar answers */
export const searchSemanticScholar = async (paper) =>
    semanticScholarMatch(
        paper,
        await semanticScholarFetch(semanticScholarSearchUrl(paper)),
    );

/**
 * Check a key with Semantic Scholar before the options page saves it. It writes no
 * storage; a working key lifts the 429 block.
 * @param {string} key The key to check
 * @returns {Promise<{result: "ok"|"rejected"|"unconfirmed"|"invalid"}>}
 */
export const checkSemanticScholarKey = async (key) => {
    // also a missing key: a check never runs without one
    if (!isValidKey(key)) return { result: "invalid" };
    const { status } = await send(CHECK_URL, async () => key, { check: true });
    if (status >= 200 && status < 300) {
        s2BlockedUntil = 0;
        return { result: "ok" };
    }
    if (status === 401 || status === 403) return { result: "rejected" };
    return { result: "unconfirmed" };
};
