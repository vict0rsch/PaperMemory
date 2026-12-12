// fullMemory: the Memory in a tab.
// - 1200px and wider: tag sidebar, sortable table, detail pane of the current paper;
//   900 to 1200px: the pane is a drawer (a row's ⓘ or d); below 900px: the popup's rows.
// - The search (field, pills, sort menu, tag list) is the popup's (popup/js/memory.js drives
//   the same element ids); the table is rendered here, through setListRenderer.
// - Memory writes go through the background queue (memoryOp). The views follow
//   chrome.storage changes, held while an edit form, a dialog or a bulk action is in progress,
//   then applied; the selection, the focused row and the open pane stay.
import { state, descendingSortKeys } from "@pmu/config.js";
import {
    warn,
    delay,
    escapeHtml,
    cleanPapers,
    copyTextToClipboard,
    downloadTextFile,
    miniHash,
} from "@pmu/functions.js";
import { shouldSync, pushToRemote, initSyncAndState } from "@pmu/sync.js";
import { readJournalAbbreviations, sortMemory } from "@pmu/state.js";
import {
    onPapersChange,
    getDefaultKeyboardAction,
    deletePaperInStorage,
    updateDuplicatedUrls,
    getStorage,
    setStorage,
    makeTitleHashToIdList,
} from "@pmu/data.js";
import { memoryOp } from "@pmu/memoryQueue.js";
import { titleKey } from "@pmu/preprintMatching.js";
import { NOT_DUPLICATES, findDuplicates } from "@pmu/duplicates.js";
import { paperToAbs, paperToPDF } from "@pmu/paper.js";
import { knownPaperPages } from "@pmu/sources/index.js";
import { formatVenue } from "@pmu/venues.js";
import { addListener } from "@pmu/miniquery.js";
import { cleanAgentText, cleanClientName } from "@pmu/agentOps.js";
import {
    PUBLISHED_SERVICES,
    findPublished,
    isUnpublished,
    publishedFields,
} from "@pmu/preprintMatching.js";
import {
    applyMemoryChanges,
    applyMemorySearch,
    clearMemorySearch,
    copyAndConfirmMemoryItem,
    loadMoreMemoryItems,
    makeMemoryHTML,
    mountMemoryEditForm,
    openEditors,
    openMemoryItemEdit,
    saveFavoriteItem,
    saved,
    setListRenderer,
    setMemorySort,
    showOnlyTag,
    toggleAgentFilter,
    toggleFavouritesFilter,
    toggleSortMenu,
    toggleDuplicatesFilter,
    toggleTagFilter,
    toggleTagPanel,
    toggleUnpublishedFilter,
} from "@pm/popup/js/memory.js";
import {
    displayOnScroll,
    expandRowAuthors,
    handleCopyBibtex,
    handleCopyHyperLink,
    handleCopyMarkdownLink,
    handleCopyPDFLink,
    handleEditKeys,
    handleOpenItemAlphaxiv,
    handleOpenItemAr5iv,
    handleOpenItemHuggingface,
    handleOpenItemLink,
    handleOpenItemScirate,
    handleOpenItemWebsiteURL,
    isComposing,
    paperBibtex,
} from "@pm/popup/js/handlers.js";
import {
    agentBadgeHTML,
    authorList,
    dateAndTime,
    getMemoryEmptyHTML,
    getPaperInfoHTML,
    labelAgentBadges,
    shortDate,
    timeAgo,
} from "@pm/popup/js/templates.js";
import { showToast } from "@pm/popup/js/popup.js";
import { icon, paintIcons } from "@pm/popup/js/icons.js";
import {
    closeInfoPanel,
    infoPanelIsOpen,
    setupInfoPanel,
    toggleInfoPanel,
} from "@pm/popup/js/infopanel.js";
import { setupTooltips } from "@pm/popup/js/tooltip.js";
import { createTagField, tagCounts } from "@pm/popup/js/tagfield.js";
import { setupTopbar } from "@pm/shared/js/topbar.js";
import { askDialog, confirmDialog } from "@pm/options/dialog.js";
import { downloadMemory, saveMemory } from "@pm/options/io.js";

const TABLE = matchMedia("(min-width: 900px)"); // table, sidebar, bulk select
const WIDE = matchMedia("(min-width: 1200px)"); // the detail pane is a column, not a drawer
/** The layout the window's width asks for: wide | mid (drawer) | narrow (popup rows) */
const wantedLayout = () => (WIDE.matches ? "wide" : TABLE.matches ? "mid" : "narrow");
// The layout shown (body[data-layout], the CSS follows it): it changes once the open edit
// forms are saved (applyLayout), so an edit form that could not be saved stays visible
document.body.dataset.layout = wantedLayout();
const isTable = () => document.body.dataset.layout !== "narrow";
const isDrawer = () => document.body.dataset.layout === "mid";

const ui = {
    current: null, // id of the current paper: highlighted row, detail pane
    editing: null, // id of the paper edited in the detail pane
    selected: new Set(),
    expanded: new Set(), // rows showing all their authors
    busy: 0, // dialogs and bulk actions in progress
    pending: new Set(), // papers changed meanwhile: the views follow once it is over
    stale: false, // the whole list must be drawn again (after a sync)
};

const $ = (id) => document.getElementById(id);
const searchText = () => $("memory-search")?.value.trim() ?? "";
const rowOf = (id) =>
    id ? $("m-tbody").querySelector(`tr[data-id="${CSS.escape(id)}"]`) : null;
/** The popup's handlers read the paper's id from their event's row */
const ev = (id) => ({ target: { closest: () => ({ id: `memory-container--${id}` }) } });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** An agent added it and the user has not reviewed it yet (Provenance not released) */
const waitsForReview = (paper) => !!paper?.provenance && !paper.provenance.releasedAt;

// ---------------------
// -----  The table -----
// ---------------------

/** "Vaswani, Shazeer, Parmar +5" (escaped); every author once "+5" or + was used */
const rowAuthors = (paper) => {
    const authors = authorList(paper.author);
    if (ui.expanded.has(paper.id)) return escapeHtml(authors.join(", "));
    const names = escapeHtml(
        authors
            .slice(0, 3)
            .map((a) => a.split(" ").pop())
            .join(", "),
    );
    const extra = authors.length - 3;
    return extra > 0
        ? `${names} <button type="button" class="pm-item-authors-more" tabindex="-1" aria-label="Show all ${authors.length} authors (+)" data-tip="Show all authors" data-tip-key="+">+${extra}</button>`
        : names;
};

/** The venue without its year (the table has a Year column) */
const venueName = (paper) => formatVenue(paper).short.replace(/\s+(19|20)\d{2}$/, "");

const glyph = (name, label) =>
    `<span class="m-glyph" role="img" aria-label="${label}" data-tip="${label}">${icon(name)}</span>`;

const favLabel = (fav) => (fav ? "Remove from favourites" : "Add to favourites");

/**
 * A paper's table row: one Tab stop (the row); its controls have tabindex -1 and keys
 * @param {object} paper
 * @returns {string} HTML, every user / remote text escaped
 */
const rowHTML = (paper) => {
    const id = escapeHtml(paper.id);
    const title = escapeHtml(paper.title.replace(/\s+/g, " "));
    const fav = !!paper.favorite;
    const selected = ui.selected.has(paper.id);
    const venue = venueName(paper);
    const opened = escapeHtml(dateAndTime(paper.lastOpenDate));
    const tags = (paper.tags ?? [])
        .map(
            (t) =>
                `<button type="button" class="pm-tg" tabindex="-1" data-tag="${escapeHtml(t)}" aria-label="Show only the papers tagged ${escapeHtml(t)}">${escapeHtml(t)}</button>`,
        )
        .join("");
    const cls = ["m-row"];
    if (selected) cls.push("is-selected");
    if (paper.id === ui.current) cls.push("is-current");
    return /*html*/ `<tr class="${cls.join(" ")}" tabindex="0" data-id="${id}" aria-label="${title}">
        <td class="c-check"><input type="checkbox" class="pm-check m-select" tabindex="-1" aria-label="Select ${title}"${selected ? " checked" : ""} /></td>
        <td class="c-fav"><button type="button" class="m-star" tabindex="-1" aria-pressed="${fav}" aria-label="${favLabel(fav)}" data-tip="${favLabel(fav)}">${icon("star")}</button></td>
        <td class="c-paper"><div class="m-t">${title}</div><div class="m-a"><span class="m-authors">${rowAuthors(paper)}</span>${agentBadgeHTML(paper)}${paper.note ? glyph("doc", "Has a note") : ""}${paper.codeLink ? glyph("code", "Has a code link") : ""}</div></td>
        <td class="c-venue">${venue ? `<span class="m-venue">${escapeHtml(venue)}</span>` : ""}</td>
        <td class="c-year">${escapeHtml(paper.year ?? "")}</td>
        <td class="c-tags"><div class="m-tags">${tags}</div></td>
        <td class="c-open c-num"><time datetime="${escapeHtml(paper.lastOpenDate ?? "")}" data-tip="Last opened ${opened}" aria-label="Last opened ${opened}">${escapeHtml(timeAgo(paper.lastOpenDate))}</time></td>
        <td class="c-visits c-num">${escapeHtml(paper.count ?? "")}</td>
        <td class="c-info"><button type="button" class="pm-info-btn m-details" tabindex="-1" aria-label="Details (d)" data-tip="Details" data-tip-key="d" aria-controls="m-detail" aria-expanded="false">${icon("info")}</button></td>
    </tr>`;
};

/** Native title on the titles cut at 2 lines, and only on those */
const markTruncated = (root) =>
    requestAnimationFrame(() =>
        root.querySelectorAll(".m-t").forEach((el) => {
            if (el.scrollHeight > el.clientHeight + 1) el.title = el.textContent;
            else el.removeAttribute("title");
        }),
    );

const closingForms = new Set();
/**
 * Below 900px a search or sort draws the popup's rows again, which would drop an open row
 * edit form (its paper still registered in openEditors). The form is saved and closed
 * first; closeMemoryItemEdit then draws the list again with the new search. Not saved: the
 * rows stay as they are, the form with them, until it is closed.
 * @returns {boolean} Whether the rows are kept for now (the popup's renderer must not run)
 */
const holdRowsForEditors = () => {
    const forms = [
        ...document.querySelectorAll(
            "#memory-table .memory-container.is-edit .pm-edit",
        ),
    ];
    if (!forms.length) return false;
    const back = document.activeElement; // the search field, while typing
    for (const form of forms) {
        if (closingForms.has(form)) continue;
        closingForms.add(form);
        form.finish(true).then((closed) => {
            closingForms.delete(form);
            if (closed && back?.isConnected && back.matches("input")) back.focus();
        });
    }
    return true;
};

