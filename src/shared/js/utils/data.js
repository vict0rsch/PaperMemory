// ES Module imports
import {
    log,
    info,
    warn,
    logOk,
    logError,
    downloadTextFile,
    getRandomToken,
    cleanPapers,
    miniHash,
    parseUrl,
    stringifyError,
    escapeHtml,
} from "@pmu/functions.js";
import {
    state,
    overrideDBLPVenues,
    prefsCheckNames,
    prefsStorageKeys,
    prefsCheckDefaultFalse,
    themeChoices,
} from "@pmu/config.js";
import { bibtexToString, bibtexToObject } from "@pmu/bibtexParser.js";
import { getSource, knownPaperPages } from "@pmu/sources/index.js";
import { sortMemory, makeTags } from "@pmu/state.js";
import { titleKey } from "@pmu/preprintMatching.js";
import { memoryOp, replaceMemory } from "@pmu/memoryQueue.js";
import { NOT_DUPLICATES } from "@pmu/duplicates.js";
import { paperToAbs, paperToPDF } from "@pmu/paper.js";

/**
 * Make sure the currently stored data is compatible with the potentially updated code.
 * To do so, we check the stored data version and the current version of the extension.
 * If need be, fields are updated/added/deleted
 *
 * @param {object} papers reference papers to update
 * @param {number} manifestDataVersion the current version of the extension
 * @param {boolean} store whether to store the updated papers in storage
 * @returns {object} {papers: migratedPapers, success: ?, ?error: string}
 */
