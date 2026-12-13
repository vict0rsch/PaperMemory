// ES Module imports
import { MATCH_TIMEOUT } from "@pmu/preprintMatching.js";

// An arXiv paper's title, authors and year, which the background gives (`fetch-arxiv-meta`)
// to every arXiv parse and to the PaperMemory block's PDF download. DataCite first: every
// arXiv paper has a DOI, 10.48550/arXiv.<id>, registered around its announcement, and
// DataCite's API takes far more requests than arXiv's. Else arXiv's API, whose terms
// (https://info.arxiv.org/help/api/tou.html) allow one request every 3 s, one at a time:
// its requests go out one at a time, 3 s apart, and none for a minute (or arXiv's
// Retry-After, at most 10 min) after a 429.

const ARXIV_INTERVAL_MS = 3000;
const ARXIV_COOLDOWN_MS = 60000;
const ARXIV_MAX_COOLDOWN_MS = 600000;
// an arXiv id without its version: 2103.12345, hep-th/9711200
const ARXIV_ID = /^\w[\w.-]*(\/\d+)?$/;
const XML_ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
let arxivQueue = Promise.resolve();
let arxivNextAt = 0; // the next request to arXiv waits until then
let arxivBlockedUntil = 0; // after a 429: no request to arXiv until then

/** The metadata, names trimmed, if nothing is missing (no blank name), else null */
const complete = (meta) => {
    const authors = meta.authors.map((a) => (typeof a === "string" ? a.trim() : ""));
    return meta.title &&
        authors.length &&
        authors.every(Boolean) &&
        /^\d{4}$/.test(meta.year)
        ? { ...meta, authors }
        : null;
};

/** A DataCite creator's name, as "First Last" */
const creatorName = ({ nameType, name, givenName, familyName }) => {
    if (nameType === "Personal" && givenName && familyName)
        return `${givenName} ${familyName}`;
    // an organization's name is kept as is
    if (nameType && nameType !== "Personal") return name;
    const parts = name?.split(",") ?? [];
    // "Last, First"
    return parts.length === 2 ? `${parts[1].trim()} ${parts[0].trim()}` : name;
};

/** The paper's metadata from DataCite, or null (whatever failed: arXiv's API is asked) */
const fromDataCite = async (arxivId) => {
    try {
        const response = await fetch(
            `https://api.datacite.org/dois/10.48550/arxiv.${arxivId}`,
            { signal: AbortSignal.timeout(MATCH_TIMEOUT) },
        );
        if (!response.ok) return null;
        const { titles, creators, publicationYear } = (await response.json()).data
            .attributes;
        return complete({
            title: titles[0].title.replace(/\s+/g, " ").trim(),
            authors: creators.map(creatorName),
            year: String(publicationYear ?? ""),
        });
    } catch (e) {
        return null;
    }
};

/** An element's text in arXiv's Atom answer: entities decoded, whitespace runs as one space */
const xmlText = (xml) =>
    xml
        .replace(
            /&(?:(lt|gt|quot|apos|amp)|#(\d+)|#x([0-9a-fA-F]+));/g,
            (ref, name, dec, hex) => {
                if (name) return XML_ENTITIES[name];
                const code = dec ? Number(dec) : parseInt(hex, 16);
                // an invalid code point stays as written
                return code <= 0x10ffff ? String.fromCodePoint(code) : ref;
            },
        )
        .replace(/\s+/g, " ")
        .trim();

/**
 * The paper's metadata from arXiv's Atom answer; null: no entry, or an error entry (no
 * such paper); {malformed}: a paper's entry that is incomplete
 */
const parseArxivAtom = (atom) => {
    const entry = atom.match(/<entry\b[^>]*>([\s\S]*?)<\/entry>/)?.[1];
    // an error (e.g. a malformed id) comes as an entry whose id is not a paper's
    if (!entry || !/<id>https?:\/\/arxiv\.org\/abs\//.test(entry)) return null;
    return (
        complete({
            title: xmlText(entry.match(/<title\b[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? ""),
            authors: [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) =>
                xmlText(m[1]),
            ),
            year: entry.match(/<published>(\d{4})/)?.[1] ?? "",
        }) ?? { malformed: true }
    );
};

/** A Retry-After header (delay-seconds or HTTP-date) in ms from now; NaN if unusable */
export const retryAfterMs = (value) =>
    /^\s*\d+\s*$/.test(value ?? "")
        ? Number(value) * 1000
        : Date.parse(value) - Date.now();

/** The paper's metadata from arXiv's API, else {status}: arXiv's HTTP status (0: no answer) */
const fromArxiv = (arxivId) => {
    const run = arxivQueue.then(async () => {
        // while arXiv limits PaperMemory: no request, as if it answered 429 again
        if (Date.now() < arxivBlockedUntil) return { status: 429 };
        const wait = Math.max(0, arxivNextAt - Date.now());
        await new Promise((resolve) => setTimeout(resolve, wait));
        arxivNextAt = Date.now() + ARXIV_INTERVAL_MS;
        try {
            const response = await fetch(
                "https://export.arxiv.org/api/query?" +
                    new URLSearchParams({ id_list: arxivId }),
                { signal: AbortSignal.timeout(MATCH_TIMEOUT) },
            );
            if (response.status === 429) {
                const retryAfter = retryAfterMs(response.headers.get("Retry-After"));
                arxivBlockedUntil =
                    Date.now() +
                    (retryAfter > 0
                        ? Math.min(retryAfter, ARXIV_MAX_COOLDOWN_MS)
                        : ARXIV_COOLDOWN_MS);
            }
            if (!response.ok) return { status: response.status };
            // an answer without the paper (an unknown id): no such paper
            return parseArxivAtom(await response.text()) ?? { status: 404 };
        } catch (e) {
            return { status: 0 }; // no answer, or not in time
        }
    });
    arxivQueue = run;
    return run;
};

/**
 * An arXiv paper's title, authors and year, from DataCite, else from arXiv's API
 * @param {string} paperId Its arXiv id, maybe as in its PaperMemory id (`Arxiv-`, `_` for
 * `/`) or with a version
 * @returns {Promise<{title: string, authors: string[], year: string}|{status: number}|{malformed: true}>}
 * {status}: neither gave it, with arXiv's HTTP status (0: no answer, 404: no such paper);
 * {malformed: true}: arXiv's entry for the paper is incomplete
 */
export const fetchArxivMeta = async (paperId) => {
    // a version has no DOI of its own
    const arxivId = paperId
        .replace("Arxiv-", "")
        .replace("_", "/")
        .replace(/v\d+$/, "");
    if (!ARXIV_ID.test(arxivId)) return { status: 404 };
    return (await fromDataCite(arxivId)) ?? fromArxiv(arxivId);
};
