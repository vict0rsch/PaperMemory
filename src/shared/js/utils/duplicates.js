// Possible duplicates (the full-page Memory's sidebar): two stored records that may be one
// paper, found by their title, DOI or arXiv id, unless the user said they are not. Those
// pairs are kept in the Memory itself, under `__notDuplicates` ([[idA, idB], …], each pair's
// ids sorted), so they go wherever the Memory goes: exports, automatic backups, a restore,
// Gist sync. The Memory queue writes it (memoryQueue.js, `notDuplicates`).
import { cleanPapers } from "@pmu/functions.js";
import { titleKey, validDoi } from "@pmu/preprintMatching.js";
import { preprintSources } from "@pmu/sources/index.js";

/** The Memory's entry of the pairs the user said are not duplicates */
export const NOT_DUPLICATES = "__notDuplicates";

/** Why two records may be one paper, in the order they are told */
const REASONS = ["title", "DOI", "arXiv id"];

/** One key per pair of ids, in either order */
const pairKey = (a, b) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

/** A DOI without its doi.org or doi: prefix, in lower case; "" when it is not a DOI */
const doiKey = (doi) =>
    validDoi(String(doi ?? "").replace(/^\s*doi:\s*/i, ""))?.toLowerCase() ?? "";

/** A paper's page on arXiv (arxiv.org, www. or export.): its id, without the version */
const ARXIV_PAGE =
    /^https?:\/\/(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?\/?(?:[?#]|$)/i;

/**
 * A record's arXiv id, without its version: from its id (Arxiv-2103.12345, an old one as
 * Arxiv-hep-th_9901001), its PDF link when it is a paper's page on arXiv, or an arXiv DOI
 * (10.48550/arXiv.…); "" when it has none
 * @param {string} id
 * @param {object} paper
 * @returns {string}
 */
const arxivKey = (id, paper) => {
    const arxivId =
        id.match(/^Arxiv-(.+)$/)?.[1] ??
        String(paper.pdfLink ?? "").match(ARXIV_PAGE)?.[1] ??
        doiKey(paper.doi).match(/^10\.48550\/arxiv\.(.+)$/)?.[1];
    return arxivId ? arxivId.toLowerCase().replace("/", "_").replace(/v\d+$/, "") : "";
};

/**
 * How a record ranks to be the one kept: 2 published (a venue, or a Source that is neither a
 * preprint server nor a website), 1 a preprint, 0 a website's page
 */
const rank = (paper) =>
    paper.venue || ![...preprintSources, "website"].includes(paper.source)
        ? 2
        : paper.source === "website"
          ? 0
          : 1;

/** Records in the order they are kept by default: rank, most visited, first added, id */
const keptFirst = (papers) => (a, b) =>
    rank(papers[b]) - rank(papers[a]) ||
    (Number(papers[b].count) || 0) - (Number(papers[a].count) || 0) ||
    String(papers[a].addDate ?? "").localeCompare(String(papers[b].addDate ?? "")) ||
    (a < b ? -1 : a > b ? 1 : 0);

/** A record's year, null when unknown */
const yearOf = (paper) => {
    const year = parseInt(paper.year, 10);
    return year > 0 ? year : null;
};

/**
 * A pair as `__notDuplicates` holds it: two different paper ids
 * @param {unknown} pair
 * @returns {boolean}
 */
export const isIdPair = (pair) =>
    Array.isArray(pair) &&
    pair.length === 2 &&
    pair.every((id) => typeof id === "string" && id) &&
    pair[0] !== pair[1];

/**
 * The pairs a Memory says are not duplicates (`__notDuplicates`), each sorted; anything else
 * in that entry is ignored
 * @param {object} memory
 * @returns {string[][]}
 */
export const notDuplicatePairs = (memory) =>
    (Array.isArray(memory?.[NOT_DUPLICATES]) ? memory[NOT_DUPLICATES] : [])
        .filter(isIdPair)
        .map((pair) => [...pair].sort());

/**
 * What a Memory's `__notDuplicates` holds: these pairs, each once, but those whose two papers
 * are not both in that Memory (merged or deleted since)
 * @param {object} memory
 * @param {string[][]} pairs Sorted pairs (notDuplicatePairs)
 * @returns {string[][]}
 */
export const prunedNotDuplicates = (memory, pairs) => {
    const seen = new Set();
    return pairs.filter(([a, b]) => {
        const key = pairKey(a, b);
        const kept =
            !seen.has(key) &&
            [a, b].every((id) => !id.startsWith("__") && memory.hasOwnProperty(id));
        seen.add(key);
        return kept;
    });
};

// a Memory's pairs, by Memory object: pages replace state.papers on every write, never
// change it in place, and the sidebar counts the pairs at every search
const found = new WeakMap();

/**
 * The pairs of stored records that may be one paper: the same title (titleKey: case,
 * punctuation, accents and articles aside; never an empty one; years within 3 when both are
 * known), the same DOI (without its doi.org prefix, in any case) or the same arXiv id. The
 * records linked this way make a group, listed as a tree of pairs from the record it keeps by
 * default (published, else preprint, else a website's page; then the most visited, the first
 * added): k records, k - 1 pairs, each pair keeping the record nearer that one, deepest
 * first. A record said not to be a duplicate of one of a group's records is left out of that
 * group (it may make another).
 * @param {object} memory id -> paper, with the Memory's internal entries (state.papers)
 * @returns {{ids: string[], keep: string, why: string[], group: string}[]} Each pair's ids
 *   sorted; keep: the one that stays by default; why: "title", "DOI", "arXiv id" (those that
 *   match); group: the id of the record its group keeps. Not to be changed: the same list is
 *   given again for the same Memory object
 */
export const findDuplicates = (memory) => {
    if (found.has(memory)) return found.get(memory);
    const papers = cleanPapers(memory);
    const dismissed = new Map(); // id -> the ids it is said not to be a duplicate of
    for (const [a, b] of notDuplicatePairs(memory))
        for (const [x, y] of [
            [a, b],
            [b, a],
        ]) {
            if (!dismissed.has(x)) dismissed.set(x, new Set());
            dismissed.get(x).add(y);
        }
    const keys = new Map(); // id -> [title, DOI, arXiv id] keys
    const groups = new Map(); // reason + key -> ids
    for (const [id, paper] of Object.entries(papers)) {
        keys.set(id, [titleKey(paper.title), doiKey(paper.doi), arxivKey(id, paper)]);
        keys.get(id).forEach((key, i) => {
            if (!key) return;
            const group = `${i}\n${key}`;
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(id);
        });
    }
    const why = (a, b) =>
        REASONS.filter((_, i) => {
            const key = keys.get(a)[i];
            if (!key || key !== keys.get(b)[i]) return false;
            const [ya, yb] = [yearOf(papers[a]), yearOf(papers[b])];
            return i > 0 || !ya || !yb || Math.abs(ya - yb) <= 3;
        });
    const linked = (id) =>
        new Set(
            keys.get(id).flatMap((key, i) => (key ? groups.get(`${i}\n${key}`) : [])),
        );
    const left = new Set([...groups.values()].filter((ids) => ids.length > 1).flat());
    const pairs = [];
    for (const root of [...left].sort(keptFirst(papers))) {
        if (!left.has(root)) continue;
        left.delete(root);
        const tree = new Set([root]);
        const group = [];
        // a Set iterated while it grows: the records in the order they join (breadth first)
        for (const u of tree)
            for (const v of linked(u)) {
                if (!left.has(v)) continue;
                const reasons = why(u, v);
                if (
                    !reasons.length ||
                    [...(dismissed.get(v) ?? [])].some((d) => tree.has(d))
                )
                    continue;
                left.delete(v);
                tree.add(v);
                group.push({ ids: [u, v].sort(), keep: u, why: reasons, group: root });
            }
        pairs.push(...group.reverse());
    }
    found.set(memory, pairs);
    return pairs;
};