export const migrateData = async (papers, manifestDataVersion, store = true) => {
    if (typeof papers === "undefined") {
        const papers = { __dataVersion: manifestDataVersion };
        if (store) {
            const answer = await memoryOp({
                op: "migrate",
                version: manifestDataVersion,
            });
            if (!answer.ok) return { papers, success: false, error: answer.error };
        }
        return { papers, success: true };
    }
    const currentVersion = papers["__dataVersion"] || -1;
    var deleteIds = [];
    const latestDataVersion = 10000;

    let newPapers = { ...papers };

    try {
        if (currentVersion >= latestDataVersion) {
            log("No migration needed");
            return { papers: papers, success: true };
        }

        // (the backup of the stored Memory is made by the queue's migrate operation)

        // the pairs said not to be duplicates (duplicates.js) are no paper: set aside
        const notDuplicates = papers[NOT_DUPLICATES];
        Object.keys(papers).forEach((key) => {
            if (key.startsWith("__")) {
                delete papers[key];
            }
        });
        let migrationSummaries = {};

        for (const id in papers) {
            migrationSummaries[id] = [];
            if (currentVersion < 5) {
                // pre-0.2.8 and manifestDataVersion()
                if (!papers[id].hasOwnProperty("bibtex")) {
                    papers[id].bibtex = "";
                    migrationSummaries[id].push("(m5) bibtex default");
                }
                if (!papers[id].pdfLink.endsWith(".pdf")) {
                    papers[id].pdfLink = papers[id].pdfLink + ".pdf";
                    migrationSummaries[id].push("(m5) pdfLink to .pdf");
                }
                if (!papers[id].codeLink) {
                    papers[id].codeLink = "";
                    migrationSummaries[id].push("(m5) codeLink default");
                }
                if (!papers[id].source) {
                    if (papers[id].id.includes("NeurIPS")) {
                        papers[id].source = "neurips";
                        migrationSummaries[id].push("(m5) NeurIPS to neurips");
                    } else {
                        papers[id].source = "arxiv";
                        migrationSummaries[id].push("(m5) source default is arxiv");
                    }
                }
            }
            if (currentVersion < 208) {
                // 0.2.8
                if (
                    papers[id].source !== "arxiv" &&
                    papers[id].md.includes("https://arxiv.com/abs/")
                ) {
                    papers[id].md = `[${papers[id].title}](${papers[id].pdfLink})`;
                    migrationSummaries[id].push("(m208) md from title and pdfLink");
                }
                if (
                    papers[id].source !== "arxiv" &&
                    papers[id].pdfLink.includes("arxiv.org/pdf/")
                ) {
                    papers[id].source = "arxiv";
                    migrationSummaries[id].push("(m208) set arxiv source from pdfLink");
                }
                if (id.match(/^\d/) && papers[id].source === "arxiv") {
                    const newId = `Arxiv-${id}`;
                    let newPaper = { ...papers[id], id: newId };
                    papers[newId] = newPaper;
                    deleteIds.push(id);
                    migrationSummaries[id].push("(m208) new arxiv id to Arxiv-");
                }
            }
            if (currentVersion < 209) {
                // 0.2.9
                if (!papers[id].hasOwnProperty("favorite")) {
                    papers[id].favorite = false;
                    papers[id].favoriteDate = "";
                    migrationSummaries[id].push("(m209) favorite defaults");
                }
            }
            if (currentVersion < 210) {
                if (papers[id].source === "arxiv") {
                    // replace vX in pdfs so the paper always points to the latest
                    const pdfVersion = papers[id].pdfLink.match(/v\d+\.pdf/gi);
                    if (pdfVersion && pdfVersion.length > 0) {
                        papers[id].pdfLink = papers[id].pdfLink.replace(
                            pdfVersion[0],
                            ".pdf",
                        );
                        migrationSummaries[id].push("(m210) remove pdf version");
                    }
                }
                if (papers[id].hasOwnProperty("bibtext")) {
                    papers[id].bibtex = papers[id].bibtext + "";
                    delete papers[id].bibtext;
                    migrationSummaries[id].push("(m210) bibtext typo to bibtex");
                }
            }
            if (currentVersion < 450) {
                if (!papers[id].hasOwnProperty("venue")) {
                    try {
                        papers[id].venue = await makeVenue(papers[id]);
                        migrationSummaries[id].push("(m450) venue from id");
                    } catch (error) {
                        logError(error);
                        papers[id].venue = "";
                        migrationSummaries[id].push("(m450) ERROR in venue from id");
                    }
                }
            }
            if (currentVersion < 502) {
                if (id.startsWith("ACL-") && papers[id].source !== "acl") {
                    papers[id].source = "acl";
                    migrationSummaries[id].push("(m502) fix set source to acl");
                }
                if (papers[id].source === "acs") {
                    papers[id].pdfLink = papers[id].pdfLink.replace(
                        "/doi/pdf/abs/",
                        "/doi/pdf/",
                    );
                    migrationSummaries[id].push("(m502) fix acs pdfLink");
                }
            }

            if (currentVersion < 510) {
                // fix semanticscholar venues
                if (papers[id].venue?.toLowerCase().includes("arxiv")) {
                    papers[id].venue = "";
                    papers[id].note = papers[id].note
                        .replace(
                            /accepted\s*@\s*arxiv\.org.+semanticscholar\.org\]/gi,
                            "",
                        )
                        .trim();
                    migrationSummaries[id].push("(m509) fix: remove arxiv as venue");
                }
                if (papers[id].codeLink === false) {
                    papers[id].codeLink = "";
                    migrationSummaries[id].push("(m509) codeLink from false to ''");
                }
                if (typeof papers[id].year !== "string") {
                    papers[id].year = papers[id].year + "";
                    migrationSummaries[id].push("(m509) year to string");
                    if (papers[id].year === "undefined") {
                        papers[id].year = "unknown";
                        migrationSummaries[id].push("(m509) empty year to unknown");
                    }
                }
                if (papers[id].venue === undefined) {
                    papers[id].venue = "";
                    migrationSummaries[id].push("(m509) venue undefined to ''");
                }
            }

            if (currentVersion < 513) {
                if (papers[id].source === "iop") {
                    const oldId = id;
                    const doi = id.split("_")[1];
                    const newId = oldId.split("_")[0] + "_" + miniHash(doi);
                    papers[newId] = { ...papers[oldId] };
                    deleteIds.push(oldId);
                    migrationSummaries[id].push("(m513) iop doi-in-id to minihash");
                }
            }
            if (currentVersion < 10000) {
                if (papers[id].source === "acm") {
                    let b = papers[id].bibtex;
                    const lines = b.split("\n");
                    if (lines[0].includes("?")) {
                        lines[0] = lines[0].split("?")[0] + ",";
                    }
                    b = lines.join("\n");
                    papers[id].bibtex = b;
                    migrationSummaries[id].push("(m10000) fix acm bibtex");
                }
                if (papers[id].bibtex) {
                    const bibObj = bibtexToObject(papers[id].bibtex);
                    if (bibObj && bibObj.hasOwnProperty("abstract")) {
                        delete bibObj.abstract;
                        migrationSummaries[id].push("(m10000) remove bibtex abstract");
                        papers[id].bibtex = bibtexToString(bibObj);
                    }
                }
            }
            if (currentVersion < 10000) {
                if (papers[id].bibtex && !papers[id].hasOwnProperty("doi")) {
                    const doi = bibtexToObject(papers[id].bibtex).doi;
                    if (doi) {
                        papers[id].doi = doi;
                        migrationSummaries[id].push("(m10001) add doi from bibtex");
                    }
                }
            }
        }

        deleteIds.forEach((id, k) => {
            delete papers[id];
            log("Deleting " + id);
        });

        newPapers = { ...papers };
        newPapers["__dataVersion"] = manifestDataVersion;
        if (notDuplicates !== undefined) newPapers[NOT_DUPLICATES] = notDuplicates;

        // log the migration summaries, each paper at a time with indented summaries
        info("Migration summary:");
        Object.keys(migrationSummaries).forEach((id) => {
            if (migrationSummaries[id].length > 0) {
                log(id + ":\n\t • " + migrationSummaries[id].join("\n\t • "));
            }
        });

        if (store) {
            // the background re-checks the stored version and migrates in its queue; the
            // stored Memory only counts as migrated once that write is acknowledged
            const answer = await memoryOp({
                op: "migrate",
                version: manifestDataVersion,
            });
            if (!answer.ok) {
                logError("The migrated Memory could not be saved:", answer.error);
                return { papers: newPapers, success: false, error: answer.error };
            }
            log("Data version is now " + manifestDataVersion);
        }
        return { papers: newPapers, success: true };
    } catch (err) {
        log(
            `Error migrating data from version ${currentVersion} to ${manifestDataVersion}: `,
        );
        log(err);

        return { papers: newPapers, success: false, error: err };
    }
};