/**
 * memory.js's list renderer (setListRenderer): a page of state.papersList as table rows,
 * when the window is wide enough; page 0 replaces the table
 * @param {number} pagination
 * @returns {boolean} Whether the table was rendered (otherwise: the popup's rows)
 */
const renderTable = (pagination) => {
    if (!isTable()) return pagination === 0 && holdRowsForEditors();
    const n = state.memoryItemsPerPage;
    const rows = [];
    for (const paper of state.papersList.slice(pagination * n, (pagination + 1) * n)) {
        try {
            rows.push(rowHTML(paper));
        } catch (error) {
            warn("Could not show a paper:", error, paper);
        }
    }
    const tbody = $("m-tbody");
    if (pagination === 0) {
        tbody.innerHTML = rows.join("");
        const empty = $("m-empty");
        empty.hidden = state.papersList.length > 0;
        empty.innerHTML = empty.hidden
            ? ""
            : getMemoryEmptyHTML(
                  searchText(),
                  Object.keys(cleanPapers(state.papers)).length === 0,
              );
        afterSearch();
    } else {
        tbody.insertAdjacentHTML("beforeend", rows.join(""));
        setDrawer(drawerIsOpen()); // the new rows' ⓘ
    }
    labelAgentBadges(tbody);
    markTruncated(tbody);
    return true;
};

/** After a search: selection, current paper, headers, sidebar, pane */
const afterSearch = () => {
    const shown = new Set(state.papersList.map((p) => p.id));
    for (const id of ui.selected) if (!shown.has(id)) ui.selected.delete(id);
    if (!ui.editing && !shown.has(ui.current)) {
        ui.current = state.papersList[0]?.id ?? null;
        rowOf(ui.current)?.classList.add("is-current");
    }
    renderSelection();
    renderSortHeaders();
    renderSidebar();
    renderPane();
    setDrawer(drawerIsOpen());
};

/** Title, Year, Opened, Visits sort the table; the active one shows its direction */
const renderSortHeaders = () => {
    document.querySelectorAll(".m-table th .m-sort").forEach((btn) => {
        const th = btn.closest("th");
        const key = btn.dataset.sort;
        if (key !== state.sortKey) return th.removeAttribute("aria-sort");
        const descending = descendingSortKeys.includes(key) !== !!state.sortReversed;
        th.setAttribute("aria-sort", descending ? "descending" : "ascending");
    });
};

/** A header click: that sort, or the other direction when it is already the sort */
const sortByHeader = (key) =>
    setMemorySort(key, key === state.sortKey ? !state.sortReversed : false);

// -------------------------------
// -----  Current paper, pane -----
// -------------------------------

/**
 * The current paper: highlighted row, shown in the detail pane. Pinned while its edit form
 * is open.
 * @param {string} id
 */
const setCurrent = (id) => {
    if (ui.editing || id === ui.current || !state.papers[id]) return;
    ui.current = id;
    $("m-tbody")
        .querySelectorAll("tr.is-current")
        .forEach((tr) => tr.classList.remove("is-current"));
    rowOf(id)?.classList.add("is-current");
    renderPane();
    setDrawer(drawerIsOpen());
};

/** 900 to 1200px: the pane is a drawer, closed until a row's ⓘ or d opens it */
const setDrawer = (open) => {
    document.body.dataset.pane = open ? "open" : "closed";
    $("m-tbody")
        .querySelectorAll(".m-details")
        .forEach((b) =>
            b.setAttribute(
                "aria-expanded",
                String(open && b.closest("tr").dataset.id === ui.current),
            ),
        );
};
const drawerIsOpen = () => document.body.dataset.pane === "open";

/** Closes the drawer (saving its edit form first); the focus goes back to the current row */
const closeDrawer = async () => {
    // the edit form first: saved and closed, or (not saved) the drawer stays with it
    if (ui.editing && !(await paneForm()?.finish(true))) return;
    setDrawer(false);
    rowOf(ui.current)?.focus({ preventScroll: true });
};

const ELSEWHERE = [
    ["checkAr5iv", "5", "ar5iv"],
    ["checkAlphaxiv", "x", "alphaXiv"],
    ["checkHuggingface", "f", "Hugging Face"],
    ["checkScirate", "s", "SciRate"],
];
/** ar5iv, alphaXiv… enabled in the settings, for arXiv papers */
const elsewhere = (paper) =>
    paper.source === "arxiv" ? ELSEWHERE.filter(([pref]) => state.prefs[pref]) : [];

const hasFile = (id) => {
    const file = state.files?.[id];
    return !!file && (!!file.id || file.id === 0);
};

/** Still in the Memory, and still with no venue (a search's result is dropped otherwise) */
const stillUnpublished = (id) => !!state.papers[id] && isUnpublished(state.papers[id]);

// Find published version (the pane's Info) and a run's searches (checkPublication): each
// paper's, kept here as the pane is drawn again: {state: "checking", provider, done} |
// {state: "found", match, source} | {state: "none"} |
// {state: "failed", failed: [services], reasons: {service: reason}}
const publications = new Map();

/**
 * Info's header button and the search's status under it, for a paper with no venue yet
 * @param {object} paper
 * @returns {{button: string, status: string}} HTML, the services' text escaped
 */
const publicationHTML = (paper) => {
    if (!isUnpublished(paper)) return { button: "", status: "" };
    const found = publications.get(paper.id);
    const checking = found?.state === "checking";
    const button = `<button type="button" class="pm-quiet" data-act="find"${checking ? ' aria-disabled="true"' : ""}>${icon("search")}Find published version</button>`;
    let status = "";
    if (checking) status = `Checking ${escapeHtml(found.provider)}…`;
    else if (found?.state === "found") {
        const { match, source } = found;
        const venue = formatVenue({
            venue: match.venue,
            venueFull: match.venueFull,
            year: match.year || paper.year,
        }).short;
        status = `<span>${escapeHtml(venue)} · via ${escapeHtml(source)}</span>
            <button type="button" class="pm-btn pm-btn-sm" data-act="apply">Apply</button>
            <button type="button" class="pm-btn pm-btn-ghost pm-btn-sm" data-act="dismiss">Dismiss</button>`;
    } else if (found?.state === "failed")
        status = `${escapeHtml(found.failed.map((name) => `${name} ${found.reasons[name]}`).join(" · "))} — try again later`;
    else if (found?.state === "none") status = "No published version found";
    return {
        button,
        status: status && `<div class="m-pub" role="status">${status}</div>`,
    };
};

/**
 * The Agent section of a paper an agent added: who, for which Project, why, and whether
 * the user reviewed it (Mark as reviewed, until then). The agent's texts are cleaned as
 * PaperMemory shows them (agentOps.js), then escaped.
 * @param {object} paper
 * @returns {string} HTML, "" without Provenance
 */
const agentHTML = (paper) => {
    if (!paper.provenance) return "";
    const { clientName, projectLabel, reason, releasedAt } = paper.provenance;
    const why = cleanAgentText(String(reason ?? ""));
    const rows = [
        ["Added by", cleanClientName(String(clientName ?? "")) || "an agent"],
        ["Project", cleanClientName(String(projectLabel ?? ""))],
        ["Why", why && `“${why}”`],
        [
            "Status",
            releasedAt
                ? `Reviewed ${shortDate(releasedAt)}`
                : "Not reviewed · the agent can still delete it",
        ],
    ]
        .filter(([, v]) => v)
        .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`)
        .join("");
    const review = releasedAt
        ? ""
        : `<button type="button" class="pm-quiet" data-act="review" data-tip="Agents can no longer delete it, unless you let them in Agent access">${icon("check")}Mark as reviewed</button>`;
    return /*html*/ `
        <div class="m-d-h"><h3 class="pm-section-title">Agent</h3>${review}</div>
        <dl class="m-info">${rows}</dl>`;
};

/**
 * The detail pane of a paper: actions with their keys, "Also on" (↗), notes (tags, code
 * link, note) with Edit, the Info panel's fields (Find published version), the Agent
 * section, Delete
 * @param {object} paper
 * @returns {string} HTML, every user / remote text escaped
 */
const paneHTML = (paper) => {
    const fav = !!paper.favorite;
    const venue = formatVenue(paper).short || String(paper.year ?? "").trim();
    const target = state.prefs.checkPreferPdf ? "PDF" : "abstract page";
    const act = (key, label, title) =>
        `<button type="button" class="pm-btn" data-act="${key}" aria-label="${title} (${key})">${label} <span class="pm-kbd">${key}</span></button>`;
    const also = elsewhere(paper)
        .map(
            ([, key, name]) =>
                `<button type="button" class="pm-quiet" data-act="${key}" aria-label="Open on ${name} (${key})" data-tip="Open on ${name}" data-tip-key="${key}">${name}<span class="pm-out-mark" aria-hidden="true"> ↗</span> <span class="pm-kbd">${key}</span></button>`,
        )
        .join("");
    const tags = (paper.tags ?? [])
        .map((t) => `<span class="pm-chip">${escapeHtml(t)}</span>`)
        .join("");
    const link = paper.codeLink || "";
    const href = /^https?:\/\//i.test(link) ? link : `https://${link}`;
    const code = link
        ? `<a class="pm-out" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-tip="Open ${escapeHtml(href)} in a new tab">${escapeHtml(link.replace(/^https?:\/\//, ""))}</a>`
        : `<span class="pm-ph">No code link</span>`;
    const note = paper.note
        ? `<div class="m-note">${escapeHtml(paper.note)}</div>`
        : `<span class="pm-ph">No note</span>`;
    const publication = publicationHTML(paper);
    return /*html*/ `
        <div class="m-d-top">
            <h2 class="m-d-title">${escapeHtml(paper.title.replace(/\s+/g, " "))}</h2>
            <button type="button" class="pm-iconbtn m-d-fav" data-act="fav" aria-pressed="${fav}" aria-label="${favLabel(fav)}" data-tip="${favLabel(fav)}">${icon("star")}</button>
            <button type="button" class="pm-iconbtn m-d-close" data-act="close" aria-label="Close details (d)" data-tip="Close details" data-tip-key="d">${icon("x")}</button>
        </div>
        <p class="m-d-authors">${escapeHtml(authorList(paper.author).join(", "))}</p>
        ${venue ? `<p class="m-d-venue">${escapeHtml(venue)}</p>` : ""}
        <div class="m-acts">
            ${paper.source === "website" ? act("o", "Open", "Open the page in a new tab") : act("o", "Open", `Open the ${target}`)}
            ${act("c", "URL", `Copy the URL of the ${target}`)}
            ${act("h", "Rich link", "Copy the title as a clickable link, for docs, Slack, email…")}
            ${act("m", "Markdown", "Copy a Markdown link")}
            ${act("b", "BibTeX", "Copy the BibTeX citation")}
            ${hasFile(paper.id) ? `<button type="button" class="pm-btn" data-act="pdf" aria-label="Open the downloaded PDF">PDF file ${icon("pdf", "pm-i-sm")}</button>` : ""}
        </div>
        ${also ? `<div class="m-also">Also on ${also}</div>` : ""}
        <div class="m-d-h">
            <h3 class="pm-section-title">Your notes</h3>
            <button type="button" class="pm-quiet m-d-edit" data-act="e" aria-label="Edit tags, code link and note (e)">${icon("edit")}Edit <span class="pm-kbd">e</span></button>
        </div>
        <div class="m-fields">
            <div class="m-field"><span>Tags</span><div class="m-chips">${tags || '<span class="pm-ph">No tags</span>'}</div></div>
            <div class="m-field"><span>Code</span><div>${code}</div></div>
            <div class="m-field"><span>Note</span>${note}</div>
        </div>
        <div class="m-editslot"></div>
        <div class="m-d-h"><h3 class="pm-section-title">Info</h3>${publication.button}</div>
        ${publication.status}
        <dl class="m-info">${getPaperInfoHTML(paper, { addedBy: false })}</dl>
        ${agentHTML(paper)}
        <div class="m-d-foot">
            <button type="button" class="pm-quiet" data-act="Backspace" aria-label="Delete this paper (⌫)">${icon("trash")}Delete <span class="pm-kbd">⌫</span></button>
        </div>`;
};

