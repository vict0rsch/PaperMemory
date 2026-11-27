// ES Module imports
import { getStorage, setStorage } from "@pmu/data.js";
import { sendMessageToBackground } from "@pmu/functions.js";
import { confirmDialog } from "@pm/options/dialog.js";
import {
    PROTOCOL_MIN,
    PROTOCOL_MAX,
    RECOMMENDED_AGENT_TOOLS_VERSION,
    isOlderVersion,
} from "@pm/background/agentAccess.js";

// Agent access in the options page (see CONTEXT.md § Agent access and ADR 0002): the
// toggle, the Native host status, the Paired clients and the pairing requests. The
// background writes agentClients and keeps the pairing requests; client names are only
// ever shown as text.

const NATIVE_MESSAGING = { permissions: ["nativeMessaging"] };
// notifications: the OS notification of a pairing request (agentAccess.js), requested
// in the same prompt
const AGENT_PERMISSIONS = { permissions: ["nativeMessaging", "notifications"] };
const STATUS_POLL_MS = 2000;
// a pairing row's buttons ignore clicks this long after the row appeared or moved: a
// row that slides under the cursor cannot take a click meant for another agent
const SETTLE_MS = 1000;

const $ = (id) => document.getElementById(id);

const hasNativeMessaging = () =>
    new Promise((resolve) => chrome.permissions.contains(NATIVE_MESSAGING, resolve));

// an element with children elements or text: strings are never parsed as HTML
const element = (tag, className, ...children) => {
    const el = document.createElement(tag);
    el.className = className;
    el.append(...children);
    return el;
};

// link to the Automatic backups block: closes the dialog it is shown in, then goes there
const automaticBackupsLink = () => {
    const link = element("a", "", "Automatic backups");
    link.href = "#automatic-backups";
    link.addEventListener("click", () => $("o-dialog").close());
    return link;
};

// -------------------------------
// -----  Toggle and status  -----
// -------------------------------

// show the status message `agent-status-<name>`, or no status
const showStatus = (name) => {
    document.querySelectorAll(".agent-status").forEach((el) => (el.hidden = true));
    $("agent-access-status").hidden = !name;
    if (!name) return;
    $(`agent-status-${name}`).hidden = false;
    $("agent-status-dot").classList.toggle("is-error", name !== "connected");
};

// the background's connection to the Native host, while Agent access is on
const refreshStatus = async () => {
    const toggle = $("agent-access-toggle");
    if (!toggle.checked) return;
    const status = await sendMessageToBackground({ type: "agent-status" });
    if (!toggle.checked) return; // turned off meanwhile
    if (status?.connected) {
        showStatus(
            status.protocolMax < PROTOCOL_MIN
                ? "outdated"
                : status.protocolMin > PROTOCOL_MAX
                  ? "outdated-extension"
                  : "connected",
        );
        // tools older than PaperMemory recommends still work: an update is available
        $("agent-update-available").hidden = !isOlderVersion(
            status.hostVersion,
            RECOMMENDED_AGENT_TOOLS_VERSION,
        );
    } else {
        // no message until the first connection attempt has failed
        showStatus(status?.error ? "not-installed" : null);
    }
};

// Firefox honours the permission request only within the user's click, so this
// handler stays synchronous until it requests. Once the permission is granted, Chrome
// reloads PaperMemory: this page closes and reopens by itself (ADR 0002)
const onToggleClick = (event) => {
    const toggle = event.target;
    if (!toggle.checked) {
        setStorage("agentAccess", { enabled: false });
        showStatus(null);
        return;
    }
    setStorage("agentAccess", { enabled: true });
    chrome.permissions.request(AGENT_PERMISSIONS, async (granted) => {
        // refusing notifications alone, when nativeMessaging was granted before, keeps
        // Agent access on
        if (granted || (await hasNativeMessaging())) {
            refreshStatus();
            return;
        }
        setStorage("agentAccess", { enabled: false });
        toggle.checked = false;
        showStatus("refused");
    });
};

// ----------------------------
// -----  Paired clients  -----
// ----------------------------

// a client's switch that lets it delete the papers agents added to its Projects:
// turning it on asks first, and is written only once the user confirms; turning it off
// is written at once. The background writes it (deleteProjectAdditions), then the list
// is shown again
const onDeleteSwitchClick = async (event, clientId, clientName) => {
    const toggle = event.target;
    const send = (enabled) =>
        sendMessageToBackground({
            type: "agent-delete-project-additions",
            clientId,
            enabled,
        });
    if (!toggle.checked) {
        if (!(await send(false))) toggle.checked = true;
        return;
    }
    event.preventDefault(); // it stays off until the background has written it
    const confirmed = await confirmDialog({
        title: "Let this agent delete papers you've reviewed?",
        body: [
            element(
                "p",
                "",
                element("bdi", "", clientName),
                " will be able to delete papers agents added to its projects, including ones you've reviewed and edited. A mistaken agent, or one tricked by a web page it read, could remove them without asking you.",
            ),
            element(
                "p",
                "",
                "Deleted papers can only be recovered from a backup (Settings → ",
                automaticBackupsLink(),
                ").",
            ),
        ],
        confirm: "Turn on",
        danger: true,
    });
    if (confirmed) await send(true);
};