/**
 * @param {string} key The storage key to log (log)
 */
export const logStorage = (key) => {
    chrome.storage.local.get(key, (data) => {
        log(data[key]);
    });
};

/**
 * A utility function to retrieve some value associated with the
 * input key from storage.
 * usage: const value = await getStorage(key);
 *
 * @param {string} key The storage key to retrieve
 * @returns {any}
 */
export const getStorage = async (key) => {
    return new Promise((resolve, reject) => {
        chrome.storage.local.get(key, (data) => {
            if (typeof key === "string") {
                resolve(data[key]);
            } else {
                resolve(data);
            }
        });
    });
};

/**
 * A utility function to update the storage. Supports callbacks.
 * usage: setStorage("papers", {...}, () => {log("Done.")})
 *
 * @param {string} key The storage key to update
 * @param {any} value The key's value to store
 * @param {function} cb callback function to execute after successful storage
 * write
 * @returns {promise}
 */
export const setStorage = async (key, value, cb = () => {}) => {
    return new Promise((resolve, reject) => {
        chrome.storage.local.set({ [key]: value }, () => {
            cb();
            resolve(true);
        });
    });
};

// ------------------------------
// -----  Writing the Memory -----
// ------------------------------
// Every write goes through the background's queue (memoryQueue.js): memoryOp({op: …}).

/**
 * Points the cached state at the stored Memory: state.papers and, on pages that sort it,
 * the lists and the tag index (same order as before; new papers are sorted in).
 * state.papersList (the search results shown) is recomputed by the page (memory.js).
 * @param {object} papers The stored Memory
 */
export const refreshPapersState = (papers) => {
    state.papers = papers;
    if (!state.papersReady) return;
    const current = cleanPapers(papers);
    const known = new Set(state.sortedPapers.map((p) => p.id));
    state.sortedPapers = state.sortedPapers
        .filter((p) => current[p.id])
        .map((p) => current[p.id]);
    state.papersList = state.papersList
        .filter((p) => current[p.id])
        .map((p) => current[p.id]);
    if (Object.keys(current).some((id) => !known.has(id))) {
        sortMemory();
        if (state.sortReversed) state.sortedPapers.reverse();
    }
    makeTags();
};

/**
 * Replaces the whole Memory (sync pull, first sync), in the background's queue (written to
 * a staging key first: see replaceMemory), then forgets the urls it no longer matches
 * @param {object} papers The new Memory
 * @returns {Promise<{ok: boolean, error?: string}>} The queue's answer
 */
export const replacePapers = async (papers) => {
    const answer = await replaceMemory(papers);
    if (answer.ok && !answer.result?.conflict) await forgetStaleUrls(papers);
    return answer;
};

/**
 * After the whole Memory was replaced (a restore, a Gist pull, the first sync): the urls
 * mapped to a paper it does not have, and a stored paper's own abstract or PDF url mapped to
 * another paper (e.g. by a merge the replace undid), are forgotten: their source finds them
 * again (urlHashToId, this browser's only, read again just before as updateDuplicatedUrls
 * does: other pages write it too)
 * @param {object} papers The Memory written
 */
export const forgetStaleUrls = async (papers) => {
    const stored = cleanPapers(papers);
    const own = new Map(); // hash of a stored paper's abstract or PDF url -> its ids
    for (const [id, paper] of Object.entries(stored)) {
        let urls = [];
        try {
            urls = [paperToAbs(paper), paperToPDF(paper)];
        } catch (e) {
            warn("No abstract or PDF url for", id, e);
        }
        for (const hash of urls.map((url) => miniHash(url))) {
            if (!own.has(hash)) own.set(hash, new Set());
            own.get(hash).add(id);
        }
    }
    const map = (await getStorage("urlHashToId")) ?? {};
    const stale = Object.keys(map).filter(
        (hash) =>
            !stored.hasOwnProperty(map[hash]) ||
            (own.has(hash) && !own.get(hash).has(map[hash])),
    );
    if (!stale.length) return;
    for (const hash of stale) delete map[hash];
    state.urlHashToId = map;
    await setStorage("urlHashToId", map);
};

