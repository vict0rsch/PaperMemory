// Options page, "Preprint matching": the optional API keys (Credentials) of Semantic Scholar
// and OpenAlex, one row each. The page only reads and writes a key; the background checks
// it and sends it to its service. Storage: the key (semanticScholarKey, openAlexKey) and
// the fingerprint of the key its service rejected (semanticScholarKeyRejected,
// openAlexKeyRejected). The Crossref contact email row (an ordinary setting) is here too.
import { getStorage } from "@pmu/data.js";
import { sha256Hex } from "@pmu/agentOps.js";
import { isValidContactEmail } from "@pmu/parsers.js";
import { confirmDialog } from "@pm/options/dialog.js";

const $ = (id) => document.getElementById(id);

// printable ASCII, no spaces: anything else cannot be sent as a header
const isValidKey = (key) => typeof key === "string" && /^[\x21-\x7E]+$/.test(key);

/**
 * A saved value in use locks its input (disabled) and turns Save into Edit; Edit unlocks.
 * @param {string} row The row's id
 * @param {boolean} locked
 */
const setLocked = (row, locked) => {
    $(`${row}-input`).disabled = locked;
    $(`save-${row}`).textContent = locked ? "Edit" : "Save";
};

/** Edit: unlock the row and focus its input; Save: run `save` */
const onSaveOrEdit = (row, save) => () => {
    const input = $(`${row}-input`);
    if (!input.disabled) return save();
    setLocked(row, false);
    input.focus();
};

/**
 * Set up one key's row: #<row>-input, #<row>-feedback, #save-<row>, #clear-<row>
 * @param {object} api
 * @param {string} api.row The row's id ("s2-key")
 * @param {string} api.service The service's name, in messages ("Semantic Scholar")
 * @param {string} api.storageKey The key's storage key ("semanticScholarKey"); the
 *   rejected key's fingerprint is in storageKey + "Rejected"
 * @param {string} api.port The background's key check port
 */
const setupApiKey = async ({ row, service, storageKey, port: portName }) => {
    const rejectedKey = `${storageKey}Rejected`;
    const input = $(`${row}-input`);
    let busy = false;

    const feedback = (text, tone) => {
        const el = $(`${row}-feedback`);
        el.textContent = text;
        el.classList.toggle("is-error", tone === "error");
        el.classList.toggle("is-ok", tone === "ok");
    };

    const setBusy = (value) => {
        busy = value;
        $(`save-${row}`).disabled = value;
        $(`clear-${row}`).disabled = value;
    };

    const storeKey = (key) =>
        chrome.storage.local.set({ [storageKey]: key, [rejectedKey]: "" });

    /**
     * The background's check of the key, over a port: a runtime message would reach every
     * extension page. Closed without an answer: "unconfirmed".
     * @param {string} key The key to check
     * @returns {Promise<string>} "ok", "rejected", "unconfirmed" or "invalid"
     */
    const checkKey = (key) =>
        new Promise((resolve) => {
            const port = chrome.runtime.connect({ name: portName });
            port.onMessage.addListener(({ result }) => {
                resolve(result);
                port.disconnect();
            });
            port.onDisconnect.addListener(() => {
                void chrome.runtime.lastError; // read: no "unchecked" error
                resolve("unconfirmed");
            });
            port.postMessage({ key });
        });

    const clearKey = async () => {
        if (busy) return;
        if (input.value.trim() || (await getStorage(storageKey))) {
            const ok = await confirmDialog({
                title: `Remove your ${service} API key?`,
                body: [
                    `PaperMemory stops sending it to ${service}. Lookups there go back to the limits without a key.`,
                ],
                confirm: "Remove",
            });
            if (!ok) return;
        }
        setBusy(true);
        try {
            await storeKey("");
            input.value = "";
            setLocked(row, false);
            feedback("Key removed.", "ok");
        } catch (e) {
            feedback("Could not save the key. Try again.", "error");
        } finally {
            setBusy(false);
        }
    };

    const saveKey = async () => {
        if (busy) return;
        const key = input.value.trim();
        if (!key) return clearKey();
        if (!isValidKey(key)) {
            feedback("This is not a valid key. It was not saved.", "error");
            return;
        }
        setBusy(true);
        try {
            feedback("Checking the key…");
            const result = await checkKey(key);
            if (result === "ok") {
                await storeKey(key);
                setLocked(row, true);
                feedback(`Key saved. ${service} accepted it.`, "ok");
            } else if (result === "rejected") {
                // a previously saved key stays
                feedback(`${service} rejected this key. It was not saved.`, "error");
            } else if (result === "invalid") {
                feedback("This is not a valid key. It was not saved.", "error");
            } else {
                await storeKey(key);
                setLocked(row, true);
                feedback(`Key saved, but ${service} could not confirm it right now.`);
            }
        } catch (e) {
            // storage or the port failed
            feedback("Could not save the key. Try again.", "error");
        } finally {
            setBusy(false);
        }
    };

    $(`save-${row}`).addEventListener("click", onSaveOrEdit(row, saveKey));
    $(`clear-${row}`).addEventListener("click", clearKey);
    input.addEventListener("keydown", (e) => e.key === "Enter" && saveKey());

    const key = (await getStorage(storageKey)) ?? "";
    input.value = key;
    // rejected: the stored fingerprint is this key's (not one of another key)
    if (key && (await getStorage(rejectedKey)) === (await sha256Hex(key))) {
        feedback(
            `${service} rejected this key, so PaperMemory no longer sends it. Save a new key or clear it.`,
            "error",
        );
    } else setLocked(row, !!key);
};