/** Draws the pane of the current paper again (not while its edit form is open) */
const renderPane = () => {
    const pane = $("m-detail");
    if (!pane || ui.editing) return;
    const paper = ui.current && state.papers[ui.current];
    // a button of the pane that had the focus has it again
    const act = pane.contains(document.activeElement)
        ? document.activeElement.dataset?.act
        : null;
    pane.innerHTML = paper
        ? paneHTML(paper)
        : `<div class="pm-empty m-d-empty">${icon("doc")}<p>No paper to show.</p></div>`;
    if (act) {
        const again = pane.querySelector(`[data-act="${CSS.escape(act)}"]`);
        // gone with what it did (Mark as reviewed, Apply…): the current row has the focus
        (again ?? rowOf(ui.current))?.focus({ preventScroll: true });
    }
    if (!paper && drawerIsOpen()) setDrawer(false);
};

/** Draws the pane again when it shows this paper */
const renderPaneOf = (id) => ui.current === id && renderPane();

const paneForm = () => $("m-detail").querySelector(".pm-edit");

/** e: the edit form in the pane (the drawer opens for it) */
const openPaneEdit = () => {
    if (ui.editing) return paneForm()?.querySelector(".pm-tagin")?.focus();
    const id = ui.current;
    if (!state.papers[id]) return;
    if (isDrawer()) setDrawer(true);
    const pane = $("m-detail");
    ui.editing = id;
    pane.classList.add("is-edit");
    mountMemoryEditForm(pane.querySelector(".m-editslot"), id, {
        onClose: () => closePaneEdit(id),
    });
};

/** The pane's form is saved: the pane shows the paper again, the focus goes back to its row */
const closePaneEdit = (id) => {
    openEditors.delete(id);
    if (ui.editing !== id) return;
    ui.editing = null;
    $("m-detail").classList.remove("is-edit");
    renderPane();
    rowOf(id)?.focus({ preventScroll: true });
    flushChanges();
    applyLayout();
};

// -----------------------
// -----  Selection  -----
// -----------------------

/** Rows, header checkbox and bulk bar after a change of the selection */
const renderSelection = () => {
    for (const tr of $("m-tbody").rows) {
        const on = ui.selected.has(tr.dataset.id);
        tr.classList.toggle("is-selected", on);
        const box = tr.querySelector(".m-select");
        if (box) box.checked = on;
    }
    const n = ui.selected.size;
    const total = state.papersList.length;
    const all = $("m-select-all");
    all.checked = n > 0 && n === total;
    all.indeterminate = n > 0 && n < total;
    all.classList.toggle("is-mixed", all.indeterminate);
    const label =
        n > 0 && n === total
            ? "Clear the selection"
            : `Select all ${plural(total, "paper")}`;
    all.setAttribute("aria-label", label);
    all.dataset.tip = label;
    const bar = $("m-bulk");
    bar.hidden = n === 0;
    $("m-bulk-review").hidden = ![...ui.selected].some((id) =>
        waitsForReview(state.papers[id]),
    );
    $("m-bulk-count").textContent = `${n} selected`;
    bar.setAttribute("aria-label", `Actions for the ${plural(n, "selected paper")}`);
    renderRunHead(); // "Find published versions (N selected)"
};

const toggleSelected = (id, on = !ui.selected.has(id)) => {
    on ? ui.selected.add(id) : ui.selected.delete(id);
    renderSelection();
};

const toggleSelectAll = () => {
    const all =
        state.papersList.length > 0 && ui.selected.size === state.papersList.length;
    ui.selected = all ? new Set() : new Set(state.papersList.map((p) => p.id));
    renderSelection();
};

/**
 * The selected papers' BibTeX, one after the other
 * @param {string[]} ids
 * @returns {{text: string, n: number, missing: number}} n entries; missing: papers left out
 *   (no BibTeX, or one that cannot be read)
 */
const selectionBibtex = (ids) => {
    const entries = ids
        .map((id) => {
            try {
                return paperBibtex(state.papers[id]).trim();
            } catch (e) {
                warn("No BibTeX for", id, e);
                return "";
            }
        })
        .filter(Boolean);
    return {
        text: entries.join("\n\n"),
        n: entries.length,
        missing: ids.length - entries.length,
    };
};

/** "· 1 paper left out (no readable BibTeX)" */
const leftOut = (missing) =>
    missing ? ` · ${plural(missing, "paper")} left out (no readable BibTeX)` : "";

/** "Add tag…": tags typed in the popup's tag field (suggestions with counts) */
const askTags = async (n) => {
    const root = document.createElement("div");
    root.className = "m-addtags";
    const field = createTagField({ root, tags: [] });
    const help = document.createElement("p");
    help.textContent = "They are added to the tags each paper already has.";
    // ↵ on an empty field adds the tags typed so far
    root.addEventListener(
        "keydown",
        (e) => {
            if (
                e.key !== "Enter" ||
                field.input.value.trim() ||
                !field.getTags().length
            )
                return;
            e.preventDefault();
            e.stopPropagation();
            $("o-dialog-foot").querySelector('[value="add"]')?.click();
        },
        true,
    );
    setTimeout(() => field.focus());
    const answer = await askDialog({
        title: `Add tags to ${plural(n, "paper")}`,
        body: [root, help],
        actions: [{ label: "Add tags", value: "add", kind: "primary" }],
    });
    if (answer !== "add") return [];
    field.commitPending();
    return field.getTags();
};

/** Project tags (CONTEXT.md): `proj-` is theirs (agentOps.js projectTag) */
const isProjectTag = (tag) => tag.startsWith("proj-");

/**
 * "Remove tags…": the selected papers' tags, each with how many of them have it (most first,
 * then A to Z), Project tags in a group of their own below; none checked; a filter above
 * more than 8 tags. Remove is disabled until a tag is checked and says how many.
 * @param {Map<string, number>} counts tag -> how many of the papers have it
 * @param {number} n The papers selected
 * @returns {Promise<string[]>} The tags checked; none when cancelled
 */
const askRemoveTags = async (counts, n) => {
    // tags are the user's or an agent's text: only ever set as text
    const make = (tag, className, ...children) => {
        const el = document.createElement(tag);
        el.className = className;
        el.append(...children);
        return el;
    };
    const group = (label, tags) => {
        const rows = tags.map((tag) => {
            const check = make("input", "pm-check");
            check.type = "checkbox";
            check.value = tag;
            const name = make("span", "", tag);
            const count = make("span", "pm-count", `${counts.get(tag)}/${n}`);
            return make("label", "m-untag-row", check, name, " ", count);
        });
        const box = make("div", "m-untag-group", ...rows);
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", label);
        return box;
    };
    const tags = [...counts.keys()].sort(
        (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b),
    );
    const own = tags.filter((t) => !isProjectTag(t));
    const projects = tags.filter(isProjectTag);
    const list = make("div", "m-untag-list");
    if (own.length) list.append(group("Tags", own));
    if (projects.length)
        list.append(
            make(
                "div",
                "m-untag-proj",
                make("p", "pm-label-caps", "Project tags"),
                make(
                    "p",
                    "m-untag-hint",
                    "Removing one only removes the tag: the papers stay in the agent's project.",
                ),
                group("Project tags", projects),
            ),
        );
    const none = make("p", "m-tag-none", "No tag matches");
    none.hidden = true;
    const root = make("div", "m-untag", list, none);
    let filter = null;
    if (tags.length > 8) {
        filter = make("input", "");
        filter.type = "text";
        filter.placeholder = "Filter tags";
        filter.autocomplete = "off";
        filter.spellcheck = false;
        filter.setAttribute("aria-label", "Filter tags");
        const field = make("label", "pm-field m-tagfilter");
        field.innerHTML = icon("search");
        field.append(filter);
        root.prepend(field);
        filter.addEventListener("input", () => {
            const q = filter.value.trim().toLowerCase();
            const rows = [...list.querySelectorAll(".m-untag-row")];
            for (const row of rows) {
                const tag = row.querySelector("input").value;
                row.hidden = !tag.toLowerCase().includes(q);
            }
            const section = list.querySelector(".m-untag-proj");
            if (section)
                section.hidden = !section.querySelector(".m-untag-row:not([hidden])");
            none.hidden = rows.some((row) => !row.hidden);
        });
    }
    // ↵ in the filter or on a tag does not close the dialog (the form's first button, Cancel,
    // would take it)
    root.addEventListener("keydown", (e) => e.key === "Enter" && e.preventDefault());
    const answer = askDialog({
        title: `Remove tags from ${plural(n, "paper")}`,
        body: [root],
        actions: [{ label: "Remove tags", value: "remove", kind: "primary" }],
    });
    const checked = () =>
        [...list.querySelectorAll("input:checked")].map((c) => c.value);
    const remove = $("o-dialog-foot").querySelector('[value="remove"]');
    const update = () => {
        const k = checked().length;
        remove.disabled = !k;
        remove.textContent = k ? `Remove ${plural(k, "tag")}` : "Remove tags";
    };
    update();
    list.addEventListener("change", update);
    setTimeout(() => (filter ?? list.querySelector("input"))?.focus());
    return (await answer) === "remove" ? checked() : [];
};

/** What deletePaperInStorage removes besides the Memory, for papers deleted in bulk */
const forgetDeleted = async (papers) => {
    for (const paper of papers.filter(Boolean)) {
        if (paper.title) delete state.titleHashToIds[titleKey(paper.title)];
        await updateDuplicatedUrls(null, paper.id, true);
    }
};

/**
 * The bulk bar's actions, on the selected papers. A write is one queued operation (batch).
 * @param {string} action tag | untag | fav | review | copy | export | delete | clear
 */