/**
 * Keeps the cached state up to date with Memory writes made by any page or context, and
 * calls `cb` with the ids of the papers that changed (added, edited or deleted) and the
 * names of the fields that changed ("+" added paper, "-" deleted paper; "__notDuplicates"
 * when the pairs said not to be duplicates changed, which is no paper's change).
 * @param {function(string[], Set<string>): void} cb E.g. to re-render the rows of those papers
 */
export const onPapersChange = (cb = () => {}) => {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes.papers) return;
        const next = changes.papers.newValue ?? {};
        const prev = changes.papers.oldValue ?? {};
        const fields = new Set();
        const ids = [];
        for (const id of new Set([...Object.keys(next), ...Object.keys(prev)])) {
            if (id.startsWith("__")) continue;
            const a = prev[id];
            const b = next[id];
            if (!a || !b) {
                fields.add(a ? "-" : "+");
                ids.push(id);
                continue;
            }
            let changed = false;
            for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
                if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
                    fields.add(key);
                    changed = true;
                }
            }
            if (changed) ids.push(id);
        }
        if (
            JSON.stringify(next[NOT_DUPLICATES]) !==
            JSON.stringify(prev[NOT_DUPLICATES])
        )
            fields.add(NOT_DUPLICATES);
        if (!fields.size) return;
        refreshPapersState(next);
        cb(ids, fields);
    });
};

/**
 * Delete a paper from storage (no-op when it is not there)
 *
 * @param {string} id Paper id to delete. Must be exact.
 * @returns {Promise<boolean>} false when the write failed
 */
export const deletePaperInStorage = async (id) => {
    const title = state.papers?.[id]?.title;
    const answer = await memoryOp({ op: "delete", id });
    if (answer.ok && !answer.result?.missing) {
        if (title) delete state.titleHashToIds[titleKey(title)];
        await updateDuplicatedUrls(null, id, true);
        log("Successfully deleted paper", id);
    } else {
        log("Error: no deletion", answer.error ?? "(not in the Memory)");
    }
    return answer.ok;
};

/**
 * @returns {string} Either "dark" or "light" depending on the user's preference.
 * Defaults to "light"
 */
export const getTheme = async () => {
    const darkMode = await getStorage("checkDarkMode");
    return darkMode ? "dark" : "light";
};

/**
 * Stores the last 5 versions of the user's memory whenever there's a migration.
 * @param {object} papers The papers to store.
 */
export const backupData = async (papers) => {
    chrome.storage.local.get("papersBackup", ({ papersBackup }) => {
        if (typeof papersBackup === "undefined") {
            papersBackup = {};
        }

        const oldestKeys = Object.keys(papersBackup)
            .map((v) => parseInt(v))
            .sort((a, b) => (a < b ? 1 : -1))
            .slice(4);

        for (const key of oldestKeys) {
            delete papersBackup[key];
        }

        papersBackup[papers["__dataVersion"]] = papers;

        chrome.storage.local.set({ papersBackup }, () => {
            log("Backed up data with version: " + papers["__dataVersion"]);
        });
    });
};

function dateDiffInDays(a, b) {
    // a and b are javascript Date objects
    // Discard the time and time-zone information.
    const _MS_PER_DAY = 1000 * 60 * 60 * 24;
    const utc1 = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utc2 = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());

    return Math.floor((utc2 - utc1) / _MS_PER_DAY);
}

/**
 * Create a weekly backup of the papers
 */
export const weeklyBackup = async () => {
    let backups = (await getStorage("weeklyBackups")) ?? {};

    const today = new Date();
    // older to newer
    // (the keys are kept as stored: a date's toString() changes with the time zone)
    const backupKeys = Object.keys(backups).sort(
        (a, b) => new Date(a).getTime() - new Date(b).getTime(),
    );
    if (backupKeys.length > 0) {
        const latestBackup = new Date(backupKeys[backupKeys.length - 1]);
        if (dateDiffInDays(latestBackup, today) < 7) return;
    }

    let newBackups = {};
    for (const key of backupKeys.reverse().slice(0, 5)) {
        newBackups[key] = backups[key];
    }
    newBackups[today.toString()] = (await getStorage("papers")) ?? {};
    setStorage("weeklyBackups", newBackups);
};

/**
 * The theme choice stored in `prefs.theme`; mirrored by public/theme.js, which applies it.
 * Users from before the System / Light / Dark choice only have the `checkDarkMode` boolean.
 * @param {object} prefs Stored preferences (possibly empty or legacy)
 * @returns {"system" | "light" | "dark"} `prefs.theme` if valid, else `checkDarkMode` mapped
 * to "dark" / "light", else (new user) "system"
 */
export const themeFromPrefs = (prefs) =>
    themeChoices.includes(prefs?.theme)
        ? prefs.theme
        : prefs?.hasOwnProperty("checkDarkMode")
          ? prefs.checkDarkMode
              ? "dark"
              : "light"
          : "system";

