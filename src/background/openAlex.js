// ES Module imports
import { getStorage, setStorage } from "@pmu/data.js";
import {
    MATCH_TIMEOUT,
    openAlexSearchUrl,
    openAlexMatch,
} from "@pmu/preprintMatching.js";
import { sha256Hex } from "@pmu/agentOps.js";
import { retryAfterMs } from "@pm/background/arxivMeta.js";

// The one place that talks to OpenAlex: every context's lookup comes here
// (`try-openalex`), and the options page's key check (its `PaperMemoryOpenAlexKeyCheck`
// port).
// It holds the user's OpenAlex API key (a Credential, see CONTEXT.md), sent as an
// `Authorization: Bearer` header (OpenAlex also takes it as an `api_key` query parameter,
// which would put the key in URLs). Requests are not spaced: OpenAlex allows 10 per second
// without a key, more with one. After a 429, no request for a minute (or OpenAlex's
// Retry-After, at most 10 min). A key answered 401/403 is retried once without the key,
// and marked rejected (no longer sent) only when that retry succeeds: the refusal was
// about the key. The block lives in memory, like semanticScholar.js's; the rejected key's
// fingerprint (SHA-256) is in storage.

const OA_COOLDOWN_MS = 60000;
const OA_MAX_COOLDOWN_MS = 600000;
// free, and answers only a valid key
const CHECK_URL = "https://api.openalex.org/rate-limit";
let oaBlockedUntil = 0; // after a 429: no request to OpenAlex until then

/** Whether the key can be sent as a header: printable ASCII, no spaces */
const isValidKey = (key) => typeof key === "string" && /^[\x21-\x7E]+$/.test(key);

/** The key to send: the stored one, unless it is not valid or was rejected, else "" */
const currentKey = async () => {
    const stored = await getStorage("openAlexKey");
    // the rejected key's fingerprint: another key saved since is not rejected
    const rejected = await getStorage("openAlexKeyRejected");
    return isValidKey(stored) && rejected !== (await sha256Hex(stored)) ? stored : "";
};

/**
 * One request to OpenAlex, as fetchJSONSoft answers: {data, status} (data null on any
 * failure, status undefined without an answer, "unreadable" for a 2xx whose body cannot be
 * read), plus the key it sent (usedKey). It never rejects.
 * @param {string} url The API URL (never with the key)
 * @param {string} key The key to send ("" for none)
 * @param {object} options check: a key check, which ignores the 429 block (its own 429
 * sets it like any other)
 */
const send = async (url, key, { check = false } = {}) => {
    // while OpenAlex limits PaperMemory: no request, as if it answered 429 again
    if (!check && Date.now() < oaBlockedUntil) return { data: null, status: 429 };
    let response;
    try {
        response = await fetch(url, {
            headers: key ? { Authorization: `Bearer ${key}` } : undefined,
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
        oaBlockedUntil = Math.max(
            oaBlockedUntil,
            Date.now() +
                (retryAfter > 0
                    ? Math.min(retryAfter, OA_MAX_COOLDOWN_MS)
                    : OA_COOLDOWN_MS),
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
 * An OpenAlex API answer, {data, status}, with the user's key when one is saved
 * @param {string} url The API URL
 * @returns {Promise<{data: object|null, status: number|string|undefined}>}
 */
export const openAlexFetch = async (url) => {
    const answer = await send(url, await currentKey());
    // a 429 with a key is never retried without it
    if (answer.usedKey && [401, 403].includes(answer.status)) {
        const retry = await send(url, "");
        // refused with the key, answered without it: the key is the problem (a 429,
        // timeout or 5xx on the retry says nothing about the key). Its fingerprint, only
        // while it is still the stored key: a key saved meanwhile is not marked, nor its
        // own rejection overwritten
        if (
            retry.status >= 200 &&
            retry.status < 300 &&
            (await getStorage("openAlexKey")) === answer.usedKey
        ) {
            await setStorage("openAlexKeyRejected", await sha256Hex(answer.usedKey));
        }
        return { data: retry.data, status: retry.status };
    }
    return { data: answer.data, status: answer.status };
};

/** The paper's OpenAlex match, as tryOpenAlex answers */
export const searchOpenAlex = async (paper) =>
    openAlexMatch(paper, await openAlexFetch(openAlexSearchUrl(paper)));

/**
 * Check a key with OpenAlex before the options page saves it. It writes no storage; a
 * working key lifts the 429 block.
 * @param {string} key The key to check
 * @returns {Promise<{result: "ok"|"rejected"|"unconfirmed"|"invalid"}>}
 */
export const checkOpenAlexKey = async (key) => {
    // also a missing key: a check never runs without one
    if (!isValidKey(key)) return { result: "invalid" };
    const { status } = await send(CHECK_URL, key, { check: true });
    if (status >= 200 && status < 300) {
        oaBlockedUntil = 0;
        return { result: "ok" };
    }
    if (status === 401 || status === 403) return { result: "rejected" };
    return { result: "unconfirmed" };
};