const bulk = async (action) => {
    const ids = [...ui.selected].filter((id) => state.papers[id]);
    if (action === "clear" || !ids.length) {
        ui.selected.clear();
        return renderSelection();
    }
    const n = ids.length;
    if (action === "copy" || action === "export") {
        const bib = selectionBibtex(ids);
        if (!bib.n) return showToast(`No readable BibTeX in ${plural(n, "paper")}`);
        if (action === "copy") {
            copyTextToClipboard(bib.text);
            return showToast(
                `BibTeX of ${plural(bib.n, "paper")} copied${leftOut(bib.missing)}`,
            );
        }
        const stamp = new Date().toJSON().slice(0, 10);
        downloadTextFile(
            bib.text,
            `PaperMemory-${bib.n}-papers-${stamp}.bib`,
            "text/plain",
        );
        return showToast(`${plural(bib.n, "paper")} exported${leftOut(bib.missing)}`);
    }
    ui.busy++;
    try {
        if (action === "fav") {
            const date = new Date().toJSON();
            const ops = ids
                .filter((id) => !state.papers[id].favorite)
                .map((id) => ({
                    op: "patch",
                    id,
                    fields: { favorite: true, favoriteDate: date },
                }));
            if (ops.length && !saved(await memoryOp({ op: "batch", ops }))) return;
            showToast(`${plural(n, "paper")} in your favourites`);
        } else if (action === "tag") {
            const tags = [
                ...new Set((await askTags(n)).map((t) => t.trim()).filter(Boolean)),
            ];
            // papers deleted elsewhere while the dialog was open are left out
            const live = ids.filter((id) => state.papers[id]);
            if (!tags.length || !live.length) return;
            const ops = live.map((id) => ({ op: "addTags", id, tags }));
            if (!saved(await memoryOp({ op: "batch", ops }))) return;
            showToast(
                `${plural(tags.length, "tag")} added to ${plural(live.length, "paper")}`,
            );
        } else if (action === "untag") {
            const counts = new Map();
            for (const id of ids)
                for (const t of new Set(state.papers[id].tags ?? []))
                    counts.set(t, (counts.get(t) ?? 0) + 1);
            if (!counts.size) return showToast(`No tags on ${plural(n, "paper")}`);
            const tags = new Set(await askRemoveTags(counts, n));
            // papers deleted elsewhere while the dialog was open are left out. The others all
            // get the operation: the queue reads the tags as stored now (another context may
            // have added one this page has not seen) and skips what is missing or unchanged
            const live = ids.filter((id) => state.papers[id]);
            if (!tags.size || !live.length) return;
            const ops = live.map((id) => ({ op: "removeTags", id, tags: [...tags] }));
            const answer = await memoryOp({ op: "batch", ops });
            if (!saved(answer)) return;
            const changed = (answer.result?.results ?? []).filter(
                (r) => r?.changed,
            ).length;
            if (!changed) return showToast("No selected paper had these tags any more");
            const removed = tags.size === 1 ? [...tags][0] : plural(tags.size, "tag");
            showToast(`Removed ${removed} from ${plural(changed, "paper")}`);
        } else if (action === "review") {
            // the papers waiting for review here; the queue releases those still waiting as
            // stored (reviewed elsewhere meanwhile: unchanged, not counted)
            const ops = ids
                .filter((id) => waitsForReview(state.papers[id]))
                .map((id) => ({ op: "release", id }));
            const answer = await memoryOp({ op: "batch", ops });
            if (!saved(answer)) return;
            const changed = (answer.result?.results ?? []).filter(
                (r) => r?.changed,
            ).length;
            showToast(
                changed
                    ? `Marked ${plural(changed, "paper")} reviewed`
                    : "No selected paper was waiting for review",
            );
        } else if (action === "delete") {
            const ok = await confirmDialog({
                title: n === 1 ? "Delete 1 paper?" : `Delete ${n} papers?`,
                body: [
                    "They are deleted from your Memory with their tags, code links and notes.",
                ],
                confirm: "Delete",
                danger: true,
            });
            if (!ok) return;
            // papers deleted elsewhere while the dialog was open are already gone
            const papers = ids.map((id) => state.papers[id]).filter(Boolean);
            if (papers.length) {
                const ops = papers.map((p) => ({ op: "delete", id: p.id }));
                if (!saved(await memoryOp({ op: "batch", ops }))) return; // still selected
                await forgetDeleted(papers);
            }
            ui.selected.clear();
            showToast(`${plural(papers.length, "paper")} deleted`);
        }
    } finally {
        ui.busy--;
        ids.forEach((id) => ui.pending.add(id));
        flushChanges();
    }
};

// -------------------------------
// -----  Actions on a paper  -----
// -------------------------------

/** Deletes a paper after a confirmation; the focus goes to the paper now in its place */
const confirmDelete = async (id) => {
    const paper = state.papers[id];
    if (!paper) return;
    const index = state.papersList.findIndex((p) => p.id === id);
    const back = document.activeElement;
    let deleted = false;
    ui.busy++;
    try {
        const ok = await confirmDialog({
            title: "Delete this paper from your Memory?",
            body: [
                paper.title.replace(/\s+/g, " "),
                "Its tags, code link and note are deleted with it.",
            ],
            confirm: "Delete",
            danger: true,
        });
        if (!ok) return;
        deleted = await deletePaperInStorage(id);
        if (!deleted) return saved({ ok: false, error: "delete failed" });
        ui.selected.delete(id);
        ui.expanded.delete(id);
    } finally {
        ui.busy--;
        ui.pending.add(id);
        flushChanges();
        if (!deleted && back?.isConnected) back.focus({ preventScroll: true });
    }
    // the next paper (or the previous one) takes its place
    const next = state.papersList[Math.min(index, state.papersList.length - 1)];
    if (!next) return $("memory-search").focus();
    if (isTable()) {
        setCurrent(next.id);
        rowOf(next.id)?.focus();
    } else $(`memory-container--${next.id}`)?.focus();
};

const openLocal = (id) => {
    if (!hasFile(id)) return;
    memoryOp({ op: "visit", id });
    chrome.downloads.open(state.files[id].id);
};

const openPaper = (id) => {
    const paper = state.papers[id];
    if (paper.source === "website") return handleOpenItemWebsiteURL(ev(id));
    if (state.prefs.checkEnterLocalPdf && hasFile(id)) return openLocal(id);
    return handleOpenItemLink(ev(id));
};

const toggleFavourite = async (id) => {
    await saveFavoriteItem(id, !state.papers[id].favorite);
    ui.pending.add(id);
    flushChanges();
};

/** Mark as reviewed: the agent's paper is the user's now (its Provenance released) */
const markReviewed = async (id) => saved(await memoryOp({ op: "release", id }));

/**
 * A paper's search for its published version, the pane's or a run's: DBLP, CrossRef,
 * Semantic Scholar then OpenAlex, from this page (Semantic Scholar and OpenAlex through the background)
 * (ui.busy is not held: the views follow the Memory meanwhile). Its status is in `publications`, shown by the pane and the run's line;
 * one search at a time per paper (asked again meanwhile: the same answer, nothing asked).
 * A paper deleted or given a venue meanwhile gets no result, nor one a run's Stop ended.
 * @param {string} id
 * @param {AbortSignal} [signal] A run's Stop
 * @returns {Promise<object>} findPublished's answer
 */
const checkPublication = (id, signal) => {
    const known = publications.get(id);
    if (known?.state === "checking") return known.done;
    const status = { state: "checking", provider: "" };
    publications.set(id, status);
    const show = () => {
        renderPaneOf(id);
        if (run?.current === id) renderRun();
    };
    const progress = (provider) => {
        status.provider = provider;
        show();
    };
    status.done = (async () => {
        const result = await findPublished(state.papers[id], progress, { signal });
        const { match, source, failed, reasons, stopped } = result;
        if (stopped || !stillUnpublished(id)) publications.delete(id);
        else if (match) publications.set(id, { state: "found", match, source });
        else if (failed.length)
            publications.set(id, { state: "failed", failed, reasons });
        else publications.set(id, { state: "none" });
        show();
        return result;
    })();
    return status.done;
};

/** Find published version (the pane): a click while it looks asks nothing more */
const findPublication = async (id) => {
    if (!stillUnpublished(id)) return;
    // joined a run's search that its Stop ended: ask again, so the pane ends in a real status
    const result = await checkPublication(id);
    if (result?.stopped && stillUnpublished(id)) checkPublication(id);
};

/**
 * The write of a published version (Apply, Accept): publishedFields on the paper as stored
 * (a note or DOI written meanwhile wins). Publication fields are no review: an agent's paper
 * keeps its Provenance. The views follow the write (onPapersChange).
 * @param {string} id
 * @param {object} match findPublished's match
 * @returns {object} The Memory operation
 */
const publicationOp = (id, match) => ({
    op: "patch",
    id,
    fields: publishedFields(state.papers[id], match),
    ifEmpty: ["note", "doi"],
    enrichment: true,
});

/** Apply: a paper given a venue meanwhile gets nothing, its result is dropped */
const applyPublication = async (id) => {
    const found = publications.get(id);
    if (found?.state !== "found") return;
    if (!stillUnpublished(id)) {
        publications.delete(id);
        return renderPaneOf(id);
    }
    if (!saved(await memoryOp(publicationOp(id, found.match)))) return;
    publications.delete(id);
    pushToRemote(); // the gist follows, as for an accepted proposal
};

const dismissPublication = (id) => {
    publications.delete(id);
    renderPaneOf(id);
};

/** `+`: every author of a row */
const expandAuthors = (id) => {
    if (!isTable()) return expandRowAuthors($(`memory-container--${id}`));
    ui.expanded.add(id);
    const span = rowOf(id)?.querySelector(".m-authors");
    if (span) span.textContent = authorList(state.papers[id].author).join(", ");
};

/** `d`: the drawer (900 to 1200px), or the row's Info panel (below 900px) */
const toggleDetails = (id) => {
    if (!isTable()) {
        const row = $(`memory-container--${id}`);
        return row && toggleInfoPanel(row, row.querySelector(".memory-item-info"), id);
    }
    if (!isDrawer()) return;
    if (drawerIsOpen() && (ui.current === id || ui.editing)) return closeDrawer();
    setCurrent(id);
    setDrawer(true);
};

/**
 * A key (or a pane button) on a paper: the popup's keys, as on a Memory row
 * @param {string} key
 * @param {string} id
 * @returns {boolean} Whether the key did something
 */