/**
 * Value of the legacy `checkDarkMode` boolean for a theme choice, so code still reading it
 * keeps working. "system" uses the OS setting where it can be read; elsewhere (background
 * service worker) it keeps `fallback`, the stored value, instead of forcing false.
 * @param {"system" | "light" | "dark"} theme
 * @param {boolean} fallback Value for "system" when the OS setting is unavailable
 * @returns {boolean}
 */
export const isDarkTheme = (theme, fallback = false) =>
    theme === "system"
        ? globalThis.matchMedia
            ? globalThis.matchMedia("(prefers-color-scheme: dark)").matches
            : Boolean(fallback)
        : theme === "dark";

let prefsWrites = Promise.resolve();
/**
 * The single way to write `prefs`: applies a patch to the CURRENTLY stored prefs
 * (read-modify-write of the patched keys only), one write at a time in this context, so
 * concurrent changes (theme + a checkbox, two pages) do not overwrite each other.
 * Also applies the patch to the cached `state.prefs`.
 * @param {object | function(object): object} patch Keys to set (`undefined` deletes the
 * key), or a function of the stored prefs returning that patch (`{}`: nothing to write)
 * @returns {Promise<object>} The stored prefs after the write
 */
export const updatePrefs = (patch) => {
    const run = prefsWrites.then(async () => {
        const prefs = (await getStorage("prefs")) ?? {};
        const changes = typeof patch === "function" ? patch(prefs) : patch;
        if (Object.keys(changes).length === 0) return prefs;
        for (const target of [prefs, state.prefs].filter(Boolean)) {
            for (const [key, value] of Object.entries(changes)) {
                if (value === undefined) delete target[key];
                else target[key] = value;
            }
        }
        await setStorage("prefs", prefs);
        return prefs;
    });
    prefsWrites = run.catch(() => {}); // a failed write must not block the next ones
    return run;
};

/**
 * Keeps the cached `state.prefs` up to date with writes made by any page or context
 * (popup, options, other tabs) and calls `cb` with the new stored prefs.
 * @param {function(object): void} cb E.g. to re-sync controls showing a pref
 */
export const onPrefsChange = (cb = () => {}) => {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes.prefs) return;
        const prefs = changes.prefs.newValue ?? {};
        if (state.prefs) Object.assign(state.prefs, prefs);
        cb(prefs);
    });
};

/**
 * Saves a System / Light / Dark choice (popup menu, options page) in prefs.theme, keeping the
 * legacy checkDarkMode in sync. public/theme.js applies it on every open extension page.
 * @param {"system" | "light" | "dark"} theme
 */
export const saveThemePref = async (theme) => {
    await updatePrefs({ theme, checkDarkMode: isDarkTheme(theme) });
    log(`Settings saved for theme (${theme})`);
};

let followingSystemTheme = false;
/**
 * On extension pages, persist checkDarkMode when the OS switches between light and dark
 * while the theme is "system" (public/theme.js only restyles the pages). Registered once
 * per page; the patch is a no-op when another page already wrote the same value.
 */
const followSystemTheme = () => {
    if (
        followingSystemTheme ||
        !globalThis.matchMedia ||
        globalThis.location?.origin + "/" !== chrome.runtime.getURL("")
    )
        return;
    followingSystemTheme = true;
    globalThis
        .matchMedia("(prefers-color-scheme: dark)")
        .addEventListener("change", (e) =>
            updatePrefs((stored) =>
                themeFromPrefs(stored) === "system" &&
                stored.checkDarkMode !== e.matches
                    ? { checkDarkMode: e.matches }
                    : {},
            ),
        );
};

/**
 * Retrieve the boolean preferences as defined in config.js/prefsStorageKeys
 * and the theme choice (`prefs.theme`, migrated from `checkDarkMode` if missing).
 * @returns {object} The user's preferences as per the popup's sliders in the menu.
 */
export const getPrefs = async () => {
    let isNew = false;
    let legacyPrefs;
    const storedPrefs = (await getStorage("prefs")) ?? {};
    if (Object.keys(storedPrefs).length === 0) {
        isNew = true;
    }
    if (isNew) {
        legacyPrefs = (await getStorage(prefsStorageKeys)) ?? {};
    }
    let prefs = {};
    for (const m of prefsCheckNames) {
        prefs[m] = (legacyPrefs ?? storedPrefs).hasOwnProperty(m)
            ? (legacyPrefs ?? storedPrefs)[m]
            : prefsCheckDefaultFalse.indexOf(m) >= 0
              ? false
              : true;
    }
    prefs.theme = themeFromPrefs(legacyPrefs ?? storedPrefs);
    prefs.checkDarkMode = isDarkTheme(prefs.theme, prefs.checkDarkMode);

    const officialRepos = prefs.checkOfficialRepos;
    if (officialRepos) {
        setStorage("pwcPrefs", { official: true });
        delete prefs.checkOfficialRepos;
    }

    // Patch, computed against the prefs stored at write time: a new user's defaults, the
    // theme migrated from checkDarkMode, checkDarkMode re-synced with the theme (e.g. the OS
    // changed while no page was open), the checkOfficialRepos migration above.
    updatePrefs((stored) => {
        const patch = {};
        if (isNew) {
            for (const [key, value] of Object.entries(prefs)) {
                if (!stored.hasOwnProperty(key)) patch[key] = value;
            }
        }
        if (!themeChoices.includes(stored.theme)) {
            patch.theme = prefs.theme;
            patch.checkDarkMode = prefs.checkDarkMode;
        } else if (
            stored.theme === prefs.theme &&
            stored.checkDarkMode !== prefs.checkDarkMode
        ) {
            patch.checkDarkMode = prefs.checkDarkMode;
        }
        if (officialRepos && stored.hasOwnProperty("checkOfficialRepos")) {
            patch.checkOfficialRepos = undefined;
        }
        return patch;
    });
    followSystemTheme();

    return prefs;
};

