// Preprint matching sources (src/shared/js/utils/preprintMatching.js) against answers
// recorded from the live APIs on 2026-11-15 (test/data/preprint-matching.json, keyed by
// request URL: a change in how a request is built fails here, re-record then).
// Live checks done when recording: DBLP's SPARQL endpoint (dblp.org's search API answers a
// bot challenge page), CrossRef, OpenAlex (Unpaywall's title search answers 410 since
// 2026-09-18) and Semantic Scholar.
import { expect } from "expect";
import { loadPaperMemoryUtils, readJSON, root } from "./utilsForTests.js";

await loadPaperMemoryUtils();

const {
    tryDBLP,
    tryCrossRef,
    trySemanticScholar,
    tryOpenAlex,
    titleKey,
    dblpQuery,
    dblpVenueName,
    publishedBibtex,
    validDoi,
    bibSourceText,
    isPreprintRecord,
    findPublished,
    publishedFields,
    isUnpublished,
    PUBLISHED_SERVICES,
    FIND_TIMEOUT,
} = PMUtils.preprintMatching;
const { bibtexToObject } = PMUtils.bibtexParser;
const recorded = readJSON(`${root}/test/data/preprint-matching.json`).responses;

/** A preprint as stored (arXiv BibTeX) */
const preprint = (title, year) => ({
    title,
    year,
    author: "A B",
    bibtex: `@article{key${year},\n  title = {${title}},\n  author = {A B},\n  year = {${year}},\n  journal = {arXiv preprint}\n}`,
});

/** A DBLP SPARQL answer with these bindings */
const sparql = (...bindings) => ({ status: 200, body: { results: { bindings } } });
const dblpRecord = ({
    title,
    venue,
    year,
    type = "Inproceedings",
    rec = "conf/x/Y",
}) => ({
    p: { value: `https://dblp.org/rec/${rec}` },
    title: { value: title },
    venue: { value: venue },
    year: { value: year },
    type: { value: `https://dblp.org/rdf/schema#${type}` },
});
const openAlexWork = ({
    title,
    year,
    type = "article",
    source,
    sourceType = "journal",
}) => ({
    id: "https://openalex.org/W1",
    doi: "https://doi.org/10.1/x",
    display_name: title,
    publication_year: year,
    type,
    primary_location: { source: { display_name: source, type: sourceType } },
});