const runKey = (key, id) => {
    const paper = state.papers[id];
    if (!paper) return false;
    const copies = {
        c: handleCopyPDFLink,
        h: handleCopyHyperLink,
        m: handleCopyMarkdownLink,
        b: handleCopyBibtex,
    };
    const opens = {
        5: handleOpenItemAr5iv,
        x: handleOpenItemAlphaxiv,
        f: handleOpenItemHuggingface,
        s: handleOpenItemScirate,
    };
    if (key === "o") openPaper(id);
    else if (copies[key]) copies[key](ev(id));
    else if (opens[key]) {
        if (!elsewhere(paper).some(([, k]) => k === key)) return false;
        opens[key](ev(id));
    } else if (key === "t")
        copyAndConfirmMemoryItem({
            id,
            textToCopy: paper.title,
            feedbackText: "Title copied",
        });
    else if (key === "e") isTable() ? openPaneEdit() : openMemoryItemEdit(id);
    else if (key === "Backspace") confirmDelete(id);
    else if (key === "+") expandAuthors(id);
    else if (key === "d") toggleDetails(id);
    else if (key === "fav") toggleFavourite(id);
    else if (key === "pdf") openLocal(id);
    else if (key === "close") closeDrawer();
    else if (key === "review") markReviewed(id);
    else if (key === "find") findPublication(id);
    else if (key === "apply") applyPublication(id);
    else if (key === "dismiss") dismissPublication(id);
    else return false;
    return true;
};

// ---------------------------------------------
// -----  Find published versions (a run)  -----
// ---------------------------------------------

// The Unpublished filter's run: one at a time, over the papers listed or those selected
// among them, one paper after the other (checkPublication: a paper the pane is checking is
// not asked twice). It goes on whatever is shown meanwhile, and its line and proposals stay
// until closed. {ids, index, current, running, checked, found, unchecked, streak, end,
// stopper: AbortController, proposals: Map id -> {match, row},
// reasons: Map "service reason" -> papers not fully checked for it}
let run = null;
// every service failed for this many papers in a row: they are not answering, the run stops
const RUN_FAILURES = 3;

const unpublishedOn = () => state.memoryFilters.some((f) => f.type === "unpublished");

/** The papers a run checks: those selected, else every paper listed (no venue yet) */
const runTargets = () =>
    state.papersList
        .filter((p) => (!ui.selected.size || ui.selected.has(p.id)) && isUnpublished(p))
        .map((p) => p.id);

/** A title on one line, cut to 48 characters (not inside one) */
const shortTitle = (title) => {
    const chars = [...title.replace(/\s+/g, " ").trim()];
    return chars.length > 48
        ? `${chars.slice(0, 47).join("").trimEnd()}…`
        : chars.join("");
};

/** The panel's head, with the Unpublished filter: how many papers, Find published versions */
const renderRunHead = () => {
    const on = unpublishedOn();
    $("m-pubrun").hidden = !on && !run;
    $("m-pubrun-head").hidden = !on;
    if (!on) return;
    $("m-pubrun-title").textContent =
        `Unpublished preprints · ${state.papersList.length}`;
    const start = $("m-pubrun-start");
    start.querySelector("span").textContent = ui.selected.size
        ? `Find published versions (${ui.selected.size} selected)`
        : "Find published versions";
    start.disabled = !!run?.running || !runTargets().length;
    // proposals waiting: Accept is the primary action
    start.classList.toggle("pm-btn-primary", !run?.proposals.size);
};

// the services whose limited requests an API key helps: [service, options row, "a Name"]
const API_KEY_ROWS = [
    ["semanticscholar.org", "s2-key", "a Semantic Scholar"],
    ["openalex.org", "openalex-key", "an OpenAlex"],
];

/** The run's line: where it is (Stop) or how it ended (Close), Accept all with proposals */
const renderRun = () => {
    $("m-pubrun-run").hidden = !run;
    renderRunHead();
    if (!run) return;
    const paper = state.papers[run.current];
    $("m-pubrun-status").textContent = run.running
        ? [
              `Checking ${run.index} / ${run.ids.length}`,
              publications.get(run.current)?.provider,
              paper && `“${shortTitle(paper.title)}”`,
          ]
              .filter(Boolean)
              .join(" · ")
        : run.end;
    $("m-pubrun-stop").hidden = !run.running;
    $("m-pubrun-stop").disabled = run.stopper.signal.aborted;
    $("m-pubrun-close").hidden = run.running;
    $("m-pubrun-accept-all").hidden = !run.proposals.size;
    // why papers were not fully checked: each service's reason, with its papers
    const why = $("m-pubrun-why");
    why.hidden = run.running || !run.reasons.size;
    why.textContent = [...run.reasons]
        .map(([reason, papers]) => `${reason} (${papers})`)
        .join(" · ");
    for (const [service, row, name] of API_KEY_ROWS) {
        if (!run.reasons.has(`${service} limited requests`)) continue;
        const link = document.createElement("a");
        link.href = `/options.html#${row}`;
        link.textContent = `Add ${name} API key`;
        why.append(" · ", link);
    }
};

/** A published version the run found: "Title → Venue Year via service [Accept] [Skip]" */
const addProposal = (id, { match, source }) => {
    // the services' and the paper's text: only ever set as text
    const make = (tag, className, text = "") => {
        const el = document.createElement(tag);
        el.className = className;
        el.textContent = text;
        return el;
    };
    const button = (act, label, kind) => {
        const b = make("button", `pm-btn ${kind} pm-btn-sm`, label);
        b.type = "button";
        b.dataset.pub = act;
        return b;
    };
    const paper = state.papers[id];
    const venue = formatVenue({
        venue: match.venue,
        venueFull: match.venueFull,
        year: match.year || paper.year,
    }).short;
    const row = make("div", "m-pubrun-row");
    row.dataset.id = id;
    row.append(
        make("span", "m-pubrun-ptitle", paper.title.replace(/\s+/g, " ")),
        make("span", "m-pubrun-arrow", "→"),
        make("span", "m-pubrun-venue", venue),
        make("span", "m-pubrun-via", `via ${source}`),
        make("span", "pm-spacer"),
        button("accept", "Accept", "pm-btn-primary"),
        button("skip", "Skip", "pm-btn-ghost"),
    );
    run.proposals.set(id, { match, row });
    $("m-pubrun-list").append(row);
};

/** A proposal goes; the focus, when it was in its row, to the next row's (or Close) */
const dropProposal = (id) => {
    const row = run?.proposals.get(id)?.row;
    if (!row) return;
    const focused = row.contains(document.activeElement);
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    run.proposals.delete(id);
    if (focused) (next?.querySelector("[data-pub]") ?? $("m-pubrun-close")).focus();
};

/** The proposals of papers deleted or given a venue since they were found go */
const pruneProposals = () => {
    if (!run) return;
    for (const id of [...run.proposals.keys()])
        if (!stillUnpublished(id)) dropProposal(id);
    renderRun();
};

/**
 * Find published versions: the run over runTargets. A paper deleted or given a venue since
 * it started is not asked; Stop ends it once the service being asked answers; it stops by
 * itself when every service failed for RUN_FAILURES papers in a row.
 */
const startRun = async () => {
    if (run?.running) return;
    const ids = runTargets();
    if (!ids.length) return;
    const r = (run = {
        ids,
        index: 0,
        current: null,
        running: true,
        checked: 0,
        found: 0,
        unchecked: 0, // no match, and a service failed
        reasons: new Map(),
        streak: 0,
        end: "",
        stopper: new AbortController(),
        proposals: new Map(),
    });
    $("m-pubrun-list").textContent = "";
    renderRun();
    for (const id of ids) {
        if (r.stopper.signal.aborted) break;
        r.index++;
        if (!stillUnpublished(id)) continue;
        r.current = id;
        renderRun();
        const result = await checkPublication(id, r.stopper.signal);
        if (result.stopped) break;
        r.checked++;
        if (result.match && stillUnpublished(id)) {
            r.found++;
            addProposal(id, result);
        } else if (!result.match && result.failed.length) {
            r.unchecked++;
            for (const name of result.failed) {
                const reason = `${name} ${result.reasons[name]}`;
                r.reasons.set(reason, (r.reasons.get(reason) ?? 0) + 1);
            }
        }
        r.streak =
            result.failed.length === PUBLISHED_SERVICES.length ? r.streak + 1 : 0;
        if (r.streak === RUN_FAILURES) {
            r.end = `Stopped: ${PUBLISHED_SERVICES.join(", ")} are not answering — try again later`;
            break;
        }
    }
    r.running = false;
    if (!r.end) {
        const stopped = r.stopper.signal.aborted;
        r.end = [
            stopped
                ? `Stopped · Checked ${r.checked} of ${ids.length}`
                : `Checked ${r.checked}`,
            `${r.found} found`,
            r.unchecked && `${r.unchecked} not fully checked`,
        ]
            .filter(Boolean)
            .join(" · ");
    }
    renderRun();
};

/** Stop: no service is asked after the one being asked */
const stopRun = () => {
    run?.stopper.abort();
    renderRun();
};

/** Close, once the run is over: its line and its proposals go */
const closeRun = () => {
    if (run?.running) return;
    run = null;
    $("m-pubrun-list").textContent = "";
    renderRun();
};

/**
 * Accept: what Apply writes (publicationOp), then the gist follows; a paper deleted or
 * given a venue meanwhile gets nothing, its proposal goes. Not saved: the proposal stays.
 * @param {string} id
 * @param {HTMLButtonElement} button
 */
const acceptProposal = async (id, button) => {
    const proposal = run?.proposals.get(id);
    if (!proposal) return;
    if (!stillUnpublished(id)) {
        dropProposal(id);
        return renderRun();
    }
    button.disabled = true;
    if (!(await memoryOp(publicationOp(id, proposal.match))).ok) {
        button.disabled = false;
        button.textContent = "Couldn’t save — try again"; // the proposal stays
        return;
    }
    dropProposal(id);
    renderRun();
    pushToRemote();
};

/** Accept all: the proposals left, in one queued operation (batch) */
const acceptAllProposals = async () => {
    pruneProposals();
    const ids = [...(run?.proposals.keys() ?? [])];
    if (!ids.length) return;
    const ops = ids.map((id) => publicationOp(id, run.proposals.get(id).match));
    const button = $("m-pubrun-accept-all");
    button.disabled = true;
    const answer = await memoryOp({ op: "batch", ops });
    button.disabled = false;
    if (!saved(answer)) return;
    ids.forEach(dropProposal);
    renderRun();
    pushToRemote();
};

// ---------------------------------
// -----  Possible duplicates  -----
// ---------------------------------

// The Possible duplicates filter's panel: the pairs of records that may be one paper
// (duplicates.js) with a paper in the list, each with the record it keeps (⇄ keeps the other
// one: a choice kept here until the page closes), Merge and Not duplicates, and Merge all once
// a copy of the Memory is saved. Their writes are queued operations (mergeRecords,
// notDuplicates); the views follow them (onPapersChange). At most MAX_PAIRS pairs are drawn,
// and Merge all merges those.
const keepChoices = new Map(); // pair key -> the id kept, once ⇄ was used
const dupsSaving = new Set(); // pair keys whose write is in progress: their buttons wait
const MAX_PAIRS = 100;
let dupsDrawn = null; // what the list shows: {memory, signature}, not drawn again if the same

