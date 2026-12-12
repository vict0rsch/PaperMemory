// Options page: one page, seven groups, a sticky side nav with
// a settings search. Every pref is written with updatePrefs (same keys as the popup menu);
// sections live in tags.js, io.js, syncSettings.js, apiKeySettings.js and
// agentAccessUI.js.
import {
    getPrefs,
    updatePrefs,
    onPrefsChange,
    getDefaultKeyboardAction,
    setDefaultKeyboardAction,
    onPapersChange,
} from "@pmu/data.js";
import { state, prefsCheckDefaultFalse } from "@pmu/config.js";
import { log } from "@pmu/functions.js";
import { initSyncAndState } from "@pmu/sync.js";
import { paintIcons } from "@pm/popup/js/icons.js";
import { setupTooltips } from "@pm/popup/js/tooltip.js";
import { loadShortcuts, openShortcutSettings } from "@pm/popup/js/shortcuts.js";
import { setupTopbar } from "@pm/shared/js/topbar.js";
import { setupSources } from "@pm/shared/js/sourcePicker.js";
import { setupTags, refreshTags, tagsAreBusy } from "@pm/options/tags.js";
import { setupIO, refreshIO } from "@pm/options/io.js";
import { setupSync } from "@pm/options/syncSettings.js";
import { setupApiKeys, setupCrossrefEmail } from "@pm/options/apiKeySettings.js";
import { setupAgentAccess } from "@pm/options/agentAccessUI.js";

const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ------------------------------
// -----  Anchors (old ids)  -----
// ------------------------------

/**
 * Anchors of the previous options page (links in the popup, bibMatcher, docs, bookmarks)
 * -> where that content is now. Ids that still exist (auto-tagging, preprint-matching,
 * select-sources, import-papers, tag-manager…) need no entry.
 */
export const ANCHOR_ALIASES = {
    "paperswithcode-preferences": "code-links",
    pwc: "code-links",
    "pwc-about-title": "code-links",
    "auto-tags": "auto-tagging",
    preprints: "preprint-matching",
    sources: "select-sources",
    "data-management": "data",
    "memory-exports-title": "export-everything",
    "memory-export-tags-title": "export-by-tag",
    "overwrite-container": "restore",
    "online-synchronization": "sync",
    "sync-how-it-works": "sync",
    "sync-syncing-state-title": "sync",
    shortcuts: "keyboard",
    "keyboard-shortcuts": "keyboard",
};

/** Follows #hash (an old one is replaced by its new id) and briefly marks the target */
const goToHash = () => {
    const hash = decodeURIComponent(location.hash.slice(1));
    if (!hash) return;
    const id = ANCHOR_ALIASES[hash] ?? hash;
    const target = $(id);
    if (!target) return;
    if (id !== hash) history.replaceState(null, "", `#${id}`);
    target.scrollIntoView({ block: "start" });
    const card = target.closest(".o-card") ?? target;
    if (!target.classList.contains("o-section")) {
        card.classList.add("is-target");
        setTimeout(() => card.classList.remove("is-target"), 1600);
    }
};

// -----------------------------
// -----  Nav and search  -----
// -----------------------------

const sections = () => [...document.querySelectorAll(".o-section")];

/** aria-current on the nav item of the section at the top of the window */
const markCurrentSection = () => {
    const visible = sections().filter((s) => !s.classList.contains("is-filtered"));
    let current = visible[0];
    // a section the nav scrolled to stops at scroll-padding + scroll-margin from the top
    const landing = (s) =>
        (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0) +
        (parseFloat(getComputedStyle(s).scrollMarginTop) || 0) +
        8;
    for (const s of visible)
        if (s.getBoundingClientRect().top < landing(s)) current = s;
    // at the very bottom the last section is current even if it never reaches the top
    if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 2)
        current = visible.at(-1) ?? current;
    document.querySelectorAll(".o-nav a").forEach((a) => {
        if (a.dataset.nav === current?.id) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
    });
};

/** Base count of a nav item (sources on / total; tags), shown while not searching */
const setNavCount = (id, text) => {
    const link = document.querySelector(`[data-nav="${id}"]`);
    link.dataset.count = text;
    if (!$("settings-search").value.trim())
        link.querySelector(".pm-count").textContent = text;
};

const normalize = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/**
 * Filters the settings: a [data-s] item is shown when every word of the query is in its text
 * (label, help, options) or its data-k keywords; cards and sections without a match hide.
 * The nav shows how many settings match in each group.
 * @param {string} query
 */
export const filterSettings = (query) => {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    const searching = words.length > 0;
    let total = 0;
    for (const section of sections()) {
        let inSection = 0;
        for (const item of section.querySelectorAll("[data-s]")) {
            const text = normalize(`${item.textContent} ${item.dataset.k ?? ""}`);
            const match = !searching || words.every((w) => text.includes(w));
            item.classList.toggle("is-filtered", !match);
            if (match) inSection++;
        }
        for (const card of section.querySelectorAll(".o-card")) {
            const own = card.matches("[data-s]");
            const shown = own
                ? !card.classList.contains("is-filtered")
                : [...card.querySelectorAll("[data-s]")].some(
                      (i) => !i.classList.contains("is-filtered"),
                  );
            card.classList.toggle("is-filtered", !shown);
            // the first row left in a card has no top border
            card.querySelectorAll(".o-row").forEach((r) =>
                r.classList.remove("is-first"),
            );
            const first = [...card.querySelectorAll(":scope > .o-row")].find(
                (r) => !r.classList.contains("is-filtered"),
            );
            if (
                searching &&
                first &&
                !first.previousElementSibling?.matches(".o-card-head")
            )
                first.classList.add("is-first");
        }
        section.classList.toggle("is-filtered", searching && inSection === 0);
        total += inSection;
        const link = document.querySelector(`[data-nav="${section.id}"]`);
        link.classList.toggle("is-empty", searching && inSection === 0);
        link.querySelector(".pm-count").textContent = searching
            ? inSection || ""
            : (link.dataset.count ?? "");
    }
    $("search-empty").hidden = !searching || total > 0;
    $("search-empty-text").textContent = `No setting matches “${query.trim()}”.`;
    markCurrentSection();
};