// a Paired client, in a group named after it: its Revoke button, and its switch. The
// list is shown again when the background has written a change
const makeClientRow = ([
    clientId,
    { clientName, pairedAt, deleteProjectAdditions },
]) => {
    const revoke = element("button", "pm-btn pm-btn-sm", "Revoke");
    revoke.type = "button";
    revoke.addEventListener("click", async () => {
        revoke.disabled = true;
        const revoked = await sendMessageToBackground({
            type: "agent-revoke",
            clientId,
        });
        if (!revoked) revoke.disabled = false;
    });
    // bdi: the name's text direction cannot change the text around it
    const name = element("bdi", "", clientName);
    name.id = `agent-client-${clientId}`;
    const toggle = element("input", "pm-toggle");
    toggle.type = "checkbox";
    toggle.id = `agent-delete-${clientId}`;
    toggle.checked = deleteProjectAdditions === true;
    toggle.addEventListener("click", (event) =>
        onDeleteSwitchClick(event, clientId, clientName),
    );
    const group = element(
        "div",
        "o-agent-client",
        element(
            "div",
            "pm-row o-row",
            element(
                "div",
                "pm-row-text",
                element("div", "pm-row-label", name),
                element(
                    "div",
                    "pm-row-help",
                    `Paired on ${new Date(pairedAt).toLocaleDateString()}`,
                ),
            ),
            revoke,
        ),
        element(
            "label",
            "pm-row o-row o-agent-permission",
            element(
                "span",
                "pm-row-text",
                element(
                    "span",
                    "pm-row-label",
                    "Can delete papers agents added to its projects, even ones you've reviewed",
                ),
                element(
                    "span",
                    "pm-row-help",
                    "Never the papers you added. When off, it can delete only the papers it added that you have not reviewed yet.",
                ),
            ),
            toggle,
        ),
    );
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", name.id);
    return group;
};

// in pairing order: the background adds each new client last. The control that had the
// focus keeps it (a switch's change, like an agent's change, rewrites agentClients)
const showClients = (clients) => {
    const list = $("agent-clients-list");
    const focused = list.contains(document.activeElement)
        ? document.activeElement.id
        : "";
    const rows = Object.entries(clients ?? {}).map(makeClientRow);
    list.replaceChildren(...rows);
    if (focused) $(focused)?.focus();
    $("agent-clients-empty").hidden = rows.length > 0;
};

// ------------------------------
// -----  Pairing requests  -----
// ------------------------------

let requests = []; // the pairing requests waiting for the user, as last listed
const deciding = new Set(); // the requests this page sent the user's decision for
let outcome = null; // the last decision made in this page: {allow, clientName} or {expired}

// the last decision's outcome, under the requests
const showOutcome = () => {
    for (const status of document.querySelectorAll(".agent-pairing-outcome")) {
        status.classList.toggle("is-error", outcome?.expired === true);
        if (!outcome) status.replaceChildren();
        else if (outcome.expired) {
            status.replaceChildren(
                "This pairing request has expired or was already answered.",
            );
        } else {
            const decided = outcome.allow ? "Allowed" : "Denied";
            status.replaceChildren(
                `${decided} `,
                element("bdi", "", outcome.clientName),
                // its agent waits for the user to say so
                outcome.allow ? ". Go back to it and tell it you allowed it." : ".",
            );
        }
    }
};

// the user's decision on a pairing request, sent once; the client is allowed only if
// the user clicks Allow
const decide = async ({ requestId, clientName }, allow) => {
    if (deciding.has(requestId)) return;
    deciding.add(requestId);
    showPairingRequests(); // its buttons disabled
    const decided = await sendMessageToBackground({
        type: "agent-pair-decision",
        requestId,
        allow,
    });
    outcome = decided === true ? { allow, clientName } : { expired: true };
    refreshPairingRequests();
};

// when a client asked: the time, and the date unless it is today
const askedWhen = (requestedAt) => {
    const date = new Date(requestedAt);
    const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (date.toDateString() === new Date().toDateString()) return `at ${time}`;
    return `on ${date.toLocaleDateString()} at ${time}`;
};

// how many sessions wait for a request, and the folders they named, each in its own box
// (bdi: agents name them, so their text direction cannot change the text around them)
const sessionsLine = ({ sessions, folders = [] }) => {
    const waiting = `${sessions} session${sessions > 1 ? "s" : ""} waiting`;
    if (!folders.length) return [waiting];
    const names = folders.map((folder) => element("bdi", "", folder));
    return [`${waiting}: `, ...names.flatMap((name, i) => (i ? [", ", name] : [name]))];
};