const duplicatesOn = () => state.memoryFilters.some((f) => f.type === "duplicates");

/**
 * The pairs the panel lists: those with a paper in the list, a group's together (deepest
 * first), the groups in the list's order
 * @param {object[]} [pairs] findDuplicates' pairs
 * @returns {{key: string, keep: string, other: string, why: string[]}[]}
 */
const listedPairs = (pairs = findDuplicates(state.papers)) => {
    const order = new Map(state.papersList.map((p, i) => [p.id, i]));
    const listed = pairs.filter(({ ids }) => ids.some((id) => order.has(id)));
    const rank = new Map(); // group -> the place of its first paper in the list
    for (const { group, ids } of listed)
        for (const id of ids)
            if (order.has(id))
                rank.set(group, Math.min(rank.get(group) ?? Infinity, order.get(id)));
    return listed
        .sort((a, b) => rank.get(a.group) - rank.get(b.group))
        .map(({ ids, keep, why }) => {
            const key = ids.join("\n");
            const kept = keepChoices.get(key) ?? keep;
            return { key, keep: kept, other: ids.find((id) => id !== kept), why };
        });
};

/** "Nat. Comput. Sci. 2026", else where it was saved and its year: "arXiv 2024", a site's host */
const placeOf = (paper) => {
    const venue = formatVenue(paper).short;
    if (venue) return venue;
    const name =
        paper.source === "arxiv"
            ? "arXiv"
            : paper.source === "website"
              ? String(paper.pdfLink ?? "")
                    .replace(/^https?:\/\/(www\.)?/, "")
                    .split("/")[0]
              : (knownPaperPages[paper.source]?.name ?? paper.source);
    return [name, paper.year].filter(Boolean).join(" ");
};

/** "Vaswani, Shazeer +6" */
const fewAuthors = (paper) => {
    const authors = authorList(paper.author);
    const names = authors
        .slice(0, 2)
        .map((a) => a.split(" ").pop())
        .join(", ");
    return authors.length > 2 ? `${names} +${authors.length - 2}` : names;
};

/** "title", "title and DOI", "title, DOI and arXiv id" */
const andList = (words) =>
    words.length > 1
        ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
        : words.join("");

/**
 * A pair's row: the record kept and the one merged into it (title, where it is from,
 * authors, added, visits), why they may be one paper, ⇄, Merge, Not duplicates
 * @param {{key: string, keep: string, other: string, why: string[]}} pair
 * @returns {HTMLElement}
 */
const pairRow = ({ key, keep, other, why }) => {
    // titles, venues and authors are the sites' or agents' text: only ever set as text
    const make = (tag, className, text = "") => {
        const el = document.createElement(tag);
        el.className = className;
        el.textContent = text;
        return el;
    };
    const card = (id, role) => {
        const paper = state.papers[id];
        const title = make("div", "m-dup-title", paper.title.replace(/\s+/g, " "));
        title.title = title.textContent;
        const added = paper.addDate ? `Added ${shortDate(paper.addDate)}` : "";
        const box = make("div", `m-dup-paper${id === keep ? " is-kept" : ""}`);
        box.append(
            make("div", "pm-label-caps", role),
            title,
            make(
                "div",
                "m-dup-meta",
                [placeOf(paper), fewAuthors(paper)].filter(Boolean).join(" · "),
            ),
            make(
                "div",
                "m-dup-meta",
                [added, plural(Number(paper.count) || 0, "visit")]
                    .filter(Boolean)
                    .join(" · "),
            ),
        );
        return box;
    };
    // while its write is in progress: aria-disabled, which keeps the focus where it is
    const button = (act, label, className) => {
        const b = make("button", className, label);
        b.type = "button";
        b.dataset.dup = act;
        if (dupsSaving.has(key)) {
            b.setAttribute("aria-disabled", "true");
            b.classList.add("is-disabled");
        }
        return b;
    };
    const swap = button("swap", "", "pm-iconbtn m-dup-swap");
    swap.innerHTML = icon("swap");
    swap.setAttribute("aria-label", "Keep the other one");
    swap.dataset.tip = "Keep the other one";
    const arrow = make("span", "m-dup-arrow", "↔");
    arrow.setAttribute("aria-hidden", "true");
    const pair = make("div", "m-dup-pair");
    pair.append(card(keep, "Keeps"), arrow, card(other, "Merged into it"));
    const line = make("div", "m-pubrun-line m-dup-line");
    line.append(
        make(
            "span",
            "m-dup-why",
            `Same ${andList(why)} · the tags, notes, projects and visits of both are kept`,
        ),
        make("span", "pm-spacer"),
        swap,
        button("merge", "Merge", "pm-btn pm-btn-primary pm-btn-sm"),
        button("dismiss", "Not duplicates", "pm-btn pm-btn-ghost pm-btn-sm"),
    );
    const row = make("div", "m-dup-row");
    row.dataset.key = key;
    row.append(pair, line);
    return row;
};

/**
 * The panel, with the filter: how many pairs are listed, Merge all, the pairs (at most
 * MAX_PAIRS), scrolled as they were; drawn again only when they or the Memory changed. A
 * button that had the focus has it again: the same one of the same pair, else, its pair gone
 * (merged or set aside), the first one (⇄) of the pair now in its place, else the search field
 * @param {object[]} [pairs] findDuplicates' pairs
 */
const renderDuplicates = (pairs) => {
    const on = duplicatesOn();
    $("m-dups").hidden = !on;
    if (!on) {
        dupsDrawn = null;
        return;
    }
    const listed = listedPairs(pairs);
    const shown = listed.slice(0, MAX_PAIRS);
    $("m-dups-title").textContent = `Possible duplicates · ${listed.length}`;
    $("m-dups-shown").hidden = listed.length <= MAX_PAIRS;
    $("m-dups-shown").textContent = `Showing ${MAX_PAIRS} of ${listed.length} pairs`;
    $("m-dups-merge-all").disabled = !shown.length || dupsSaving.size > 0;
    const signature = shown
        .map(({ key, keep }) => `${key}\t${keep}\t${dupsSaving.has(key)}`)
        .join("\n");
    if (dupsDrawn?.memory === state.papers && dupsDrawn.signature === signature) return;
    dupsDrawn = { memory: state.papers, signature };
    const list = $("m-dups-list");
    const focused = list.contains(document.activeElement)
        ? document.activeElement
        : null;
    const row = focused?.closest(".m-dup-row");
    const index = row ? [...list.children].indexOf(row) : -1;
    const top = list.scrollTop;
    list.replaceChildren(...shown.map(pairRow));
    list.scrollTop = top;
    if (!focused) return;
    const rows = [...list.children];
    const same = rows.find((r) => r.dataset.key === row?.dataset.key);
    const next = same
        ? same.querySelector(`[data-dup="${focused.dataset.dup}"]`)
        : rows[Math.min(index, rows.length - 1)]?.querySelector('[data-dup="swap"]');
    (next ?? $("memory-search")).focus({ preventScroll: true });
};

/** ⇄: the pair keeps its other record (drawn again, the focus stays on ⇄) */
const swapKept = (key) => {
    const pair = listedPairs().find((p) => p.key === key);
    if (!pair) return;
    keepChoices.set(key, pair.other);
    renderDuplicates();
};

/**
 * What a merge leaves to do besides the Memory, as when the pipeline replaces a preprint by
 * its published version (paper.js): the urls of each record merged away lead to the one kept
 * (the map read again just before, as updateDuplicatedUrls does: other pages write it too),
 * and this page's title index follows the Memory
 * @param {{keepId: string, other: object}[]} merged In the order of the merges
 */
const forgetMerged = async (merged) => {
    const urls = (await getStorage("urlHashToId")) ?? {};
    for (const { keepId, other } of merged) {
        for (const [hash, id] of Object.entries(urls))
            if (id === other.id) urls[hash] = keepId;
        for (const url of [paperToAbs(other), paperToPDF(other)])
            urls[miniHash(url)] = keepId;
    }
    state.urlHashToId = urls;
    await setStorage("urlHashToId", urls);
    state.titleHashToIds = makeTitleHashToIdList(state.papers);
};

/** “Title” (Nat. Comput. Sci. 2026) */
const pairName = (paper) => `“${paper.title.replace(/\s+/g, " ")}” (${placeOf(paper)})`;

/** The pair as listed now, if it still is, keeping the same record */
const stillListed = ({ key, keep }) =>
    listedPairs().some((p) => p.key === key && p.keep === keep);

/**
 * Merge: after a confirmation, the record kept takes the other's tags, notes, Projects and
 * visits (mergeRecords), and the other goes. Not saved, or changed while the question was
 * open (merged, set aside, another record kept): the pair stays.
 * @param {string} key
 */
const mergePair = async (key) => {
    const pair = listedPairs().find((p) => p.key === key);
    if (!pair) return;
    const other = state.papers[pair.other];
    ui.busy++;
    try {
        const ok = await confirmDialog({
            title: "Merge these two papers?",
            body: [
                `${pairName(state.papers[pair.keep])} stays, with the tags, notes, projects and visits of both.`,
                `${pairName(other)} is merged into it.`,
                "This can’t be undone, except by restoring a copy of your Memory from Settings → Automatic backups.",
            ],
            confirm: "Merge",
        });
        if (!ok) return;
        if (!stillListed(pair))
            return showToast("Not merged: these papers changed meanwhile");
        dupsSaving.add(key);
        renderDuplicates();
        const answer = await memoryOp({
            op: "mergeRecords",
            keepId: pair.keep,
            otherId: pair.other,
        });
        if (!saved(answer)) return;
        // gone or set aside meanwhile, elsewhere
        if (!answer.result?.paper)
            return showToast("Not merged: these papers changed meanwhile");
        pushToRemote();
        await forgetMerged([{ keepId: pair.keep, other }]);
        showToast("2 papers merged into one");
    } finally {
        dupsSaving.delete(key);
        ui.busy--;
        ui.pending.add(pair.keep);
        ui.pending.add(pair.other);
        flushChanges();
    }
};

/** Not duplicates: the pair is not proposed again, wherever the Memory goes */
const dismissPair = async (key) => {
    const pair = listedPairs().find((p) => p.key === key);
    if (!pair) return;
    dupsSaving.add(key);
    renderDuplicates();
    try {
        const answer = await memoryOp({
            op: "notDuplicates",
            ids: [pair.keep, pair.other],
        });
        if (saved(answer) && !answer.result?.missing) {
            pushToRemote();
            showToast("Set aside as not duplicates");
        }
    } finally {
        dupsSaving.delete(key);
        renderDuplicates();
    }
};

/** The id a record ended in, following what it was merged into */
const mergedInto = (into, id) => {
    while (into.has(id)) id = into.get(id);
    return id;
};