const setupNavAndSearch = () => {
    const search = $("settings-search");
    search.addEventListener("input", () => {
        filterSettings(search.value);
        if (search.value.trim()) window.scrollTo({ top: 0 });
    });
    search.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && search.value) {
            e.preventDefault();
            search.value = "";
            filterSettings("");
        }
    });
    $("search-clear").addEventListener("click", () => {
        search.value = "";
        filterSettings("");
        search.focus();
    });
    // "/" focuses the search, unless typing somewhere
    document.addEventListener("keydown", (e) => {
        if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
        const t = e.target;
        if (t.closest?.("input, textarea, select, [contenteditable], dialog")) return;
        e.preventDefault();
        search.focus();
        search.select();
    });
    window.addEventListener("scroll", markCurrentSection, { passive: true });
    window.addEventListener("hashchange", goToHash);
    markCurrentSection();
};

// -------------------
// -----  Prefs  -----
// -------------------

/** checkNoAuto is shown inverted ("Record papers automatically") */
const showPref = (el, value) => {
    el.checked = el.hasAttribute("data-invert") ? !value : !!value;
};

const prefValue = (prefs, key) =>
    prefs.hasOwnProperty(key) ? prefs[key] : !prefsCheckDefaultFalse.includes(key);

const setupPrefs = async () => {
    const prefs = await getPrefs(); // also stores the defaults of a new user
    const inputs = [...document.querySelectorAll("input[data-pref]")];
    for (const el of inputs) {
        showPref(el, prefValue(prefs, el.id));
        el.addEventListener("change", () => {
            const value = el.hasAttribute("data-invert") ? !el.checked : el.checked;
            updatePrefs({ [el.id]: value }).then(() =>
                log(`Settings saved for ${el.id} (${value})`),
            );
        });
    }
    // changed elsewhere (popup menu, another options tab)
    onPrefsChange((stored) => {
        for (const el of inputs)
            if (stored.hasOwnProperty(el.id)) showPref(el, stored[el.id]);
    });

    const action = $("memory-item-default-action");
    action.value = await getDefaultKeyboardAction();
    action.addEventListener("change", () => setDefaultKeyboardAction(action.value));
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.defaultKeyboardAction?.newValue)
            action.value = changes.defaultKeyboardAction.newValue;
    });
};

// --------------------------
// -----  Memory changes -----
// --------------------------

/** Re-renders everything that shows the Memory (counts, tags, rules, exports) */
/**
 * Re-renders what shows the Memory. `fields`: the paper fields that changed ("+" / "-": a
 * paper added / removed); null: everything. A visit (count, lastOpenDate) changes nothing
 * shown here; tags and auto-tag counts are only rebuilt when tags, titles or authors change.
 * @param {Set<string> | null} fields
 */
const refreshMemoryViews = (fields = null) => {
    const any = (...keys) => !fields || keys.some((k) => fields.has(k));
    if (any("+", "-")) {
        const n = state.sortedPapers.length;
        $("memory-size").textContent = `${plural(n, "paper")} in your Memory. `;
    }
    if (any("+", "-", "tags")) refreshIO();
    const tags = any("+", "-", "tags");
    const rules = any("+", "-", "title", "author");
    if (!tags && !rules) return;
    // a rename or a rule being typed: try again in a moment
    if (tagsAreBusy()) return setTimeout(() => refreshMemoryViews(fields), 1000);
    refreshTags({ tags, rules });
};

/** Papers changed in another page (popup, import running here): reload the state */
const followMemoryChanges = () => {
    let timer;
    let fields = new Set();
    // onPapersChange keeps state.papers and its lists on the stored Memory
    onPapersChange((ids, changed) => {
        for (const f of changed) fields.add(f);
        clearTimeout(timer);
        timer = setTimeout(() => {
            const all = fields;
            fields = new Set();
            refreshMemoryViews(all);
        }, 150);
    });
};

// ------------------
// -----  Start -----
// ------------------

(async () => {
    paintIcons();
    setupTooltips();
    setupTopbar("options");
    setupNavAndSearch();
    // before the Gist pull, which must not delay the pairing requests
    setupAgentAccess();
    await initSyncAndState();
    await setupPrefs();
    await setupSources((on, total) => setNavCount("capture", `${on}/${total}`));
    await setupTags(() => refreshMemoryViews());
    setupIO();
    await setupApiKeys();
    await setupCrossrefEmail();
    refreshMemoryViews();
    followMemoryChanges();
    $("open-browser-shortcuts").addEventListener("click", openShortcutSettings);
    await loadShortcuts();
    filterSettings($("settings-search").value);
    goToHash();
    document.documentElement.dataset.optionsReady = "true";
    await setupSync(() => refreshMemoryViews());
})();
