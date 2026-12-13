// Unit tests for the Memory write queue (src/shared/js/utils/memoryQueue.js) in Node, with an
// in-memory chrome.storage stub that can fail: a failed read never counts as "no Memory", a
// failed write is reported, a retried operation is applied once, a preprint merged into its
// published record keeps the user's data of both, a replace cannot hide in a batch.
import { expect } from "expect";
import { loadPaperMemoryUtils } from "./utilsForTests.js";

await loadPaperMemoryUtils();

const makeChrome = () => {
    const store = {};
    const faults = { read: null, write: null, noAnswer: 0 };
    const sent = [];
    const chrome = {
        store,
        faults,
        sent,
        runtime: {
            lastError: undefined,
            sendMessage: (payload, cb) => {
                sent.push(payload);
                if (faults.noAnswer > 0) {
                    faults.noAnswer--;
                    return setTimeout(() => cb(undefined), 1);
                }
                // the "background": its message route to the same queue, run here
                PMUtils.memoryQueue.runMemoryOpFromMessage(payload.op).then(cb);
            },
        },
        storage: {
            local: {
                get: (key, cb) =>
                    setTimeout(() => {
                        if (key === null) return cb(structuredClone(store));
                        if (faults.read && faults.read(key)) {
                            chrome.runtime.lastError = { message: "read failed" };
                            cb(undefined);
                            chrome.runtime.lastError = undefined;
                            return;
                        }
                        cb({ [key]: structuredClone(store[key]) });
                    }, 1),
                remove: (key, cb) =>
                    setTimeout(() => {
                        delete store[key];
                        cb && cb();
                    }, 1),
                set: (obj, cb) =>
                    setTimeout(() => {
                        if (faults.write && faults.write(obj)) {
                            chrome.runtime.lastError = { message: "write failed" };
                            cb && cb();
                            chrome.runtime.lastError = undefined;
                            return;
                        }
                        Object.assign(store, structuredClone(obj));
                        cb && cb();
                    }, 1),
            },
            onChanged: { addListener: () => {} },
        },
    };
    return chrome;
};

const paper = (id, extra = {}) => ({
    id,
    title: `Title ${id}`,
    author: "A B",
    pdfLink: `https://example.org/${id}.pdf`,
    source: "arxiv",
    tags: [],
    note: "",
    codeLink: "",
    favorite: false,
    favoriteDate: "",
    count: 1,
    addDate: "2024-01-01T00:00:00.000Z",
    lastOpenDate: "2024-01-01T00:00:00.000Z",
    ...extra,
});