/**
 * Retrieve the default keyboard action from storage.
 * @returns {string} The default keyboard action.
 */
export const getDefaultKeyboardAction = async () => {
    let defaultAction = await getStorage("defaultKeyboardAction");
    if (defaultAction) {
        return defaultAction;
    }
    defaultAction = "o";
    await setStorage("defaultKeyboardAction", defaultAction);
    return defaultAction;
};

/**
 * Set the default keyboard action.
 * @param {string} action The default keyboard action.
 */
export const setDefaultKeyboardAction = async (action) =>
    setStorage("defaultKeyboardAction", action);

/**
 * Turns the manifest's semantic string version into an int:
 * PaperMemory version a.b.c => data version a * 10^4 + b * 10^2 + c
 * (with 10^2 and 10^1, 0.3.1 would be lower than 0.2.12)
 *
 * @returns {number} the int-ified semantic version
 */
export const getManifestDataVersion = () => {
    const manifest = chrome.runtime.getManifest();
    return manifest.version
        .split(".")
        .map((v, k) => parseInt(v) * 10 ** (4 - 2 * k))
        .reduce((a, b) => a + b);
};

/**
 * Turns a version int into a semantic string (opposite operation to getManifestDataVersion)
 * @param {number} dataVersionInt The data version as an int
 * @returns {string} the semantic equivalent of the data version int
 */
export const versionToSemantic = (dataVersionInt) => {
    // 209 -> 0.2.9
    // 1293 -> 0.12.93
    // 23439 -> 2.34.39
    const major = parseInt(dataVersionInt / 1e4, 10);
    dataVersionInt -= major * 1e4;
    const minor = parseInt(dataVersionInt / 1e2, 10);
    dataVersionInt -= minor * 1e2;
    return `${major}.${minor}.${dataVersionInt}`;
};

/**
 * Verify that a paper complies with expected fields, types and sets defaults
 * if possible.
 * @param {object} paper The paper object whose attributes should be verified
 * @param {boolean} log Whether to log the errors
 * @returns {object} {warnings: list of warning messages, paper: new paper with
 * updated missing keys to default values}
 */
