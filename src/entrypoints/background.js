import { initBackground } from "@pm/background/background.js";

export default defineBackground(() => {
    // Test builds only (pm-agent-test-net, stripped from the others): where the end-to-end
    // test stored `agentTestNet` {base, hosts}, requests to these hosts go to its own
    // server, which answers them (agent/test/e2e.common.mjs). Firefox has no way to
    // answer a background page's requests from outside; Chrome's test uses DevTools.
    if (import.meta.env.WXT_PM_AGENT_TEST === "1") {
        const realFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
            const { agentTestNet } = await new Promise((resolve) =>
                chrome.storage.local.get("agentTestNet", resolve),
            );
            const url =
                typeof input === "string" ? input : (input.url ?? String(input));
            if (agentTestNet?.hosts.includes(new URL(url).hostname))
                return realFetch(
                    `${agentTestNet.base}/?u=${encodeURIComponent(url)}`,
                    init,
                );
            return realFetch(input, init);
        };
    }
    initBackground();
});