/**
 * Merge all: the pairs drawn, each as shown (the record it keeps), after a warning and once a
 * copy of the Memory is saved, in one queued operation (batch). With the downloads API, the
 * copy is saved after the warning and nothing is merged unless the browser says it is
 * complete; without it, the copy is downloaded first and the warning names it (as a restore
 * does). The pairs that changed meanwhile (merged, set aside, another record kept) are left
 * out; a record an earlier pair merged away goes on as the one it went into.
 */
const mergeAllPairs = async () => {
    const pairs = listedPairs().slice(0, MAX_PAIRS);
    if (!pairs.length || dupsSaving.size) return;
    const n = pairs.length;
    const downloadsApi = !!globalThis.chrome?.downloads?.download;
    const notSaved = (e) => {
        warn("Could not save a copy of the Memory:", e);
        showToast("Couldn’t save a copy of your Memory: nothing merged");
    };
    ui.busy++;
    try {
        let file = null;
        if (!downloadsApi)
            try {
                file = await downloadMemory();
            } catch (e) {
                return notSaved(e);
            }
        const ok = await confirmDialog({
            title: `Merge ${plural(n, "pair")}?`,
            body: [
                "Each pair becomes the paper it keeps, with the tags, notes, projects and visits of both.",
                file
                    ? `This can’t be undone. A copy of your Memory was downloaded first: ${file}. Settings → Automatic backups also keeps weekly copies.`
                    : "This can’t be undone. A copy of your Memory is saved to your downloads first, and nothing is merged unless it is. Settings → Automatic backups also keeps weekly copies.",
            ],
            confirm: `Merge ${plural(n, "pair")}`,
            danger: true,
        });
        if (!ok) return;
        if (downloadsApi)
            try {
                await saveMemory();
            } catch (e) {
                return notSaved(e);
            }
        const now = new Map(listedPairs().map((p) => [p.key, p.keep]));
        const still = pairs.filter((p) => now.get(p.key) === p.keep);
        still.forEach(({ key }) => dupsSaving.add(key));
        renderDuplicates();
        const into = new Map(); // a record merged away -> the one it went into
        const ops = [];
        for (const { keep, other } of still) {
            const keepId = mergedInto(into, keep);
            const otherId = mergedInto(into, other);
            if (keepId === otherId) continue;
            ops.push({ op: "mergeRecords", keepId, otherId });
            into.set(otherId, keepId);
        }
        const before = state.papers; // the records merged away, as they were (their urls)
        const answer = await memoryOp({ op: "batch", ops });
        if (!saved(answer)) return;
        // a replayed answer (the message sent again) has no results: the Memory tells
        const results = answer.result?.results;
        const merged = ops.filter((op, i) =>
            results
                ? results[i]?.paper
                : !state.papers[op.otherId] &&
                  !!state.papers[mergedInto(into, op.keepId)],
        );
        if (merged.length) {
            pushToRemote();
            await forgetMerged(
                merged.map(({ keepId, otherId }) => ({
                    keepId,
                    other: before[otherId],
                })),
            );
        }
        // the pairs now one paper (a pair can be one through others)
        const done = new Map(merged.map(({ keepId, otherId }) => [otherId, keepId]));
        const k = pairs.filter(
            ({ keep, other }) => mergedInto(done, keep) === mergedInto(done, other),
        ).length;
        showToast(
            k === n
                ? `Merged ${plural(n, "pair")}`
                : `Merged ${k} of ${plural(n, "pair")}: the others changed meanwhile`,
        );
    } finally {
        pairs.forEach(({ keep, other, key }) => {
            dupsSaving.delete(key);
            ui.pending.add(keep);
            ui.pending.add(other);
        });
        ui.busy--;
        flushChanges();
    }
};

// --------------------------
// -----  Live refresh  -----
// --------------------------

const dialogIsOpen = () => !!$("o-dialog")?.open;
/** An action in progress: the views wait for it before following the Memory's changes */
const isBusy = () => ui.busy > 0 || dialogIsOpen() || openEditors.size > 0;

/** Where the focus is in the list, to find it again once the list is drawn again */
/** The list's rows: the table's, or the popup's below 900px */
const listRows = () => [
    ...(isTable()
        ? $("m-tbody").rows
        : document.querySelectorAll("#memory-table .memory-container")),
];
const listRowOf = (id) => (isTable() ? rowOf(id) : $(`memory-container--${id}`));

const focusMemo = () => {
    const row = document.activeElement?.closest?.(
        "tr.m-row, #memory-table .memory-container",
    );
    if (!row) return null;
    return {
        id: row.dataset.id ?? row.id.split("--")[1],
        index: listRows().indexOf(row),
    };
};

/** The list drawn again where it is: as many rows, same scroll, same focused row */
const redrawList = () => {
    const shown = listRows().length;
    const memo = focusMemo();
    const top = window.scrollY;
    applyMemorySearch();
    while (listRows().length < shown && loadMoreMemoryItems());
    window.scrollTo({ top });
    if (!memo) return;
    const rows = listRows();
    (listRowOf(memo.id) ?? rows[Math.min(memo.index, rows.length - 1)])?.focus({
        preventScroll: true,
    });
};

/**
 * Applies the Memory's changes to the views, unless an action is in progress (then once it
 * ends). Open edit forms take at once the new values of the fields they did not edit.
 */
const flushChanges = () => {
    if (!ui.pending.size && !ui.stale) return;
    for (const id of ui.pending) {
        if (state.papers[id]) {
            openEditors.get(id)?.(state.papers[id]);
            continue;
        }
        // deleted elsewhere while edited here: its form goes (a row's with its row, below)
        openEditors.delete(id);
        if (ui.editing === id) {
            ui.editing = null;
            $("m-detail").classList.remove("is-edit");
        }
    }
    if (isBusy()) return;
    const ids = [...ui.pending];
    ui.pending.clear();
    for (const id of ids) {
        if (state.papers[id]) continue;
        ui.selected.delete(id);
        ui.expanded.delete(id);
    }
    const all = ui.stale;
    ui.stale = false;
    // a change (title, visits, last opened…) can move a paper: sorted again first
    sortMemory();
    if (state.sortReversed) state.sortedPapers.reverse();
    if (isTable() || all) redrawList();
    else applyMemoryChanges(ids, { paperView: () => false });
    renderSidebar();
    pruneProposals();
};

// ---------------------
// -----  Sidebar  -----
// ---------------------

const renderTagList = () => {
    const counts = tagCounts();
    const q = $("m-tag-filter").value.trim().toLowerCase();
    const on = new Set(
        state.memoryFilters.filter((f) => f.type === "tag").map((f) => f.value),
    );
    const tags = [...counts.keys()]
        .filter((t) => t.toLowerCase().includes(q))
        .sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
    $("m-taglist").innerHTML =
        tags
            .map(
                (t) =>
                    `<button type="button" class="m-tag" data-tag="${escapeHtml(t)}" aria-pressed="${on.has(t)}"><span>${escapeHtml(t)}</span><span class="pm-count">${counts.get(t)}</span></button>`,
            )
            .join("") ||
        `<p class="m-tag-none">${counts.size ? "No tag matches" : "No tags yet. Add some with Edit (e)."}</p>`;
};

const renderSidebar = () => {
    const favOn = state.memoryFilters.some((f) => f.type === "fav");
    const tagOn = state.memoryFilters.some((f) => f.type === "tag");
    const agent = state.memoryFilters.find((f) => f.type === "agent");
    const unpublishedFilterOn = state.memoryFilters.some(
        (f) => f.type === "unpublished",
    );
    const duplicatesFilterOn = duplicatesOn();
    $("m-all").setAttribute(
        "aria-current",
        String(
            !favOn && !tagOn && !agent && !unpublishedFilterOn && !duplicatesFilterOn,
        ),
    );
    $("m-favs").setAttribute("aria-current", String(favOn));
    $("m-fav-count").textContent = state.sortedPapers.filter((p) => p.favorite).length;
    $("m-unpublished").setAttribute("aria-current", String(unpublishedFilterOn));
    $("m-unpublished-count").textContent =
        state.sortedPapers.filter(isUnpublished).length;
    // records that may be one paper: shown while there is a pair
    const pairs = findDuplicates(state.papers);
    $("m-duplicates").hidden = !pairs.length && !duplicatesFilterOn;
    $("m-duplicates").setAttribute("aria-current", String(duplicatesFilterOn));
    $("m-duplicates-count").textContent = pairs.length;
    renderDuplicates(pairs);
    // papers agents added: shown once there is one
    const added = state.sortedPapers.filter((p) => p.provenance);
    $("m-agents").hidden = $("m-unreviewed").hidden = !added.length && !agent;
    $("m-agents").setAttribute("aria-current", String(agent?.value === ""));
    $("m-unreviewed").setAttribute(
        "aria-current",
        String(agent?.value === "unreviewed"),
    );
    $("m-agent-count").textContent = added.length;
    $("m-unreviewed-count").textContent = added.filter(waitsForReview).length;
    $("m-tag-count").textContent = tagCounts().size;
    renderTagList();
};

// -----------------------
// -----  Sync status -----
// -----------------------

const sync = { status: null, at: 0, sort: null };

/** "Synced · 2 min ago" / "Syncing…" / "Sync failed": sidebar, and above the rows */
const renderSync = () => {
    const { status } = sync;
    const s = (Date.now() - sync.at) / 1e3;
    const ago = s < 60 ? "just now" : `${timeAgo(new Date(sync.at))} ago`;
    const text = { syncing: "Syncing…", error: "Sync failed", synced: "Synced" }[
        status
    ];
    for (const el of [$("m-sync"), $("m-sync-narrow")]) {
        el.hidden = !status;
        if (!status) continue;
        el.classList.toggle("is-error", status === "error");
        el.querySelector(".pm-dot").className =
            `pm-dot${status === "syncing" ? " is-busy" : status === "error" ? " is-error" : ""}`;
        el.querySelector(".m-sync-text").textContent =
            status === "synced" && el.id === "m-sync" ? `${text} · ${ago}` : text;
    }
    $("m-sync").querySelector(".m-sync-link").hidden = status !== "error";
};

/** sync.js announces each sync (a pull); a pull resets the sort: it is put back */
const setupSyncStatus = () => {
    document.addEventListener("pm-sync-status", (e) => {
        sync.status = e.detail;
        if (e.detail === "syncing") {
            sync.sort ??= { key: state.sortKey, reversed: state.sortReversed };
        } else {
            sync.at = Date.now();
            if (sync.sort && state.papersReady && window.__pmFullMemoryReady) {
                state.sortKey = sync.sort.key;
                state.sortReversed = sync.sort.reversed;
                sortMemory();
                if (state.sortReversed) state.sortedPapers.reverse();
                ui.stale = true;
                flushChanges();
            }
            sync.sort = null;
        }
        renderSync();
    });
    setInterval(() => sync.status === "synced" && renderSync(), 60e3);
};