export const validatePaper = (paper, log = true) => {
    /*
    object mapping a paper's attributes to another object describing the
    expected behavior of this attribute:
        a type, a description and a default function.
    If a paper is missing an attribute but the latter has a default function,
    the attribute will be set according to that function.
    Otherwise, it is considered an error.
    */
    const expectedKeys = {
        addDate: {
            type: "string",
            desc: "the paper's date of addition to the Memory",
            default: (p) => new Date().toJSON(),
            validation: (p) => {
                try {
                    const d = new Date(p);
                } catch (error) {
                    return `Invalid addDate (could not parse as date: ${error})`;
                }
            },
        },
        author: {
            type: "string",
            desc: "` and `-separated authors `${firstName} ${lastName}`",
            validation: (p) => {
                if (!p) {
                    throw Error(
                        `No author: ${p} for paper ${paper.id}:\n${JSON.stringify(
                            paper,
                            null,
                            2,
                        )}\nFix the json file and try again.\n`,
                    );
                }
            },
        },
        bibtex: {
            type: "string",
            desc: "BibTex citation with new lines (`\n`)",
            validation: (p) => {
                try {
                    bibtexToObject(p);
                } catch (error) {
                    return `Invalid BibTex: ${error} :\n${p}`;
                }
            },
        },
        code: {
            type: "object",
            desc: "the paper's code object as returned by the PapersWithCode API",
            default: (p) => {
                return {};
            },
        },
        codeLink: {
            type: "string",
            desc: "the paper's code link",
            default: (p) => "",
            validation: (p) => {
                try {
                    parseUrl(p);
                } catch (error) {
                    return `Invalid codeLink (${p}): ${error}`;
                }
            },
        },
        count: {
            type: "number",
            desc: "the paper's number of visits",
            default: (p) => 1,
            validation: (p) => {
                if (p < 0) {
                    return `Invalid count (${p}): must be >= 0`;
                }
            },
        },
        doi: {
            type: "string",
            desc: "the paper's doi",
            default: (p) => bibtexToObject(p.bibtex).doi ?? "",
        },
        extras: {
            type: "object",
            desc: "extra information about the paper which may be required per source",
            optional: true,
        },
        favorite: {
            type: "boolean",
            desc: "user wants to star the paper",
            default: (p) => false,
        },
        favoriteDate: {
            type: "string",
            desc: "date the paper was added as a favorite",
            default: (p) => "",
        },
        id: {
            type: "string",
            desc: "Unique PaperMemory ID",
        },
        key: {
            type: "string",
            desc: "BibTex citation key",
            default: (p) => `defaultKey_${p.id}`,
        },
        lastOpenDate: {
            type: "string",
            desc: "When the paper was last opened",
            default: (p) => new Date().toJSON(),
        },
        md: {
            type: "string",
            desc: "markdown-formatted string `[${title}](${pdfLink})`",
            default: (p) => `[${p.title}](${p.pdfLink})`,
        },
        note: {
            type: "string",
            desc: "the user's note for this paper",
            default: (p) => "",
        },
        pdfLink: {
            type: "string",
            desc: "the link to the paper's pdf",
        },
        projectHashes: {
            type: "array[string]",
            desc: "hashes of the Projects the paper belongs to (Agent access)",
            optional: true,
        },
        provenance: {
            type: "object",
            desc: "the Provenance of a paper an agent added: Paired client, date, reason (Agent access)",
            optional: true,
        },
        source: {
            type: "string",
            desc: "the paper's source i.e. where it was added to the memory from",
            validation: (p) => {
                const sources = Object.keys(knownPaperPages);
                if (sources.indexOf(p) < 0) {
                    return `Unknown source ${p}`;
                }
            },
        },
        tags: {
            type: "array[string]",
            desc: "the user's tags for this paper",
            default: (p) => [],
        },
        title: {
            type: "string",
            desc: "the paper's title",
            validation: (p) => {
                if (!p) {
                    throw Error(
                        `No title: ${p} for paper ${paper.id}:\n${JSON.stringify(
                            paper,
                            null,
                            2,
                        )}\nFix the json file and try again.\n`,
                    );
                }
            },
        },
        venue: {
            type: "string",
            desc: "the paper's publication venue",
            default: (p) => "",
        },

        year: {
            type: "string",
            desc: "year of publication",
            validation: (p) => {
                // test regex: year has 4 digits exactly
                if (!/^\d{4}$/.test(p)) {
                    return `Invalid year (${p}): must be 4 digits exactly`;
                }
            },
        },
    };

    let warns = {};
    let message = "";

    for (const key in expectedKeys) {
        if (!warns[key]) {
            warns[key] = [];
        }
        if (!paper.hasOwnProperty(key)) {
            // the paper is missing the attribute `key`
            if (expectedKeys[key].default) {
                // there's a default function fo the missing attribute
                const defaultValue = expectedKeys[key].default(paper);
                paper[key] = defaultValue;
                message = `➤ Attribute "${key}" absent; will be set to '${JSON.stringify(
                    defaultValue,
                )}' (${paper.id})`;
                // stores the update message. If `log` is true, also log the message
                warns[key].push(message);
                log && console.warn(message);
            } else if (!expectedKeys[key].optional) {
                // There's no default function for the missing attribute.
                // This behavior is unaccounted for: throw an error and break the validation.
                throw new Error(
                    `Cannot continue, paper is corrupted. Missing mandatory attribute "${key}" in ${paper.id}`,
                );
            }
        } else {
            // the paper has the attribute `key`
            const expectedType = expectedKeys[key].type;
            const keyType = typeof paper[key];
            if (!expectedType.includes("array") && expectedType !== "object") {
                // for non-array types, we can directly compare strings
                if (keyType !== expectedType) {
                    // wrong type: store (and log?) warning.
                    // This is not a deal breaker, just a warning.
                    message = `➤ ${key} should be of type ${expectedType} not ${keyType} (${paper.id})`;
                    warns[key].push(message);
                    log && console.warn(message);
                }
            } else {
                if (expectedType.includes("array")) {
                    if (Array.isArray(paper[key])) {
                        // expected values are arrays.
                        // find the expected type of the array's elements:
                        const subType = expectedType.split("[")[1].replace("]", "");
                        // the attribute is an array
                        if (paper[key].length > 0) {
                            // if it contains elements: check they are of the expected type
                            const keyType = typeof paper[key][0];
                            if (keyType !== subType) {
                                // sub-type mismatch: warning
                                message = `➤ ${key} should contain ${subType} not ${keyType} (${paper.id})`;
                                warns[key].push(message);
                                log && console.warn(message);
                            }
                        }
                    } else {
                        // the attribute is not an array: warning
                        message = `${key} should be an array (${paper.id})`;
                        warns[key].push(message);
                        log && console.warn(message);
                    }
                } else if (Object(paper[key]) !== paper[key]) {
                    // it should be an object
                    message = `${key} should be an object (${paper.id})`;
                    warns[key].push(message);
                    log && console.warn(message);
                }
            }
        }
    }

    for (const key in expectedKeys) {
        if (expectedKeys[key].validation) {
            const validation = expectedKeys[key].validation(paper[key]);
            if (validation) {
                if (!warns[key]) {
                    warns[key] = [];
                }
                warns[key].push(validation);
                log && console.warn(validation + ` (${paper.id})`);
            }
        }
    }

    return { warnings: warns, paper: paper };
};