export const setupApiKeys = async () => {
    await setupApiKey({
        row: "s2-key",
        service: "Semantic Scholar",
        storageKey: "semanticScholarKey",
        port: "PaperMemorySemanticScholarKeyCheck",
    });
    await setupApiKey({
        row: "openalex-key",
        service: "OpenAlex",
        storageKey: "openAlexKey",
        port: "PaperMemoryOpenAlexKeyCheck",
    });
};

/**
 * The optional contact email sent with Crossref requests (an ordinary setting, not a
 * Credential): #crossref-email-input, -feedback, #save-crossref-email, #clear-crossref-email.
 * Storage: crossrefEmail.
 */
export const setupCrossrefEmail = async () => {
    const input = $("crossref-email-input");
    const feedback = (text, tone) => {
        const el = $("crossref-email-feedback");
        el.textContent = text;
        el.classList.toggle("is-error", tone === "error");
        el.classList.toggle("is-ok", tone === "ok");
    };
    const store = async (email, done) => {
        try {
            await chrome.storage.local.set({ crossrefEmail: email });
            setLocked("crossref-email", !!email);
            feedback(done, "ok");
        } catch (e) {
            feedback("Could not save the email. Try again.", "error");
        }
    };
    const clear = async () => {
        if (input.value.trim() || (await getStorage("crossrefEmail"))) {
            const ok = await confirmDialog({
                title: "Remove your contact email for Crossref?",
                body: [
                    "Crossref requests go back to carrying PaperMemory's maintainer's email, shared by every user.",
                ],
                confirm: "Remove",
            });
            if (!ok) return;
        }
        input.value = "";
        await store("", "Email removed.");
    };
    const save = async () => {
        const email = input.value.trim();
        if (!email) return clear();
        if (!isValidContactEmail(email)) {
            feedback("This is not a valid email. It was not saved.", "error");
            return;
        }
        input.value = email;
        await store(email, "Email saved.");
    };
    $("save-crossref-email").addEventListener(
        "click",
        onSaveOrEdit("crossref-email", save),
    );
    $("clear-crossref-email").addEventListener("click", clear);
    input.addEventListener("keydown", (e) => e.key === "Enter" && save());
    input.value = (await getStorage("crossrefEmail")) ?? "";
    setLocked("crossref-email", !!input.value);
};