// a pairing request: the client's name and when it asked, with Allow and Deny; the
// sessions waiting for it, with their folders (sessions of the same name join one
// request: the user sees when something else joined), when a client of that name was
// revoked, and what Deny does
const makeRequestRow = (request) => {
    const buttons = ["Allow", "Deny"].map((label) => {
        const button = element("button", "pm-btn", label);
        button.type = "button";
        return button;
    });
    const help = [
        element(
            "div",
            "pm-row-help",
            `Asked ${askedWhen(request.requestedAt)} to search your Memory and add papers to it`,
        ),
    ];
    if (request.sessions > 1 || request.folders?.length) {
        help.push(element("div", "pm-row-help", ...sessionsLine(request)));
    }
    if (request.revokedAt) {
        const revokedOn = new Date(request.revokedAt).toLocaleDateString();
        help.push(
            element("div", "pm-row-help", `Paired before, revoked on ${revokedOn}`),
        );
    }
    help.push(
        element(
            "div",
            "pm-row-help",
            "Deny refuses this request and, for one minute, any new pairing request.",
        ),
    );
    const row = {
        since: Date.now(),
        buttons,
        el: element(
            "div",
            "pm-row o-row",
            element(
                "div",
                "pm-row-text",
                // bdi: the name's text direction cannot change the text around it
                element("div", "pm-row-label", element("bdi", "", request.clientName)),
                ...help,
            ),
            element("div", "o-btns", ...buttons),
        ),
    };
    buttons.forEach((button, i) =>
        button.addEventListener("click", () => {
            if (Date.now() - row.since < SETTLE_MS) return;
            decide(request, i === 0);
        }),
    );
    setTimeout(() => syncButtons(request, row), SETTLE_MS);
    return row;
};

// the buttons of a row: disabled while it settles and once its decision was sent
const syncButtons = ({ requestId }, row) => {
    const disabled = Date.now() - row.since < SETTLE_MS || deciding.has(requestId);
    row.buttons.forEach((button) => (button.disabled = disabled));
};

// the rows shown in each list, by request: a row whose request, and position, did not
// change stays as it is, with the time it appeared at that position
const shownRows = new Map(); // list element -> Map(requestId -> {request, index, row})

const showRequestRows = (list) => {
    const before = shownRows.get(list) ?? new Map();
    const after = new Map();
    requests.forEach((request, index) => {
        const kept = before.get(request.requestId);
        const same =
            kept &&
            kept.index === index &&
            JSON.stringify(kept.request) === JSON.stringify(request);
        const row = same ? kept.row : makeRequestRow(request);
        syncButtons(request, row);
        after.set(request.requestId, { request, index, row });
    });
    shownRows.set(list, after);
    list.replaceChildren(...[...after.values()].map(({ row }) => row.el));
};

// the requests at the top of the page and in Agent access, and the red dot of Agent
// access in the nav while one waits
const showPairingRequests = () => {
    for (const list of document.querySelectorAll(".agent-pairing-list")) {
        showRequestRows(list);
    }
    showOutcome();
    const shown = requests.length > 0 || outcome !== null;
    $("agent-pairing").hidden = !shown;
    $("agent-pairing-requests").hidden = !shown;
    $("agent-nav-dot").hidden = requests.length === 0;
};

// the pairing requests waiting for the user, from the background
const refreshPairingRequests = async () => {
    const listed = await sendMessageToBackground({ type: "agent-pairing-requests" });
    requests = Array.isArray(listed) ? listed : [];
    showPairingRequests();
};

// the background's messages (it has no tab, unlike a content script): the pairing
// requests changed, or the user clicked the pairing notification, so this page shows
// Agent access and answers with its tab, which the background brings to the front
const onBackgroundMessage = (message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;
    if (message?.type === "agent-pairing-changed") {
        refreshPairingRequests();
    } else if (message?.type === "agent-pairing-show") {
        $("agent-access").scrollIntoView({ block: "start" });
        chrome.tabs.getCurrent((tab) => sendResponse(tab?.id));
        return true;
    }
};

/**
 * Set up the Agent access section, and the pairing requests waiting for the user,
 * kept current while the page is open.
 */
export const setupAgentAccess = async () => {
    chrome.runtime.onMessage.addListener(onBackgroundMessage);
    refreshPairingRequests();
    const { enabled } = (await getStorage("agentAccess")) ?? {};
    // the background connects only once the permission is granted too
    $("agent-access-toggle").checked = enabled === true && (await hasNativeMessaging());
    $("agent-access-toggle").addEventListener("click", onToggleClick);
    refreshStatus();
    setInterval(refreshStatus, STATUS_POLL_MS);
    showClients(await getStorage("agentClients"));
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.agentClients) {
            showClients(changes.agentClients.newValue);
        }
        // a revoked client pairs again at once: its request can be listed before its
        // revoke record is written, which then says when it was revoked
        if (area === "local" && changes.agentRevokes) refreshPairingRequests();
    });
};