describe("Preprint matching sources (recorded answers)", function () {
    const realFetch = globalThis.fetch;
    let requests, unrecorded, signals;
    /** fetch answers `handler`'s response, else the recorded one; any other URL is noted */
    const stubFetch = (handler) => {
        globalThis.fetch = async (url, options) => {
            requests.push(url);
            signals.push(options?.signal);
            const answer = handler?.(url) ?? recorded[url];
            if (!answer) {
                unrecorded.push(url);
                throw new Error(`No recorded answer for ${url}`);
            }
            const body =
                typeof answer.body === "string"
                    ? answer.body
                    : JSON.stringify(answer.body);
            return new Response(body, { status: answer.status });
        };
    };
    beforeEach(() => {
        requests = [];
        unrecorded = [];
        signals = [];
        stubFetch();
    });
    afterEach(() => {
        // a request built differently than when recorded fails here, not silently
        expect(unrecorded).toEqual([]);
        // every request has a deadline
        expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    });
    after(() => {
        globalThis.fetch = realFetch;
    });

    describe("DBLP (SPARQL endpoint)", function () {
        it("finds the NeurIPS version of arXiv 1706.03762, keeping the citation key", async function () {
            const match = await tryDBLP(preprint("Attention Is All You Need", "2017"));
            expect(requests).toHaveLength(1);
            expect(requests[0]).toMatch(/^https:\/\/sparql\.dblp\.org\/sparql\?query=/);
            expect(match.status).toBe(200);
            expect(match.venue).toBe("NeurIPS");
            expect(match.year).toBe("2017");
            expect(match.note).toBe("Accepted @ NeurIPS 2017 -- [dblp.org]");
            expect(match.citationKey).toBe("DBLP:conf/nips/VaswaniSPUJGKP17");
            const bib = bibtexToObject(match.bibtex);
            expect(bib.entryType).toBe("inproceedings");
            expect(bib.booktitle).toBe("NeurIPS");
            expect(bib.year).toBe("2017");
            expect(bib.journal).toBeUndefined();
            expect(bib.citationKey).toBe("key2017");
        });

        it("drops the volume / track and the arXiv DOI (Adam, ICLR 2015)", async function () {
            const match = await tryDBLP(
                preprint("Adam: A Method for Stochastic Optimization", "2014"),
            );
            expect(match.status).toBe(200);
            expect(match.venue).toBe("ICLR");
            expect(match.doi).toBeUndefined();
            expect(match.bibtex).not.toMatch(/10\.48550/i);
        });

        it("finds nothing for a paper DBLP does not have", async function () {
            const match = await tryDBLP(
                preprint("Comprehensive integration of single cell data", "2018"),
            );
            expect(match).toEqual({ status: 200 });
        });

        it("strips only track qualifiers; a workshop stays a workshop", function () {
            expect(dblpVenueName("NAACL-HLT (1)")).toBe("NAACL-HLT");
            expect(dblpVenueName("ICLR (Poster)")).toBe("ICLR");
            expect(dblpVenueName("ICLR (Oral)")).toBe("ICLR");
            expect(dblpVenueName("NeurIPS (Spotlight)")).toBe("NeurIPS");
            expect(dblpVenueName("ICLR (Workshop)")).toBe("ICLR Workshop");
            expect(dblpVenueName("EMNLP (Findings)")).toBe("EMNLP (Findings)");
        });

        it("a workshop record is matched as a workshop", async function () {
            const title = "A Workshop Paper on Things";
            stubFetch(() =>
                sparql(
                    dblpRecord({
                        title: `${title}.`,
                        venue: "ICLR (Workshop)",
                        year: "2020",
                    }),
                ),
            );
            const match = await tryDBLP(preprint(title, "2020"));
            expect(match.venue).toBe("ICLR Workshop");
        });

        it("skips a malformed record, not the whole answer", async function () {
            const title = "Robust Things";
            stubFetch(() =>
                sparql(
                    null,
                    { p: 3, title: { value: 7 } },
                    dblpRecord({ title: `${title}.`, venue: "ICML", year: "2021" }),
                ),
            );
            expect((await tryDBLP(preprint(title, "2021"))).venue).toBe("ICML");
        });

        it("refuses CoRR, another title and a far year, even when everything else matches", async function () {
            const title = "Robust Things";
            stubFetch(() =>
                sparql(
                    dblpRecord({ title: `${title}.`, venue: "CoRR", year: "2021" }),
                    dblpRecord({
                        title: "Robust Things II.",
                        venue: "ICML",
                        year: "2021",
                    }),
                    dblpRecord({ title: `${title}.`, venue: "ICML", year: "2031" }),
                ),
            );
            expect((await tryDBLP(preprint(title, "2021"))).venue).toBeUndefined();
        });

        it("tries once more after a 429, then reports it", async function () {
            this.timeout(6000);
            stubFetch(() => ({ status: 429, body: "" }));
            const match = await tryDBLP(preprint("Attention Is All You Need", "2017"));
            expect(requests.length).toBe(2);
            expect(match).toEqual({ status: 429 });
        });
    });

    describe("CrossRef", function () {
        it("finds the NAACL 2019 event of arXiv 1810.04805, BibTeX key kept", async function () {
            const match = await tryCrossRef(
                preprint(
                    "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding",
                    "2018",
                ),
            );
            expect(match.status).toBe(200);
            expect(match.venue).toMatch(/North American Chapter/);
            expect(match.year).toBe("2019");
            expect(match.note).toMatch(/^Accepted @ .* -- \[crossref\.org\]$/);
            const bib = bibtexToObject(match.bibtex);
            expect(bib.citationKey).toBe("key2018");
            expect(bib.year).toBe("2019");
        });

        it("ignores a record without an event", async function () {
            const match = await tryCrossRef(
                preprint("Attention Is All You Need", "2017"),
            );
            expect(match).toEqual({ status: 200 });
        });

        it("refuses an event years away from the preprint", async function () {
            const title = "Robust Things";
            const item = (year) => ({
                title: [title],
                event: {
                    name: "Some Conference",
                    start: { "date-parts": [[year, 6]] },
                },
            });
            stubFetch(() => ({
                status: 200,
                body: { status: "ok", message: { items: [null, item(2031)] } },
            }));
            expect((await tryCrossRef(preprint(title, "2021"))).venue).toBeUndefined();
            stubFetch(() => ({
                status: 200,
                body: { status: "ok", message: { items: [null, item(2022)] } },
            }));
            expect((await tryCrossRef(preprint(title, "2021"))).venue).toBe(
                "Some Conference",
            );
        });
    });

    describe("Semantic Scholar", function () {
        it("finds NeurIPS for arXiv 1706.03762, without the arXiv DOI, key kept", async function () {
            const match = await trySemanticScholar(
                preprint("Attention Is All You Need", "2017"),
            );
            expect(match.status).toBe(200);
            expect(match.venue).toBe("NeurIPS");
            expect(match.venueFull).toBe("Neural Information Processing Systems");
            expect(match.doi).toBeUndefined();
            const bib = bibtexToObject(match.bibtex);
            expect(bib.journal).toBe("NeurIPS");
            expect(bib.citationKey).toBe("key2017");
            // its own key stays available (BibMatcher's "new key" option)
            expect(match.citationKey).toBe("vaswani2017attention");
        });

        it("refuses an arXiv / bioRxiv venue and skips malformed results", async function () {
            const title = "Robust Things";
            const s2 = (venue) => ({
                title,
                year: 2021,
                venue,
                authors: [{ name: "A B" }],
                externalIds: {},
                url: "u",
            });
            stubFetch(() => ({
                status: 200,
                body: { data: [null, s2("ArXiv"), s2("bioRxiv"), s2(42)] },
            }));
            expect(
                (await trySemanticScholar(preprint(title, "2021"))).venue,
            ).toBeUndefined();
            stubFetch(() => ({ status: 200, body: { data: [null, s2("ICML")] } }));
            expect((await trySemanticScholar(preprint(title, "2021"))).venue).toBe(
                "ICML",
            );
        });
    });

    describe("OpenAlex (replaces Unpaywall)", function () {
        it("finds the ICLR 2021 version of arXiv 2010.11929", async function () {
            const match = await tryOpenAlex(
                preprint(
                    "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale",
                    "2020",
                ),
            );
            expect(requests[0]).toMatch(/^https:\/\/api\.openalex\.org\/works\?/);
            expect(match.status).toBe(200);
            expect(match.venue).toBe("ICLR");
            expect(match.year).toBe("2021");
            expect(match.venueFull).toBe(
                "International Conference on Learning Representations",
            );
            expect(bibtexToObject(match.bibtex).booktitle).toBe("ICLR");
        });

        it("finds the journal version of a bioRxiv preprint (Cell 2019)", async function () {
            const match = await tryOpenAlex(
                preprint("Comprehensive integration of single cell data", "2018"),
            );
            expect(match.venue).toBe("Cell");
            expect(match.doi).toBe("10.1016/j.cell.2019.05.031");
            expect(match.note).toBe("Accepted @ Cell (2019) -- [openalex.org]");
            const bib = bibtexToObject(match.bibtex);
            expect(bib.journal).toBe("Cell");
            expect(bib.year).toBe("2019");
            expect(bib.citationKey).toBe("key2018");
        });

        it("works on a BibMatcher entry (a parsed .bib entry, its key kept)", async function () {
            const match = await tryOpenAlex({
                entryType: "article",
                citationKey: "stuart2018",
                title: "Comprehensive integration of single cell data",
                author: "Stuart, Tim",
                journal: "bioRxiv",
                year: "2018",
            });
            const bib = bibtexToObject(match.bibtex);
            expect(bib.citationKey).toBe("stuart2018");
            expect(bib.journal).toBe("Cell");
            expect(bib.doi).toBe("10.1016/j.cell.2019.05.031");
        });

        it("refuses a same-title work that is not a journal or conference paper", async function () {
            // the arXiv preprint and a 2025 book chapter share the title
            const match = await tryOpenAlex(
                preprint("Attention Is All You Need", "2017"),
            );
            expect(match).toEqual({ status: 200 });
        });

        it("refuses preprints, repositories and *rxiv, same title and year; skips malformed works", async function () {
            const title = "Robust Things";
            stubFetch(() => ({
                status: 200,
                body: {
                    results: [
                        null,
                        openAlexWork({
                            title,
                            year: 2021,
                            type: "preprint",
                            source: "J",
                        }),
                        openAlexWork({
                            title,
                            year: 2021,
                            source: "Zenodo",
                            sourceType: "repository",
                        }),
                        openAlexWork({ title, year: 2021, source: "bioRxiv" }),
                        {
                            display_name: title,
                            primary_location: { source: { display_name: 5 } },
                        },
                    ],
                },
            }));
            expect((await tryOpenAlex(preprint(title, "2021"))).venue).toBeUndefined();
            stubFetch(() => ({
                status: 200,
                body: {
                    results: [
                        null,
                        openAlexWork({ title, year: 2022, source: "Nature" }),
                    ],
                },
            }));
            expect((await tryOpenAlex(preprint(title, "2021"))).venue).toBe("Nature");
        });
    });

    describe("A preprint is never its own published version", function () {
        it("recognises preprint records: *rxiv venue, preprint DOI, preprint type", function () {
            for (const record of [
                { venue: "arXiv.org" },
                { venue: "bioRxiv" },
                { venue: "medRxiv (Cold Spring Harbor)" },
                { venue: "ChemRxiv" },
                { doi: "10.48550/arXiv.1706.03762" },
                { doi: "https://doi.org/10.1101/2022.07.20.500902" },
                { doi: "10.1101/460147" },
                { doi: "10.26434/chemrxiv-2021-abcde" },
                { type: "posted-content" },
                { type: "preprint" },
            ])
                expect([record, isPreprintRecord(record)]).toEqual([record, true]);
            for (const record of [
                {
                    venue: "Nature",
                    doi: "10.1038/nature14539",
                    type: "journal-article",
                },
                // Cold Spring Harbor's journals are publications
                { venue: "Genome Research", doi: "10.1101/gr.275777.121" },
                { venue: "NeurIPS", type: "proceedings-article" },
                {},
            ])
                expect([record, isPreprintRecord(record)]).toEqual([record, false]);
        });

        const title = "Language models of protein sequences at the scale of evolution";
        const doi = "10.1101/2022.07.20.500902";
        /** The bioRxiv entry of a preprint (BibMatcher: a parsed BibTeX entry) */
        const entry = {
            entryType: "article",
            citationKey: "lin2022language",
            title,
            journal: "bioRxiv",
            year: "2022",
            doi,
        };

        it("CrossRef: refuses posted-content and preprint DOIs, even with an event", async function () {
            const item = (extra) => ({
                title: [title],
                event: { name: "Some Event", start: { "date-parts": [[2022]] } },
                ...extra,
            });
            for (const extra of [{ type: "posted-content" }, { DOI: doi }]) {
                stubFetch(() => ({
                    status: 200,
                    body: { status: "ok", message: { items: [item(extra)] } },
                }));
                expect(await tryCrossRef(entry)).toEqual({ status: 200 });
            }
            stubFetch(() => ({
                status: 200,
                body: {
                    status: "ok",
                    message: {
                        items: [item({ type: "proceedings-article", DOI: "10.1/x.1" })],
                    },
                },
            }));
            expect((await tryCrossRef(entry)).venue).toBe("Some Event");
        });

        it("OpenAlex, Semantic Scholar, DBLP: refuse the preprint's own record", async function () {
            stubFetch(() => ({
                status: 200,
                body: {
                    results: [
                        {
                            ...openAlexWork({ title, year: 2022, source: "A Journal" }),
                            doi: `https://doi.org/${doi}`,
                        },
                    ],
                },
            }));
            expect(await tryOpenAlex(entry)).toEqual({ status: 200 });
            stubFetch(() => ({
                status: 200,
                body: { data: [{ title, venue: "medRxiv", year: 2022, authors: [] }] },
            }));
            expect((await trySemanticScholar(entry)).venue).toBeUndefined();
            stubFetch(() =>
                sparql(dblpRecord({ title, venue: "ChemRxiv", year: "2022" })),
            );
            expect(await tryDBLP(entry)).toEqual({ status: 200 });
        });

        it("Semantic Scholar: a preprint DOI needs a known journal or conference", async function () {
            const record = (extra) => ({
                title,
                year: 2022,
                authors: [],
                venue: "Cold Spring Harbor Laboratory",
                externalIds: { DOI: doi },
                ...extra,
            });
            stubFetch(() => ({ status: 200, body: { data: [record()] } }));
            expect(await trySemanticScholar(entry)).toEqual({ status: 200 });
            // a journal Semantic Scholar knows: the publication (its DOI not kept)
            stubFetch(() => ({
                status: 200,
                body: {
                    data: [
                        record({
                            venue: "Science",
                            publicationVenue: { name: "Science", type: "journal" },
                        }),
                    ],
                },
            }));
            const match = await trySemanticScholar(entry);
            expect(match.venue).toMatch(/^science$/i);
            expect(match.doi).toBeUndefined();
        });

        it("the published BibTeX drops the preprint's journal and DOI", function () {
            const bib = bibtexToObject(
                publishedBibtex(entry, {
                    venue: "Science",
                    year: 2023,
                    doi: "10.1126/x.1",
                }),
            );
            expect(bib.journal).toBe("Science");
            expect(bib.doi).toBe("10.1126/x.1");
            const noDoi = bibtexToObject(publishedBibtex(entry, { venue: "Science" }));
            expect(noDoi.doi).toBeUndefined();
            expect(noDoi.citationKey).toBe("lin2022language");
        });
    });

    describe("Titles and BibTeX", function () {
        const ARTICLE_PAIRS = [
            [
                "Open Materials 2024 (OMat24) Inorganic Materials Dataset and Models",
                "The Open Materials 2024 (OMat24) inorganic materials dataset and models",
            ],
            [
                "The Open Catalyst 2020 (OC20) Dataset and Community Challenges",
                "Open Catalyst 2020 (OC20) Dataset and Community Challenges",
            ],
            [
                "An Artificial Intelligence (AI) workflow for catalyst design and  optimization",
                "Artificial Intelligence (AI) Workflow for Catalyst Design and Optimization",
            ],
            [
                "High-throughput determination of Hubbard U and Hund J values for  transition metal oxides via linear response formalism",
                "High-throughput determination of Hubbard $U$ and Hund $J$ values for transition metal oxides via the linear response formalism",
            ],
        ];

        it("ignores the, and a leading a or an, in titles", async function () {
            for (const [a, b] of ARTICLE_PAIRS) {
                expect(titleKey(a)).toBe(titleKey(b));
                expect(titleKey(a)).not.toBe("");
            }
            // other words and tokens containing an article are kept
            expect(titleKey("Learning to Rank")).not.toBe(
                titleKey("Learning for Rank"),
            );
            expect(titleKey("AI")).toBe("ai");
            expect(titleKey("A100 GPUs")).toBe("a100gpus");
            expect(titleKey("The Anthem")).toBe("anthem");
            // a title made of articles only has an empty key
            expect(titleKey("The")).toBe("");
            expect(titleKey("A the")).toBe("");
            // a / an only count as the first word
            expect(titleKey("Vitamin A deficiency")).not.toBe(
                titleKey("Vitamin deficiency"),
            );
            expect(titleKey("Hepatitis A virus")).not.toBe(titleKey("Hepatitis virus"));
            expect(titleKey("Plan A vs Plan B")).toBe("planavsplanb");
            expect(titleKey("A Study of X")).toBe(titleKey("Study of X"));
            expect(titleKey("(An) Study")).toBe("study");
            expect(titleKey("Q&A")).not.toBe(titleKey("Q"));
            // accents fold
            expect(titleKey("García à la carte")).toBe(titleKey("Garcia a la carte"));
            expect(titleKey("García")).toBe("garcia");
        });

        it("matches titles that differ by an article, in OpenAlex and DBLP", async function () {
            for (const [a, b] of ARTICLE_PAIRS) {
                stubFetch((url) =>
                    url.includes("openalex")
                        ? {
                              status: 200,
                              body: {
                                  results: [
                                      openAlexWork({
                                          title: b,
                                          year: 2021,
                                          source: "Nature",
                                      }),
                                  ],
                              },
                          }
                        : url.includes("sparql")
                          ? sparql(
                                dblpRecord({ title: b, venue: "Nature", year: "2021" }),
                            )
                          : undefined,
                );
                expect((await tryOpenAlex(preprint(a, "2021"))).venue).toBe("Nature");
                expect((await tryDBLP(preprint(a, "2021"))).venue).toBe("Nature");
            }
        });

        it("matches nothing from a title made of articles", async function () {
            stubFetch(() => ({
                status: 200,
                body: {
                    results: [
                        openAlexWork({ title: "A", year: 2021, source: "Nature" }),
                    ],
                },
            }));
            expect(
                (await tryOpenAlex(preprint("The A", "2021"))).venue,
            ).toBeUndefined();
        });

        it("DBLP's query drops the articles server-side too", function () {
            const query = dblpQuery(ARTICLE_PAIRS[0][0]);
            expect(query).toContain(
                'REPLACE(REPLACE(LCASE(STR(?title)), "^\\\\W*(a|an)\\\\b|\\\\bthe\\\\b", " "), "[^a-z0-9]", "")',
            );
            expect(query).toContain(
                `= "${titleKey(ARTICLE_PAIRS[0][1])}")`.replace(/[^\x00-\x7f]/g, ""),
            );
            expect(query).toContain('ql:contains-word "materials inorganic dataset"');
        });

        it("compares titles across scripts and accents, never on an empty key", async function () {
            expect(titleKey("Gödel, Escher: Bach!")).toBe(
                titleKey("godel escher bach"),
            );
            expect(titleKey("深度学习 综述")).toBe("深度学习综述");
            expect(titleKey("Обзор")).toBe("обзор");
            // a punctuation-only title matches nothing
            stubFetch(() => ({
                status: 200,
                body: {
                    results: [
                        openAlexWork({ title: "?!", year: 2021, source: "Nature" }),
                    ],
                },
            }));
            expect((await tryOpenAlex(preprint("?!", "2021"))).venue).toBeUndefined();
            // nothing DBLP's index can look for: no match, without asking
            expect(await tryDBLP(preprint("?!", "2021"))).toEqual({ status: 200 });
            expect(requests.some((u) => u.includes("dblp"))).toBe(false);
        });

        it("escapes the inserted venue, keeps the entry's own escapes", function () {
            const paper = preprint("T\\&C {GAN}", "2020");
            for (const [venue, expected] of [
                ["AI & Society", "AI \\& Society"],
                ["Foo {Bar", "Foo \\{Bar"],
                ["Already \\& escaped", "Already \\& escaped"],
                ["50% #1 a_b", "50\\% \\#1 a\\_b"],
            ]) {
                const bib = bibtexToObject(
                    publishedBibtex(paper, { venue, year: 2021 }),
                );
                expect(bib.journal).toBe(expected);
                expect(bib.title).toBe("T\\&C {GAN}");
            }
        });

        it("keeps only real DOIs and a bibSource without { } \\ or line breaks", function () {
            expect(validDoi("10.1038/nature14539")).toBe("10.1038/nature14539");
            expect(validDoi(" https://doi.org/10.1145/3292500.3330701 ")).toBe(
                "10.1145/3292500.3330701",
            );
            for (const bad of [
                "10.1/x}, note = {pwned",
                "10.1234/a\nnote = {x}",
                "10.1234/a\\b",
                "10.12/short-registrant",
                "doi:10.1234/x",
                "",
                42,
                undefined,
            ])
                expect(validDoi(bad)).toBeUndefined();
            expect(bibSourceText("DBLP https://dblp.org/rec/x}\n@misc{evil,")).toBe(
                "DBLP https://dblp.org/rec/x @misc evil,",
            );
            const bibtex = publishedBibtex(preprint("A title", "2020"), {
                venue: "ICML",
                year: 2021,
                doi: "10.1/x}, note = {pwned",
                source: "OpenAlex W1},\n  note = {pwned\\",
            });
            const bib = bibtexToObject(bibtex);
            expect(bib.doi).toBeUndefined();
            expect(bib.note).toBeUndefined();
            expect(bib.bibSource).toBe("OpenAlex W1 , note = pwned");
        });

        it("drops a malformed DOI from every source's answer and BibTeX", async function () {
            const title = "Robust Things";
            const evil = "10.5555/x}, note = {pwned";
            // OpenAlex
            stubFetch(() => ({
                status: 200,
                body: {
                    results: [
                        {
                            ...openAlexWork({ title, year: 2021, source: "Nature" }),
                            doi: `https://doi.org/${evil}`,
                        },
                    ],
                },
            }));
            let match = await tryOpenAlex(preprint(title, "2021"));
            expect(match.venue).toBe("Nature");
            expect(match.doi).toBeUndefined();
            expect(match.bibtex).not.toMatch(/pwned/);
            // Semantic Scholar (also its URL in bibSource)
            stubFetch(() => ({
                status: 200,
                body: {
                    data: [
                        {
                            title,
                            year: 2021,
                            venue: "ICML",
                            authors: [{ name: "A B" }],
                            externalIds: { DOI: evil },
                            url: "https://s2/x}\n@misc{y,",
                        },
                    ],
                },
            }));
            match = await trySemanticScholar(preprint(title, "2021"));
            expect(match.venue).toBe("ICML");
            expect(match.doi).toBeUndefined();
            expect(match.bibtex).not.toMatch(/pwned|@misc\{y/);
            // DBLP (also its record URL, the source of a citation key)
            stubFetch(() =>
                sparql({
                    ...dblpRecord({
                        title,
                        venue: "ICML",
                        year: "2021",
                        rec: "conf/icml/X21},evil",
                    }),
                    doi: { value: `https://doi.org/${evil}` },
                }),
            );
            match = await tryDBLP(preprint(title, "2021"));
            expect(match.venue).toBe("ICML");
            expect(match.doi).toBeUndefined();
            expect(match.citationKey).toBeUndefined();
            expect(match.bibtex).not.toMatch(/pwned|\},evil/);
            // a valid DOI is kept
            stubFetch(() =>
                sparql({
                    ...dblpRecord({ title, venue: "ICML", year: "2021" }),
                    doi: { value: "https://doi.org/10.5555/3045390.3045467" },
                }),
            );
            match = await tryDBLP(preprint(title, "2021"));
            expect(match.doi).toBe("10.5555/3045390.3045467");
            expect(bibtexToObject(match.bibtex).doi).toBe("10.5555/3045390.3045467");
        });
    });

    describe("A paper's published version, service after service (findPublished)", function () {
        // each service's answer, by host: no match unless given
        const NO_MATCH = {
            "sparql.dblp.org": () => sparql(),
            "api.crossref.org": () => ({
                status: 200,
                body: { status: "ok", message: { items: [] } },
            }),
            "api.semanticscholar.org": () => ({ status: 200, body: { data: [] } }),
            "api.openalex.org": () => ({ status: 200, body: { results: [] } }),
        };
        const services = (answers = {}) =>
            stubFetch((url) => ({ ...NO_MATCH, ...answers })[new URL(url).host]());
        const asked = [];
        const onProvider = (name) => asked.push(name);
        beforeEach(() => (asked.length = 0));

        it("tells each service before asking it, and stops at the first match", async function () {
            // recorded: DBLP knows the NeurIPS version
            const first = await findPublished(
                preprint("Attention Is All You Need", "2017"),
                onProvider,
            );
            expect(first).toMatchObject({ source: "dblp.org", failed: [] });
            expect(first.match.venue).toBe("NeurIPS");
            expect(asked).toEqual(["dblp.org"]);
            expect(requests).toHaveLength(1);
            // only OpenAlex knows it
            asked.length = 0;
            const title = "Single cell integration";
            services({
                "api.openalex.org": () => ({
                    status: 200,
                    body: {
                        results: [openAlexWork({ title, year: 2019, source: "Cell" })],
                    },
                }),
            });
            const last = await findPublished(preprint(title, "2018"), onProvider);
            expect(last).toMatchObject({ source: "openalex.org", failed: [] });
            expect(last.match.venue).toBe("Cell");
            expect(asked).toEqual([
                "dblp.org",
                "crossref.org",
                "semanticscholar.org",
                "openalex.org",
            ]);
        });

        it("answers no match when every service answered without one", async function () {
            services();
            const result = await findPublished(preprint("Nothing like it", "2020"));
            expect(result).toEqual({ failed: [] });
            expect(requests).toHaveLength(4);
            // a title DBLP cannot look for: not asked, not a failure
            requests.length = 0;
            expect(await findPublished(preprint("深度学习", "2020"))).toEqual({
                failed: [],
            });
            expect(requests).toHaveLength(3);
        });

        it("names the services that failed (429, no answer, timeout, error status), apart from no match", async function () {
            this.timeout(6000); // DBLP's 429 is tried once more, 1.5 s later
            services({
                "sparql.dblp.org": () => ({ status: 429, body: "" }),
                "api.crossref.org": () => {
                    throw new DOMException("The operation timed out.", "TimeoutError");
                },
                "api.semanticscholar.org": () => {
                    throw new TypeError("Failed to fetch");
                },
                "api.openalex.org": () => ({ status: 503, body: "" }),
            });
            const result = await findPublished(preprint("Some title", "2020"));
            expect(result).toEqual({
                failed: [
                    "dblp.org",
                    "crossref.org",
                    "semanticscholar.org",
                    "openalex.org",
                ],
            });
            // a failure before the match is reported with it
            const title = "Found later";
            services({
                "sparql.dblp.org": () => {
                    throw new TypeError("Failed to fetch");
                },
                "api.semanticscholar.org": () => ({
                    status: 200,
                    body: {
                        data: [
                            {
                                title,
                                year: 2021,
                                venue: "ICML",
                                url: "https://www.semanticscholar.org/paper/1",
                            },
                        ],
                    },
                }),
            });
            const found = await findPublished(preprint(title, "2021"));
            expect(found).toMatchObject({
                source: "semanticscholar.org",
                failed: ["dblp.org"],
            });
            expect(found.match.venue).toBe("ICML");
        });

        it("gives a paper FIND_TIMEOUT in all: the service being asked then, and those left, failed", async function () {
            expect(FIND_TIMEOUT).toBe(30000);
            // a service that never answers (its own deadline is not reached here)
            globalThis.fetch = async (url) => {
                requests.push(url);
                return new Promise(() => {});
            };
            const started = Date.now();
            const paper = preprint("Some title", "2020");
            const result = await findPublished(paper, onProvider, { timeout: 200 });
            expect(Date.now() - started).toBeLessThan(2000);
            expect(result).toEqual({ failed: PUBLISHED_SERVICES });
            expect(asked).toEqual(["dblp.org"]);
            expect(requests).toHaveLength(1);
        });

        it("asks no other service once stopped (the one asked is awaited), and says so", async function () {
            services();
            const stopper = new AbortController();
            const result = await findPublished(
                preprint("Some title", "2020"),
                (name) => {
                    asked.push(name);
                    stopper.abort();
                },
                { signal: stopper.signal },
            );
            expect(result).toEqual({ failed: [], stopped: true });
            expect(asked).toEqual(["dblp.org"]);
            expect(requests).toHaveLength(1);
            // stopped before it starts: nothing asked
            expect(
                await findPublished(preprint("Some title", "2020"), onProvider, {
                    signal: stopper.signal,
                }),
            ).toEqual({ failed: [], stopped: true });
            expect(requests).toHaveLength(1);
        });

        it("writes what accepting a published version writes: a note and a DOI only where there is none, the year when it differs", function () {
            const match = {
                venue: "NeurIPS",
                venueFull: "Neural Information Processing Systems",
                year: "2017",
                note: "Accepted @ NeurIPS 2017 -- [dblp.org]",
                bibtex: "@inproceedings{a, title={T}}",
                doi: "10.5555/3295222.3295349",
                status: 200,
            };
            expect(publishedFields(preprint("T", "2016"), match)).toEqual({
                venue: "NeurIPS",
                venueFull: "Neural Information Processing Systems",
                year: "2017",
                note: "Accepted @ NeurIPS 2017 -- [dblp.org]",
                bibtex: "@inproceedings{a, title={T}}",
                doi: "10.5555/3295222.3295349",
            });
            const paper = { ...preprint("T", "2017"), note: "mine", doi: "10.1/mine" };
            expect(
                publishedFields(paper, { ...match, venueFull: undefined, doi: "x" }),
            ).toEqual({ venue: "NeurIPS", bibtex: "@inproceedings{a, title={T}}" });
        });

        it("looks for papers with no venue yet, never a website's", function () {
            expect(isUnpublished({ source: "arxiv", venue: "" })).toBe(true);
            expect(isUnpublished({ source: "arxiv", venue: "NeurIPS" })).toBe(false);
            expect(isUnpublished({ source: "website", venue: "" })).toBe(false);
        });
    });

    it("encodes titles with & ? # in every request", async function () {
        const title = "Q&A: what? #1 results";
        stubFetch(() => ({ status: 200, body: {} }));
        const paper = preprint(title, "2020");
        await tryCrossRef(paper);
        await trySemanticScholar(paper);
        await tryOpenAlex(paper);
        await tryDBLP(paper);
        const params = requests.map((url) => [...new URL(url).searchParams.entries()]);
        expect(params[0]).toContainEqual(["query.title", title]);
        expect(params[1]).toContainEqual(["query", title]);
        expect(params[2]).toContainEqual(["filter", `title.search:${title}`]);
        expect(params[3][0][1]).toContain('"qawhat1results"');
    });
});
