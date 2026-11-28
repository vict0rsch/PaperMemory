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

/**
 * A record's arXiv id, without its version: from its id (Arxiv-2103.12345, an old one as
 * Arxiv-hep-th_9901001), its PDF link (arxiv.org/abs/, /pdf/ or /html/) or an arXiv DOI
 * (10.48550/arXiv.…); "" when it has none
 * @param {string} id
 * @param {object} paper
 * @returns {string}
 */
const arxivKey = (id, paper) => {
    const arxivId =
        id.match(/^Arxiv-(.+)$/)?.[1] ??
        String(paper.pdfLink ?? "").match(
            /arxiv\.org\/(?:abs|pdf|html)\/(.+?)(?:\.pdf)?\/?(?:[?#]|$)/i,
        )?.[1] ??
        doiKey(paper.doi).match(/^10\.48550\/arxiv\.(.+)$/)?.[1];
    return arxivId ? arxivId.toLowerCase().replace("/", "_").replace(/v\d+$/, "") : "";
};

/** A published record: it has a venue, or its Source is neither a preprint server nor a website */
const isPublished = (paper) =>
    !!paper.venue || ![...preprintSources, "website"].includes(paper.source);

/**
 * Which of two records of one paper stays by default: the published one, else (both or
 * neither) the most visited, else the first added
 * @param {object} memory
 * @param {string[]} ids Two ids, sorted
 * @returns {string} The id of the record kept
 */
const keptByDefault = (memory, [a, b]) => {
    const [pa, pb] = [memory[a], memory[b]];
    if (isPublished(pa) !== isPublished(pb)) return isPublished(pa) ? a : b;
    const visits = (Number(pa.count) || 0) - (Number(pb.count) || 0);
    if (visits) return visits > 0 ? a : b;
    return String(pb.addDate ?? "") < String(pa.addDate ?? "") ? b : a;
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
 * punctuation, accents and articles aside; never an empty one), the same DOI (without its
 * doi.org prefix, in any case) or the same arXiv id, but those said not to be duplicates
 * @param {object} memory id -> paper, with the Memory's internal entries (state.papers)
 * @returns {{ids: string[], keep: string, why: string[]}[]} Each pair's ids sorted; keep:
 *   the one that stays by default; why: "title", "DOI", "arXiv id" (those that match). Not
 *   to be changed: the same list is given again for the same Memory object
 */
export const findDuplicates = (memory) => {
    if (found.has(memory)) return found.get(memory);
    const dismissed = new Set(notDuplicatePairs(memory).map(([a, b]) => pairKey(a, b)));
    const groups = new Map(); // reason + key -> ids
    for (const [id, paper] of Object.entries(cleanPapers(memory))) {
        const keys = [titleKey(paper.title), doiKey(paper.doi), arxivKey(id, paper)];
        keys.forEach((key, i) => {
            if (!key) return;
            const group = `${REASONS[i]}\n${key}`;
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(id);
        });
    }
    const pairs = new Map(); // pair key -> {ids, why: Set}
    for (const [group, ids] of groups) {
        const why = group.slice(0, group.indexOf("\n"));
        for (let i = 0; i < ids.length; i++)
            for (let j = i + 1; j < ids.length; j++) {
                const key = pairKey(ids[i], ids[j]);
                if (dismissed.has(key)) continue;
                if (!pairs.has(key))
                    pairs.set(key, { ids: [ids[i], ids[j]].sort(), why: new Set() });
                pairs.get(key).why.add(why);
            }
    }
    const result = [...pairs.values()].map(({ ids, why }) => ({
        ids,
        keep: keptByDefault(memory, ids),
        why: REASONS.filter((r) => why.has(r)),
    }));
    found.set(memory, result);
    return result;
};
