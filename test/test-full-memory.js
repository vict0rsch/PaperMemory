// fullMemory (the Memory in a tab): the table and its sort headers, tag clicks, bulk select
// and bulk actions through the background queue, the details drawer (900 to 1200px), the
// popup's rows below 900px, the live refresh (selection kept, held while editing), and the
// papers agents added (badge, sidebar filter).

import { expect } from "expect";
import { basename } from "node:path";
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
    });

    after(async function () {
        if (browser && !keepOpen) await browser.close();
    });

    afterEach(async function () {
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
        expect((await untagDialog()).groups).toEqual([["Tags", ["review 2/2", "gan 1/2"]]]);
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
});
