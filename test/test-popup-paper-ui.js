// Test for PaperMemory's Popup UI - When user is on a known paper page
// Starting with a single minimal test to verify the mocking approach

import { expect } from "expect";
import { basename } from "node:path";
import {
    findExtensionId,
    makeBrowser,
    getPMURLs,
    resetPage,
    setStorage,
    getMemoryPapers,
    verifySelectorExists,
    safeClick,
    verifyClipboardContent,
    getClipboardText,
    seedClipboard,
    verifyElementClickable,
    setPreferencesAndReload,
    verifyPageNavigation,
    stubPairingRequests,
    notifyPairingChanged,
} from "./browser.js";

import {
    loadConfig,
    root,
    readJSON,
    indent,
    loadPaperMemoryUtils,
    sleep,
} from "./utilsForTests.js";

await loadPaperMemoryUtils();

const { keepOpen, headless } = loadConfig();
console.log(`\n${basename(import.meta.url)} args:`);
console.log("  headless :", headless);
console.log("  keepOpen :", keepOpen);

const miniHash = PMUtils.functions.miniHash;

describe("Test PaperMemory Popup UI - Known Paper Page", function () {
    var browser;
    var extensionId;
    var pmURLs;
    var testData;
    var arxivPaperId;
    var arxivPaperIdEscaped;
    var arxivPaperUrl;
    var PMPage;

    this.timeout(120000);
    this.slow(60000);

    before(async function () {
        console.log(indent(1) + "Creating browser with PaperMemory extension");
        browser = await makeBrowser(headless);
        PMPage = (await browser.pages())[0];

        extensionId = await findExtensionId(browser);
        if (!extensionId) {
            throw new Error("Extension ID not found - extension not loaded properly");
        }

        pmURLs = getPMURLs(extensionId);

        // Load test data and extract arxiv paper for testing
        testData = readJSON(`${root}/test/data/3-papers-memory.json`);
        const paperIds = Object.keys(testData).filter((key) => !key.startsWith("__"));
        arxivPaperId = paperIds.find((key) => testData[key].source === "arxiv");
        arxivPaperIdEscaped = arxivPaperId.replace(/\./g, "\\.");
        if (!arxivPaperId) {
            throw new Error("No arXiv paper found in test data");
        }

        arxivPaperUrl = testData[arxivPaperId].pdfLink;
        // Set up test data in storage
        await resetPage(PMPage, pmURLs.popupURL);
        await setStorage(PMPage, "papers", testData);

        console.log(indent(1) + `Test data loaded with arXiv paper: ${arxivPaperId}`);
        console.log(indent(1) + `Paper URL: ${arxivPaperUrl}`);
    });

    after(async function () {
        if (browser && !keepOpen) {
            console.log(indent(1) + "Closing browser.");
            await browser.close();
        }
    });

    // Helper function to setup popup with minimal mocking
    async function setupPopupWithMockedTab(page, paperUrl, paperId) {
        // Mock chrome.tabs.query BEFORE loading the page
        await page.evaluateOnNewDocument((url) => {
            window.chrome = window.chrome || {};
            window.chrome.tabs = window.chrome.tabs || {};
            window.chrome.tabs.query = (queryInfo, callback) => {
                callback([{ url: url, id: 1 }]);
            };
            window.close = () => {
                console.log("window.close() called but mocked for testing");
            };
        }, paperUrl);

        await page.reload({ waitUntil: "networkidle0" });
        await page.waitForFunction(() => window.__pmPopupReady === true, {
            timeout: 10000,
        });
    }

    describe("Basic Popup Setup", function () {
        it("should display paper-specific UI when on a known paper page", async function () {
            // Setup popup with mocked tab
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Check that the paper-specific container is visible
            await verifySelectorExists("#isArxiv", PMPage);

            // Check that paper title is displayed
            const titleElement = await verifySelectorExists(
                "#popup-paper-title",
                PMPage,
            );
            const titleText = await titleElement.evaluate((el) => el.innerText);
            expect(titleText).toBeTruthy();
            expect(titleText.length).toBeGreaterThan(0);

            // Check that authors are displayed
            const authorsElement = await verifySelectorExists("#popup-authors", PMPage);
            const authorsText = await authorsElement.evaluate((el) => el.innerText);
            expect(authorsText).toBeTruthy();
        });
    });

    describe("Displayed paper data matches test data", function () {
        const paperIds = Object.keys(
            readJSON(`${root}/test/data/3-papers-memory.json`),
        ).filter((key) => !key.startsWith("__"));
        paperIds.forEach((paperId) => {
            it(`should display the correct paper data for ${paperId}`, async function () {
                // Setup popup with mocked tab
                const paperData = testData[paperId];
                await setupPopupWithMockedTab(PMPage, paperData.pdfLink, paperId);
                // Check that the paper-specific container is visible
                await verifySelectorExists("#isArxiv", PMPage);
                // check that the paper data matches the test data
                const displayedPaperData = await PMPage.evaluate(
                    (paperId) => PMDebug.config.state.papers[paperId],
                    paperId,
                );
                expect(displayedPaperData).toEqual(paperData);

                const titleEl = await verifySelectorExists(
                    "#popup-paper-title",
                    PMPage,
                );
                const titleText = await titleEl.evaluate((el) => el.innerText);
                expect(miniHash(titleText)).toBe(miniHash(paperData.title));

                // first 3 authors, then "+N more" shows the rest
                const authorCount = paperData.author.split(" and ").length;
                const more = await PMPage.$("#popup-authors-more");
                expect(!!more).toBe(authorCount > 3);
                if (more) {
                    expect(await more.evaluate((el) => el.innerText)).toBe(
                        `+${authorCount - 3} more`,
                    );
                    await more.click();
                }
                const authorsEl = await verifySelectorExists("#popup-authors", PMPage);
                const authorsText = await authorsEl.evaluate((el) => el.innerText);
                expect(
                    authorsText
                        .split(",")
                        .map((a) => a.trim())
                        .join(" and "),
                ).toBe(paperData.author);

                const codeLinkEl = await verifySelectorExists(
                    "#popup-code-link",
                    PMPage,
                );
                const codeLinkText = await codeLinkEl.evaluate((el) => el.innerText);
                expect(miniHash(codeLinkText)).toBe(miniHash(paperData.codeLink));
            });
        });
    });

    describe("Copy Actions", function () {
        before(async function () {
            // Set up clipboard permissions
            try {
                const context = browser.defaultBrowserContext();
                await context.overridePermissions(pmURLs.popupURL, [
                    "clipboard-read",
                    "clipboard-sanitized-write",
                    "clipboard-write",
                ]);
                console.log(indent(1) + "✓ Clipboard permissions granted");
            } catch (error) {
                console.log(
                    indent(1) + "⚠ Could not set clipboard permissions:",
                    error.message,
                );
            }
        });

        it("should be able to read and write to the clipboard", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            const testText = "test clipboard paper memory";
            await PMPage.evaluate((text) => {
                return navigator.clipboard.writeText(text);
            }, testText);
            await verifyClipboardContent(testText, false, PMPage);
        });

        it("should copy paper link to clipboard", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Get paper data to determine expected URL
            const paperData = testData[arxivPaperId];

            // Find and click the copy link button
            const copyLinkSelector = `#popup-memory-item-copy-link--${arxivPaperIdEscaped}`;
            const copyLinkBtn = await verifySelectorExists(copyLinkSelector, PMPage);
            await seedClipboard(PMPage);
            await safeClick(copyLinkSelector, PMPage);

            // Verify clipboard contains the correct URL
            const clipboardText = await getClipboardText(PMPage);
            expect(clipboardText).toBeTruthy();
            expect(clipboardText).toMatch(/^https?:\/\//); // Should be a URL

            // Verify it contains expected domain based on paper source
            if (paperData.source === "arxiv") {
                expect(clipboardText).toContain("arxiv.org");
            }

            // Verify feedback message
            const feedbackElement = await verifySelectorExists(
                "#popup-feedback-copied",
                PMPage,
            );
            const feedbackText = await feedbackElement.evaluate((el) => el.textContent);
            expect(feedbackText).toContain("copied");
        });

        it("should copy paper hyperlink to clipboard", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Get paper data to determine expected content
            const paperData = testData[arxivPaperId];

            // Find and click the copy hyperlink button
            const copyHyperlinkSelector = `#popup-memory-item-copy-hyperlink--${arxivPaperIdEscaped}`;
            const copyHyperlinkBtn = await verifySelectorExists(
                copyHyperlinkSelector,
                PMPage,
            );
            await seedClipboard(PMPage);
            await safeClick(copyHyperlinkSelector, PMPage);

            // Verify clipboard contains both title and URL
            const clipboardText = await getClipboardText(PMPage);
            expect(clipboardText).toBeTruthy();
            expect(clipboardText).toContain(paperData.title);
            expect(clipboardText).toMatch(/https?:\/\//);

            // Verify feedback message
            const feedbackElement = await verifySelectorExists(
                "#popup-feedback-copied",
                PMPage,
            );
            const feedbackText = await feedbackElement.evaluate((el) => el.textContent);
            expect(feedbackText).toContain("Rich link copied");
        });

        it("should copy markdown link to clipboard", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Get paper data to determine expected content
            const paperData = testData[arxivPaperId];

            // Find and click the copy markdown button
            const copyMdSelector = `#popup-memory-item-md--${arxivPaperIdEscaped}`;
            const copyMdBtn = await verifySelectorExists(copyMdSelector, PMPage);
            await seedClipboard(PMPage);
            await safeClick(copyMdSelector, PMPage);

            // Verify clipboard contains valid markdown format [title](url)
            const clipboardText = await getClipboardText(PMPage);
            expect(clipboardText).toBeTruthy();
            expect(clipboardText).toMatch(/^\[.+\]\(https?:\/\/.+\)$/);
            expect(clipboardText).toContain(paperData.title);

            // Verify feedback message
            const feedbackElement = await verifySelectorExists(
                "#popup-feedback-copied",
                PMPage,
            );
            const feedbackText = await feedbackElement.evaluate((el) => el.textContent);
            expect(feedbackText).toContain("Markdown");
            expect(feedbackText).toContain("copied");
        });

        it("should copy bibtex citation to clipboard", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Get paper data to determine expected content
            const paperData = testData[arxivPaperId];

            // Find and click the copy bibtex button
            const copyBibtexSelector = `#popup-memory-item-bibtex--${arxivPaperIdEscaped}`;
            const copyBibtexBtn = await verifySelectorExists(
                copyBibtexSelector,
                PMPage,
            );
            await seedClipboard(PMPage);
            await safeClick(copyBibtexSelector, PMPage);

            // Verify clipboard contains valid bibtex format
            const clipboardText = await getClipboardText(PMPage);
            expect(clipboardText).toBeTruthy();
            expect(clipboardText).toMatch(/^@\w+\{/); // Should start with @type{
            expect(clipboardText).toMatch(/title\s*=\s*\{/);
            expect(clipboardText).toMatch(/author\s*=\s*\{/);

            // Verify feedback message
            const feedbackElement = await verifySelectorExists(
                "#popup-feedback-copied",
                PMPage,
            );
            const feedbackText = await feedbackElement.evaluate((el) => el.textContent);
            expect(feedbackText).toContain("BibTeX");
            expect(feedbackText).toContain("copied");
        });
    });

    describe("External Link Actions", function () {
        it("should have paper link button that is clickable", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Find and verify the paper link button exists and is clickable
            const paperLinkSelector = `#popup-memory-item-link--${arxivPaperIdEscaped}`;
            const paperLinkBtn = await verifySelectorExists(paperLinkSelector, PMPage);
            await verifyElementClickable(paperLinkBtn, PMPage);

            // Verify the button's accessible name (no native title: it has its own tooltip)
            const label = await paperLinkBtn.evaluate((el) => el.getAttribute("aria-label"));
            expect(label).toContain("Open");
            expect(label).toContain("tab");
            expect(await paperLinkBtn.evaluate((el) => el.hasAttribute("title"))).toBe(false);
        });

        it("should have download PDF button that is clickable", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Find and verify the download button exists and is clickable
            const downloadSelector = `#popup-memory-item-download--${arxivPaperIdEscaped}`;
            const downloadBtn = await verifySelectorExists(downloadSelector, PMPage);
            await verifyElementClickable(downloadBtn, PMPage);

            // Verify the button's accessible name (no native title: it has its own tooltip)
            const label = await downloadBtn.evaluate((el) => el.getAttribute("aria-label"));
            expect(label).toContain("Download PDF");
            expect(await downloadBtn.evaluate((el) => el.hasAttribute("title"))).toBe(false);
        });
    });

    describe("Preference-Dependent External Services", function () {
        async function testExternalServiceButton(
            serviceName,
            preferenceKey,
            buttonClass,
            expectedUrlPattern,
        ) {
            // Set up the popup with mocked tab
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Enable preference and reload
            await setPreferencesAndReload({ [preferenceKey]: true }, PMPage);

            // Re-setup the popup after reload
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            const { button, selector } = await verifyMemoryItemButtonExists(
                arxivPaperId,
                buttonClass,
                PMPage,
            );
            console.log(
                indent(2) + `✓ ${serviceName} button present when preference enabled`,
            );

            await verifyButtonClickable(button, PMPage);
            console.log(indent(2) + `✓ ${serviceName} button is clickable`);

            // Click button and verify navigation
            await safeClick(selector, PMPage);

            // Verify page url
            await verifyPageNavigation(expectedUrlPattern, browser);

            await resetPage(PMPage, pmURLs.popupURL);
        }

        async function verifyMemoryItemButtonExists(paperId, buttonClass, page) {
            const queryId = paperId.replaceAll(".", "\\.");
            const selector = `#popup-memory-item-${buttonClass}--${queryId}`;
            const button = await verifySelectorExists(selector, page);
            return { button, selector };
        }

        async function verifyButtonClickable(button, page) {
            return await verifyElementClickable(button, page);
        }

        it("should handle SciRate action and verify navigation", async function () {
            await testExternalServiceButton(
                "SciRate",
                "checkScirate",
                "scirate",
                /scirate\.com\/arxiv/,
            );
        });

        it("should handle AlphaXiv action and verify navigation", async function () {
            await testExternalServiceButton(
                "AlphaXiv",
                "checkAlphaxiv",
                "alphaxiv",
                /alphaxiv\.org\/abs/,
            );
        });

        it("should handle ar5iv action and verify navigation", async function () {
            await testExternalServiceButton(
                "ar5iv",
                "checkAr5iv",
                "ar5iv",
                /ar5iv\.labs\.arxiv\.org\/html/,
            );
        });

        it("should handle HuggingFace action and verify navigation", async function () {
            await testExternalServiceButton(
                "HuggingFace",
                "checkHuggingface",
                "huggingface",
                /huggingface\.co\/papers/,
            );
        });

        it("should not show preference-dependent buttons when preferences are disabled", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            await setPreferencesAndReload(
                {
                    checkScirate: false,
                    checkAlphaxiv: false,
                    checkAr5iv: false,
                    checkHuggingface: false,
                },
                PMPage,
            );

            // Check that optional buttons are not present
            const scirateButton = await PMPage.$(
                `#popup-memory-item-scirate--${arxivPaperIdEscaped}`,
            );
            const alphaxivButton = await PMPage.$(
                `#popup-memory-item-alphaxiv--${arxivPaperIdEscaped}`,
            );
            const ar5ivButton = await PMPage.$(
                `#popup-memory-item-ar5iv--${arxivPaperIdEscaped}`,
            );
            const huggingfaceButton = await PMPage.$(
                `#popup-memory-item-huggingface--${arxivPaperIdEscaped}`,
            );

            expect(scirateButton).toBeFalsy();
            expect(alphaxivButton).toBeFalsy();
            expect(ar5ivButton).toBeFalsy();
            expect(huggingfaceButton).toBeFalsy();
        });
    });

    describe("Tag auto-save", function () {
        it("should auto-save a new tag added via the tag input", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Ensure the paper starts with no tags
            const papersBefore = await getMemoryPapers(PMPage);
            expect(papersBefore[arxivPaperId].tags).toEqual([]);

            // Click the tag field to focus it
            const tagInputSelector = `#popup-memory-edit .pm-tagin`;
            await PMPage.waitForSelector(tagInputSelector);
            await PMPage.click(tagInputSelector);

            // Type a new tag and press Enter to create it
            const newTag = "test-autosave-tag";
            await PMPage.keyboard.type(newTag);
            await PMPage.keyboard.press("Enter");

            // Wait for the debounced save (300ms delay + storage write)
            await sleep(800);

            // Verify the tag was persisted to storage
            const papersAfter = await getMemoryPapers(PMPage);
            expect(papersAfter[arxivPaperId].tags).toContain(newTag);
        });

        it("should auto-save when a tag is removed via the remove button", async function () {
            // Set up paper with a pre-existing tag
            const taggedData = structuredClone(testData);
            taggedData[arxivPaperId].tags = ["removable-tag"];
            await setStorage(PMPage, "papers", taggedData);

            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            // Wait for the tag field to render the existing tag chip
            await PMPage.waitForSelector(`#popup-memory-edit .pm-tagfield .pm-chip`);

            // Click the remove button (×) on the tag chip
            await PMPage.click(`#popup-memory-edit .pm-tagfield .pm-chip .pm-chip-x`);

            // Wait for the debounced save
            await sleep(800);

            // Verify the tag was removed from storage
            const papersAfter = await getMemoryPapers(PMPage);
            expect(papersAfter[arxivPaperId].tags).not.toContain("removable-tag");
        });

        it("should suggest an existing tag that is almost the same (near-duplicate)", async function () {
            const data = structuredClone(testData);
            const otherId = Object.keys(data).find(
                (k) => !k.startsWith("__") && k !== arxivPaperId,
            );
            data[otherId].tags = ["reading-group"];
            data[arxivPaperId].tags = [];
            await setStorage(PMPage, "papers", data);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);

            await PMPage.click(`#popup-memory-edit .pm-tagin`);
            await PMPage.keyboard.type("Reading_groups");
            await PMPage.waitForSelector(`#popup-memory-edit .pm-tagsugg:not([hidden])`);
            const hint = await PMPage.$eval(`#popup-memory-edit .pm-tagsugg`, (el) => [
                el.querySelector(".pm-sugg-note").textContent,
                el.querySelector(".pm-sugg-row.is-active span").textContent,
                el.querySelector(".pm-sugg-row.is-active .pm-count").textContent,
            ]);
            expect(hint).toEqual(["Almost the same as an existing tag", "reading-group", "1"]);
            // Enter uses the existing tag, autosaved
            await PMPage.keyboard.press("Enter");
            await sleep(300);
            const papersAfter = await getMemoryPapers(PMPage);
            expect(papersAfter[arxivPaperId].tags).toEqual(["reading-group"]);
        });
    });

    describe("Paper view: Info panel, keys, code link, delete", function () {
        beforeEach(async function () {
            await setStorage(PMPage, "papers", testData);
        });

        /** The open Info panel: its id, the fields it shows, where it is */
        const infoPanel = () =>
            PMPage.evaluate(() => {
                const panel = document.querySelector("#isArxiv .pm-info-pop");
                if (!panel) return null;
                const r = panel.getBoundingClientRect();
                return {
                    id: panel.id,
                    role: panel.getAttribute("role"),
                    fields: Object.fromEntries(
                        [...panel.querySelectorAll("dt")].map((dt) => [
                            dt.textContent,
                            dt.nextElementSibling.textContent,
                        ]),
                    ),
                    inside:
                        r.top >= 0 && r.left >= 0 && r.bottom <= 600 && r.right <= 450,
                };
            });
        const expanded = (id) =>
            PMPage.$eval(`#${id}`, (el) => el.getAttribute("aria-expanded"));

        it("should show the venue on its own line, without the source or ID", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const view = await PMPage.evaluate(() => ({
                venue: document.getElementById("popup-venue")?.textContent,
                authors: document.getElementById("popup-authors").textContent,
                text: document.getElementById("popup-paper-main").innerText,
            }));
            expect(view.venue).toBe("ICCV 2017");
            expect(view.authors).not.toContain("2017");
            expect(view.text).not.toContain("1703.10593");
        });

        it("should show the year after the authors when there is no venue", async function () {
            const preprint = structuredClone(testData);
            preprint[arxivPaperId].venue = "";
            await setStorage(PMPage, "papers", preprint);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const view = await PMPage.evaluate(() => ({
                venue: !!document.getElementById("popup-venue"),
                authors: document.getElementById("popup-authors").textContent,
            }));
            expect(view.venue).toBe(false);
            expect(view.authors.trim()).toMatch(/ · 2017$/);
            // "+1 more" shows every author and keeps the year
            await PMPage.click("#popup-authors-more");
            const all = await PMPage.$eval("#popup-authors", (el) => el.textContent.trim());
            expect(all).toMatch(/Alexei A\. Efros · 2017$/);
        });

        it("should mark a paper an agent added in the status line, and release nothing by showing it", async function () {
            // noon UTC: 20 Nov from UTC-12 to UTC+11
            const provenance = {
                clientId: "client-1",
                clientName: "Claude Code",
                sessionHash: "s".repeat(64),
                projectHash: "h".repeat(64),
                projectLabel: "GAN survey",
                addedAt: "2026-11-20T12:00:00.000Z",
                reason: "The CycleGAN baseline",
            };
            const added = structuredClone(testData);
            added[arxivPaperId].provenance = provenance;
            await setStorage(PMPage, "papers", added);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const label = "Added by Claude Code for project GAN survey on 20 Nov 2026";
            expect(
                await PMPage.$eval(
                    "#popup-paper-main .pm-pv-status .pm-agent",
                    (el) => [
                        el.getAttribute("role"),
                        el.getAttribute("aria-label"),
                        el.dataset.tip,
                        el.classList.contains("is-released"),
                    ],
                ),
            ).toEqual(["img", label, label, false]);
            expect((await getMemoryPapers(PMPage))[arxivPaperId].provenance).toEqual(
                provenance,
            );
            // a paper no agent added: no badge
            await setStorage(PMPage, "papers", testData);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            expect(await PMPage.$("#popup-paper-main .pm-agent")).toBeNull();
        });

        it("should fade the badge when an edit releases the Provenance, without reopening, and say who added the paper in the Info panel", async function () {
            const added = structuredClone(testData);
            added[arxivPaperId].provenance = {
                clientId: "client-1",
                clientName: "Claude Code",
                sessionHash: "s".repeat(64),
                projectHash: "h".repeat(64),
                projectLabel: "GAN survey",
                addedAt: "2026-11-20T12:00:00.000Z",
                reason: "The CycleGAN baseline",
            };
            await setStorage(PMPage, "papers", added);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const badge = () =>
                PMPage.$eval("#popup-paper-main .pm-agent", (el) =>
                    el.classList.contains("is-released"),
                );
            expect(await badge()).toBe(false);
            // the Info panel, reachable by keyboard, has the row too (text only)
            await PMPage.click("#popup-info-button");
            expect((await infoPanel()).fields["Added by"]).toBe(
                "Claude Code · project GAN survey",
            );
            await PMPage.click("#popup-info-button");
            // an edit here (favourite): released, the badge is quieter without reopening
            await PMPage.click(`[id="checkFavorite--${arxivPaperId}"]`);
            await PMPage.waitForFunction(() =>
                document
                    .querySelector("#popup-paper-main .pm-agent")
                    ?.classList.contains("is-released"),
            );
            expect(
                (await getMemoryPapers(PMPage))[arxivPaperId].provenance.releasedAt,
            ).toEqual(expect.any(String));
            expect(
                await PMPage.$eval("#popup-paper-main .pm-agent", (el) => el.dataset.tip),
            ).toBe("Added by Claude Code for project GAN survey on 20 Nov 2026");
        });

        it("should open the Info panel from the status line's ⓘ and close it on a second click or outside", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            expect(await infoPanel()).toBe(null);
            await PMPage.click("#popup-info-button");
            const panel = await infoPanel();
            expect(panel.id).toBe("popup-info-panel");
            expect(panel.role).toBe("dialog");
            expect(panel.inside).toBe(true);
            expect(await expanded("popup-info-button")).toBe("true");
            expect(Object.keys(panel.fields)).toEqual([
                "Added",
                "Last opened",
                "Visits",
                "Source",
                "Publication",
                "Citation key",
            ]); // no PDF file: none downloaded
            expect(panel.fields.Source).toBe("arXiv 1703.10593");
            expect(panel.fields.Publication).toBe(
                "International Conference on Computer Vision (ICCV) 2017",
            );
            expect(panel.fields.Visits).toBe(String(testData[arxivPaperId].count));
            // second click closes
            await PMPage.click("#popup-info-button");
            expect(await infoPanel()).toBe(null);
            expect(await expanded("popup-info-button")).toBe("false");
            // a click outside closes
            await PMPage.click("#popup-info-button");
            expect(await infoPanel()).not.toBe(null);
            await PMPage.mouse.click(8, 250); // left margin, beside the panel
            expect(await infoPanel()).toBe(null);
        });

        it("should toggle the Info panel above the bottom line with 'd' and its button", async function () {
            await PMPage.evaluate(() => localStorage.removeItem("pm-paper-details"));
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            expect(await PMPage.$("#popup-details-toggle")).toBe(null); // no Details fold
            await PMPage.keyboard.press("d");
            let panel = await infoPanel();
            expect(panel.id).toBe("popup-info-panel-bar");
            expect(panel.inside).toBe(true);
            expect(await expanded("popup-info-open")).toBe("true");
            const above = await PMPage.evaluate(
                () =>
                    document.querySelector("#isArxiv .pm-info-pop").getBoundingClientRect()
                        .bottom <=
                    document.getElementById("popup-info-open").getBoundingClientRect().top,
            );
            expect(above).toBe(true);
            await PMPage.keyboard.press("d");
            expect(await infoPanel()).toBe(null);
            await PMPage.click("#popup-info-open");
            expect((await infoPanel()).id).toBe("popup-info-panel-bar");
            await PMPage.click("#popup-info-open");
            expect(await infoPanel()).toBe(null);
            // the Details state is not stored anymore
            expect(
                await PMPage.evaluate(() => localStorage.getItem("pm-paper-details")),
            ).toBe(null);
        });

        it("should omit Publication without a venue and show the PDF file when there is one", async function () {
            const preprint = structuredClone(testData);
            preprint[arxivPaperId].venue = "";
            await setStorage(PMPage, "papers", preprint);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            await PMPage.evaluate((id) => {
                PMDebug.config.state.files[id] = {
                    id: 1,
                    filename: "/Users/me/Downloads/PaperMemoryStore/<img src=x>cyclegan.pdf",
                };
            }, arxivPaperId);
            await PMPage.keyboard.press("d");
            const panel = await infoPanel();
            expect(panel.fields.Publication).toBeUndefined();
            expect(panel.fields["PDF file"]).toBe("PaperMemoryStore/<img src=x>cyclegan.pdf");
            // escaped: shown as text, no element created
            expect(
                await PMPage.evaluate(() => !!document.querySelector(".pm-info-pop dd img")),
            ).toBe(false);
        });

        it("should show the action strip's tooltips with the shared mechanism (delay, one line, inside)", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const pdf = `#popup-memory-item-download--${arxivPaperIdEscaped}`;
            // no tooltip span inside the button anymore: data-tip + aria-label
            expect(await PMPage.$eval(pdf, (el) => !!el.querySelector(".pm-tip"))).toBe(false);
            await PMPage.mouse.move(5, 590);
            await sleep(500);
            await PMPage.hover(pdf);
            await sleep(100);
            const hidden = () =>
                PMPage.evaluate(() => document.querySelector(".pm-tip-float")?.hidden ?? true);
            expect(await hidden()).toBe(true);
            await sleep(400);
            const t = await PMPage.evaluate(() => {
                const tip = document.querySelector(".pm-tip-float");
                const range = document.createRange();
                range.selectNodeContents(tip.firstChild);
                const r = tip.getBoundingClientRect();
                return {
                    hidden: tip.hidden,
                    text: tip.textContent,
                    lines: range.getClientRects().length,
                    inside: r.left >= 0 && r.right <= 450,
                };
            });
            expect(t.hidden).toBe(false);
            expect(t.text).toMatch(/^Download PDF/);
            expect(t.lines).toBe(1);
            expect(t.inside).toBe(true);
            await PMPage.mouse.move(5, 590);
        });

        it("should close the paper view's edit state with Ctrl+↵ and Esc wherever the focus is", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const editing = () =>
                PMPage.evaluate(
                    (id) => ({
                        code: !!document.getElementById(`popup-form-codeLink--${id}`),
                        note: !document.getElementById(`popup-form-note-textarea--${id}`)
                            .hidden,
                    }),
                    arxivPaperId,
                );
            await PMPage.keyboard.press("e");
            expect(await editing()).toEqual({ code: true, note: true });
            await PMPage.type(`#popup-form-note-textarea--${arxivPaperIdEscaped}`, "kept");
            await PMPage.evaluate(() => document.activeElement.blur()); // nothing focused
            await PMPage.keyboard.down("Control");
            await PMPage.keyboard.press("Enter");
            await PMPage.keyboard.up("Control");
            await sleep(400);
            expect(await editing()).toEqual({ code: false, note: false });
            expect((await getMemoryPapers(PMPage))[arxivPaperId].note).toMatch(/kept$/);
            // Esc from the tag input closes too
            await PMPage.keyboard.press("e");
            expect((await editing()).note).toBe(true);
            await PMPage.keyboard.press("Escape");
            expect(await editing()).toEqual({ code: false, note: false });
        });

        it("should mark every link that leaves the popup with ↗ and our tooltip", async function () {
            await setupPopupWithMockedTab(PMPage, "https://example.com/", "");
            const links = await PMPage.evaluate(() =>
                [...document.querySelectorAll("a.link-in-new-tab, a.pm-out")].map((a) => ({
                    text: a.textContent.trim(),
                    tip: a.dataset.tip ?? "",
                    marker: getComputedStyle(a, "::after").content,
                })),
            );
            const texts = links.map((l) => l.text);
            for (const t of ["Supported sites", "Request a site", "User guide", "Guide", "Docs", "Feedback", "Change keys", "All releases on GitHub"])
                expect(texts).toContain(t);
            for (const link of links) {
                expect(link.tip).not.toBe("");
                expect(link.marker).toContain("↗");
            }
            const releases = await PMPage.$$eval(
                '#modal-whatsnew-content a[href*="/releases/tag/"]',
                (els) => [...new Set(els.map((a) => a.dataset.tip))],
            );
            expect(releases).toEqual(["Open GitHub release notes"]);
            expect(
                await PMPage.$eval('a[href="https://papermemory.org/features/#venues"]', (a) => a.dataset.tip),
            ).toBe("Open the supported sites list on papermemory.org");
            // navigation buttons: the paper view's "Also on" and a row's "…" menu
            const buttons = await PMPage.evaluate((id) => {
                const s = PMDebug.config.state;
                const paper = s.papers[id];
                const saved = { ...s.prefs };
                Object.assign(s.prefs, {
                    checkAr5iv: true,
                    checkAlphaxiv: true,
                    checkHuggingface: true,
                    checkScirate: true,
                });
                const tpl = document.createElement("template");
                tpl.innerHTML =
                    PMDebug.templates.getPopupPaperHTML(paper, "https://example.com/x", {}, {}) +
                    PMDebug.templates.getMemoryItemHTML(paper);
                Object.assign(s.prefs, saved);
                return [...tpl.content.querySelectorAll(".pm-pv-also-btn, .pm-pop [role=menuitem]")].map(
                    (b) => ({ tip: b.dataset.tip, mark: !!b.querySelector(".pm-out-mark") }),
                );
            }, arxivPaperId);
            expect(buttons.length).toBe(8);
            for (const b of buttons) {
                expect(b.tip).toMatch(/^Open on (ar5iv|alphaXiv|Hugging Face|SciRate)$/);
                expect(b.mark).toBe(true);
            }
        });

        it("should save a pending tag with Ctrl+↵ after clicking elsewhere, and show the Done hint while editing", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const foot = () => PMPage.$eval("#popup-edit-foot", (el) => el.hidden);
            expect(await foot()).toBe(true);
            await PMPage.keyboard.press("e");
            expect(await foot()).toBe(false);
            await PMPage.keyboard.press("Escape");
            expect(await foot()).toBe(true);
            // a tag typed, not added, then a click elsewhere: Ctrl+↵ still saves it
            await PMPage.click("#popup-tags-input");
            await PMPage.keyboard.type("pending-tag");
            await PMPage.mouse.click(8, 250);
            await sleep(250);
            await PMPage.keyboard.down("Control");
            await PMPage.keyboard.press("Enter");
            await PMPage.keyboard.up("Control");
            await sleep(400);
            expect((await getMemoryPapers(PMPage))[arxivPaperId].tags).toContain("pending-tag");
            // IME: Enter while composing adds nothing
            await PMPage.click("#popup-tags-input");
            await PMPage.keyboard.type("ime-tag");
            await PMPage.evaluate(() =>
                document.activeElement.dispatchEvent(
                    new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
                ),
            );
            await sleep(300);
            expect((await getMemoryPapers(PMPage))[arxivPaperId].tags).not.toContain("ime-tag");
            expect(await PMPage.$eval("#popup-tags-input", (el) => el.value)).toBe("ime-tag");
        });

        it("should toggle the shortcut sheet with '?' and the Memory with 'a'", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const sheetShown = () =>
                PMPage.evaluate(
                    () =>
                        document.getElementById("popup-modal-wrapper").style.display !==
                            "none" &&
                        document.getElementById("modal-shortcuts-content").style
                            .display !== "none",
                );
            await PMPage.keyboard.press("?");
            expect(await sheetShown()).toBe(true);
            await PMPage.keyboard.press("?");
            expect(await sheetShown()).toBe(false);

            const memoryOpen = () =>
                PMPage.evaluate(() => PMDebug.config.state.memoryIsOpen);
            await PMPage.keyboard.press("a");
            expect(await memoryOpen()).toBe(true);
            await PMPage.evaluate(() => document.activeElement.blur());
            await PMPage.keyboard.press("a");
            expect(await memoryOpen()).toBe(false);
        });

        it("should add https:// to a code link and refuse what is not a URL", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const inputSel = `#popup-form-codeLink--${arxivPaperIdEscaped}`;

            // not a URL: an error, nothing saved
            await safeClick("#popup-code-edit", PMPage);
            await PMPage.waitForSelector(inputSel);
            await PMPage.type(inputSel, "my repo");
            await PMPage.keyboard.press("Enter");
            const error = await PMPage.$eval("#popup-code-msg", (el) => ({
                hidden: el.hidden,
                text: el.innerText,
            }));
            expect(error.hidden).toBe(false);
            expect(error.text).toContain("Enter a web address");
            expect((await getMemoryPapers(PMPage))[arxivPaperId].codeLink).toBe("");

            // a URL without scheme: saved with https://, then shown as a link
            await PMPage.$eval(inputSel, (el) => (el.value = ""));
            await PMPage.type(inputSel, "github.com/org/repo");
            await PMPage.keyboard.press("Enter");
            await PMPage.waitForFunction(
                () => !!document.querySelector("#popup-code-link[href]"),
            );
            const href = await PMPage.$eval("#popup-code-link", (el) =>
                el.getAttribute("href"),
            );
            expect(href).toBe("https://github.com/org/repo");
            await sleep(300);
            expect((await getMemoryPapers(PMPage))[arxivPaperId].codeLink).toBe(
                "https://github.com/org/repo",
            );

            // emptying the field removes the link
            await safeClick("#popup-code-edit", PMPage);
            await PMPage.$eval(inputSel, (el) => (el.value = ""));
            await PMPage.focus(inputSel);
            await PMPage.keyboard.press("Enter");
            await sleep(300);
            expect((await getMemoryPapers(PMPage))[arxivPaperId].codeLink).toBe("");
            expect(
                await PMPage.$eval("#popup-code-val", (el) => el.innerText),
            ).toContain("No code link");
        });

        it("should keep the note's line breaks", async function () {
            const withNote = structuredClone(testData);
            withNote[arxivPaperId].note = "line one\n\nline three";
            await setStorage(PMPage, "papers", withNote);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const text = await PMPage.$eval("#popup-note-display", (el) => el.innerText);
            expect(text).toBe("line one\n\nline three");
        });

        it("should keep Info / Remove visible above the footer with a long note", async function () {
            const long = structuredClone(testData);
            long[arxivPaperId].note = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
            long[arxivPaperId].author = Array.from({ length: 40 }, (_, i) => `Author ${i}`).join(" and ");
            await setStorage(PMPage, "papers", long);
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            const layout = await PMPage.evaluate(() => {
                const r = (id) => document.getElementById(id).getBoundingClientRect();
                const main = document.getElementById("popup-paper-main");
                return {
                    toggleBottom: r("popup-info-open").bottom,
                    removeBottom: r(
                        `popup-memory-delete--${PMDebug.config.state.currentId}`,
                    ).bottom,
                    footerTop: r("popup-hints").top,
                    mainScrolls: main.scrollHeight > main.clientHeight,
                };
            });
            expect(layout.mainScrolls).toBe(true);
            expect(layout.toggleBottom).toBeLessThanOrEqual(layout.footerTop);
            expect(layout.removeBottom).toBeLessThanOrEqual(layout.footerTop);
        });

        it("should ask before deleting (Backspace) and delete on Enter", async function () {
            await setupPopupWithMockedTab(PMPage, arxivPaperUrl, arxivPaperId);
            await PMPage.keyboard.press("Backspace");
            await PMPage.waitForFunction(
                () => document.getElementById("delete-paper-modal").style.display === "flex",
                { timeout: 2000 },
            );
            const quoted = await PMPage.$eval("#delete-modal-title", (el) => el.innerText);
            expect(miniHash(quoted)).toBe(miniHash(testData[arxivPaperId].title));
            // nothing is deleted yet
            expect((await getMemoryPapers(PMPage))[arxivPaperId]).toBeTruthy();

            await PMPage.keyboard.press("Enter");
            await PMPage.waitForFunction(
                () => document.getElementById("delete-paper-modal").style.display === "none",
                { timeout: 2000 },
            );
            await sleep(300);
            expect((await getMemoryPapers(PMPage))[arxivPaperId]).toBeUndefined();
            // the paper view becomes "not in your Memory", with Add it now
            await verifySelectorExists("#manual-trigger-btn", PMPage);

            await setStorage(PMPage, "papers", testData);
        });
    });

    describe("Agent pairing banner", function () {
        // the background's pairing requests are stubbed in the page (stubPairingRequests):
        // it keeps them only while an agent's connection is open
        it("shows the agents waiting for the user's OK in both views, kept current, and opens Agent access", async function () {
            // a client's name is its own: markup and a right-to-left override stay text
            const hostile = "<img src=x onerror=alert(1)>‮evil";
            const page = await browser.newPage();
            const banner = () =>
                page.$eval("#pairing-banner", (el) => ({
                    title: el.querySelector("b").textContent,
                    help: el.querySelector("div").lastChild.textContent,
                    images: el.querySelectorAll("img").length,
                    shown: el.getClientRects().length > 0,
                }));
            const waitForTitle = (title) =>
                page.waitForFunction(
                    (title) =>
                        document.querySelector("#pairing-banner b")?.textContent ===
                        title,
                    { timeout: 5000 },
                    title,
                );
            try {
                await page.evaluateOnNewDocument(stubPairingRequests, [
                    { requestId: "request-1", clientName: hostile, requestedAt: 1 },
                    { requestId: "request-2", clientName: "Codex", requestedAt: 2 },
                ]);
                await page.goto(pmURLs.popupURL, { waitUntil: "networkidle0" });
                await page.waitForFunction(() => window.__pmPopupReady === true, {
                    timeout: 10000,
                });
                await page.waitForSelector("#pairing-banner");
                expect(await banner()).toEqual({
                    title: `${hostile} and 1 other agent are waiting for your OK`,
                    help: "Allow or deny them in PaperMemory's options (click here)",
                    images: 0,
                    shown: true,
                });
                // above the paper view and above the Memory tab
                for (const [tab, memoryOpen] of [
                    ["#tab-paper", false],
                    ["#tab-memory", true],
                ]) {
                    await page.click(tab);
                    await page.waitForFunction(
                        (memoryOpen) =>
                            document
                                .getElementById("pm-shell")
                                .classList.contains("pm-mem-open") === memoryOpen,
                        { timeout: 5000 },
                        memoryOpen,
                    );
                    expect((await banner()).shown).toBe(true);
                }
                // the first request ended: the background says the list changed
                await page.evaluate(() => window.__pairing.requests.shift());
                await notifyPairingChanged(browser);
                await waitForTitle("Codex is waiting for your OK");
                expect((await banner()).help).toBe(
                    "Allow or deny it in PaperMemory's options (click here)",
                );
                // none left
                await page.evaluate(() => (window.__pairing.requests = []));
                await notifyPairingChanged(browser);
                await page.waitForFunction(
                    () => !document.getElementById("pairing-banner"),
                    { timeout: 5000 },
                );
                // a new one: a click opens the options page on Agent access
                await page.evaluate(() => {
                    window.__pairing.requests = [
                        {
                            requestId: "request-3",
                            clientName: "Gemini",
                            requestedAt: 3,
                        },
                    ];
                });
                await notifyPairingChanged(browser);
                await waitForTitle("Gemini is waiting for your OK");
                const opened = browser.waitForTarget(
                    (t) =>
                        t.type() === "page" &&
                        t.url().endsWith("/options.html#agent-access"),
                    { timeout: 10000 },
                );
                await page.click("#pairing-banner");
                await (await (await opened).page())?.close();
            } finally {
                await page.close();
            }
        });

        it("keeps a long name, and one with stacked marks, inside the banner, clear of its last line", async function () {
            const long = "W".repeat(64);
            const stacked = `Z${"\u0351\u0352\u0353\u0354\u0355\u0356".repeat(8)}algo`;
            const page = await browser.newPage();
            const layout = () =>
                page.$eval("#pairing-banner", (banner) => {
                    const box = (el) => el.getBoundingClientRect().toJSON();
                    const title = banner.querySelector("b");
                    const help = document.createRange();
                    help.selectNode(title.parentElement.lastChild);
                    return {
                        banner: box(banner),
                        slot: box(banner.parentElement),
                        title: box(title),
                        help: help.getBoundingClientRect().toJSON(),
                        // what a mark draws beyond the title's box is not shown
                        clipped: [banner, title].every(
                            (el) => getComputedStyle(el).overflow === "hidden",
                        ),
                        fits:
                            document.documentElement.scrollWidth <=
                            document.documentElement.clientWidth,
                    };
                });
            try {
                await page.evaluateOnNewDocument(stubPairingRequests, [
                    { requestId: "request-1", clientName: long, requestedAt: 1 },
                ]);
                await page.goto(pmURLs.popupURL, { waitUntil: "networkidle0" });
                await page.waitForFunction(() => window.__pmPopupReady === true, {
                    timeout: 10000,
                });
                await page.waitForSelector("#pairing-banner");
                for (const name of [long, stacked]) {
                    if (name === stacked) {
                        await page.evaluate((clientName) => {
                            window.__pairing.requests = [
                                { requestId: "request-2", clientName, requestedAt: 2 },
                            ];
                        }, stacked);
                        await notifyPairingChanged(browser);
                        await page.waitForFunction(
                            (title) =>
                                document.querySelector("#pairing-banner b")
                                    ?.textContent === title,
                            { timeout: 5000 },
                            `${stacked} is waiting for your OK`,
                        );
                    }
                    const { banner, slot, title, help, clipped, fits } = await layout();
                    expect(clipped).toBe(true);
                    expect(fits).toBe(true);
                    expect(banner.right).toBeLessThanOrEqual(slot.right);
                    expect(title.left).toBeGreaterThanOrEqual(banner.left);
                    expect(title.right).toBeLessThanOrEqual(banner.right);
                    expect(title.top).toBeGreaterThanOrEqual(banner.top);
                    expect(help.top).toBeGreaterThanOrEqual(title.bottom);
                    expect(help.bottom).toBeLessThanOrEqual(banner.bottom);
                }
            } finally {
                await page.close();
            }
        });
    });
});
