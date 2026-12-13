// fullMemory (the Memory in a tab): the table and its sort headers, tag clicks, bulk select
// and bulk actions through the background queue, the details drawer (900 to 1200px), the
// popup's rows below 900px, the live refresh (selection kept, held while editing), the
// papers agents added (badge, sidebar filter, Agent section, Mark as reviewed), and the
// published versions of unpublished papers (Find published version(s), Unpublished filter),
// and the possible duplicates (Merge, Not duplicates, Merge all).

import { expect } from "expect";
import fs from "node:fs";
import os from "node:os";
import path, { basename } from "node:path";
import { findExtensionId, makeBrowser, getPMURLs } from "./browser.js";
import { loadConfig, sleep, root, readJSON, indent } from "./utilsForTests.js";

const { keepOpen, headless } = loadConfig();
console.log(`\n${basename(import.meta.url)} args:`);
console.log("  keepOpen :", keepOpen);
console.log("  headless :", headless);

const CG = "Arxiv-1703.10593"; // 2017
const JMLR = "JMLR-2012_bergstra12a"; // 2012
const RSC = "RSC-DigitalDiscovery_d2dd00066k"; // 2022

describe("Test PaperMemory fullMemory page", function () {
    let browser, pmURLs, testData, page;
    // the matching services' answers for this test (answerServices): Semantic Scholar and
    // OpenAlex are asked by the service worker, not by the page
    let current = null;
    this.timeout(60000);
    this.slow(20000);

    before(async function () {
        browser = await makeBrowser(headless);
        const extensionId = await findExtensionId(browser);
        if (!extensionId) throw new Error("Extension ID not found");
        pmURLs = getPMURLs(extensionId);
        testData = readJSON(`${root}/test/data/3-papers-memory.json`);
        testData[CG].tags = ["gan", "vision"];
        testData[JMLR].tags = ["optimization"];
        // Semantic Scholar's and OpenAlex's requests come from the service worker: answer
        // them here
        const worker = await browser.waitForTarget(
            (t) => t.type() === "service_worker",
        );
        const workerCdp = await worker.createCDPSession();
        await workerCdp.send("Fetch.enable", {
            patterns: [
                { urlPattern: "https://api.semanticscholar.org/*" },
                { urlPattern: "https://api.openalex.org/*" },
            ],
        });
        workerCdp.on("Fetch.requestPaused", (e) => {
            const url = e.request.url;
            const host = new URL(url).host;
            current?.asked.push(url);
            const answer =
                current?.answers[host] ?? current?.recorded[url] ?? NO_MATCH[host];
            // a function answer gets the request; only abort() exists here
            if (typeof answer === "function") {
                const abort = () =>
                    workerCdp
                        .send("Fetch.failRequest", {
                            requestId: e.requestId,
                            errorReason: "Failed",
                        })
                        .catch(() => {});
                return answer({ abort });
            }
            const body =
                typeof answer.body === "string"
                    ? answer.body
                    : JSON.stringify(answer.body);
            workerCdp
                .send("Fetch.fulfillRequest", {
                    requestId: e.requestId,
                    responseCode: answer.status ?? 200,
                    responseHeaders: [
                        { name: "content-type", value: "application/json" },
                        { name: "access-control-allow-origin", value: "*" },
                    ],
                    body: Buffer.from(body).toString("base64"),
                })
                .catch(() => {});
        });
    });

    after(async function () {
        if (browser && !keepOpen) await browser.close();
    });

    afterEach(async function () {
        current = null;
        await page?.close();
        page = null;
    });

    /** fullMemory at this width, with the test Memory */
    const open = async (width, data = testData) => {
        page = await browser.newPage();
        await page.setViewport({ width, height: 900 });
        await page.goto(pmURLs.popupURL, { waitUntil: "networkidle0" });
        await page.evaluate(async (data) => {
            await PMDebug.data.setStorage("papers", data);
            await PMDebug.data.setStorage("papersRevision", 0);
        }, data);
        await page.goto(pmURLs.fullMemoryURL, { waitUntil: "networkidle0" });
        await page.waitForFunction(() => window.__pmFullMemoryReady === true);
        console.log(indent(2) + `fullMemory open at ${width}px`);
    };
    const row = (id) => `tr[data-id="${id}"]`;
    const rowIds = () =>
        page.$$eval("#m-tbody tr", (trs) => trs.map((tr) => tr.dataset.id));
    const stored = () =>
        page.evaluate(
            () =>
                new Promise((resolve) =>
                    chrome.storage.local.get(["papers", "papersRevision"], resolve),
                ),
        );
    /** A write made elsewhere (another page): a paper's field, straight to storage */
    const writeElsewhere = (id, fields) =>
        page.evaluate(
            ([id, fields]) =>
                new Promise((resolve) =>
                    chrome.storage.local.get("papers", ({ papers }) => {
                        Object.assign(papers[id], fields);
                        chrome.storage.local.set({ papers }, resolve);
                    }),
                ),
            [id, fields],
        );

    it("should render the table and sort it from the headers", async function () {
        await open(1440);
        expect((await rowIds()).length).toBe(3);
        expect(await page.$eval("#memory-table", (el) => el.children.length)).toBe(0);
        // Year: newest first, then oldest first
        await page.click('.m-sort[data-sort="year"]');
        expect(await rowIds()).toEqual([RSC, CG, JMLR]);
        expect(
            await page.$eval('.m-sort[data-sort="year"]', (b) =>
                b.closest("th").getAttribute("aria-sort"),
            ),
        ).toBe("descending");
        await page.click('.m-sort[data-sort="year"]');
        expect(await rowIds()).toEqual([JMLR, CG, RSC]);
        // Title: A to Z
        await page.click('.m-sort[data-sort="title"]');
        expect(await rowIds()).toEqual([JMLR, RSC, CG]);
        expect(
            await page.$eval('.m-sort[data-sort="title"]', (b) =>
                b.closest("th").getAttribute("aria-sort"),
            ),
        ).toBe("ascending");
        // the detail pane shows the current paper
        await page.click(`${row(CG)} .m-t`);
        expect(
            await page.$eval("#m-detail .m-d-title", (el) => el.textContent),
        ).toMatch(/^Unpaired Image-to-Image/);
    });

    it("should replace the search with a single tag pill when a table tag is clicked", async function () {
        await open(1440);
        await page.type("#memory-search", "random");
        await sleep(300);
        await page.click(`${row(JMLR)} .pm-tg`);
        const after = await page.evaluate(() => ({
            filters: PMDebug.config.state.memoryFilters,
            text: document.getElementById("memory-search").value,
            pills: document.querySelectorAll("#memory-pills .pm-chip").length,
        }));
        expect(after).toEqual({
            filters: [{ type: "tag", value: "optimization" }],
            text: "",
            pills: 1,
        });
        expect(await rowIds()).toEqual([JMLR]);
    });

    it("should select papers and add a tag to them in one queued operation", async function () {
        await open(1440);
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(RSC)} .m-select`);
        expect(await page.$eval("#m-bulk", (el) => el.hidden)).toBe(false);
        expect(await page.$eval("#m-bulk-count", (el) => el.textContent)).toBe(
            "2 selected",
        );
        expect(await page.$eval("#m-select-all", (el) => el.indeterminate)).toBe(true);
        const before = (await stored()).papersRevision;
        await page.click('[data-bulk="tag"]');
        await page.waitForSelector("#o-dialog[open] .pm-tagin");
        await sleep(100);
        await page.keyboard.type("to-read");
        await page.keyboard.press("Enter"); // the chip
        await page.keyboard.press("Enter"); // empty field: Add tags
        await page.waitForFunction(() => !document.getElementById("o-dialog").open);
        await page.waitForFunction(
            (id) =>
                document
                    .querySelector(`tr[data-id="${id}"] .m-tags`)
                    .textContent.includes("to-read"),
            {},
            RSC,
        );
        const { papers, papersRevision } = await stored();
        expect(papers[CG].tags).toEqual(["gan", "to-read", "vision"]);
        expect(papers[RSC].tags).toEqual(["to-read"]);
        expect(papers[JMLR].tags).toEqual(["optimization"]);
        expect(papersRevision).toBe(before + 1); // one write: a single batch
        // the selection survives the redraw
        expect(await page.$$eval("#m-tbody tr.is-selected", (trs) => trs.length)).toBe(
            2,
        );
    });

    it("should delete the selected papers after a confirmation, in one queued operation", async function () {
        await open(1440);
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(JMLR)} .m-select`);
        const before = (await stored()).papersRevision;
        await page.click('[data-bulk="delete"]');
        await page.waitForSelector("#o-dialog[open]");
        expect(await page.$eval("#o-dialog-title", (el) => el.textContent)).toBe(
            "Delete 2 papers?",
        );
        // Cancel keeps them
        await page.click('#o-dialog-foot button[value=""]');
        expect(Object.keys((await stored()).papers)).toContain(CG);
        await page.click('[data-bulk="delete"]');
        await page.waitForSelector("#o-dialog[open]");
        await page.click('#o-dialog-foot button[value="ok"]');
        await page.waitForFunction(
            () => document.querySelectorAll("#m-tbody tr").length === 1,
        );
        const { papers, papersRevision } = await stored();
        expect(papers[CG]).toBeUndefined();
        expect(papers[JMLR]).toBeUndefined();
        expect(papers[RSC]).toBeDefined();
        expect(papersRevision).toBe(before + 1);
        expect(await page.$eval("#m-bulk", (el) => el.hidden)).toBe(true);
    });

    it("should open and close the details drawer at 1024px", async function () {
        await open(1024);
        const paneShown = () =>
            page.$eval("#m-detail", (el) => getComputedStyle(el).display !== "none");
        expect(await paneShown()).toBe(false);
        expect(
            await page.$eval(
                ".m-table th.c-visits",
                (el) => getComputedStyle(el).display,
            ),
        ).toBe("none");
        await page.focus(row(CG));
        await page.keyboard.press("d");
        expect(await paneShown()).toBe(true);
        expect(
            await page.$eval("#m-detail .m-d-title", (el) => el.textContent),
        ).toMatch(/^Unpaired/);
        await page.click("#m-detail .m-d-close");
        expect(await paneShown()).toBe(false);
        // the row's ⓘ, then d closes it again
        await page.click(`${row(JMLR)} .m-details`);
        expect(await paneShown()).toBe(true);
        expect(
            await page.$eval("#m-detail .m-d-title", (el) => el.textContent),
        ).toMatch(/^Random Search/);
        await page.focus(row(JMLR));
        await page.keyboard.press("d");
        expect(await paneShown()).toBe(false);
    });

    it("should show the popup's rows below 900px, without table or bulk select", async function () {
        await open(800);
        expect(
            await page.$$eval("#memory-table .memory-container", (els) => els.length),
        ).toBe(3);
        expect(await page.$eval("#m-tbody", (el) => el.children.length)).toBe(0);
        const hidden = await page.evaluate(() =>
            ["m-tablecard", "m-bulk", "m-detail"].map(
                (id) => getComputedStyle(document.getElementById(id)).display,
            ),
        );
        expect(hidden).toEqual(["none", "none", "none"]);
        // the popup's keys on the focused row
        await page.focus(`#memory-container--${CG.replace(".", "\\.")}`);
        await page.keyboard.press("d");
        expect(
            await page.$$eval("#memory-table .pm-info-pop", (els) => els.length),
        ).toBe(1);
    });

    it("should follow a change made elsewhere and keep the selection and the focused row", async function () {
        await open(1440);
        await page.click(`${row(RSC)} .m-select`);
        await page.focus(row(JMLR));
        await writeElsewhere(CG, { title: "A title changed elsewhere" });
        await page.waitForFunction(
            (sel) =>
                document.querySelector(sel).textContent.includes("changed elsewhere"),
            {},
            `${row(CG)} .m-t`,
        );
        expect(
            await page.$$eval("#m-tbody tr.is-selected", (trs) =>
                trs.map((t) => t.dataset.id),
            ),
        ).toEqual([RSC]);
        expect(await page.evaluate(() => document.activeElement.dataset.id)).toBe(JMLR);
    });

    it("should hold a redraw while the pane's edit form is open, then apply it", async function () {
        await open(1440);
        await page.focus(row(CG));
        await page.keyboard.press("e");
        await page.waitForSelector("#m-detail .pm-edit");
        await writeElsewhere(JMLR, { title: "Held until the form closes" });
        await sleep(500);
        expect(await page.$eval(`${row(JMLR)} .m-t`, (el) => el.textContent)).toBe(
            "Random Search for Hyper-Parameter Optimization",
        );
        await page.keyboard.down("Control");
        await page.keyboard.press("Enter");
        await page.keyboard.up("Control");
        await page.waitForFunction(() => !document.querySelector("#m-detail .pm-edit"));
        await page.waitForFunction(
            (sel) =>
                document.querySelector(sel).textContent ===
                "Held until the form closes",
            {},
            `${row(JMLR)} .m-t`,
        );
    });

    for (const width of [1440, 1024]) {
        it(`should move from row to row with Tab at ${width}px (row controls skipped)`, async function () {
            await open(width);
            const ids = await rowIds();
            await page.focus(row(ids[0]));
            for (const id of ids.slice(1)) {
                await page.keyboard.press("Tab");
                expect(
                    await page.evaluate(() => ({
                        tag: document.activeElement.tagName,
                        id: document.activeElement.dataset.id,
                    })),
                ).toEqual({ tag: "TR", id });
            }
        });
    }

    it("should hold a redraw while a row's edit form is open below 900px, then apply it", async function () {
        await open(800);
        const cg = `#memory-container--${CG.replace(".", "\\.")}`;
        await page.focus(cg);
        await page.keyboard.press("e");
        await page.waitForSelector(`${cg}.is-edit`);
        await writeElsewhere(JMLR, { title: "Held by the row form" });
        await sleep(500);
        expect(
            await page.$eval(
                `#memory-container--${JMLR} .pm-item-title`,
                (el) => el.textContent,
            ),
        ).toBe("Random Search for Hyper-Parameter Optimization");
        expect(await page.$eval(cg, (el) => el.classList.contains("is-edit"))).toBe(
            true,
        );
        await page.keyboard.down("Control");
        await page.keyboard.press("Enter");
        await page.keyboard.up("Control");
        await page.waitForFunction(
            (sel) =>
                document.querySelector(sel)?.textContent === "Held by the row form",
            { timeout: 3000 },
            `#memory-container--${JMLR} .pm-item-title`,
        );
    });

    it("should delete the selected papers when one of them was deleted elsewhere meanwhile", async function () {
        await open(1440);
        await page.evaluate(() => {
            window.__errs = [];
            addEventListener("error", (e) => window.__errs.push(e.message));
            addEventListener("unhandledrejection", (e) =>
                window.__errs.push(String(e.reason)),
            );
        });
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(JMLR)} .m-select`);
        await page.click('[data-bulk="delete"]');
        await page.waitForSelector("#o-dialog[open]");
        await page.evaluate(
            (id) =>
                new Promise((resolve) =>
                    chrome.storage.local.get("papers", ({ papers }) => {
                        delete papers[id];
                        chrome.storage.local.set({ papers }, resolve);
                    }),
                ),
            JMLR,
        );
        await sleep(200);
        await page.click('#o-dialog-foot button[value="ok"]');
        await page.waitForFunction(
            () => document.querySelectorAll("#m-tbody tr").length === 1,
        );
        const { papers } = await stored();
        expect(Object.keys(papers).filter((k) => !k.startsWith("__"))).toEqual([RSC]);
        expect(await page.evaluate(() => window.__errs)).toEqual([]);
        expect(
            await page.$eval("#popup-feedback-copied span", (el) => el.textContent),
        ).toBe("1 paper deleted");
    });

    it("should sort again when a change made elsewhere moves a paper", async function () {
        await open(1440);
        await page.click('.m-sort[data-sort="title"]'); // A to Z
        expect(await rowIds()).toEqual([JMLR, RSC, CG]);
        await writeElsewhere(CG, { title: "Aaa: now the first title" });
        await page.waitForFunction(
            (id) => document.querySelector("#m-tbody tr")?.dataset.id === id,
            { timeout: 3000 },
            CG,
        );
        expect(await rowIds()).toEqual([CG, JMLR, RSC]);
    });

    it("should change the layout only once the pane's edit form is saved", async function () {
        await open(1440);
        const layout = () => page.evaluate(() => document.body.dataset.layout);
        await page.focus(row(CG));
        await page.keyboard.press("e");
        await page.waitForSelector("#m-detail .pm-edit");
        // the background refuses every Memory write
        await page.evaluate(() => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, cb) =>
                msg?.type === "memory" && window.__refuse
                    ? cb({ ok: false, error: "refused by the test" })
                    : send(msg, cb);
            window.__refuse = true;
        });
        await page.$eval("#m-detail .form-note-textarea", (el) => (el.value = ""));
        await page.type("#m-detail .form-note-textarea", "Not lost");
        await page.setViewport({ width: 800, height: 900 });
        await sleep(600);
        // not saved: the form and its text stay, in view, in the wide layout
        expect(await layout()).toBe("wide");
        expect(
            await page.$eval("#m-detail .form-note-textarea", (el) => [
                el.value,
                el.offsetParent !== null,
            ]),
        ).toEqual(["Not lost", true]);
        // the next save works: the form closes, then the layout changes
        await page.evaluate(() => (window.__refuse = false));
        await page.click("#m-detail .memory-edit-done");
        await page.waitForFunction(() => document.body.dataset.layout === "narrow", {
            timeout: 3000,
        });
        expect((await stored()).papers[CG].note).toBe("Not lost");
        expect(
            await page.$$eval("#memory-table .memory-container", (els) => els.length),
        ).toBe(3);
    });

    it("should say how many papers Copy BibTeX left out (no readable BibTeX)", async function () {
        testData[RSC].bibtex = "";
        try {
            await open(1440);
        } finally {
            testData[RSC].bibtex = readJSON(`${root}/test/data/3-papers-memory.json`)[
                RSC
            ].bibtex;
        }
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(RSC)} .m-select`);
        await page.click('[data-bulk="copy"]');
        expect(
            await page.$eval("#popup-feedback-copied span", (el) => el.textContent),
        ).toBe("BibTeX of 1 paper copied · 1 paper left out (no readable BibTeX)");
    });

    it("should save a row's edit form before a search draws the rows again (below 900px)", async function () {
        await open(800);
        const cg = `#memory-container--${CG.replace(".", "\\.")}`;
        await page.focus(cg);
        await page.keyboard.press("e");
        await page.waitForSelector(`${cg}.is-edit`);
        await page.$eval(`${cg} .form-note-textarea`, (el) => (el.value = ""));
        await page.type(`${cg} .form-note-textarea`, "Kept through the search");
        await page.type("#memory-search", "random");
        await page.waitForFunction(
            () =>
                document.querySelectorAll("#memory-table .memory-container").length ===
                    1 && !document.querySelector("#memory-table .pm-edit"),
            { timeout: 3000 },
        );
        expect(await page.evaluate(() => PMDebug.memory.openEditors.size)).toBe(0);
        expect(
            await page.evaluate(() => [
                document.activeElement.id,
                document.getElementById("memory-search").value,
            ]),
        ).toEqual(["memory-search", "random"]);
        expect((await stored()).papers[CG].note).toBe("Kept through the search");
        // a change made elsewhere is not held forever
        await writeElsewhere(JMLR, { title: "Random: applied after the search" });
        await page.waitForFunction(
            (id) =>
                document.querySelector(`#memory-container--${id} .pm-item-title`)
                    ?.textContent === "Random: applied after the search",
            { timeout: 3000 },
            JMLR,
        );
    });

    it("should keep the loaded rows, the scroll and the focused row after a sync (below 900px)", async function () {
        const data = structuredClone(testData);
        for (let i = 0; i < 60; i++)
            data[`JMLR-test-${i}`] = {
                ...data[JMLR],
                id: `JMLR-test-${i}`,
                title: `Copy ${i} of a paper`,
                lastOpenDate: new Date(Date.UTC(2020, 0, 1, 0, i)).toJSON(),
            };
        await open(800, data);
        const count = () =>
            page.$$eval("#memory-table .memory-container", (els) => els.length);
        expect(await count()).toBe(50);
        await page.evaluate(() => PMDebug.memory.loadMoreMemoryItems());
        expect(await count()).toBe(63);
        const target = await page.evaluate(() => {
            const rows = document.querySelectorAll("#memory-table .memory-container");
            const row = rows[55];
            row.scrollIntoView({ block: "center" });
            row.focus({ preventScroll: true });
            return row.id;
        });
        const say = (detail) =>
            page.evaluate(
                (detail) =>
                    document.dispatchEvent(
                        new CustomEvent("pm-sync-status", { detail }),
                    ),
                detail,
            );
        // the status line ("Syncing…") is above the rows from the start of a sync
        await say("syncing");
        await sleep(100);
        const top = await page.evaluate(() => window.scrollY);
        expect(top).toBeGreaterThan(0);
        await say("synced");
        await sleep(300);
        expect(await count()).toBe(63);
        expect(await page.evaluate(() => document.activeElement.id)).toBe(target);
        expect(await page.evaluate(() => window.scrollY)).toBe(top);
    });

    // an agent's Provenance (agentOps.js makeProvenance; noon UTC: the same day from UTC-12
    // to UTC+11), and another agent's, released by the user (memoryQueue.js)
    const AGENT = {
        clientId: "client-1",
        clientName: "Claude Code",
        sessionHash: "s".repeat(64),
        projectHash: "h".repeat(64),
        projectLabel: "GAN survey",
        addedAt: "2026-11-20T12:00:00.000Z",
        reason: "The CycleGAN baseline",
    };
    const RELEASED = {
        clientName: "Codex",
        addedAt: "2026-11-12T12:00:00.000Z",
        reason: "A random search baseline",
        releasedAt: "2026-11-13T12:00:00.000Z",
    };
    /** The test Memory: CG added by an agent (not reviewed yet), JMLR by another (reviewed) */
    const withAgents = (provenance = AGENT) => {
        const data = structuredClone(testData);
        data[CG].provenance = provenance;
        data[JMLR].provenance = RELEASED;
        return data;
    };
    const cgRow = `#memory-container--${CG.replace(".", "\\.")}`;
    const badge = (sel) =>
        page.$eval(sel, (el) => ({
            role: el.getAttribute("role"),
            label: el.getAttribute("aria-label"),
            tip: el.dataset.tip,
            released: el.classList.contains("is-released"),
        }));
    const tooltip = () =>
        page.waitForFunction(
            () => document.querySelector(".pm-tip-float:not([hidden])")?.textContent,
        );

    it("should mark the papers agents added, quieter once reviewed, and release none by showing them", async function () {
        await open(1440, withAgents());
        const before = await stored();
        const added = "Added by Claude Code for project GAN survey on 20 Nov 2026";
        const reviewed = "Added by Codex on 12 Nov 2026";
        expect(await badge(`${row(CG)} .pm-agent`)).toEqual({
            role: "img",
            label: added,
            tip: added,
            released: false,
        });
        expect(await badge(`${row(JMLR)} .pm-agent`)).toEqual({
            role: "img",
            label: reviewed,
            tip: reviewed,
            released: true,
        });
        expect(await page.$(`${row(RSC)} .pm-agent`)).toBeNull();
        await page.hover(`${row(CG)} .pm-agent`);
        expect(await (await tooltip()).jsonValue()).toBe(added);
        // its details, then the popup's rows below 900px
        await page.click(`${row(CG)} .m-t`);
        await page.setViewport({ width: 800, height: 900 });
        await page.waitForSelector(`${cgRow} .pm-agent`);
        expect(await badge(`${cgRow} .pm-agent`)).toMatchObject({ label: added });
        expect(await badge(`#memory-container--${JMLR} .pm-agent`)).toMatchObject({
            label: reviewed,
            released: true,
        });
        expect(await page.$(`#memory-container--${RSC} .pm-agent`)).toBeNull();
        // shown, hovered, current: still not reviewed, nothing written
        const after = await stored();
        expect(after.papers[CG].provenance).toEqual(AGENT);
        expect(after.papers[JMLR].provenance).toEqual(RELEASED);
        expect(after.papersRevision).toBe(before.papersRevision);
    });

    it("should show an agent's name and Project label as text, without invisible or bidi characters", async function () {
        await open(
            1440,
            withAgents({
                ...AGENT,
                clientName: 'Claude‮​ Code<img src=x onerror="window.__pwned = 1">',
                projectLabel: "⁧GAN</span><b>survey</b>⁩",
            }),
        );
        const label =
            'Added by Claude Code<img src=x onerror="window.__pwned = 1"> for project GAN</span><b>survey</b> on 20 Nov 2026';
        /** Elements in the rows that are not ours, the badge's children (its icon), pwned */
        const markup = (sel) =>
            page.evaluate(
                (sel) => [
                    document.querySelectorAll(
                        "#m-tbody img, #m-tbody b, #memory-table img, #memory-table b",
                    ).length,
                    [...document.querySelector(sel).children].map((el) => el.tagName),
                    "__pwned" in window,
                ],
                sel,
            );
        expect(await badge(`${row(CG)} .pm-agent`)).toMatchObject({
            label,
            tip: label,
        });
        expect(await markup(`${row(CG)} .pm-agent`)).toEqual([0, ["svg"], false]);
        await page.setViewport({ width: 800, height: 900 });
        await page.waitForSelector(`${cgRow} .pm-agent`);
        expect(await badge(`${cgRow} .pm-agent`)).toMatchObject({ label, tip: label });
        expect(await markup(`${cgRow} .pm-agent`)).toEqual([0, ["svg"], false]);
        await page.hover(`${cgRow} .pm-agent`);
        expect(await (await tooltip()).jsonValue()).toBe(label);
    });

    it("should filter the papers agents added, and those not reviewed yet, with the tag filters and the search", async function () {
        // no paper added by an agent: no agent filter
        await open(1440);
        expect(await page.$eval("#m-agents", (el) => el.hidden)).toBe(true);
        await page.close();
        await open(1440, withAgents());
        const filters = () => page.evaluate(() => PMDebug.config.state.memoryFilters);
        const sidebar = () =>
            page.evaluate(() =>
                ["m-all", "m-agents", "m-unreviewed"].map(
                    (id) =>
                        `${document.getElementById(id).getAttribute("aria-current")} ${document.getElementById(id).textContent}`,
                ),
            );
        const pills = () =>
            page.$$eval("#memory-pills .pm-chip", (chips) =>
                chips.map((c) => c.textContent),
            );
        expect(await sidebar()).toEqual([
            "true All papers3",
            "false Added by an agent2",
            "false Not reviewed yet1",
        ]);
        await page.click("#m-agents");
        expect(await rowIds()).toEqual([JMLR, CG]);
        expect(await pills()).toEqual(["Added by an agent"]);
        // one agent filter at a time: Not reviewed yet replaces it
        await page.click("#m-unreviewed");
        expect(await rowIds()).toEqual([CG]);
        expect(await filters()).toEqual([{ type: "agent", value: "unreviewed" }]);
        expect(await pills()).toEqual(["Not reviewed yet"]);
        expect(await sidebar()).toEqual([
            "false All papers3",
            "false Added by an agent2",
            "true Not reviewed yet1",
        ]);
        // with a tag filter: the reviewed paper's tag, then every agent's paper again
        await page.click('#m-taglist .m-tag[data-tag="optimization"]');
        expect(await rowIds()).toEqual([]);
        await page.click("#m-agents");
        expect(await rowIds()).toEqual([JMLR]);
        expect(await filters()).toEqual([
            { type: "tag", value: "optimization" },
            { type: "agent", value: "" },
        ]);
        // with the search text
        await page.click('#m-taglist .m-tag[data-tag="optimization"]');
        await page.type("#memory-search", "unpaired");
        await page.waitForFunction(
            () => document.querySelectorAll("#m-tbody tr").length === 1,
        );
        expect(await rowIds()).toEqual([CG]);
        // the active one again turns it off; All papers clears every filter
        await page.click("#m-agents");
        expect(await filters()).toEqual([]);
        await page.click("#m-unreviewed");
        await page.click("#m-all");
        expect(await filters()).toEqual([]);
        expect(await rowIds()).toEqual([RSC, JMLR, CG]);
    });

    /** The test Memory with 10 tags (2 Project tags); CG added by an agent */
    const withTags = () => {
        const data = withAgents();
        data[CG].tags = ["gan", "proj-gan-survey", "review", "vision", "zebra"];
        data[JMLR].tags = ["baselines", "optimization", "review"];
        data[RSC].tags = ["microscopy", "proj-thesis", "review", "to-read", "vision"];
        return data;
    };
    /** The Remove tags dialog: its groups' rows (visible ones), what the button says */
    const untagDialog = () =>
        page.evaluate(() => ({
            title: document.getElementById("o-dialog-title").textContent,
            groups: [...document.querySelectorAll("#o-dialog .m-untag-group")].map(
                (g) => [
                    g.getAttribute("aria-label"),
                    [...g.querySelectorAll(".m-untag-row")]
                        .filter((row) => !row.hidden)
                        .map((row) => row.textContent),
                ],
            ),
            checked: document.querySelectorAll("#o-dialog input:checked").length,
            none: !document.querySelector("#o-dialog .m-tag-none").hidden,
            remove: (({ textContent, disabled }) => [textContent, disabled])(
                document.querySelector('#o-dialog-foot [value="remove"]'),
            ),
        }));
    /** The Memory operations this page sends from now on */
    const recordOps = () =>
        page.evaluate(() => {
            window.__ops = [];
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, cb) => {
                if (msg?.type === "memory") window.__ops.push(msg.op);
                return send(msg, cb);
            };
        });
    const toast = () =>
        page.$eval("#popup-feedback-copied span", (el) => el.textContent);

    it("should list the selected papers' tags with their counts, Project tags apart, and remove the checked ones in one queued operation", async function () {
        await open(1440, withTags());
        await page.click("#m-select-all");
        const before = (await stored()).papersRevision;
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        // most papers first, then A to Z; Project tags in their own group; none checked
        expect(await untagDialog()).toEqual({
            title: "Remove tags from 3 papers",
            groups: [
                [
                    "Tags",
                    [
                        "review 3/3",
                        "vision 2/3",
                        "baselines 1/3",
                        "gan 1/3",
                        "microscopy 1/3",
                        "optimization 1/3",
                        "to-read 1/3",
                        "zebra 1/3",
                    ],
                ],
                ["Project tags", ["proj-gan-survey 1/3", "proj-thesis 1/3"]],
            ],
            checked: 0,
            none: false,
            remove: ["Remove tags", true],
        });
        expect(
            await page.$eval("#o-dialog .m-untag-hint", (el) => el.textContent),
        ).toBe(
            "Removing one only removes the tag: the papers stay in the agent's project.",
        );
        // more than 8 tags: a filter, with the focus; ↵ there does not close the dialog
        await page.waitForFunction(() =>
            document.activeElement.matches(".m-untag .m-tagfilter input"),
        );
        await page.keyboard.type("pro");
        await page.keyboard.press("Enter");
        expect(await page.$eval("#o-dialog", (el) => el.open)).toBe(true);
        expect((await untagDialog()).groups).toEqual([
            ["Tags", []],
            ["Project tags", ["proj-gan-survey 1/3", "proj-thesis 1/3"]],
        ]);
        await page.keyboard.type("zzz");
        expect((await untagDialog()).none).toBe(true);
        await page.$eval("#o-dialog .m-tagfilter input", (el) => {
            el.value = "";
            el.dispatchEvent(new Event("input"));
        });
        expect((await untagDialog()).none).toBe(false);
        // keys: Tab to the first tag, space checks it
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement.value)).toBe("review");
        await page.keyboard.press("Space");
        const dialog = await untagDialog();
        expect([dialog.checked, dialog.remove]).toEqual([1, ["Remove 1 tag", false]]);
        await page.click('#o-dialog input[value="proj-thesis"]');
        expect((await untagDialog()).remove).toEqual(["Remove 2 tags", false]);
        await page.click('#o-dialog input[value="proj-thesis"]');
        expect((await untagDialog()).remove).toEqual(["Remove 1 tag", false]);
        await recordOps();
        await page.click('#o-dialog-foot [value="remove"]');
        await page.waitForFunction(() => !document.getElementById("o-dialog").open);
        await page.waitForFunction(
            (id) =>
                !document
                    .querySelector(`tr[data-id="${id}"] .m-tags`)
                    .textContent.includes("review"),
            {},
            RSC,
        );
        const { papers, papersRevision } = await stored();
        expect(papers[CG].tags).toEqual(["gan", "proj-gan-survey", "vision", "zebra"]);
        expect(papers[JMLR].tags).toEqual(["baselines", "optimization"]);
        expect(papers[RSC].tags).toEqual([
            "microscopy",
            "proj-thesis",
            "to-read",
            "vision",
        ]);
        expect(papersRevision).toBe(before + 1); // one write: a single batch
        // the user's edit: the agent's paper is reviewed now
        expect(papers[CG].provenance).toEqual({
            clientName: AGENT.clientName,
            projectLabel: AGENT.projectLabel,
            projectHash: AGENT.projectHash,
            addedAt: AGENT.addedAt,
            reason: AGENT.reason,
            releasedAt: expect.any(String),
        });
        expect(await toast()).toBe("Removed review from 3 papers");
        expect(await page.$$eval("#m-tbody tr.is-selected", (trs) => trs.length)).toBe(
            3,
        );
        // every selected paper gets an operation: the queue decides from the stored tags
        expect(await page.evaluate(() => window.__ops.length)).toBe(1);
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        await page.click('#o-dialog input[value="vision"]');
        await page.click('#o-dialog input[value="proj-thesis"]');
        await page.click('#o-dialog-foot [value="remove"]');
        await page.waitForFunction(() => !document.getElementById("o-dialog").open);
        await page.waitForFunction(() => window.__ops.length === 2);
        const ops = await page.evaluate(() => window.__ops[1]);
        expect(ops.op).toBe("batch");
        expect(ops.ops.map((o) => [o.op, o.id, o.tags.sort()]).sort()).toEqual([
            ["removeTags", CG, ["proj-thesis", "vision"]],
            ["removeTags", JMLR, ["proj-thesis", "vision"]],
            ["removeTags", RSC, ["proj-thesis", "vision"]],
        ]);
        await page.waitForFunction(
            () =>
                document.querySelector("#popup-feedback-copied span").textContent ===
                "Removed 2 tags from 2 papers",
        );
        const after = (await stored()).papers;
        expect(after[RSC].tags).toEqual(["microscopy", "to-read"]);
        expect(after[CG].tags).toEqual(["gan", "proj-gan-survey", "zebra"]);
        expect(after[JMLR].tags).toEqual(["baselines", "optimization"]);
    });

    it("should count a tag once per paper, even when a paper has it twice", async function () {
        const data = withTags();
        data[CG].tags = ["review", "review", "gan"];
        data[JMLR].tags = ["review"];
        await open(1440, data);
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(JMLR)} .m-select`);
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        expect((await untagDialog()).groups).toEqual([
            ["Tags", ["review 2/2", "gan 1/2"]],
        ]);
    });

    it("should report what the queue changed: a tag already removed elsewhere is not claimed, and nothing changed says so", async function () {
        await open(1440, withTags());
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(JMLR)} .m-select`);
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        await page.click('#o-dialog input[value="zebra"]');
        // right before the batch leaves this page: zebra removed from CG in storage, a write
        // this page has not seen yet
        await page.evaluate(() => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, cb) => {
                if (msg?.type !== "memory" || msg.op?.op !== "batch")
                    return send(msg, cb);
                chrome.storage.local.get("papers", ({ papers }) => {
                    for (const p of Object.values(papers))
                        p.tags = (p.tags ?? []).filter((t) => t !== "zebra");
                    chrome.storage.local.set({ papers }, () => send(msg, cb));
                });
            };
        });
        await page.click('#o-dialog-foot [value="remove"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#popup-feedback-copied span")?.textContent ===
                "No selected paper had these tags any more",
        );
    });

    it("should remove a tag another context added meanwhile, from every selected paper", async function () {
        await open(1440, withTags());
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(JMLR)} .m-select`);
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        await page.click('#o-dialog input[value="zebra"]');
        // JMLR gets zebra in storage, unseen by this page, right before the batch leaves
        await page.evaluate((id) => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, cb) => {
                if (msg?.type !== "memory" || msg.op?.op !== "batch")
                    return send(msg, cb);
                chrome.storage.local.get("papers", ({ papers }) => {
                    papers[id].tags.push("zebra");
                    chrome.storage.local.set({ papers }, () => send(msg, cb));
                });
            };
        }, JMLR);
        await page.click('#o-dialog-foot [value="remove"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#popup-feedback-copied span")?.textContent ===
                "Removed zebra from 2 papers",
        );
        const { papers } = await stored();
        expect(papers[CG].tags).not.toContain("zebra");
        expect(papers[JMLR].tags).not.toContain("zebra");
    });

    it("should leave out the papers deleted elsewhere while the Remove tags dialog is open, and change nothing on Esc", async function () {
        await open(1440);
        // a paper without tags: nothing to remove
        await page.click(`${row(RSC)} .m-select`);
        await page.click('[data-bulk="untag"]');
        expect(await toast()).toBe("No tags on 1 paper");
        expect(await page.$eval("#o-dialog", (el) => el.open)).toBe(false);
        await page.click(`${row(RSC)} .m-select`);
        // Esc: closed, nothing written
        await page.click(`${row(CG)} .m-select`);
        await page.click(`${row(JMLR)} .m-select`);
        const before = (await stored()).papersRevision;
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        // 3 tags: no filter, the focus on the first tag
        expect(await page.$("#o-dialog .m-tagfilter")).toBeNull();
        await page.waitForFunction(() => document.activeElement.value === "gan");
        await page.keyboard.press("Space");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.getElementById("o-dialog").open);
        expect((await stored()).papersRevision).toBe(before);
        // JMLR deleted elsewhere while the dialog is open: left out, not re-created
        await page.click('[data-bulk="untag"]');
        await page.waitForSelector("#o-dialog[open] .m-untag");
        await page.click('#o-dialog input[value="optimization"]');
        await page.click('#o-dialog input[value="gan"]');
        await page.evaluate(
            (id) =>
                new Promise((resolve) =>
                    chrome.storage.local.get("papers", ({ papers }) => {
                        delete papers[id];
                        chrome.storage.local.set({ papers }, resolve);
                    }),
                ),
            JMLR,
        );
        await sleep(200);
        await page.click('#o-dialog-foot [value="remove"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#popup-feedback-copied span").textContent ===
                "Removed 2 tags from 1 paper",
        );
        const { papers } = await stored();
        expect(papers[JMLR]).toBeUndefined();
        expect(papers[CG].tags).toEqual(["vision"]);
        expect(await rowIds()).toEqual([RSC, CG]);
    });

    /** The pane's section titles, and the Agent section: its button and rows (dt: dd) */
    const paneAgent = () =>
        page.evaluate(() => {
            const heads = [...document.querySelectorAll("#m-detail .m-d-h")];
            const head = heads.find(
                (h) => h.querySelector("h3").textContent === "Agent",
            );
            const info = document.querySelector("#m-detail dl.m-info");
            return {
                titles: heads.map((h) => h.querySelector("h3").textContent),
                info: [...info.querySelectorAll("dt")].map((dt) => dt.textContent),
                button: head?.querySelector("button")?.textContent.trim() ?? null,
                rows: head
                    ? Object.fromEntries(
                          [...head.nextElementSibling.querySelectorAll("dt")].map(
                              (dt) => [
                                  dt.textContent,
                                  dt.nextElementSibling.textContent,
                              ],
                          ),
                      )
                    : null,
            };
        });
    const today = () =>
        page.evaluate(() =>
            new Date().toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
            }),
        );

    it("should show who added a paper, why and whether it is reviewed in the pane's Agent section, and mark it reviewed", async function () {
        await open(1440, withAgents());
        await page.click(`${row(RSC)} .m-t`);
        // no agent: no Agent section
        expect((await paneAgent()).titles).toEqual(["Your notes", "Info"]);
        await page.click(`${row(JMLR)} .m-t`);
        expect(await paneAgent()).toEqual({
            titles: ["Your notes", "Info", "Agent"],
            info: expect.not.arrayContaining(["Added by"]),
            button: null,
            rows: {
                "Added by": "Codex",
                Why: "“A random search baseline”",
                Status: "Reviewed 13 Nov 2026",
            },
        });
        await page.click(`${row(CG)} .m-t`);
        const before = await stored();
        const agent = await paneAgent();
        expect(agent).toEqual({
            titles: ["Your notes", "Info", "Agent"],
            info: expect.arrayContaining(["Added", "Last opened"]),
            button: "Mark as reviewed",
            rows: {
                "Added by": "Claude Code",
                Project: "GAN survey",
                Why: "“The CycleGAN baseline”",
                Status: "Not reviewed · the agent can still delete it",
            },
        });
        expect(agent.info).not.toContain("Added by");
        // shown and selected: nothing written
        expect((await stored()).papersRevision).toBe(before.papersRevision);
        expect(await page.$eval("#m-unreviewed-count", (el) => el.textContent)).toBe(
            "1",
        );
        await recordOps();
        await page.click('#m-detail [data-act="review"]');
        await page.waitForFunction(
            () => !document.querySelector('#m-detail [data-act="review"]'),
        );
        const { papers, papersRevision } = await stored();
        expect(papers[CG].provenance).toEqual({
            clientName: AGENT.clientName,
            projectLabel: AGENT.projectLabel,
            projectHash: AGENT.projectHash,
            addedAt: AGENT.addedAt,
            reason: AGENT.reason,
            releasedAt: expect.any(String),
        });
        expect(papers[CG].tags).toEqual(testData[CG].tags);
        expect(papersRevision).toBe(before.papersRevision + 1);
        expect(
            await page.evaluate(() => window.__ops.map((o) => [o.op, o.id])),
        ).toEqual([["release", CG]]);
        expect((await paneAgent()).rows.Status).toBe(`Reviewed ${await today()}`);
        // the badge fades and Not reviewed yet counts it out, through the storage change
        expect(await badge(`${row(CG)} .pm-agent`)).toMatchObject({ released: true });
        expect(await page.$eval("#m-unreviewed-count", (el) => el.textContent)).toBe(
            "0",
        );
        // the drawer (900 to 1200px) shows it too
        await page.setViewport({ width: 1000, height: 900 });
        await page.waitForFunction(() => document.body.dataset.layout === "mid");
        await page.click(`${row(JMLR)} .m-details`);
        await page.waitForFunction(() => document.body.dataset.pane === "open");
        expect((await paneAgent()).rows.Status).toBe("Reviewed 13 Nov 2026");
        expect(
            await page.$eval(
                "#m-detail",
                (pane) =>
                    [...pane.querySelectorAll("h3")].find(
                        (h) => h.textContent === "Agent",
                    ).offsetParent !== null,
            ),
        ).toBe(true);
    });

    it("should show an agent's name, Project label and reason in the Agent section as text, cleaned", async function () {
        await open(
            1440,
            withAgents({
                ...AGENT,
                clientName: 'Claude‮​ Code<img src=x onerror="window.__pwned = 1">',
                projectLabel: "⁧GAN</span><b>survey</b>⁩",
                reason: 'Baseline‮ <img src=x onerror="window.__pwned = 1">\nfor <b>ablations</b>',
            }),
        );
        await page.click(`${row(CG)} .m-t`);
        expect((await paneAgent()).rows).toEqual({
            "Added by": 'Claude Code<img src=x onerror="window.__pwned = 1">',
            Project: "GAN</span><b>survey</b>",
            Why: '“Baseline <img src=x onerror="window.__pwned = 1"> for <b>ablations</b>”',
            Status: "Not reviewed · the agent can still delete it",
        });
        expect(
            await page.evaluate(() => [
                document.querySelectorAll("#m-detail img, #m-detail b").length,
                "__pwned" in window,
            ]),
        ).toEqual([0, false]);
    });

    it("should mark the selected papers reviewed in one queued operation, offered only while one waits for review", async function () {
        const data = withAgents();
        data[RSC].provenance = { ...AGENT, reason: "Microscopy data" };
        await open(1440, data);
        const offered = () => page.$eval("#m-bulk-review", (b) => !b.hidden);
        // JMLR is reviewed already: not offered for it alone
        await page.click(`${row(JMLR)} .m-select`);
        expect(await page.$eval("#m-bulk", (el) => el.hidden)).toBe(false);
        expect(await offered()).toBe(false);
        await page.click(`${row(CG)} .m-select`);
        expect(await offered()).toBe(true);
        await page.click(`${row(RSC)} .m-select`);
        const before = (await stored()).papersRevision;
        await recordOps();
        await page.click('[data-bulk="review"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#popup-feedback-copied span")?.textContent ===
                "Marked 2 papers reviewed",
        );
        const { papers, papersRevision } = await stored();
        expect(papersRevision).toBe(before + 1); // one write: a single batch
        for (const id of [CG, RSC])
            expect(papers[id].provenance.releasedAt).toEqual(expect.any(String));
        expect(papers[JMLR].provenance).toEqual(RELEASED);
        // the papers waiting for review only
        const ops = await page.evaluate(() => window.__ops);
        expect(ops).toHaveLength(1);
        expect(ops[0].op).toBe("batch");
        expect(ops[0].ops.map((o) => [o.op, o.id]).sort()).toEqual(
            [
                ["release", CG],
                ["release", RSC],
            ].sort(),
        );
        // still selected, none waits any more
        await page.waitForFunction(
            () => document.getElementById("m-bulk-review").hidden,
        );
        expect(await page.$$eval("#m-tbody tr.is-selected", (trs) => trs.length)).toBe(
            3,
        );
        expect(await page.$eval("#m-unreviewed-count", (el) => el.textContent)).toBe(
            "0",
        );
    });

    it("should report a paper reviewed elsewhere meanwhile as not waiting any more", async function () {
        await open(1440, withAgents());
        await page.click(`${row(CG)} .m-select`);
        // CG reviewed in another context right before the batch leaves this page
        await page.evaluate((id) => {
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, cb) => {
                if (msg?.type !== "memory" || msg.op?.op !== "batch")
                    return send(msg, cb);
                send({ type: "memory", op: { op: "release", id } }, () =>
                    send(msg, cb),
                );
            };
        }, CG);
        await page.click('[data-bulk="review"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#popup-feedback-copied span")?.textContent ===
                "No selected paper was waiting for review",
        );
    });

    // Find published version: the matching services, answered here (never the real ones)
    const NO_MATCH = {
        "sparql.dblp.org": { status: 200, body: { results: { bindings: [] } } },
        "api.crossref.org": {
            status: 200,
            body: { status: "ok", message: { items: [] } },
        },
        "api.semanticscholar.org": { status: 200, body: { data: [] } },
        "api.openalex.org": { status: 200, body: { results: [] } },
    };
    // DBLP's record of CG's published version
    const DBLP_ICCV = {
        status: 200,
        body: {
            results: {
                bindings: [
                    {
                        p: { value: "https://dblp.org/rec/conf/iccv/ZhuPIE17" },
                        title: {
                            value: "Unpaired Image-to-Image Translation Using Cycle-Consistent Adversarial Networks.",
                        },
                        venue: { value: "ICCV" },
                        year: { value: "2017" },
                        type: { value: "https://dblp.org/rdf/schema#Inproceedings" },
                    },
                ],
            },
        },
    };
    /**
     * Every http(s) request of the page is answered here: by host, `answers` (an answer, or
     * a function that gets the request), else `recorded` (by URL), else no match
     * @returns {Promise<string[]>} The URLs asked, in order
     */
    const answerServices = async (answers, recorded = {}) => {
        const asked = [];
        current = { answers, recorded, asked };
        await page.setRequestInterception(true);
        page.on("request", (r) => {
            if (!/^https?:/.test(r.url())) return r.continue();
            const host = new URL(r.url()).host;
            asked.push(r.url());
            const answer = answers[host] ??
                recorded[r.url()] ??
                NO_MATCH[host] ?? { status: 404, body: "" };
            if (typeof answer === "function") return answer(r);
            r.respond({
                status: answer.status,
                contentType: "application/json",
                body:
                    typeof answer.body === "string"
                        ? answer.body
                        : JSON.stringify(answer.body),
            });
        });
        return asked;
    };
    /** The test Memory with CG a preprint (no venue, no note) an agent added */
    const withPreprint = () => {
        const data = withAgents();
        Object.assign(data[CG], { venue: "", note: "" });
        return data;
    };
    const pubStatus = () =>
        page.evaluate(
            () =>
                document.querySelector("#m-detail .m-pub")?.textContent.trim() ?? null,
        );

    it("should find a paper's published version from its pane, the views following meanwhile, and apply it without reviewing an agent's paper", async function () {
        await open(1440, withPreprint());
        const held = [];
        const asked = await answerServices({ "sparql.dblp.org": (r) => held.push(r) });
        // a paper with a venue: no button
        await page.click(`${row(RSC)} .m-t`);
        expect(await page.$('#m-detail [data-act="find"]')).toBeNull();
        await page.click(`${row(CG)} .m-t`);
        await page.click('#m-detail [data-act="find"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#m-detail .m-pub")?.textContent ===
                "Checking dblp.org…",
        );
        expect(
            await page.$eval('#m-detail [data-act="find"]', (b) =>
                b.getAttribute("aria-disabled"),
            ),
        ).toBe("true");
        // a second click while it looks is ignored
        await page.click('#m-detail [data-act="find"]');
        // the views follow the Memory meanwhile; the status stays
        await writeElsewhere(JMLR, { tags: ["meanwhile"] });
        await page.waitForFunction(
            (id) =>
                document
                    .querySelector(`tr[data-id="${id}"] .m-tags`)
                    .textContent.includes("meanwhile"),
            {},
            JMLR,
        );
        expect(await pubStatus()).toBe("Checking dblp.org…");
        expect(held).toHaveLength(1);
        held[0].respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(DBLP_ICCV.body),
        });
        await page.waitForFunction(
            () =>
                document.querySelector("#m-detail .m-pub span")?.textContent ===
                "ICCV 2017 · via dblp.org",
        );
        // the first service that finds it wins
        expect(asked.map((url) => new URL(url).host)).toEqual(["sparql.dblp.org"]);
        // kept for its paper while another is shown
        await page.click(`${row(RSC)} .m-t`);
        expect(await pubStatus()).toBe(null);
        await page.click(`${row(CG)} .m-t`);
        expect(await page.$eval("#m-detail .m-pub span", (el) => el.textContent)).toBe(
            "ICCV 2017 · via dblp.org",
        );
        const unpublished = () =>
            page.$eval("#m-unpublished-count", (el) => el.textContent);
        expect(await unpublished()).toBe("1");
        await recordOps();
        await page.click('#m-detail [data-act="apply"]');
        await page.waitForFunction(
            () => !document.querySelector('#m-detail [data-act="find"]'),
        );
        const paper = (await stored()).papers[CG];
        expect(paper.venue).toBe("ICCV");
        expect(paper.note).toBe("Accepted @ ICCV 2017 -- [dblp.org]");
        expect(paper.bibtex).toMatch(/booktitle\s*=\s*\{ICCV\}/);
        expect(paper.year).toBe("2017");
        // publication fields are no review: still the agent's, not reviewed
        expect(paper.provenance).toEqual(AGENT);
        const ops = await page.evaluate(() => window.__ops);
        expect(ops).toHaveLength(1);
        expect(ops[0]).toMatchObject({
            op: "patch",
            id: CG,
            ifEmpty: ["note", "doi"],
            enrichment: true,
        });
        expect(Object.keys(ops[0].fields).sort()).toEqual(["bibtex", "note", "venue"]);
        expect(await pubStatus()).toBe(null);
        expect(await page.$eval("#m-detail .m-d-venue", (el) => el.textContent)).toBe(
            "ICCV 2017",
        );
        expect(await unpublished()).toBe("0");
    });

    it("should say when no published version is found or a service could not be reached, and drop a result once the paper has a venue", async function () {
        this.timeout(90000);
        await open(1440, withPreprint());
        const answers = { "sparql.dblp.org": DBLP_ICCV };
        await answerServices(answers);
        const find = async (status) => {
            await page.click('#m-detail [data-act="find"]');
            await page.waitForFunction(
                (status) =>
                    document.querySelector("#m-detail .m-pub")?.textContent.trim() ===
                    status,
                { timeout: 20000 },
                status,
            );
        };
        await page.click(`${row(CG)} .m-t`);
        await page.click('#m-detail [data-act="find"]');
        await page.waitForSelector('#m-detail [data-act="dismiss"]');
        // Dismiss: nothing written, the button is back
        const before = (await stored()).papersRevision;
        await page.click('#m-detail [data-act="dismiss"]');
        expect(await pubStatus()).toBe(null);
        expect(
            await page.$eval('#m-detail [data-act="find"]', (b) =>
                b.hasAttribute("aria-disabled"),
            ),
        ).toBe(false);
        expect((await stored()).papersRevision).toBe(before);
        // DBLP limits PaperMemory (429, asked again, then given up), the others find nothing
        answers["sparql.dblp.org"] = { status: 429, body: "" };
        await find("dblp.org limited requests — try again later");
        // every service answers, none finds it
        delete answers["sparql.dblp.org"];
        await find("No published version found");
        // a result for a paper given a venue meanwhile (elsewhere) is dropped
        answers["sparql.dblp.org"] = DBLP_ICCV;
        await page.click('#m-detail [data-act="find"]');
        await page.waitForSelector('#m-detail [data-act="apply"]');
        await writeElsewhere(CG, { venue: "ICCV" });
        await page.waitForFunction(
            () => !document.querySelector('#m-detail [data-act="find"]'),
        );
        expect(await pubStatus()).toBe(null);
        expect((await stored()).papers[CG].provenance).toEqual(AGENT);
    });

    it("should filter the unpublished papers (no venue, websites aside), with the tag filters and the search", async function () {
        const data = structuredClone(testData);
        data[CG].venue = "";
        data[RSC].venue = "";
        Object.assign(data[JMLR], { venue: "", source: "website" });
        await open(1440, data);
        const filters = () => page.evaluate(() => PMDebug.config.state.memoryFilters);
        const sidebar = () =>
            page.evaluate(() =>
                ["m-all", "m-unpublished"].map(
                    (id) =>
                        `${document.getElementById(id).getAttribute("aria-current")} ${document.getElementById(id).textContent}`,
                ),
            );
        expect(await sidebar()).toEqual(["true All papers3", "false Unpublished2"]);
        await page.click("#m-unpublished");
        expect(await rowIds()).toEqual([RSC, CG]);
        expect(await filters()).toEqual([{ type: "unpublished", value: "" }]);
        expect(
            await page.$$eval("#memory-pills .pm-chip", (chips) =>
                chips.map((c) => c.textContent),
            ),
        ).toEqual(["Unpublished"]);
        expect(await sidebar()).toEqual(["false All papers3", "true Unpublished2"]);
        // with a tag filter
        await page.click('#m-taglist .m-tag[data-tag="gan"]');
        expect(await rowIds()).toEqual([CG]);
        await page.click('#m-taglist .m-tag[data-tag="gan"]');
        // with the search text
        await page.type("#memory-search", "nanowire");
        await page.waitForFunction(
            () => document.querySelectorAll("#m-tbody tr").length === 1,
        );
        expect(await rowIds()).toEqual([RSC]);
        // clicked again: off
        await page.click("#m-unpublished");
        expect(await filters()).toEqual([]);
        expect(await sidebar()).toEqual(["true All papers3", "false Unpublished2"]);
    });

    // Find published versions (the Unpublished filter's run): the services answer what they
    // answered when recorded (test-preprint-matching.js), else no match
    const RECORDED = readJSON(`${root}/test/data/preprint-matching.json`).responses;
    const ATTENTION = "Arxiv-1706.03762";
    const BIORXIV = "BioRxiv-460147";
    /** A preprint as stored (no venue, note or DOI; arXiv BibTeX), last opened `opened` */
    const preprintOf = (id, title, year, opened) => {
        const p = structuredClone(testData[CG]);
        return {
            ...p,
            id,
            title,
            year,
            venue: "",
            note: "",
            doi: "",
            tags: [],
            lastOpenDate: opened,
            bibtex: `@article{${id.toLowerCase()},\n  title = {${title}},\n  author = {${p.author}},\n  year = {${year}},\n  journal = {arXiv preprint}\n}`,
        };
    };
    /** The test Memory (each paper with a venue) and two preprints, ATTENTION an agent's */
    const withPreprints = () => ({
        ...structuredClone(testData),
        [ATTENTION]: {
            ...preprintOf(
                ATTENTION,
                "Attention Is All You Need",
                "2017",
                "2026-11-20T10:00:00.000Z",
            ),
            provenance: AGENT,
        },
        [BIORXIV]: preprintOf(
            BIORXIV,
            "Comprehensive integration of single cell data",
            "2018",
            "2026-11-20T09:00:00.000Z",
        ),
    });
    /** The run's panel: its head, its line and buttons, its proposals (title → venue via) */
    const runPanel = () =>
        page.evaluate(() => {
            const $ = (id) => document.getElementById(id);
            const shown = (id) => !$(id).hidden;
            const run = shown("m-pubrun-run");
            return {
                shown: shown("m-pubrun"),
                head: shown("m-pubrun-head")
                    ? [
                          $("m-pubrun-title").textContent,
                          $("m-pubrun-start").textContent.trim(),
                          $("m-pubrun-start").disabled,
                      ]
                    : null,
                line: run ? $("m-pubrun-status").textContent : null,
                buttons: run
                    ? ["m-pubrun-stop", "m-pubrun-accept-all", "m-pubrun-close"].filter(
                          shown,
                      )
                    : [],
                proposals: [...document.querySelectorAll(".m-pubrun-row")].map((row) =>
                    [...row.querySelectorAll("span:not(.pm-spacer)")].map(
                        (s) => s.textContent,
                    ),
                ),
            };
        });
    /** The run is over: its Close button is shown */
    const runOver = () =>
        page.waitForFunction(() => !document.getElementById("m-pubrun-close").hidden, {
            timeout: 30000,
        });
    const proposal = (id, act) =>
        page.click(`.m-pubrun-row[data-id="${id}"] [data-pub="${act}"]`);
    const noProposal = (id) =>
        page.waitForFunction(
            (id) => !document.querySelector(`.m-pubrun-row[data-id="${id}"]`),
            {},
            id,
        );
    const answered = (r, { status, body }) =>
        r.respond({
            status,
            contentType: "application/json",
            body: JSON.stringify(body),
        });

    it("should find the published versions of the unpublished papers listed, one after the other, and accept or skip each (an agent's paper stays unreviewed)", async function () {
        this.timeout(90000);
        await open(1440, withPreprints());
        const asked = await answerServices({}, RECORDED);
        // only with the Unpublished filter
        expect((await runPanel()).shown).toBe(false);
        await page.click("#m-unpublished");
        expect(await runPanel()).toEqual({
            shown: true,
            head: ["Unpublished preprints · 2", "Find published versions", false],
            line: null,
            buttons: [],
            proposals: [],
        });
        await page.click("#m-pubrun-start");
        await runOver();
        expect(await runPanel()).toEqual({
            shown: true,
            head: ["Unpublished preprints · 2", "Find published versions", false],
            line: "Checked 2 · 2 found",
            buttons: ["m-pubrun-accept-all", "m-pubrun-close"],
            proposals: [
                ["Attention Is All You Need", "→", "NeurIPS 2017", "via dblp.org"],
                [
                    "Comprehensive integration of single cell data",
                    "→",
                    "Cell 2019",
                    "via openalex.org",
                ],
            ],
        });
        // one paper after the other, each until a service finds it (never Google Scholar)
        expect(asked.map((url) => new URL(url).host)).toEqual([
            "sparql.dblp.org",
            "sparql.dblp.org",
            "api.crossref.org",
            "api.semanticscholar.org",
            "api.openalex.org",
        ]);
        // the pane shows what the run found for its paper
        await page.click(`${row(ATTENTION)} .m-t`);
        expect(await page.$eval("#m-detail .m-pub span", (el) => el.textContent)).toBe(
            "NeurIPS 2017 · via dblp.org",
        );
        await recordOps();
        await proposal(ATTENTION, "accept");
        await noProposal(ATTENTION);
        const accepted = (await stored()).papers[ATTENTION];
        expect(accepted.venue).toBe("NeurIPS");
        expect(accepted.note).toBe("Accepted @ NeurIPS 2017 -- [dblp.org]");
        expect(accepted.bibtex).toMatch(/^@inproceedings\{arxiv-1706\.03762,/);
        expect(accepted.bibtex).toMatch(/booktitle\s*=\s*\{NeurIPS\}/);
        expect(accepted.bibtex).not.toMatch(/arXiv preprint/);
        // publication fields are no review: still the agent's, not reviewed
        expect(accepted.provenance).toEqual(AGENT);
        const ops = await page.evaluate(() => window.__ops);
        expect(ops).toHaveLength(1);
        expect(ops[0]).toMatchObject({
            op: "patch",
            id: ATTENTION,
            ifEmpty: ["note", "doi"],
            enrichment: true,
        });
        // Skip: nothing written
        const before = (await stored()).papersRevision;
        await proposal(BIORXIV, "skip");
        expect((await runPanel()).proposals).toEqual([]);
        expect((await stored()).papersRevision).toBe(before);
        expect((await stored()).papers[BIORXIV].venue).toBe("");
        // a second run: BIORXIV is the paper left
        await page.waitForFunction(
            () =>
                document.getElementById("m-pubrun-title").textContent ===
                "Unpublished preprints · 1",
        );
        await page.click("#m-pubrun-start");
        await runOver();
        expect((await runPanel()).line).toBe("Checked 1 · 1 found");
        await proposal(BIORXIV, "accept");
        await noProposal(BIORXIV);
        const after = (await stored()).papers[BIORXIV];
        expect(after.venue).toBe("Cell");
        expect(after.doi).toBe("10.1016/j.cell.2019.05.031");
        // the publication's year, in the same save; the citation key is kept
        expect(after.year).toBe("2019");
        expect(after.note).toBe("Accepted @ Cell (2019) -- [openalex.org]");
        expect(after.bibtex).toMatch(/^@article\{biorxiv-460147,/);
        expect(after.bibtex).toMatch(/journal\s*=\s*\{Cell\}/);
        // every paper has a venue: nothing left to check
        await page.waitForFunction(
            () =>
                document.getElementById("m-pubrun-title").textContent ===
                "Unpublished preprints · 0",
        );
        expect((await runPanel()).head).toEqual([
            "Unpublished preprints · 0",
            "Find published versions",
            true,
        ]);
    });

    it("should check only the selected papers among those listed, and drop a proposal the pane applied", async function () {
        await open(1440, withPreprints());
        const asked = await answerServices({}, RECORDED);
        await page.click("#m-unpublished");
        await page.click(`${row(BIORXIV)} .m-select`);
        expect((await runPanel()).head).toEqual([
            "Unpublished preprints · 2",
            "Find published versions (1 selected)",
            false,
        ]);
        await page.click("#m-pubrun-start");
        await runOver();
        const panel = await runPanel();
        expect(panel.line).toBe("Checked 1 · 1 found");
        expect(panel.proposals.map(([title]) => title)).toEqual([
            "Comprehensive integration of single cell data",
        ]);
        // ATTENTION was not asked about
        expect(
            asked.some((url) =>
                decodeURIComponent(url).toLowerCase().includes("attention"),
            ),
        ).toBe(false);
        // the pane's Apply gives BIORXIV its venue: its proposal goes
        await page.click(`${row(BIORXIV)} .m-t`);
        await page.click('#m-detail [data-act="apply"]');
        await noProposal(BIORXIV);
        expect((await stored()).papers[BIORXIV].venue).toBe("Cell");
        expect((await runPanel()).buttons).toEqual(["m-pubrun-close"]);
    });

    it("should say where a run is, share a paper the pane is checking, and stop once the service being asked answers", async function () {
        await open(1440, withPreprints());
        const held = [];
        const asked = await answerServices({ "sparql.dblp.org": (r) => held.push(r) });
        const status = () => page.$eval("#m-pubrun-status", (el) => el.textContent);
        // the pane checks ATTENTION first: its DBLP request waits
        await page.click(`${row(ATTENTION)} .m-t`);
        await page.click('#m-detail [data-act="find"]');
        await page.waitForFunction(
            () =>
                document.querySelector("#m-detail .m-pub")?.textContent ===
                "Checking dblp.org…",
        );
        await page.click("#m-unpublished");
        await page.click("#m-pubrun-start");
        // the run's first paper: ATTENTION, its search shared, no second request
        expect(await status()).toBe(
            "Checking 1 / 2 · dblp.org · “Attention Is All You Need”",
        );
        expect((await runPanel()).buttons).toEqual(["m-pubrun-stop"]);
        // one run at a time
        expect((await runPanel()).head[2]).toBe(true);
        expect(held).toHaveLength(1);
        // no match there: the other services, then BIORXIV
        answered(held[0], NO_MATCH["sparql.dblp.org"]);
        await page.waitForFunction(() =>
            document
                .getElementById("m-pubrun-status")
                .textContent.startsWith("Checking 2 / 2"),
        );
        for (let i = 0; i < 50 && held.length < 2; i++) await sleep(100);
        expect(held).toHaveLength(2);
        expect(await status()).toBe(
            "Checking 2 / 2 · dblp.org · “Comprehensive integration of single cell data”",
        );
        await page.click("#m-pubrun-stop");
        expect(await page.$eval("#m-pubrun-stop", (b) => b.disabled)).toBe(true);
        answered(held[1], NO_MATCH["sparql.dblp.org"]);
        await runOver();
        expect(await status()).toBe("Stopped · Checked 1 of 2 · 0 found");
        // after Stop, nothing else was asked about BIORXIV
        expect(
            asked
                .filter((url) =>
                    decodeURIComponent(url).toLowerCase().includes("comprehensive"),
                )
                .map((url) => new URL(url).host),
        ).toEqual(["sparql.dblp.org"]);
        // ATTENTION's search (the pane's) went on to its end
        expect(await pubStatus()).toBe("No published version found");
        expect((await runPanel()).head[2]).toBe(false);
    });

    it("should search again for a pane that joined a run's search the run's Stop ended", async function () {
        await open(1440, withPreprints());
        const held = [];
        await answerServices({ "sparql.dblp.org": (r) => held.push(r) });
        await page.click("#m-unpublished");
        await page.click("#m-pubrun-start");
        for (let i = 0; i < 50 && held.length < 1; i++) await sleep(100);
        expect(held).toHaveLength(1);
        // the pane asks about the run's current paper: it joins the run's search
        await page.click(`${row(ATTENTION)} .m-t`);
        await page.click('#m-detail [data-act="find"]');
        await page.click("#m-pubrun-stop");
        answered(held[0], NO_MATCH["sparql.dblp.org"]);
        await runOver();
        // the pane's own search starts: held again, then answered
        for (let i = 0; i < 50 && held.length < 2; i++) await sleep(100);
        expect(held).toHaveLength(2);
        answered(held[1], NO_MATCH["sparql.dblp.org"]);
        await page.waitForFunction(
            () =>
                document.querySelector("#m-detail .m-pub")?.textContent.trim() ===
                "No published version found",
        );
    });

    it("should stop by itself when every service fails for 3 papers in a row", async function () {
        const data = structuredClone(testData);
        for (const id of [CG, JMLR, RSC]) data[id].venue = "";
        // a fourth unpublished paper, checked last (opened last)
        data["Arxiv-2101.00001"] = {
            ...structuredClone(testData[CG]),
            id: "Arxiv-2101.00001",
            title: "A fourth paper",
            venue: "",
            lastOpenDate: "2020-01-01T00:00:00.000Z",
        };
        await open(1440, data);
        const failing = { status: 503, body: "" };
        const asked = await answerServices({
            "sparql.dblp.org": failing,
            "api.crossref.org": failing,
            "api.semanticscholar.org": failing,
            "api.openalex.org": failing,
        });
        await page.click("#m-unpublished");
        expect((await runPanel()).head[0]).toBe("Unpublished preprints · 4");
        await page.click("#m-pubrun-start");
        await runOver();
        expect((await runPanel()).line).toBe(
            "Stopped: dblp.org, crossref.org, semanticscholar.org, openalex.org are not answering — try again later",
        );
        // three papers, each service once each: the fourth was never asked about
        expect(asked).toHaveLength(12);
        expect(
            asked.some((url) =>
                decodeURIComponent(url).toLowerCase().includes("fourth"),
            ),
        ).toBe(false);
    });

    it("should accept every proposal in one queued operation, and keep the run's line until it is closed", async function () {
        await open(1440, withPreprints());
        await answerServices({}, RECORDED);
        await page.click("#m-unpublished");
        await page.click("#m-pubrun-start");
        await runOver();
        const before = (await stored()).papersRevision;
        await recordOps();
        await page.click("#m-pubrun-accept-all");
        await page.waitForFunction(() => !document.querySelector(".m-pubrun-row"));
        const { papers, papersRevision } = await stored();
        expect(papersRevision).toBe(before + 1); // one write: a single batch
        expect(papers[ATTENTION].venue).toBe("NeurIPS");
        expect(papers[BIORXIV].venue).toBe("Cell");
        // publication fields are no review: still the agent's, not reviewed
        expect(papers[ATTENTION].provenance).toEqual(AGENT);
        const ops = await page.evaluate(() => window.__ops);
        expect(ops).toHaveLength(1);
        expect(ops[0].op).toBe("batch");
        expect(ops[0].ops.map((o) => [o.op, o.id, o.enrichment, o.ifEmpty])).toEqual([
            ["patch", ATTENTION, true, ["note", "doi"]],
            ["patch", BIORXIV, true, ["note", "doi"]],
        ]);
        expect((await runPanel()).buttons).toEqual(["m-pubrun-close"]);
        // the filter left: the run's line stays, until closed
        await page.click("#m-unpublished");
        expect(await runPanel()).toMatchObject({
            shown: true,
            head: null,
            line: "Checked 2 · 2 found",
        });
        await page.click("#m-pubrun-close");
        expect((await runPanel()).shown).toBe(false);
    });

    it("should make Find published versions the primary button only while no proposal waits", async function () {
        await open(1440, withPreprints());
        await answerServices({}, RECORDED);
        const primary = () =>
            page.$eval("#m-pubrun-start", (b) =>
                b.classList.contains("pm-btn-primary"),
            );
        await page.click("#m-unpublished");
        expect(await primary()).toBe(true);
        await page.click("#m-pubrun-start");
        await runOver();
        expect(await primary()).toBe(false);
        await page.click("#m-pubrun-accept-all");
        await page.waitForFunction(() => !document.querySelector(".m-pubrun-row"));
        expect(await primary()).toBe(true);
    });

    it("should offer no Semantic Scholar API key when it did not limit requests", async function () {
        // (before the test where it does: the background then asks it nothing for a minute)
        await open(1440, withPreprints());
        await answerServices({ "api.openalex.org": (r) => r.abort() });
        await page.click("#m-unpublished");
        await page.click("#m-pubrun-start");
        await runOver();
        expect(
            await page.$eval("#m-pubrun-why", (el) => [
                el.hidden,
                el.textContent,
                !!el.querySelector("a"),
            ]),
        ).toEqual([false, "openalex.org didn’t answer (2)", false]);
    });

    it("should say why papers were not fully checked, with the services' reasons, and offer a Semantic Scholar API key only when it limited requests", async function () {
        // (the last asking Semantic Scholar: its 429 blocks the background for a minute)
        await open(1440, withPreprints());
        // Semantic Scholar limits PaperMemory, OpenAlex does not answer, no one finds anything
        await answerServices({
            "api.semanticscholar.org": { status: 429, body: "" },
            "api.openalex.org": (r) => r.abort(),
        });
        const why = () =>
            page.evaluate(() => {
                const el = document.getElementById("m-pubrun-why");
                return {
                    hidden: el.hidden,
                    text: el.textContent,
                    href: el.querySelector("a")?.getAttribute("href") ?? null,
                };
            });
        await page.click("#m-unpublished");
        await page.click("#m-pubrun-start");
        await runOver();
        expect((await runPanel()).line).toBe(
            "Checked 2 · 0 found · 2 not fully checked",
        );
        const limited = await why();
        expect(limited.hidden).toBe(false);
        expect(limited.text).toMatch(
            /^semanticscholar\.org limited requests \(2\) · openalex\.org didn’t answer \(2\) · Add a Semantic Scholar API key$/,
        );
        expect(limited.href).toMatch(/options\.html#s2-key$/);
    });

    it("should offer an OpenAlex API key when it limited requests", async function () {
        // (the last asking OpenAlex: its 429 blocks the background for a minute)
        await open(1440, withPreprints());
        await answerServices({
            "api.semanticscholar.org": { status: 429, body: "" },
            "api.openalex.org": { status: 429, body: "" },
        });
        await page.click("#m-unpublished");
        await page.click("#m-pubrun-start");
        await runOver();
        const why = await page.evaluate(() => {
            const el = document.getElementById("m-pubrun-why");
            return {
                text: el.textContent,
                hrefs: [...el.querySelectorAll("a")].map((a) => a.getAttribute("href")),
            };
        });
        expect(why.text).toBe(
            "semanticscholar.org limited requests (2) · openalex.org limited requests (2) · Add a Semantic Scholar API key · Add an OpenAlex API key",
        );
        expect(why.hrefs).toEqual([
            "/options.html#s2-key",
            "/options.html#openalex-key",
        ]);
    });

    // Possible duplicates (their filter): pairs of records that may be one paper
    const PUB = "CVF-ICCV-2017_zhu"; // CG's published record: the same title
    const PRE = "Arxiv-2206.00001"; // RSC's preprint: the same DOI
    const WEB = "Website_arxiv-1703-10593"; // CG's abstract page as a website: its arXiv id
    /** The test Memory with two pairs: CG (no venue) and PUB, RSC and PRE */
    const withDuplicates = () => {
        const data = structuredClone(testData);
        data[CG].venue = "";
        data[PUB] = {
            ...structuredClone(testData[CG]),
            id: PUB,
            source: "cvf",
            venue: "ICCV",
            title: "Unpaired image-to-image translation using cycle-consistent adversarial networks",
            pdfLink:
                "https://openaccess.thecvf.com/content_ICCV_2017/papers/Zhu_Unpaired_Image-To-Image_Translation_ICCV_2017_paper.pdf",
            tags: ["iccv"],
            note: "published",
            count: 2,
            addDate: "2025-03-01T12:00:00.000Z",
            lastOpenDate: "2025-08-01T12:00:00.000Z",
        };
        data[PRE] = {
            ...structuredClone(testData[RSC]),
            id: PRE,
            source: "arxiv",
            venue: "",
            title: '<img src=x onerror="window.__pmXss=1">A nanowire preprint',
            doi: "10.1039/d2dd00066k",
            pdfLink: "https://arxiv.org/pdf/2206.00001.pdf",
            lastOpenDate: "2025-08-03T12:00:00.000Z",
        };
        return data;
    };
    /** The panel: its title, Merge all, each pair's cards ("Keeps | title | …") and why */
    const dupsPanel = () =>
        page.evaluate(() => {
            const $ = (id) => document.getElementById(id);
            return {
                shown: !$("m-dups").hidden,
                title: $("m-dups-title").textContent,
                mergeAll: !$("m-dups-merge-all").disabled,
                pairs: [...document.querySelectorAll(".m-dup-row")].map((row) => [
                    ...[...row.querySelectorAll(".m-dup-paper")].map((card) =>
                        [...card.children].map((c) => c.textContent).join(" | "),
                    ),
                    row.querySelector(".m-dup-why").textContent,
                ]),
            };
        });
    /** The sidebar's entry: "<aria-current> Possible duplicates <count>", null when hidden */
    const dupsEntry = () =>
        page.$eval("#m-duplicates", (a) =>
            a.hidden
                ? null
                : [
                      a.getAttribute("aria-current"),
                      ...[...a.querySelectorAll("span")].map((s) => s.textContent),
                  ].join(" "),
        );
    /**
     * Focuses then clicks a pair's button (swap, merge or dismiss), the pair by one of its
     * ids, in one step: the views may draw the list again at any time (a dialog closed)
     */
    const clickPair = (id, act) =>
        page.evaluate(
            (id, act) => {
                const button = [...document.querySelectorAll(".m-dup-row")]
                    .find((row) => row.dataset.key.split("\n").includes(id))
                    .querySelector(`[data-dup="${act}"]`);
                button.focus();
                button.click();
            },
            id,
            act,
        );
    /** The focused control: [data-dup, its pair's key] */
    const focusedPair = () =>
        page.evaluate(() => [
            document.activeElement.dataset.dup,
            document.activeElement.closest(".m-dup-row")?.dataset.key,
        ]);
    /**
     * Memory operations sent (when) and files downloaded, an <a download> clicked or through
     * the downloads API (its id), in order
     */
    const recordOpsAndDownloads = () =>
        page.evaluate(() => {
            window.__events = [];
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, cb) => {
                if (msg?.type === "memory")
                    window.__events.push({ op: msg.op, at: Date.now() });
                return send(msg, cb);
            };
            HTMLAnchorElement.prototype.click = function () {
                if (this.download)
                    window.__events.push({ download: this.download, href: this.href });
            };
            const download = chrome.downloads.download.bind(chrome.downloads);
            chrome.downloads.download = (options, cb) =>
                download(options, (id) => {
                    window.__events.push({ download: options.filename, id });
                    cb(id);
                });
        });
    /** The browser's downloads go to a new folder (never the user's), or are refused */
    const downloadsTo = async (behavior) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-merge-all-"));
        const cdp = await browser.target().createCDPSession();
        await cdp.send("Browser.setDownloadBehavior", { behavior, downloadPath: dir });
        return dir;
    };
    /** A Memory operation sent from another page */
    const elsewhere = (op) =>
        page.evaluate(
            (op) =>
                new Promise((r) =>
                    chrome.runtime.sendMessage({ type: "memory", op }, r),
                ),
            op,
        );
    const toastSays = (text) =>
        page.waitForFunction(
            (text) =>
                document.querySelector("#popup-feedback-copied span")?.textContent ===
                text,
            {},
            text,
        );
    /**
     * Closes the dialog with one of its buttons ("" Cancel, "ok"), once its close event fired
     * (a task after it closed: a dialog opened before then gets that event)
     */
    const closeDialog = async (value) => {
        await page.evaluate(() => {
            window.__dialogClosed = false;
            document
                .getElementById("o-dialog")
                .addEventListener("close", () => (window.__dialogClosed = true), {
                    once: true,
                });
        });
        await page.click(`#o-dialog-foot button[value="${value}"]`);
        await page.waitForFunction(() => window.__dialogClosed === true);
    };

    it("should list the possible duplicates (title, DOI) with the record each keeps, filter their papers, show every text as text, swap the record kept, and not draw the pairs again for a search that lists the same", async function () {
        await open(1440, testData);
        expect(await dupsEntry()).toBe(null); // none: no entry
        await page.close();
        await open(1440, withDuplicates());
        expect(await dupsEntry()).toBe("false Possible duplicates 2");
        expect((await dupsPanel()).shown).toBe(false);
        await page.click("#m-duplicates");
        expect(await dupsEntry()).toBe("true Possible duplicates 2");
        expect(await page.$eval("#m-all", (a) => a.getAttribute("aria-current"))).toBe(
            "false",
        );
        expect(
            await page.$$eval("#memory-pills .pm-chip", (chips) =>
                chips.map((c) => c.textContent),
            ),
        ).toEqual(["Possible duplicates"]);
        expect((await rowIds()).sort()).toEqual([CG, PRE, PUB, RSC].sort());
        const panel = await dupsPanel();
        expect(panel).toMatchObject({
            shown: true,
            title: "Possible duplicates · 2",
            mergeAll: true,
        });
        // in the list's order (last opened first); the published record kept
        expect(panel.pairs[0][0]).toMatch(
            /^Keeps \| Semi-supervised machine learning workflow .* \| .*2022 · Lu, Montz \+2 \| Added 2 Aug 2025 · 1 visit$/,
        );
        expect(panel.pairs[0][1]).toBe(
            'Merged into it | <img src=x onerror="window.__pmXss=1">A nanowire preprint | arXiv 2022 · Lu, Montz +2 | Added 2 Aug 2025 · 1 visit',
        );
        expect(panel.pairs[0][2]).toBe(
            "Same DOI · the tags, notes, projects and visits of both are kept",
        );
        expect(panel.pairs[1]).toEqual([
            "Keeps | Unpaired image-to-image translation using cycle-consistent adversarial networks | ICCV 2017 · Zhu, Park +2 | Added 1 Mar 2025 · 2 visits",
            "Merged into it | Unpaired Image-to-Image Translation using Cycle-Consistent Adversarial Networks | arXiv 2017 · Zhu, Park +2 | Added 2 Aug 2025 · 1 visit",
            "Same title · the tags, notes, projects and visits of both are kept",
        ]);
        // a site's text is never markup
        expect(await page.$(".m-dup-row img")).toBe(null);
        expect(await page.evaluate(() => window.__pmXss)).toBeUndefined();
        // a search that lists the same pairs: they are not drawn again
        await page.evaluate(() => (document.querySelector(".m-dup-row").__pmDrawn = 1));
        await page.type("#memory-search", "a");
        await sleep(400);
        expect(
            await page.evaluate(() => document.querySelector(".m-dup-row").__pmDrawn),
        ).toBe(1);
        await page.click("#memory-search-x");
        await page.click("#m-duplicates");
        // ⇄: the other record is kept, the focus stays on ⇄
        await clickPair(CG, "swap");
        expect((await dupsPanel()).pairs[1][0]).toMatch(
            /^Keeps \| Unpaired Image-to-Image/,
        );
        expect((await dupsPanel()).pairs[1][1]).toMatch(
            /^Merged into it \| Unpaired image/,
        );
        expect(await focusedPair()).toEqual(["swap", `${CG}\n${PUB}`]);
        await clickPair(CG, "swap");
        expect((await dupsPanel()).pairs[1][0]).toMatch(/^Keeps \| Unpaired image/);
        // the filter off: no panel, the entry stays while there are pairs
        await page.click("#m-duplicates");
        expect((await dupsPanel()).shown).toBe(false);
        expect(await dupsEntry()).toBe("false Possible duplicates 2");
        expect((await rowIds()).length).toBe(5);
    });

    it("should merge a pair after a confirmation: the record kept with the user's data of both, the other gone, its urls leading to the one kept", async function () {
        const data = withDuplicates();
        Object.assign(data[CG], {
            tags: ["gan", "to-read"],
            note: "preprint note",
            count: 3,
            provenance: AGENT,
            projectHashes: [AGENT.projectHash],
        });
        await open(1440, data);
        const hashes = await page.evaluate((cg) => {
            const { miniHash } = PMDebug.functions;
            const paper = PMDebug.config.state.papers[cg];
            return {
                visited: miniHash("https://proxy.example.org/arxiv.org/abs/1703.10593"),
                abs: miniHash(PMDebug.paper.paperToAbs(paper)),
                pdf: miniHash(PMDebug.paper.paperToPDF(paper)),
            };
        }, CG);
        await page.evaluate(
            (urls) =>
                new Promise((r) => chrome.storage.local.set({ urlHashToId: urls }, r)),
            { [hashes.visited]: CG, other: RSC },
        );
        await page.click("#m-duplicates");
        const before = await stored();
        // Cancel: nothing changes
        await clickPair(CG, "merge");
        await page.waitForSelector("#o-dialog[open]");
        expect(await page.$eval("#o-dialog-title", (el) => el.textContent)).toBe(
            "Merge these two papers?",
        );
        expect(
            await page.$$eval("#o-dialog-body p", (ps) => ps.map((p) => p.textContent)),
        ).toEqual([
            "“Unpaired image-to-image translation using cycle-consistent adversarial networks” (ICCV 2017) stays, with the tags, notes, projects and visits of both.",
            "“Unpaired Image-to-Image Translation using Cycle-Consistent Adversarial Networks” (arXiv 2017) is merged into it.",
            "This can’t be undone, except by restoring a copy of your Memory from Settings → Automatic backups.",
        ]);
        await closeDialog("");
        expect(await stored()).toEqual(before);
        await clickPair(CG, "merge");
        await page.waitForSelector("#o-dialog[open]");
        await closeDialog("ok");
        await toastSays("2 papers merged into one");
        await page.waitForFunction(
            () => document.querySelectorAll(".m-dup-row").length === 1,
        );
        const { papers, papersRevision } = await stored();
        expect(papersRevision).toBe(before.papersRevision + 1);
        expect(papers[CG]).toBe(undefined);
        const kept = papers[PUB];
        expect(kept.venue).toBe("ICCV");
        expect(kept.tags).toEqual(["gan", "iccv", "to-read"]);
        expect(kept.note).toBe("published\n\npreprint note");
        expect(kept.count).toBe(5);
        expect(kept.addDate).toBe("2025-03-01T12:00:00.000Z");
        expect(kept.projectHashes).toEqual([AGENT.projectHash]);
        // released, without the Project's hash: one of the two may be the user's
        expect(kept.provenance.releasedAt).toBeTruthy();
        expect(kept.provenance.clientId).toBe(undefined);
        expect(kept.provenance.projectHash).toBe(undefined);
        // the urls of the record merged away lead to the one kept (urlHashToId)
        const urls = await page.evaluate(
            () =>
                new Promise((r) =>
                    chrome.storage.local.get("urlHashToId", (d) => r(d.urlHashToId)),
                ),
        );
        expect(urls).toEqual({
            [hashes.visited]: PUB,
            [hashes.abs]: PUB,
            [hashes.pdf]: PUB,
            other: RSC,
        });
        // the papers that are no possible duplicate any more leave the list
        expect((await rowIds()).sort()).toEqual([PRE, RSC].sort());
        expect(await dupsEntry()).toBe("true Possible duplicates 1");
        expect((await dupsPanel()).title).toBe("Possible duplicates · 1");
    });

    it("should let a restored Memory undo a merge: the urls of the record merged away lead to it again", async function () {
        await open(1440, withDuplicates());
        await page.evaluate(
            () => new Promise((r) => chrome.storage.local.set({ urlHashToId: {} }, r)),
        );
        const before = await stored();
        const resolve = () =>
            page.evaluate(async () => [
                await PMDebug.urls.parseIdFromUrl("https://arxiv.org/abs/2206.00001"),
                await PMDebug.urls.parseIdFromUrl(
                    "https://arxiv.org/pdf/2206.00001.pdf",
                ),
            ]);
        expect(await resolve()).toEqual([PRE, PRE]);
        // PRE merged into RSC (the same DOI, other titles: only the url map leads to RSC)
        await page.click("#m-duplicates");
        await clickPair(PRE, "merge");
        await page.waitForSelector("#o-dialog[open]");
        await closeDialog("ok");
        await toastSays("2 papers merged into one");
        await page.reload({ waitUntil: "networkidle0" });
        await page.waitForFunction(() => window.__pmFullMemoryReady === true);
        expect(await resolve()).toEqual([RSC, RSC]);
        // the Memory restored from a file saved before the merge (options page)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-restore-"));
        const file = path.join(dir, "before.json");
        fs.writeFileSync(file, JSON.stringify(before.papers));
        try {
            await page.goto(
                pmURLs.popupURL.replace("popup.html", "options.html#data"),
                {
                    waitUntil: "networkidle0",
                },
            );
            await page.waitForFunction(
                () => document.documentElement.dataset.optionsReady === "true",
                { timeout: 15000 },
            );
            // the copy of the current Memory a restore downloads first: not made
            await page.evaluate(() => (HTMLAnchorElement.prototype.click = () => {}));
            const [chooser] = await Promise.all([
                page.waitForFileChooser(),
                page.click("#overwrite-choose"),
            ]);
            await chooser.accept([file]);
            await page.waitForSelector("#o-dialog[open]");
            await page.click('#o-dialog-foot button[value="replace"]');
            await page.waitForFunction(
                () =>
                    document
                        .getElementById("overwriteFeedback")
                        .textContent.startsWith("Memory replaced"),
                { timeout: 10000 },
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        await page.goto(pmURLs.fullMemoryURL, { waitUntil: "networkidle0" });
        await page.waitForFunction(() => window.__pmFullMemoryReady === true);
        expect((await stored()).papers[PRE]).toBeDefined();
        expect(await resolve()).toEqual([PRE, PRE]);
    });

    it("should set a pair aside with Not duplicates, in the Memory (__notDuplicates, no paper), followed by another open page and after a reload", async function () {
        await open(1440, withDuplicates());
        const other = await browser.newPage();
        try {
            await other.setViewport({ width: 1440, height: 900 });
            await other.goto(pmURLs.fullMemoryURL, { waitUntil: "networkidle0" });
            await other.waitForFunction(() => window.__pmFullMemoryReady === true);
            await other.click("#m-duplicates");
            // this page in front (clicks and animation frames need a visible tab)
            await page.bringToFront();
            await page.click("#m-duplicates");
            const before = await stored();
            await clickPair(CG, "dismiss");
            await toastSays("Set aside as not duplicates");
            await page.waitForFunction(
                () => document.querySelectorAll(".m-dup-row").length === 1,
            );
            const { papers, papersRevision } = await stored();
            expect(papersRevision).toBe(before.papersRevision + 1);
            expect(papers.__notDuplicates).toEqual([[CG, PUB]]);
            // no paper changed
            const { __notDuplicates, ...rest } = papers;
            expect(rest).toEqual(before.papers);
            // the focus goes to the first control (⇄) of the pair now in its place
            expect(await focusedPair()).toEqual(["swap", `${PRE}\n${RSC}`]);
            expect((await rowIds()).sort()).toEqual([PRE, RSC].sort());
            expect(await dupsEntry()).toBe("true Possible duplicates 1");
            // another full Memory follows (only the pairs changed, no paper did); in the
            // background, it has no animation frames: checked every 100 ms
            await other.waitForFunction(
                () => document.querySelectorAll(".m-dup-row").length === 1,
                { polling: 100, timeout: 5000 },
            );
            // a reload: still set aside, and no paper (All papers counts 5)
            await page.reload({ waitUntil: "networkidle0" });
            await page.waitForFunction(() => window.__pmFullMemoryReady === true);
            expect(await dupsEntry()).toBe("false Possible duplicates 1");
            expect(await page.$eval("#memory-count", (el) => el.textContent)).toBe("5");
            expect((await rowIds()).length).toBe(5);
        } finally {
            await other.close();
        }
    });

    it("should set aside one pair per key press or click: a key held down, or a double click's second click on the pair now in its place, does nothing", async function () {
        const data = withDuplicates();
        data.Website_jmlr = {
            ...structuredClone(testData[JMLR]),
            id: "Website_jmlr",
            source: "website",
            venue: "",
            pdfLink: "https://jmlr.example.org/",
        };
        await open(1440, data);
        await page.click("#m-duplicates");
        const setAside = async () =>
            ((await stored()).papers.__notDuplicates ?? []).length;
        // Enter held down on the first pair's Not duplicates
        await page.focus('.m-dup-row [data-dup="dismiss"]');
        await page.keyboard.down("Enter");
        await toastSays("Set aside as not duplicates");
        const next = await focusedPair();
        expect(next[0]).toBe("swap");
        const kept = (await dupsPanel()).pairs[0][0];
        await page.keyboard.down("Enter"); // repeated by the held key
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        await sleep(300);
        expect(await setAside()).toBe(1);
        expect((await dupsPanel()).pairs[0][0]).toBe(kept); // ⇄ was not pressed
        expect(await focusedPair()).toEqual(next);
        // a double click on Not duplicates: its second click lands on the next pair
        const center = async () => {
            const box = await (
                await page.$('.m-dup-row [data-dup="dismiss"]')
            ).boundingBox();
            return [box.x + box.width / 2, box.y + box.height / 2];
        };
        await page.mouse.click(...(await center()));
        await page.waitForFunction(
            () => document.querySelectorAll(".m-dup-row").length === 1,
        );
        await page.mouse.move(...(await center()));
        await page.mouse.down({ clickCount: 2 });
        await page.mouse.up({ clickCount: 2 });
        await sleep(300);
        expect(await setAside()).toBe(2);
        expect((await dupsPanel()).pairs.length).toBe(1);
    });

    it("should merge all the pairs listed after a warning, once the browser says the Memory is saved to a file, in one queued operation; three records of one paper end as one", async function () {
        const dir = await downloadsTo("allow");
        try {
            const data = withDuplicates();
            data[WEB] = {
                ...structuredClone(testData[CG]),
                id: WEB,
                source: "website",
                venue: "",
                title: "[1703.10593] Unpaired Image-to-Image Translation",
                pdfLink: "https://arxiv.org/abs/1703.10593",
                tags: ["web"],
                addDate: "2025-10-01T12:00:00.000Z",
                lastOpenDate: "2025-08-02T12:00:00.000Z",
            };
            await open(1440, data);
            await page.click("#m-duplicates");
            // three records of CG's paper: two pairs, from the one kept (PUB)
            expect((await dupsPanel()).title).toBe("Possible duplicates · 3");
            const before = await stored();
            await recordOpsAndDownloads();
            // Cancel: no download, no change
            await page.click("#m-dups-merge-all");
            await page.waitForSelector("#o-dialog[open]");
            expect(await page.$eval("#o-dialog-title", (el) => el.textContent)).toBe(
                "Merge 3 pairs?",
            );
            expect(
                await page.$$eval("#o-dialog-body p", (ps) =>
                    ps.map((p) => p.textContent),
                ),
            ).toEqual([
                "Each pair becomes the paper it keeps, with the tags, notes, projects and visits of both.",
                "This can’t be undone. A copy of your Memory is saved to your downloads first, and nothing is merged unless it is. Settings → Automatic backups also keeps weekly copies.",
            ]);
            expect(
                await page.$eval('#o-dialog-foot button[value="ok"]', (b) => [
                    b.textContent,
                    b.className,
                ]),
            ).toEqual(["Merge 3 pairs", "pm-btn pm-btn-danger-solid"]);
            await closeDialog("");
            expect(await page.evaluate(() => window.__events)).toEqual([]);
            await page.click("#m-dups-merge-all");
            await page.waitForSelector("#o-dialog[open]");
            await closeDialog("ok");
            await toastSays("Merged 3 pairs");
            const events = await page.evaluate(() => window.__events);
            // the file first (the downloads API), then one batch
            expect(events.map((e) => (e.download ? "download" : e.op.op))).toEqual([
                "download",
                "batch",
            ]);
            expect(events[0].download).toMatch(/^PaperMemory-data-.*\.json$/);
            const item = await page.evaluate(
                (id) =>
                    new Promise((r) =>
                        chrome.downloads.search({ id }, ([i]) =>
                            r({ state: i.state, file: i.filename, end: i.endTime }),
                        ),
                    ),
                events[0].id,
            );
            // complete before the batch, in the folder of this test, the Memory as it was
            expect(item.state).toBe("complete");
            expect(new Date(item.end).getTime()).toBeLessThanOrEqual(events[1].at);
            expect(item.file).toContain(path.basename(dir));
            expect(JSON.parse(fs.readFileSync(item.file, "utf8"))).toEqual(
                before.papers,
            );
            expect(events[1].op.ops.every((o) => o.op === "mergeRecords")).toBe(true);
            const { papers, papersRevision } = await stored();
            expect(papersRevision).toBe(before.papersRevision + 1);
            for (const id of [CG, WEB, PRE]) expect(papers[id]).toBe(undefined);
            expect(papers[PUB].tags).toEqual(["gan", "iccv", "vision", "web"]);
            expect(papers[PUB].count).toBe(4);
            expect(papers[RSC].doi).toBe("10.1039/D2DD00066K");
            // none left: the entry stays while the filter is on, Merge all off
            await page.waitForFunction(() => !document.querySelector(".m-dup-row"));
            expect(await dupsPanel()).toMatchObject({
                title: "Possible duplicates · 0",
                mergeAll: false,
            });
            expect(await dupsEntry()).toBe("true Possible duplicates 0");
            await page.click("#m-all");
            expect(await dupsEntry()).toBe(null);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("should merge nothing when the browser does not save the Memory to a file", async function () {
        const dir = await downloadsTo("deny");
        try {
            await open(1440, withDuplicates());
            await page.click("#m-duplicates");
            const before = await stored();
            await recordOpsAndDownloads();
            await page.click("#m-dups-merge-all");
            await page.waitForSelector("#o-dialog[open]");
            await closeDialog("ok");
            await toastSays("Couldn’t save a copy of your Memory: nothing merged");
            const events = await page.evaluate(() => window.__events);
            expect(events.map((e) => (e.download ? "download" : e.op.op))).toEqual([
                "download",
            ]);
            expect(await stored()).toEqual(before);
            expect((await dupsPanel()).pairs.length).toBe(2);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("should, without the downloads API, download the Memory before the warning, which names the file", async function () {
        await open(1440, withDuplicates());
        await page.click("#m-duplicates");
        await recordOpsAndDownloads();
        await page.evaluate(() => (chrome.downloads.download = undefined));
        await page.click("#m-dups-merge-all");
        await page.waitForSelector("#o-dialog[open]");
        const [download] = await page.evaluate(() => window.__events);
        expect(download.download).toMatch(/^PaperMemory-data-.*\.json$/);
        expect(
            await page.$$eval("#o-dialog-body p", (ps) => ps.map((p) => p.textContent)),
        ).toEqual([
            "Each pair becomes the paper it keeps, with the tags, notes, projects and visits of both.",
            `This can’t be undone. A copy of your Memory was downloaded first: ${download.download}. Settings → Automatic backups also keeps weekly copies.`,
        ]);
        await closeDialog("ok");
        await toastSays("Merged 2 pairs");
        const events = await page.evaluate(() => window.__events);
        expect(events.map((e) => (e.download ? "download" : e.op.op))).toEqual([
            "download",
            "batch",
        ]);
    });

    it("should merge only the pairs still listed as they were: one set aside elsewhere while the question is open is not merged", async function () {
        // Merge
        await open(1440, withDuplicates());
        await page.click("#m-duplicates");
        await clickPair(CG, "merge");
        await page.waitForSelector("#o-dialog[open]");
        expect((await elsewhere({ op: "notDuplicates", ids: [CG, PUB] })).ok).toBe(
            true,
        );
        await closeDialog("ok");
        await toastSays("Not merged: these papers changed meanwhile");
        expect((await stored()).papers[CG]).toBeDefined();
        // Merge all: the other pair only
        const dir = await downloadsTo("allow");
        try {
            await page.close();
            await open(1440, withDuplicates());
            await page.click("#m-duplicates");
            await page.click("#m-dups-merge-all");
            await page.waitForSelector("#o-dialog[open]");
            await elsewhere({ op: "notDuplicates", ids: [CG, PUB] });
            await closeDialog("ok");
            await toastSays("Merged 1 of 2 pairs: the others changed meanwhile");
            const { papers } = await stored();
            expect(papers[CG]).toBeDefined();
            expect(papers[PUB]).toBeDefined();
            expect(papers[PRE]).toBe(undefined);
            expect(papers.__notDuplicates).toEqual([[CG, PUB]]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("should draw at most 100 pairs, say how many there are, and merge all only those drawn", async function () {
        const data = structuredClone(testData);
        for (let i = 0; i < 101; i++)
            for (const [id, source] of [
                [`Arxiv-2101.${String(i).padStart(5, "0")}`, "arxiv"],
                [`Website_twin${i}`, "website"],
            ])
                data[id] = {
                    ...structuredClone(testData[JMLR]),
                    id,
                    source,
                    venue: "",
                    title: `Group ${i} paper`,
                    pdfLink: `https://example.org/${id}`,
                };
        await open(1440, data);
        await page.click("#m-duplicates");
        expect(
            await page.evaluate(() => [
                document.getElementById("m-dups-title").textContent,
                document.getElementById("m-dups-shown").hidden,
                document.getElementById("m-dups-shown").textContent,
                document.querySelectorAll(".m-dup-row").length,
            ]),
        ).toEqual([
            "Possible duplicates · 101",
            false,
            "Showing 100 of 101 pairs",
            100,
        ]);
        await page.click("#m-dups-merge-all");
        await page.waitForSelector("#o-dialog[open]");
        expect(await page.$eval("#o-dialog-title", (el) => el.textContent)).toBe(
            "Merge 100 pairs?",
        );
        await closeDialog("");
    });
});