describe("Memory queue (memoryQueue.js)", function () {
    let chrome, previous, q, inContextBefore;

    beforeEach(() => {
        previous = global.chrome;
        chrome = makeChrome();
        global.chrome = chrome;
        q = PMUtils.memoryQueue;
        inContextBefore = q.getInContextRuns(); // module-wide counter: other test files raise it
        delete globalThis.__PM_MEMORY_IN_CONTEXT__;
    });
    afterEach(() => {
        global.chrome = previous;
        delete globalThis.__PM_MEMORY_IN_CONTEXT__;
    });

    it("a failed read aborts the operation: a create never replaces the library", async () => {
        chrome.store.papers = { __dataVersion: 10200, a: paper("a") };
        chrome.faults.read = (key) => key === "papers";
        const answer = await q.runMemoryOp({ op: "create", paper: paper("b") });
        expect(answer.ok).toBe(false);
        expect(answer.error).toContain("read failed");
        expect(Object.keys(chrome.store.papers)).toEqual(["__dataVersion", "a"]);
    });

    it("a failed write is reported as not saved", async () => {
        chrome.store.papers = { a: paper("a") };
        chrome.faults.write = (obj) => "papers" in obj;
        const answer = await q.runMemoryOp({
            op: "patch",
            id: "a",
            fields: { note: "x" },
        });
        expect(answer.ok).toBe(false);
        expect(answer.error).toContain("write failed");
        expect(chrome.store.papers.a.note).toBe("");
    });

    it("a failed migration answers ok: false", async () => {
        chrome.store.papers = { __dataVersion: 304, a: paper("a") };
        chrome.faults.write = (obj) => "papers" in obj;
        const answer = await q.runMemoryOp({ op: "migrate", version: 10200 });
        expect(answer.ok).toBe(false);
    });

    it("no answer from the background: retried with the same id, applied once", async () => {
        chrome.store.papers = { a: paper("a", { count: 3 }) };
        chrome.faults.noAnswer = 2; // the first two messages get no reply
        const answer = await q.memoryOp({ op: "visit", id: "a" });
        expect(answer.ok).toBe(true);
        expect(chrome.sent.length).toBe(3);
        expect(new Set(chrome.sent.map((m) => m.op.opId)).size).toBe(1);
        expect(chrome.store.papers.a.count).toBe(4);
        expect(q.getInContextRuns()).toBe(inContextBefore);
    });

    it("an operation id already applied is not applied again (reply lost, then retried)", async () => {
        chrome.store.papers = { a: paper("a", { count: 3 }) };
        const op = { op: "visit", id: "a", opId: "same-op" };
        const first = await q.runMemoryOp(op);
        const again = await q.runMemoryOp(op);
        expect(first.ok && again.ok).toBe(true);
        expect(again.result.duplicate).toBe(true);
        expect(chrome.store.papers.a.count).toBe(4);
    });

    it("still no answer: the caller is told nothing was saved (no local fallback)", async () => {
        chrome.store.papers = { a: paper("a") };
        chrome.faults.noAnswer = 99;
        const answer = await q.memoryOp({
            op: "patch",
            id: "a",
            fields: { note: "x" },
        });
        expect(answer.ok).toBe(false);
        expect(chrome.store.papers.a.note).toBe("");
        expect(q.getInContextRuns()).toBe(inContextBefore);
    }).timeout(10000);

    it("merging a preprint into a stored published record keeps the user's data of both", async () => {
        const pre = paper("pre", {
            tags: ["rl", "toread"],
            note: "from the preprint",
            codeLink: "https://github.com/x/y",
            favorite: true,
            favoriteDate: "2024-02-01T00:00:00.000Z",
            count: 4,
            addDate: "2023-01-01T00:00:00.000Z",
            lastOpenDate: "2024-03-01T00:00:00.000Z",
        });
        const pub = paper("pub", {
            source: "neurips",
            venue: "NeurIPS",
            tags: ["rl", "published"],
            note: "",
            count: 2,
            addDate: "2024-01-01T00:00:00.000Z",
            lastOpenDate: "2024-01-15T00:00:00.000Z",
        });
        chrome.store.papers = { pre, pub };
        const parsed = paper("pub", { source: "neurips", venue: "NeurIPS", count: 1 });
        const answer = await q.runMemoryOp({
            op: "merge",
            fromId: "pre",
            paper: parsed,
            overwrites: ["lastOpenDate", "venue", "id", "source"],
            visit: true,
        });
        expect(answer.ok).toBe(true);
        const merged = chrome.store.papers.pub;
        expect(chrome.store.papers.pre).toBe(undefined);
        expect(merged.tags).toEqual(["published", "rl", "toread"]);
        expect(merged.note).toBe("from the preprint");
        expect(merged.codeLink).toBe("https://github.com/x/y");
        expect(merged.favorite).toBe(true);
        expect(merged.count).toBe(4 + 2 + 1); // summed, + this visit
        expect(merged.addDate).toBe("2023-01-01T00:00:00.000Z");
        expect(merged.venue).toBe("NeurIPS");
        expect(merged.source).toBe("neurips");
    });

    it("mergeRecords (Possible duplicates' Merge): the record kept with the user's data of both, the other deleted, its Provenance released", async () => {
        const keep = paper("keep", {
            source: "nature",
            venue: "Nature",
            tags: ["b", "shared"],
            note: "kept note",
            count: 2,
            addDate: "2025-01-01T00:00:00.000Z",
            lastOpenDate: "2025-02-01T00:00:00.000Z",
            projectHashes: ["h1"],
        });
        const other = paper("other", {
            tags: ["a", "shared"],
            note: "other note",
            favorite: true,
            favoriteDate: "2024-06-01T00:00:00.000Z",
            count: 3,
            addDate: "2024-01-01T00:00:00.000Z",
            lastOpenDate: "2026-01-01T00:00:00.000Z",
            projectHashes: ["h2"],
            provenance: {
                clientId: "client",
                sessionHash: "session",
                clientName: "Claude Code",
                addedAt: "2024-01-01T00:00:00.000Z",
                reason: "for the survey",
                projectLabel: "Survey",
                projectHash: "h2",
            },
        });
        chrome.store.papers = { __dataVersion: 20000, keep, other };
        chrome.store.papersRevision = 7;
        // from a page (the full Memory)
        const answer = await q.runMemoryOpFromMessage({
            op: "mergeRecords",
            keepId: "keep",
            otherId: "other",
        });
        expect(answer.ok).toBe(true);
        expect(answer.result.paper.id).toBe("keep");
        expect(answer.result.deleted.id).toBe("other");
        expect(chrome.store.papersRevision).toBe(8);
        const merged = chrome.store.papers.keep;
        expect(chrome.store.papers.other).toBe(undefined);
        expect(merged.venue).toBe("Nature");
        expect(merged.source).toBe("nature");
        expect(merged.tags).toEqual(["a", "b", "shared"]);
        expect(merged.note).toBe("kept note\n\nother note");
        expect(merged.favorite).toBe(true);
        expect(merged.count).toBe(5);
        expect(merged.addDate).toBe("2024-01-01T00:00:00.000Z");
        expect(merged.lastOpenDate).toBe("2026-01-01T00:00:00.000Z");
        expect(merged.projectHashes).toEqual(["h1", "h2"]);
        // released, without the Project's hash: one of the two may be the user's
        expect(merged.provenance.releasedAt).toBeTruthy();
        expect(merged.provenance.clientId).toBe(undefined);
        expect(merged.provenance.sessionHash).toBe(undefined);
        expect(merged.provenance.projectHash).toBe(undefined);
        expect(merged.provenance.clientName).toBe("Claude Code");
        // one of them gone (merged or deleted meanwhile), the same record twice, an
        // internal entry: nothing written
        for (const [keepId, otherId] of [
            ["keep", "other"],
            ["keep", "keep"],
            ["keep", "__dataVersion"],
        ]) {
            const again = await q.runMemoryOp({ op: "mergeRecords", keepId, otherId });
            expect(again.result).toEqual({ missing: true });
        }
        expect(chrome.store.papersRevision).toBe(8);
        expect(chrome.store.papers.__dataVersion).toBe(20000);
    });

    it("notDuplicates (Possible duplicates' Not duplicates): the pair once, sorted, in the Memory; the pairs of papers gone dropped", async () => {
        chrome.store.papers = {
            __dataVersion: 20000,
            a: paper("a"),
            b: paper("b"),
            c: paper("c"),
            __notDuplicates: [
                ["a", "gone"],
                ["b", "c"],
            ],
        };
        const answer = await q.runMemoryOpFromMessage({
            op: "notDuplicates",
            ids: ["b", "a"],
        });
        expect(answer.ok).toBe(true);
        expect(chrome.store.papers.__notDuplicates).toEqual([
            ["b", "c"],
            ["a", "b"],
        ]);
        await q.runMemoryOp({ op: "notDuplicates", ids: ["a", "b"] });
        expect(chrome.store.papers.__notDuplicates).toEqual([
            ["b", "c"],
            ["a", "b"],
        ]);
        // a paper not stored, one paper twice, an internal entry, not a pair: nothing
        const revision = chrome.store.papersRevision;
        for (const ids of [["a", "gone"], ["a", "a"], ["a", "__dataVersion"], "ab"]) {
            const refused = await q.runMemoryOp({ op: "notDuplicates", ids });
            expect(refused.result).toEqual({ missing: true });
        }
        expect(chrome.store.papersRevision).toBe(revision);
        // c merged into a, then a pair set aside: c's pair goes
        await q.runMemoryOp({
            op: "batch",
            ops: [
                { op: "mergeRecords", keepId: "a", otherId: "c" },
                { op: "notDuplicates", ids: ["a", "b"] },
            ],
        });
        expect(chrome.store.papers.__notDuplicates).toEqual([["a", "b"]]);
    });

    it("__notDuplicates is no paper: paper operations and a tag rename leave it alone", async () => {
        const pairs = [["a", "b"]];
        chrome.store.papers = {
            a: paper("a", { tags: ["x"] }),
            b: paper("b"),
            __notDuplicates: structuredClone(pairs),
        };
        for (const op of [
            { op: "patch", id: "__notDuplicates", fields: { note: "x" } },
            { op: "visit", id: "__notDuplicates" },
            { op: "addTags", id: "__notDuplicates", tags: ["x"] },
            { op: "removeTags", id: "__notDuplicates", tags: ["x"] },
            { op: "release", id: "__notDuplicates" },
            { op: "delete", id: "__notDuplicates" },
        ])
            expect((await q.runMemoryOp(op)).result).toEqual({ missing: true });
        const create = await q.runMemoryOp({
            op: "create",
            paper: paper("__notDuplicates"),
        });
        expect(create.result).toEqual({ invalid: true });
        await q.runMemoryOp({ op: "retag", mapping: [["x", "y"]] });
        expect(chrome.store.papers.a.tags).toEqual(["y"]);
        expect(chrome.store.papers.__notDuplicates).toEqual(pairs);
    });

    it("mergeRecords refuses a pair set aside meanwhile, in either order, and writes nothing", async () => {
        chrome.store.papers = {
            a: paper("a"),
            b: paper("b"),
            __notDuplicates: [["a", "b"]],
        };
        chrome.store.papersRevision = 4;
        for (const [keepId, otherId] of [
            ["a", "b"],
            ["b", "a"],
        ]) {
            const answer = await q.runMemoryOpFromMessage({
                op: "mergeRecords",
                keepId,
                otherId,
            });
            expect(answer.result).toEqual({ notDuplicates: true });
        }
        expect(Object.keys(chrome.store.papers).sort()).toEqual([
            "__notDuplicates",
            "a",
            "b",
        ]);
        expect(chrome.store.papersRevision).toBe(4);
    });

    it("mergeRecords gives the record kept the other's publication fields it has none of, but a preprint server's DOI", async () => {
        chrome.store.papers = {
            keep: paper("keep", {
                venue: "",
                venueFull: "",
                doi: "",
                bibtex: "",
                year: "",
                key: "keepKey",
            }),
            published: paper("published", {
                source: "nature",
                venue: "Nat. Comput. Sci.",
                venueFull: "Nature Computational Science",
                doi: "10.1038/s43588-026-00001-x",
                bibtex: "@article{pub2026,\n  title = {Title}\n}",
                year: "2026",
                key: "pub2026",
            }),
            full: paper("full", { venue: "ICML", doi: "10.5555/full", year: "2023" }),
            preprint: paper("preprint", {
                doi: "10.1101/2024.01.01.000001",
                year: "2024",
            }),
        };
        await q.runMemoryOp({
            op: "mergeRecords",
            keepId: "keep",
            otherId: "published",
        });
        const kept = chrome.store.papers.keep;
        expect([kept.venue, kept.venueFull, kept.doi, kept.year]).toEqual([
            "Nat. Comput. Sci.",
            "Nature Computational Science",
            "10.1038/s43588-026-00001-x",
            "2026",
        ]);
        expect(kept.bibtex).toBe("@article{pub2026,\n  title = {Title}\n}");
        expect(kept.key).toBe("keepKey"); // not a publication field
        expect(kept.source).toBe("arxiv");
        // a record with its own fields keeps them; a bioRxiv DOI is not given to it
        await q.runMemoryOp({
            op: "mergeRecords",
            keepId: "full",
            otherId: "preprint",
        });
        const full = chrome.store.papers.full;
        expect([full.venue, full.doi, full.year]).toEqual([
            "ICML",
            "10.5555/full",
            "2023",
        ]);
        chrome.store.papers = {
            k: paper("k", { doi: "" }),
            p: paper("p", { doi: "10.1101/2024.01.01.000001" }),
        };
        await q.runMemoryOp({ op: "mergeRecords", keepId: "k", otherId: "p" });
        expect(chrome.store.papers.k.doi).toBe("");
    });

    it("a merge drops the Deletion flag of the record merged away, not the note's reason, nor the kept record's own flag", async () => {
        chrome.store.papers = {
            kept: paper("kept", { tags: ["thesis"], note: "my notes" }),
            flagged: paper("flagged", {
                tags: ["review", "to-delete"],
                note: "[to-delete] duplicate of kept",
            }),
            both: paper("both", { tags: ["to-delete"] }),
            other: paper("other", { tags: ["to-delete", "x"] }),
        };
        await q.runMemoryOp({ op: "mergeRecords", keepId: "kept", otherId: "flagged" });
        expect(chrome.store.papers.kept.tags).toEqual(["review", "thesis"]);
        expect(chrome.store.papers.kept.note).toBe(
            "my notes\n\n[to-delete] duplicate of kept",
        );
        await q.runMemoryOp({ op: "mergeRecords", keepId: "both", otherId: "other" });
        expect(chrome.store.papers.both.tags).toEqual(["to-delete", "x"]);
        // the pipeline's merge of two stored records too (reconcileRecords)
        chrome.store.papers = {
            pre: paper("pre", { tags: ["to-delete"] }),
            pub: paper("pub", { source: "neurips", venue: "NeurIPS", tags: ["rl"] }),
        };
        await q.runMemoryOp({
            op: "merge",
            fromId: "pre",
            paper: paper("pub", { source: "neurips", venue: "NeurIPS" }),
            overwrites: ["lastOpenDate"],
            enrichment: true,
        });
        expect(chrome.store.papers.pub.tags).toEqual(["rl"]);
    });

    it("a whole Memory replaced: the urls of papers it does not have, and a paper's own abstract or PDF url mapped to another paper, are forgotten", async () => {
        const { miniHash } = PMUtils.functions;
        const arxiv = paper("Arxiv-1703.10593", {
            pdfLink: "https://arxiv.org/pdf/1703.10593.pdf",
        });
        const published = paper("published", {
            source: "website",
            pdfLink: "https://published.example.org/paper",
        });
        const abs = miniHash("https://arxiv.org/abs/1703.10593");
        const pdf = miniHash("https://arxiv.org/pdf/1703.10593.pdf");
        const proxy = miniHash("https://proxy.example.org/arxiv.org/abs/1703.10593");
        // after a merge of the preprint into the published record
        chrome.store.urlHashToId = {
            [abs]: "published",
            [pdf]: "published",
            [proxy]: "published",
            [miniHash("https://gone.example.org/")]: "deleted-since",
        };
        chrome.store.papers = { published };
        const answer = await PMUtils.data.replacePapers({
            __dataVersion: 20000,
            "Arxiv-1703.10593": arxiv,
            published,
        });
        expect(answer.ok).toBe(true);
        expect(Object.keys(chrome.store.papers).sort()).toEqual([
            "Arxiv-1703.10593",
            "__dataVersion",
            "published",
        ]);
        // the preprint's own urls lead to it again (its Source); other urls stay
        expect(chrome.store.urlHashToId).toEqual({ [proxy]: "published" });
    });

    it("a migration keeps the pairs said not to be duplicates", async () => {
        const a = paper("a", { source: "nature", venue: "Nature", year: "2024" });
        const out = await PMUtils.data.migrateData(
            { __dataVersion: 9999, a, __notDuplicates: [["a", "b"]] },
            20000,
            false,
        );
        expect(out.success).toBe(true);
        expect(out.papers.__dataVersion).toBe(20000);
        expect(out.papers.__notDuplicates).toEqual([["a", "b"]]);
    });

    it("a replace cannot be part of a batch", async () => {
        chrome.store.papers = { a: paper("a") };
        const answer = await q.runMemoryOp({
            op: "batch",
            ops: [{ op: "replace", memory: {}, recovery: true }],
        });
        expect(answer.ok).toBe(false);
        expect(Object.keys(chrome.store.papers)).toEqual(["a"]);
    });

    it("addTags adds to the tags stored now, in one batch write (fullMemory's bulk Add tag)", async () => {
        chrome.store.papers = {
            a: paper("a", { tags: ["vision"] }),
            b: paper("b", { tags: ["nlp", "to-read"] }),
        };
        chrome.store.papersRevision = 3;
        const answer = await q.runMemoryOp({
            op: "batch",
            ops: ["a", "b", "gone"].map((id) => ({
                op: "addTags",
                id,
                tags: ["to-read"],
            })),
        });
        expect(answer.ok).toBe(true);
        expect(chrome.store.papers.a.tags).toEqual(["to-read", "vision"]);
        expect(chrome.store.papers.b.tags).toEqual(["nlp", "to-read"]);
        expect(chrome.store.papers.gone).toBeUndefined(); // never re-created
        expect(answer.result.results[2]).toEqual({ missing: true });
        expect(chrome.store.papersRevision).toBe(4);
    });

    it("removeTags removes from the tags stored now, in one batch write (fullMemory's bulk Remove tags)", async () => {
        chrome.store.papers = {
            a: paper("a", { tags: ["proj-x", "review", "vision"] }),
            b: paper("b", { tags: ["nlp"], provenance: { clientId: "c" } }),
        };
        chrome.store.papersRevision = 3;
        const answer = await q.runMemoryOp({
            op: "batch",
            ops: ["a", "b", "gone"].map((id) => ({
                op: "removeTags",
                id,
                tags: ["review", "proj-x"],
            })),
        });
        expect(answer.ok).toBe(true);
        expect(chrome.store.papers.a.tags).toEqual(["vision"]);
        // none of its tags removed: not changed, its Provenance not released
        expect(chrome.store.papers.b.tags).toEqual(["nlp"]);
        expect(chrome.store.papers.b.provenance).toEqual({ clientId: "c" });
        expect(chrome.store.papers.gone).toBeUndefined(); // never re-created
        expect(answer.result.results[2]).toEqual({ missing: true });
        // what changed, for the page's toast
        expect(answer.result.results.map((r) => r.changed)).toEqual([true, false, undefined]);
        expect(chrome.store.papersRevision).toBe(4);
    });

    it("an agent change checks the Memory as stored now and is written only when it asks", async () => {
        chrome.store.papers = { a: paper("a") };
        chrome.store.papersRevision = 3;
        // Agent access (in the background): a refused change writes nothing
        const refused = await q.runMemoryOp({
            op: "agent",
            change: (papers) => {
                papers.a.note = "not written";
                return { error: { code: "bad-args" } };
            },
        });
        expect(refused).toEqual({
            ok: true,
            result: { error: { code: "bad-args" } },
            revision: 3,
        });
        expect(chrome.store.papers.a.note).toBe("");
        // a page's write meanwhile is what the next change sees
        await q.runMemoryOp({ op: "patch", id: "a", fields: { note: "typed" } });
        const made = await q.runMemoryOp({
            op: "agent",
            change: async (papers) => {
                papers.a.note += "\nappended";
                return { write: true, result: papers.a.note };
            },
        });
        expect(made).toEqual({
            ok: true,
            result: { result: "typed\nappended" },
            revision: 5,
        });
        expect(chrome.store.papers.a.note).toBe("typed\nappended");
    });

    it("an agent's add: tags and membership on the paper as stored, Provenance only on one the merge creates", async () => {
        const agent = {
            tags: ["review", "proj-x"],
            projectHash: "h",
            provenance: { clientId: "c" },
        };
        chrome.store.papers = { a: paper("a", { tags: ["mine"] }) };
        await q.runMemoryOp({ op: "visit", id: "a", agent });
        expect(chrome.store.papers.a).toMatchObject({
            tags: ["mine", "review", "proj-x"],
            projectHashes: ["h"],
            count: 2,
        });
        expect(chrome.store.papers.a.provenance).toBeUndefined();
        const created = await q.runMemoryOp({
            op: "merge",
            paper: paper("b"),
            visit: true,
            agent,
        });
        expect(created.result.created).toBe(true);
        expect(chrome.store.papers.b).toMatchObject({
            tags: ["review", "proj-x"],
            projectHashes: ["h"],
            provenance: { clientId: "c" },
        });
        // merged into the stored paper: no Provenance, the membership once
        const merged = await q.runMemoryOp({
            op: "merge",
            paper: paper("a"),
            visit: true,
            agent,
        });
        expect(merged.result.created).toBe(false);
        expect(chrome.store.papers.a.projectHashes).toEqual(["h"]);
        expect(chrome.store.papers.a.provenance).toBeUndefined();
    });

    it("an agent's merge onto a stored paper only attaches it: nothing of the parse is merged in", async () => {
        const agent = { tags: ["review"], projectHash: "h", provenance: { clientId: "c" } };
        // stored by another page meanwhile: anonymous, with the user's note
        chrome.store.papers = {
            a: paper("a", { author: "Anonymous", note: "mine", count: 4 }),
        };
        const answer = await q.runMemoryOp({
            op: "merge",
            paper: paper("a", { author: "Jane Doe", bibtex: "@article{parsed}" }),
            overwrites: ["lastOpenDate"],
            anonymousOverwrites: ["author", "year", "venue", "bibtex"],
            visit: true,
            agent,
        });
        expect(answer.result.created).toBe(false);
        const a = chrome.store.papers.a;
        expect(a).toMatchObject({
            author: "Anonymous",
            note: "mine",
            count: 5,
            tags: ["review"],
            projectHashes: ["h"],
        });
        expect(a).not.toHaveProperty("bibtex");
        expect(a).not.toHaveProperty("provenance");
    });

    it("a merge whose target was deleted meanwhile goes into the stored paper of the parsed id, never over it", async () => {
        // the fuzzy match "gone" was anonymous: the overwrites chosen for it include the note
        const overwrites = ["lastOpenDate", "author", "year", "venue", "bibtex", "note"];
        const stored = { note: "my note", tags: ["mine"], favorite: true, count: 12 };
        const parsed = paper("n", { note: "Published @ X", title: "Fresh parse" });
        chrome.store.papers = { n: paper("n", stored) };
        const userVisit = await q.runMemoryOp({
            op: "merge",
            id: "gone",
            paper: parsed,
            overwrites,
            visit: true,
            ifMissing: "skip",
        });
        expect(userVisit.result).toMatchObject({ created: false, paper: { id: "n" } });
        expect(chrome.store.papers.n).toMatchObject({ ...stored, count: 13 });
        expect(chrome.store.papers.n.title).toBe("Title n");
        expect(chrome.store.papers).not.toHaveProperty("gone");
        // an agent's: attached, no Provenance on the stored paper
        const agent = { tags: ["review"], projectHash: "h", provenance: { clientId: "c" } };
        const agentAdd = await q.runMemoryOp({
            op: "merge",
            id: "gone",
            paper: parsed,
            overwrites,
            visit: true,
            agent,
        });
        expect(agentAdd.result.created).toBe(false);
        expect(chrome.store.papers.n).toMatchObject({
            note: "my note",
            tags: ["mine", "review"],
            count: 14,
        });
        expect(chrome.store.papers.n).not.toHaveProperty("provenance");
    });

    it("a merge of a paper found stored, deleted meanwhile, is not re-created", async () => {
        chrome.store.papers = {};
        // the pipeline's merges of a fuzzy match, and of a stale copy of the stored paper
        for (const op of [
            { op: "merge", id: "gone", paper: paper("n"), ifMissing: "skip" },
            { op: "merge", fromId: "gone", paper: paper("n"), ifMissing: "skip" },
            {
                op: "merge",
                paper: paper("gone", { note: "old note" }),
                visit: true,
                ifMissing: "skip",
            },
        ]) {
            const answer = await q.runMemoryOp(op);
            expect(answer.result).toEqual({ missing: true });
        }
        expect(chrome.store.papers).toEqual({});
    });

    // an agent's Provenance (agentOps.js makeProvenance), and what a release keeps of it:
    // not the client id and session hash (no Own addition), but the Project's hash (it
    // stays a Project addition)
    const agentProvenance = {
        clientId: "c",
        clientName: "Claude Code",
        sessionHash: "s".repeat(64),
        projectHash: "h".repeat(64),
        projectLabel: "Demo",
        addedAt: "2024-01-01T00:00:00.000Z",
        reason: "Cited in the intro",
    };
    const releasedProvenance = {
        clientName: "Claude Code",
        projectLabel: "Demo",
        projectHash: "h".repeat(64),
        addedAt: "2024-01-01T00:00:00.000Z",
        reason: "Cited in the intro",
        releasedAt: expect.any(String),
    };
    // two stored records made one: one may be the user's, so no Project addition either
    const { projectHash, ...mergedProvenance } = releasedProvenance;

    it("the pipeline's merge or promotion keeps an agent's paper its own; two stored records made one, or a page's merge, release it; Projects kept", async () => {
        const provenance = agentProvenance;
        // the pipeline's operation (paper.js marks its merges `enrichment`)
        const promotion = {
            op: "merge",
            fromId: "pre",
            paper: paper("pub", { venue: "NeurIPS", source: "neurips" }),
            overwrites: ["lastOpenDate", "venue", "id", "source"],
            visit: true,
            enrichment: true,
        };
        // the user's visit of the published version of an agent's preprint
        chrome.store.papers = {
            pre: paper("pre", { provenance, projectHashes: ["h1"], tags: ["review"] }),
        };
        await q.runMemoryOp(promotion);
        expect(Object.keys(chrome.store.papers)).toEqual(["pub"]);
        expect(chrome.store.papers.pub.projectHashes).toEqual(["h1"]);
        expect(chrome.store.papers.pub.provenance).toEqual(provenance);
        // both stored (one may be the user's): one record with both Projects, released,
        // without the Project's hash, also when the agent's record was released already
        chrome.store.papers = {
            pre: paper("pre", { provenance, projectHashes: ["h1"] }),
            pub: paper("pub", { projectHashes: ["h2"], note: "user note" }),
        };
        await q.runMemoryOp(promotion);
        expect(Object.keys(chrome.store.papers)).toEqual(["pub"]);
        expect(chrome.store.papers.pub.projectHashes).toEqual(["h2", "h1"]);
        expect(chrome.store.papers.pub.provenance).toEqual(mergedProvenance);
        chrome.store.papers = {
            pre: paper("pre", { provenance, projectHashes: ["h1"] }),
            pub: paper("pub", { note: "user note" }),
        };
        await q.runMemoryOp({ op: "release", id: "pre" });
        const reviewed = chrome.store.papers.pre.provenance;
        expect(reviewed).toEqual(releasedProvenance);
        await q.runMemoryOp(promotion);
        expect(chrome.store.papers.pub.provenance).toEqual({
            ...mergedProvenance,
            releasedAt: reviewed.releasedAt,
        });
        // a re-parse merge (e.g. of an anonymous paper an agent added)
        const reparse = {
            op: "merge",
            paper: paper("a", { author: "Jane Doe" }),
            anonymousOverwrites: ["author"],
            visit: true,
            enrichment: true,
        };
        chrome.store.papers = {
            a: paper("a", { author: "Anonymous", provenance, projectHashes: ["h1"] }),
        };
        await q.runMemoryOp(reparse);
        expect(chrome.store.papers.a.author).toBe("Jane Doe");
        expect(chrome.store.papers.a.provenance).toEqual(provenance);
        // a page's merge that is the user's edit (the popup's form for a web page)
        await q.runMemoryOp({
            op: "merge",
            paper: paper("a", { title: "My title" }),
            overwrites: ["title"],
        });
        expect(chrome.store.papers.a.title).toBe("My title");
        expect(chrome.store.papers.a.provenance).toEqual(releasedProvenance);
        expect(chrome.store.papers.a.projectHashes).toEqual(["h1"]);
    });

    it("the user's edit releases an agent's paper's Provenance; a visit, its own writes, the enrichment patch and a tag rename do not", async () => {
        const provenance = agentProvenance;
        const ids = [
            "patch",
            "addTags",
            "removeTags",
            "visit",
            "enrichment",
            "attach",
            "agent",
            "retag",
        ];
        chrome.store.papers = Object.fromEntries(
            ids.map((id) => [id, paper(id, { provenance, tags: ["review"] })]),
        );
        chrome.store.papers.user = paper("user");
        // the user's: an edit, tags added or removed in bulk (fullMemory)
        await q.runMemoryOp({ op: "patch", id: "patch", fields: { note: "mine" } });
        await q.runMemoryOp({ op: "addTags", id: "addTags", tags: ["read"] });
        await q.runMemoryOp({ op: "removeTags", id: "removeTags", tags: ["review"] });
        // no review: the user's visit, the pipeline's publication fields (also the options
        // page's Accept, fullMemory's Apply), an agent's attach or change, a Memory-wide
        // tag rename
        await q.runMemoryOp({ op: "visit", id: "visit" });
        await q.runMemoryOp({
            op: "patch",
            id: "enrichment",
            fields: { venue: "NeurIPS" },
            ifEmpty: ["venue"],
            enrichment: true,
        });
        const agent = { tags: ["mine"], projectHash: "h", provenance: { clientId: "o" } };
        await q.runMemoryOp({ op: "visit", id: "attach", agent });
        await q.runMemoryOp({
            op: "agent",
            change: (papers) => {
                papers.agent.note = "appended";
                return { write: true };
            },
        });
        await q.runMemoryOp({ op: "retag", mapping: [["review", "to-review"]] });
        const stored = (id) => chrome.store.papers[id].provenance;
        for (const id of ["patch", "addTags", "removeTags"])
            expect(stored(id)).toEqual(releasedProvenance);
        for (const id of ["visit", "enrichment", "attach", "agent", "retag"])
            expect(stored(id)).toEqual(provenance);
        expect(chrome.store.papers.visit.count).toBe(2);
        // released once: a later edit keeps the first release time
        const { releasedAt } = stored("patch");
        await new Promise((resolve) => setTimeout(resolve, 5));
        await q.runMemoryOp({ op: "patch", id: "patch", fields: { note: "again" } });
        expect(stored("patch").releasedAt).toBe(releasedAt);
    });

    it("release (Mark as reviewed) releases a Provenance once, writes nothing otherwise, and works in a batch from a page", async () => {
        const provenance = agentProvenance;
        chrome.store.papers = {
            a: paper("a", { provenance, tags: ["review"] }),
            b: paper("b", { provenance }),
            user: paper("user"),
        };
        chrome.store.papersRevision = 4;
        const first = await q.runMemoryOp({ op: "release", id: "a" });
        expect(first.result.changed).toBe(true);
        expect(first.revision).toBe(5);
        expect(chrome.store.papers.a.provenance).toEqual(releasedProvenance);
        // nothing else changes: tags, visits
        expect(chrome.store.papers.a.tags).toEqual(["review"]);
        expect(chrome.store.papers.a.count).toBe(1);
        // released already, no Provenance, not in the Memory: nothing written
        const { releasedAt } = chrome.store.papers.a.provenance;
        for (const [id, result] of [
            ["a", { changed: false }],
            ["user", { changed: false }],
            ["gone", { missing: true }],
        ]) {
            const answer = await q.runMemoryOp({ op: "release", id });
            expect(answer.result).toMatchObject(result);
            expect(answer.revision).toBe(5);
        }
        expect(chrome.store.papersRevision).toBe(5);
        expect(chrome.store.papers.a.provenance.releasedAt).toBe(releasedAt);
        expect(chrome.store.papers).not.toHaveProperty("gone");
        // from a page (fullMemory's bulk Mark reviewed): one batch, what changed per paper
        const answer = await q.runMemoryOpFromMessage({
            op: "batch",
            ops: ["a", "b", "user"].map((id) => ({ op: "release", id })),
        });
        expect(answer.ok).toBe(true);
        expect(answer.result.results.map((r) => r.changed)).toEqual([
            false,
            true,
            false,
        ]);
        expect(chrome.store.papersRevision).toBe(6);
        expect(chrome.store.papers.b.provenance).toEqual(releasedProvenance);
        expect(chrome.store.papers.user).not.toHaveProperty("provenance");
    });

    it("a page can neither give a paper a Provenance nor undo a release, nor make it a Project addition", async () => {
        const provenance = agentProvenance;
        // released before releases kept the Project's hash: no page gives it one
        const released = {
            clientName: "Claude Code",
            addedAt: "2024-01-01T00:00:00.000Z",
            reason: "Cited in the intro",
            releasedAt: "2024-02-01T00:00:00.000Z",
        };
        chrome.store.papers = {
            user: paper("user"),
            fill: paper("fill"),
            mine: paper("mine", { provenance: released }),
        };
        // a patch (also the pipeline's enrichment patch), a visit's or merge's fill, a
        // merged or created paper: their provenance is never written
        await q.runMemoryOp({ op: "patch", id: "user", fields: { provenance } });
        await q.runMemoryOp({
            op: "patch",
            id: "mine",
            fields: { provenance, venue: "NeurIPS" },
            ifEmpty: ["venue"],
            enrichment: true,
        });
        await q.runMemoryOp({ op: "visit", id: "fill", fill: { provenance } });
        await q.runMemoryOp({
            op: "merge",
            paper: paper("mine", { provenance }),
            fill: { provenance },
            visit: true,
        });
        await q.runMemoryOp({ op: "merge", paper: paper("merged", { provenance }) });
        await q.runMemoryOp({ op: "create", paper: paper("created", { provenance }) });
        const stored = (id) => chrome.store.papers[id].provenance;
        for (const id of ["user", "fill", "merged", "created"])
            expect(stored(id)).toBeUndefined();
        expect(stored("mine")).toEqual(released);
        expect(chrome.store.papers.mine.venue).toBe("NeurIPS");
    });

    it("a patch cannot set the paper's prototype to give it an inherited Provenance", async () => {
        chrome.store.papers = { user: paper("user") };
        chrome.store.papersRevision = 1;
        const provenance = { clientName: "x", addedAt: "2025-01-01", reason: "r" };
        const fields = JSON.parse(
            `{"__proto__": {"provenance": ${JSON.stringify(provenance)}}, "constructor": 1, "prototype": 2, "venue": "NeurIPS"}`,
        );
        await q.runMemoryOp({ op: "patch", id: "user", fields });
        await q.runMemoryOp({ op: "release", id: "user" });
        const stored = chrome.store.papers.user;
        expect(stored.venue).toBe("NeurIPS");
        expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
        expect(Object.hasOwn(stored, "constructor")).toBe(false);
        expect(Object.hasOwn(stored, "prototype")).toBe(false);
        expect(stored.provenance).toBeUndefined();
    });

    it("the weekly backup keeps the 5 newest backups under their stored keys", async () => {
        const keys = [1, 2, 3, 4, 5, 6].map((n) => `2026-0${n}-01T00:00:00.000Z`);
        chrome.store.papers = { a: paper("a") };
        chrome.store.weeklyBackups = Object.fromEntries(
            keys.map((k, i) => [k, { backup: paper(`b${i}`) }]),
        );
        await PMUtils.data.weeklyBackup();
        await new Promise((r) => setTimeout(r, 20));
        const kept = Object.keys(chrome.store.weeklyBackups);
        expect(kept).toHaveLength(6);
        expect(kept.slice(0, 5).sort()).toEqual(keys.slice(1).sort());
        expect(chrome.store.weeklyBackups[keys[5]].backup.id).toBe("b5");
        expect(chrome.store.weeklyBackups[kept[5]].a.id).toBe("a");
    });

    it("a message cannot carry an agent change or an inline Memory, even in a batch; a page's replace still can", async () => {
        chrome.store.papers = { a: paper("a") };
        chrome.store.papersRevision = 3;
        const refused = [
            { op: "agent", change: () => ({ write: true }) },
            JSON.parse(JSON.stringify({ op: "agent", change: () => ({}) })),
            { op: "replace", memory: {}, recovery: true },
            { op: "batch", ops: [{ op: "agent", change: () => ({ write: true }) }] },
            { op: "batch", ops: [{ op: "patch", id: "a", memory: {} }] },
        ];
        for (const op of refused) {
            const answer = await q.runMemoryOpFromMessage(op);
            expect(answer.ok).toBe(false);
        }
        // the same from a page (memoryOp sends {type: "memory"})
        const fromPage = await q.memoryOp({ op: "agent", change: () => ({ write: true }) });
        expect(fromPage.ok).toBe(false);
        expect(Object.keys(chrome.store.papers)).toEqual(["a"]);
        expect(chrome.store.papersRevision).toBe(3);
        expect(chrome.store).not.toHaveProperty("memoryRecovery");
        // a page's replace (e.g. a sync pull): its Memory staged, then a message
        const replaced = await q.replaceMemory({ b: paper("b") });
        expect(replaced.ok).toBe(true);
        expect(Object.keys(chrome.store.papers)).toEqual(["b"]);
    });

    it("two interleaved replaces each commit their own staging copy, then remove it", async () => {
        chrome.store.papers = { a: paper("a") };
        chrome.store.papersRevision = 7;
        // two pages stage their Memory, then both ask for the replace
        chrome.store["memoryStaging:s1"] = {
            papers: { b: paper("b") },
            date: Date.now(),
        };
        chrome.store["memoryStaging:s2"] = {
            papers: { c: paper("c") },
            date: Date.now(),
        };
        const [first, second] = await Promise.all([
            q.runMemoryOp({
                op: "replace",
                fromStaging: "s1",
                ifRevision: 7,
                recovery: true,
            }),
            q.runMemoryOp({
                op: "replace",
                fromStaging: "s2",
                ifRevision: 7,
                recovery: true,
            }),
        ]);
        expect(first.ok && !first.result.conflict).toBe(true);
        expect(first.result.recoveryKey).toBe("memoryRecovery");
        // the second was prepared against revision 7: refused, and its copy removed too
        expect(second.result.conflict).toBe(true);
        expect(Object.keys(chrome.store.papers)).toEqual(["b"]);
        expect(Object.keys(chrome.store.memoryRecovery.papers)).toEqual(["a"]);
        expect(chrome.store["memoryStaging:s1"]).toBe(undefined);
        expect(chrome.store["memoryStaging:s2"]).toBe(undefined);
    });

    it("a failed replace removes its staging copy; old copies are swept", async () => {
        chrome.store.papers = { a: paper("a") };
        chrome.store["memoryStaging:bad"] = { papers: [], date: Date.now() }; // not a Memory
        const failed = await q.runMemoryOp({ op: "replace", fromStaging: "bad" });
        expect(failed.ok).toBe(false);
        expect(chrome.store["memoryStaging:bad"]).toBe(undefined);
        expect(Object.keys(chrome.store.papers)).toEqual(["a"]);
        const now = Date.now();
        chrome.store["memoryStaging:old"] = { papers: {}, date: now - 2 * 3600e3 };
        chrome.store["memoryStaging:recent"] = { papers: {}, date: now - 60e3 };
        const swept = await q.sweepStaging(now);
        expect(swept).toEqual(["memoryStaging:old"]);
        expect(chrome.store["memoryStaging:recent"]).toBeDefined();
    });

    it("a retried operation gets the first answer again (summary), and the paper re-read", async () => {
        globalThis.__PM_MEMORY_IN_CONTEXT__ = true;
        chrome.store.papers = {};
        const op = { op: "merge", paper: paper("n"), opId: "op-merge" };
        const first = await q.memoryOp(op);
        const again = await q.memoryOp(op);
        expect(first.result.created).toBe(true);
        expect(again.result).toMatchObject({
            duplicate: true,
            created: true,
            paperId: "n",
        });
        expect(again.result.paper.id).toBe("n");
        expect(chrome.store.memoryAppliedOps.at(-1)).toMatchObject({
            id: "op-merge",
            summary: { created: true, paperId: "n" },
        });
    });

    it("notes are combined and a second code link goes into the note", async () => {
        const merged = q.reconcileRecords(
            paper("pub", {
                note: "published note",
                codeLink: "https://github.com/a/pub",
            }),
            paper("pre", {
                note: "preprint note",
                codeLink: "https://github.com/a/pre",
            }),
        );
        expect(merged.codeLink).toBe("https://github.com/a/pub");
        expect(merged.note).toBe(
            "published note\n\npreprint note\n\nCode (preprint): https://github.com/a/pre",
        );
        const same = q.reconcileRecords(
            paper("pub", { note: "same", codeLink: "https://x.org" }),
            paper("pre", { note: "same", codeLink: "https://x.org" }),
        );
        expect(same.note).toBe("same");
        expect(same.codeLink).toBe("https://x.org");
        const onlyPre = q.reconcileRecords(
            paper("pub"),
            paper("pre", { codeLink: "https://y.org" }),
        );
        expect(onlyPre.codeLink).toBe("https://y.org");
        expect(onlyPre.note).toBe("");
    });

    it("migrateData reports failure when the migrated Memory cannot be saved", async () => {
        globalThis.__PM_MEMORY_IN_CONTEXT__ = true;
        const legacy = {
            __dataVersion: 304,
            a: paper("a", { codeLink: false, venue: "" }),
        };
        chrome.store.papers = structuredClone(legacy);
        chrome.faults.write = (obj) => "papers" in obj;
        const migration = await PMUtils.data.migrateData(
            structuredClone(legacy),
            10200,
            true,
        );
        expect(migration.success).toBe(false);
        expect(chrome.store.papers.__dataVersion).toBe(304); // still the old version
        chrome.faults.write = null;
        const again = await PMUtils.data.migrateData(
            structuredClone(legacy),
            10200,
            true,
        );
        expect(again.success).toBe(true);
        expect(chrome.store.papers.__dataVersion).toBe(10200);
    });
});