/**
 *
 * @param {object} data the data to overwrite the stored memory with
 * @returns {object} the operation's status report:
 * {
 *  success: overwrite went well,
 *  message: overwrite error message in case it fails,
 *  warning: warnings resulting from the paper validation procedure,
 *  papersToWrite: papersToWrite,
 * }
 */
export const prepareOverwriteData = async (data) => {
    let error = true;
    let warning = "";
    let message = "";
    let papersToWrite;
    try {
        if (!data.__dataVersion) {
            data.__dataVersion = 1;
        }
        // run data migration in order to ensure the data is valid
        // but do not store the resulting object.
        const migration = await migrateData(data, getManifestDataVersion(), false);
        if (!migration.success) {
            // there was an error in the migration process: abort overwrite
            message = "Could not migrate the data before storing it";
            if (migration.error) {
                message += ":<br/>" + stringifyError(migration.error);
            }
            return {
                success: false,
                message: message,
            };
        }

        // validate (and set defaults) the papers in the overwriting data
        papersToWrite = migration.papers;
        for (const id in papersToWrite) {
            if (!id.startsWith("__")) {
                let paperWarnings = validatePaper(papersToWrite[id]).warnings;
                const hasWarnings = Object.values(paperWarnings).some(
                    (v) => v.length > 0,
                );
                if (hasWarnings) {
                    warning +=
                        "<br/>" +
                        Object.entries(paperWarnings)
                            .filter(([, v]) => v.length > 0)
                            .map(
                                ([k, v]) =>
                                    `<h5>${escapeHtml(k)}</h5>${v.map(escapeHtml).join("<br/>")}`,
                            )
                            .join("<br/>");
                }
            }
        }
        if (warning) {
            // there were warnings in the validation: store current memory
            // as `uploadBackup` key to be safe in case the user regrets
            // confirming the overwrite
            const prevPapers = (await getStorage("papers")) ?? {};
            setStorage("uploadBackup", prevPapers);
        }
        error = false;
    } catch (err) {
        // something went very wrong (eg: impossible paper validation or bug)
        log("prepareOverwriteData error", err);
        message =
            `<h5 class="errorTitle"> /!\\ OverwriteMemoryError:</h5><br/>` +
            stringifyError(err);
        error = true;
    }
    // return status report and papers to write if the user confirms
    return {
        success: !error,
        message: message,
        warning: warning,
        papersToWrite: papersToWrite,
    };
};

export const makeVenue = async (paper) => {
    const src = getSource(paper.source);
    return src ? await src.venue(paper) : "";
};

/**
 * Creates a dictionary mapping a paper's title hash to a list of paper ids
 * with the same title.
 * @param {object} papers The papers dict to hash
 * @returns {object} The title hash to ids dict
 */
export const makeTitleHashToIdList = (papers) => {
    const titleHashToIds = {};
    for (const [id, paper] of Object.entries(cleanPapers(papers))) {
        const hashed = titleKey(paper.title);
        if (!hashed) continue;
        if (!titleHashToIds.hasOwnProperty(hashed)) {
            titleHashToIds[hashed] = [];
        }
        titleHashToIds[hashed].push(id);
    }
    return titleHashToIds;
};

export const updateDuplicatedUrls = async (url, id, remove = false) => {
    // re-read the map before writing it whole: other pages write to it too
    state.urlHashToId = (await getStorage("urlHashToId")) ?? {};
    if (!remove) {
        state.urlHashToId[miniHash(url)] = id;
        await setStorage("urlHashToId", state.urlHashToId);
    } else {
        let hashedUrls;
        if (!url) {
            hashedUrls = Object.keys(state.urlHashToId).filter(
                (k) => state.urlHashToId[k] === id,
            );
        } else {
            hashedUrls = [miniHash(url)];
        }
        if (hashedUrls && hashedUrls.length) {
            for (const hashedUrl of hashedUrls) {
                warn("Removing duplicated url", url, "for", id);
                delete state.urlHashToId[hashedUrl];
            }
            await setStorage("urlHashToId", state.urlHashToId);
        }
    }
};
