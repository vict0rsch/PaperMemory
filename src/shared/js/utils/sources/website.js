import { BasePaperSource } from "./base.js";
import {
    firstNonStopLowercase,
    miniHash,
    parseUrl,
    urlToWebsiteId,
} from "@pmu/functions.js";
import { bibtexToObject, bibtexToString } from "@pmu/bibtexParser.js";
import { fetchDom } from "@pmu/parsers.js";

export class WebsiteSource extends BasePaperSource {
    static name = "website";
    static displayName = "Manually parsed website";
    static patterns = [];

    static matches() {
        return false;
    }

    static async urlToId(url) {
        return urlToWebsiteId(url);
    }

    static async parse(_url, tab) {
        const url = tab.url;
        // a page that answers PaperMemory with an error status: its tab's title only
        const dom = await fetchDom(url).catch((e) => {
            if (!e.status) throw e;
        });
        const og = Object.fromEntries(
            [...(dom?.querySelectorAll("meta") ?? [])]
                .filter((m) => m.getAttribute("property"))
                .filter((m) => m.getAttribute("property").startsWith("og:"))
                .map((m) => [
                    m.getAttribute("property").replace("og:", ""),
                    m.getAttribute("content"),
                ]),
        );
        return WebsiteSource.fromMeta(url, og.title || tab.title, og);
    }

    /**
     * A website paper from what is known without reading the page: the popup's "Fill in by
     * hand" starts from this, and parse() from the page's og: metadata.
     * @param {string} url
     * @param {string} title
     * @param {object} og The page's og: meta tags (site_name, description)
     */
    static fromMeta(url, title = "", og = {}) {
        const author =
            og.site_name || parseUrl(url).hostname.replace("www.", "").capitalize();
        const year = new Date().getFullYear() + "";
        const id = `Website_${urlToWebsiteId(url)}`;
        const note = og.description || "";
        const pdfLink = url;
        const key = `${miniHash(author)}${year}${firstNonStopLowercase(title)}`;
        const venue = "";
        const accessDate = new Date().toISOString().split("T")[0];
        const bib = `@misc{${key},
        author = {${author}},
        title = {${title}},
        year = {${year}},
        url = {${url}},
        note = {Accessed ${accessDate}}
    }`;
        const bibtex = bibtexToString(bibtexToObject(bib));
        return { author, bibtex, id, key, note, pdfLink, title, venue, year };
    }

    static toAbs(paper) {
        return paper.pdfLink;
    }

    static toPDF(paper) {
        return paper.pdfLink;
    }
}