/** Leaving the tab: push this browser's Memory, then pull (10 s later) */
const syncOnBlur = async () => {
    if (!(await shouldSync())) return;
    window.addEventListener(
        "blur",
        delay(async () => {
            await pushToRemote();
            await initSyncAndState();
        }, 10e3),
    );
};

// ---------------------
// -----  Layouts  -----
// ---------------------

let layoutChanging = false;
/**
 * The window crossed 900px or 1200px: the layout follows. Crossing 900px draws the list
 * again (table / rows): the open edit forms are saved and closed first; when one cannot be
 * saved it stays open, visible, in the current layout, and the layout changes once it is
 * closed (closePaneEdit, pm-memory-edit-closed call this again).
 */
const applyLayout = async () => {
    const next = wantedLayout();
    const prev = document.body.dataset.layout;
    if (next === prev || layoutChanging) return;
    if ((next === "narrow") !== (prev === "narrow")) {
        layoutChanging = true;
        const forms = [...document.querySelectorAll(".pm-edit")];
        const closed = await Promise.all(forms.map((form) => form.finish(true)));
        layoutChanging = false;
        if (closed.includes(false)) return;
        if (wantedLayout() !== next) return applyLayout();
        document.body.dataset.layout = next;
        closeInfoPanel();
        toggleTagPanel(false);
        if (next !== "narrow") $("memory-table").textContent = "";
        else {
            $("m-tbody").textContent = "";
            ui.selected.clear();
            renderSelection();
        }
        applyMemorySearch();
    } else document.body.dataset.layout = next;
    // wide ⇄ mid: an edit form in the pane stays in view (the drawer opens for it)
    setDrawer(next === "mid" && !!ui.editing);
};

// --------------------------
// -----  Events, keys  -----
// --------------------------

/** The paper a key acts on: the focused row's, or the pane's */
const keyTarget = (el) => {
    const tr = el?.closest?.("tr.m-row");
    if (tr) return tr.dataset.id;
    const row = el?.closest?.("#memory-table .memory-container");
    if (row) return row.id.split("--")[1];
    if (el?.closest?.("#m-detail")) return ui.current;
    return null;
};

/** ⌘↵ / Ctrl+↵ and Esc while the pane's edit form is shown, wherever the focus is */
const handlePaneFormKeys = (e) => {
    const form = paneForm();
    if (!form || form.offsetParent === null) return false;
    const submit = e.key === "Enter" && (e.ctrlKey || e.metaKey);
    if (!submit && e.key !== "Escape") return false;
    e.preventDefault();
    if (submit) form.requestSubmit();
    else form.dispatchEvent(new CustomEvent("pm-edit-close"));
    return true;
};

/** Esc (never advertised): closes what floats, then the drawer */
const handleEscape = (e) => {
    if (infoPanelIsOpen()) closeInfoPanel();
    else if (!$("memory-sort-menu").hidden) toggleSortMenu(false);
    else if (!$("memory-tag-panel").hidden) toggleTagPanel(false);
    else if (isDrawer() && drawerIsOpen()) closeDrawer();
    else return;
    e.preventDefault();
};

const handleKeydown = async (e) => {
    if (isComposing(e) || dialogIsOpen()) return;
    if (handlePaneFormKeys(e) || handleEditKeys(e)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let key = e.code === "NumpadAdd" ? "+" : e.key;
    const el = document.activeElement;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(el?.tagName)) return;
    if (key === "Escape") return handleEscape(e);
    if (key === "/") {
        e.preventDefault();
        return $("memory-search").focus();
    }
    const id = keyTarget(el);
    if (!id) return;
    const onControl = el.matches("button, a, input");
    if (key === " ") {
        if (!isTable() || !el.matches("tr.m-row")) return;
        e.preventDefault();
        return toggleSelected(id);
    }
    if (key === "Enter") {
        if (onControl) return;
        e.preventDefault();
        key = await getDefaultKeyboardAction();
    }
    if (key.length > 1 && key !== "Backspace") return;
    if (runKey(key, id)) e.preventDefault();
};

const handleTableClick = (e) => {
    const t = e.target;
    const row = t.closest("tr.m-row");
    if (!row || !state.papers[row.dataset.id]) return;
    const id = row.dataset.id;
    if (t.closest(".m-select")) return; // its "change" event selects
    if (t.closest(".m-star")) return toggleFavourite(id);
    const tag = t.closest(".pm-tg");
    if (tag) return showOnlyTag(tag.dataset.tag);
    if (t.closest(".pm-item-authors-more")) return expandAuthors(id);
    if (t.closest(".m-details")) return toggleDetails(id);
    setCurrent(id);
    if (!t.closest("a, button")) row.focus({ preventScroll: true });
};

/** The empty state's buttons (table): clear the search; the sidebar's tag filter */
const handleEmptyClick = (e) => {
    if (e.target.closest("#memory-empty-clear")) {
        clearMemorySearch();
        $("memory-search").focus();
    } else if (e.target.closest("#memory-empty-tags")) $("m-tag-filter").focus();
};

const setupEvents = () => {
    document.addEventListener("keydown", handleKeydown);
    document.addEventListener("scroll", displayOnScroll(false), { passive: true });
    const tbody = $("m-tbody");
    tbody.addEventListener("click", handleTableClick);
    tbody.addEventListener("change", (e) => {
        const box = e.target.closest(".m-select");
        if (box) toggleSelected(box.closest("tr").dataset.id, box.checked);
    });
    tbody.addEventListener("focusin", (e) => {
        const row = e.target.closest("tr.m-row");
        if (!row) return;
        // a checkbox click selects without changing the current paper
        if (!e.target.closest(".m-select")) setCurrent(row.dataset.id);
        // Tab reaching the last rendered row renders the next ones
        if (row === tbody.lastElementChild) loadMoreMemoryItems();
    });
    $("m-select-all").addEventListener("change", toggleSelectAll);
    document
        .querySelectorAll(".m-table th .m-sort")
        .forEach((btn) =>
            btn.addEventListener("click", () => sortByHeader(btn.dataset.sort)),
        );
    $("m-empty").addEventListener("click", handleEmptyClick);
    $("m-bulk").addEventListener("click", (e) => {
        const b = e.target.closest("[data-bulk]");
        b && bulk(b.dataset.bulk);
    });
    $("m-pubrun-start").addEventListener("click", startRun);
    $("m-pubrun-stop").addEventListener("click", stopRun);
    $("m-pubrun-close").addEventListener("click", closeRun);
    $("m-pubrun-accept-all").addEventListener("click", acceptAllProposals);
    $("m-pubrun-list").addEventListener("click", (e) => {
        const b = e.target.closest("[data-pub]");
        if (!b) return;
        const id = b.closest(".m-pubrun-row").dataset.id;
        if (b.dataset.pub === "accept") return acceptProposal(id, b);
        dropProposal(id); // Skip
        renderRun();
    });
    $("m-dups-merge-all").addEventListener("click", mergeAllPairs);
    // one pair per key press or click: a key held down, or a double click's second click (on
    // the pair now in the place of the one it was for), does nothing
    $("m-dups-list").addEventListener("keydown", (e) => {
        if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
    });
    $("m-dups-list").addEventListener("click", (e) => {
        const b = e.target.closest("[data-dup]");
        const key = b?.closest(".m-dup-row").dataset.key;
        if (!b || e.detail > 1 || dupsSaving.has(key)) return;
        if (b.dataset.dup === "swap") swapKept(key);
        else if (b.dataset.dup === "merge") mergePair(key);
        else dismissPair(key);
    });
    $("m-detail").addEventListener("click", (e) => {
        const b = e.target.closest("[data-act]");
        if (!b || b.closest(".pm-edit") || !ui.current) return;
        runKey(b.dataset.act, ui.current);
    });
    // rows below 900px: their delete button asks with this page's dialog
    $("memory-table").addEventListener(
        "click",
        (e) => {
            const del = e.target.closest(".memory-delete");
            if (!del) return;
            e.stopImmediatePropagation();
            confirmDelete(del.closest(".memory-container").id.split("--")[1]);
        },
        true,
    );
    // sidebar
    addListener("m-all", "click", (e) => {
        e.preventDefault();
        clearMemorySearch();
    });
    addListener("m-favs", "click", (e) => {
        e.preventDefault();
        toggleFavouritesFilter();
    });
    addListener("m-unpublished", "click", (e) => {
        e.preventDefault();
        toggleUnpublishedFilter();
    });
    addListener("m-duplicates", "click", (e) => {
        e.preventDefault();
        toggleDuplicatesFilter();
    });
    addListener("m-agents", "click", (e) => {
        e.preventDefault();
        toggleAgentFilter("");
    });
    addListener("m-unreviewed", "click", (e) => {
        e.preventDefault();
        toggleAgentFilter("unreviewed");
    });
    addListener("m-tag-filter", "input", renderTagList);
    addListener("m-taglist", "click", (e) => {
        const b = e.target.closest(".m-tag");
        b && toggleTagFilter(b.dataset.tag);
    });
    $("o-dialog").addEventListener("close", () => setTimeout(flushChanges));
    TABLE.addEventListener("change", applyLayout);
    WIDE.addEventListener("change", applyLayout);
    // a row's edit form closed (below 900px): the changes it held, a layout change it held
    document.addEventListener("pm-memory-edit-closed", () =>
        setTimeout(() => {
            flushChanges();
            applyLayout();
        }),
    );
};

// -----------------
// -----  Start -----
// -----------------

(async () => {
    // the Memory is this page's only view: sync.js does not draw it again after a pull
    state.memoryIsOpen = true;
    state.memoryItemsPerPage = 50;
    paintIcons();
    setupTopbar("fullMemory");
    setupSyncStatus();
    // journal abbreviations for the venues; until then venues show their cleaned name
    const journalsReady = readJournalAbbreviations().catch((e) =>
        warn("Could not read the journal abbreviations", e),
    );
    let stateReady;
    const ready = new Promise((resolve) => (stateReady = resolve));
    const remote = initSyncAndState({ stateIsReady: stateReady }).catch((e) => {
        warn("initSyncAndState failed", e);
        stateReady();
    });
    await ready;
    await journalsReady;
    setListRenderer(renderTable);
    setupInfoPanel();
    setupTooltips();
    setupEvents();
    onPapersChange((ids, fields) => {
        ids.forEach((id) => ui.pending.add(id));
        // the pairs said not to be duplicates changed (no paper did): drawn again
        if (fields.has(NOT_DUPLICATES)) ui.stale = true;
        flushChanges();
    });
    // fullMemory.html#unpublished (the options page's link): the Unpublished filter on
    if (location.hash === "#unpublished")
        state.memoryFilters = [{ type: "unpublished", value: "" }];
    makeMemoryHTML();
    window.__pmFullMemoryReady = true;
    await remote;
    syncOnBlur();
})();
