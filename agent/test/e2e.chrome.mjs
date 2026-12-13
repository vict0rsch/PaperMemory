// Agent access end-to-end test on Chrome (cloakbrowser), not in `npm test`: node agent/test/e2e.chrome.mjs
// Builds an Agent access test build, installs the agent tools in a temp HOME for a temp --user-data-dir
// (Chrome then reads host manifests only from <user-data-dir>/NativeMessagingHosts), and runs Step 14's
// assertions. Prints OVERALL PASS or OVERALL FAIL.
// Paper lookups never reach arXiv, DataCite or OpenReview: DevTools Fetch interception on the extension's service
// worker and offscreen document answers them from e2e.common.mjs's canned answers, and the browser cannot resolve
// those hosts, so a request that escapes fails.
import { launchPersistentContext } from "cloakbrowser/puppeteer";

import {
    GUARDED_HOSTS,
    NET_HOSTS,
    build,
    check,
    createNet,
    finish,
    install,
    minimalEnv,
    rebuildProduction,
    runSuite,
    tempDir,
    tempHome,
} from "./e2e.common.mjs";

const home = tempHome();
const userDataDir = tempDir("pmu-");
const dirs = [home, userDataDir];
console.log(`Temp HOME ${home}, user data dir ${userDataDir}`);
let extensionDir;

const net = createNet();
// the requests to GUARDED_HOSTS the browser announced (Network), and those that DevTools paused to answer them
const announced = new Map();
const paused = new Set();

/** Answer the requests to NET_HOSTS that this CDP session's target makes. */
async function intercept(session) {
    session.on("Network.requestWillBeSent", (ev) => {
        if (GUARDED_HOSTS.includes(new URL(ev.request.url).hostname)) announced.set(ev.requestId, ev.request.url);
    });
    session.on("Fetch.requestPaused", async (ev) => {
        paused.add(ev.networkId ?? ev.requestId);
        const { status, type, body } = await net.answer(ev.request.url);
        await session
            .send("Fetch.fulfillRequest", {
                requestId: ev.requestId,
                responseCode: status,
                responseHeaders: [
                    { name: "Content-Type", value: type },
                    { name: "Access-Control-Allow-Origin", value: "*" },
                ],
                body: Buffer.from(body).toString("base64"),
            })
            .catch(() => {}); // the target went away
    });
    await session.send("Network.enable");
    await session.send("Fetch.enable", { patterns: NET_HOSTS.map((h) => ({ urlPattern: `https://${h}/*` })) });
}

/** Intercept the extension's service worker and ingest document, whenever the browser (re)starts them. */
function watch(browser) {
    const done = new Set();
    const attach = async (target) => {
        const worker = target.type() === "service_worker" && target.url().endsWith("/background.js");
        if (done.has(target) || !(worker || target.url().endsWith("/agentIngest.html"))) return;
        done.add(target);
        try {
            const session = worker ? (await target.worker()).client : await target.createCDPSession();
            // a document that waits for a debugger starts now
            session.send("Runtime.runIfWaitingForDebugger").catch(() => {});
            await intercept(session);
        } catch (err) {
            console.log(`could not intercept ${target.url()}: ${err.message}`);
        }
    };
    browser.on("targetcreated", attach);
    browser.on("targetchanged", attach);
    browser.targets().forEach(attach);
}

const launch = async () => {
    const browser = await launchPersistentContext({
        headless: true,
        userDataDir,
        extensionPaths: [extensionDir],
        args: [`--host-resolver-rules=${NET_HOSTS.map((h) => `MAP ${h} ~NOTFOUND`).join(", ")}`],
        launchOptions: { env: minimalEnv(home) },
    });
    watch(browser);
    return browser;
};

// The extension's service worker; a worker target can close while it is attached, so retry.
async function serviceWorker(browser) {
    for (let attempt = 1; ; attempt++) {
        const target = await browser.waitForTarget(
            (t) => t.type() === "service_worker" && t.url().endsWith("/background.js"),
            { timeout: 15_000 },
        );
        try {
            const worker = await target.worker();
            await worker.evaluate(() => chrome.runtime.id);
            return { worker, extensionId: new URL(target.url()).host };
        } catch (err) {
            if (attempt === 3) throw err;
        }
    }
}

let browser;
try {
    extensionDir = build("chrome").dir;
    browser = await launch();
    const { worker, extensionId } = await serviceWorker(browser);
    install(home, ["--extension-id", extensionId, "--user-data-dir", userDataDir]);
    await worker.evaluate(() => chrome.storage.local.set({ agentAccess: { enabled: true } }));
    const driver = {
        home,
        get browser() {
            return browser;
        },
        net,
        // a request to a guarded host that DevTools did not answer
        unanswered: () => [...announced].filter(([id]) => !paused.has(id)).map(([, url]) => url),
        optionsUrl: `chrome-extension://${extensionId}/options.html`,
        storage: async (key) =>
            (await serviceWorker(browser)).worker.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k]), key),
        close: () => browser.close(),
        relaunch: async () => {
            browser = await launch();
        },
    };
    dirs.push(await runSuite(driver));
} catch (err) {
    await check("setup", () => Promise.reject(err));
} finally {
    await browser?.close().catch(() => {});
    rebuildProduction("chrome");
}
finish(dirs);
