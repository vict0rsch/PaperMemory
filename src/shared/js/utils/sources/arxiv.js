import { BasePaperSource, isOnHost, sourceError } from "./base.js";
import {
    arxivIdFromURL,
    firstNonStopLowercase,
    sendMessageToBackground,
} from "@pmu/functions.js";

export class ArxivSource extends BasePaperSource {
    static name = "arxiv";
    static displayName = "ArXiv";
    static isPreprint = true;
    static patterns = [
        "arxiv.org/abs/",
        "arxiv.org/pdf/",
        "arxiv.org/html/",
        "scirate.com/arxiv/",
        "ar5iv.labs.arxiv.org/html/",
        "alphaxiv.org/abs/",
        "alphaxiv.org/pdf/",
        (url) => isOnHost(url, "huggingface.co", /^\/papers\/\d+\.\d+/),
    ];

    static async urlToId(url, ctx) {
        let arxivId = arxivIdFromURL(url);
        let idForUrl = `Arxiv-${arxivId}`;
        const existingIds = Object.values(ctx.titleHashToIds).find((ids) =>
            ids.includes(idForUrl),
        );
        if (existingIds) {
            idForUrl = existingIds.find((id) => !id.startsWith("Arxiv-")) ?? idForUrl;
        }
        return idForUrl;
    }

    static async parse(url, _tab, _ctx) {
        const arxivId = arxivIdFromURL(url);
        // from DataCite or arXiv's API, else {status}: why not (background/arxivMeta.js)
        const meta = await sendMessageToBackground({
            type: "fetch-arxiv-meta",
            paperId: arxivId,
        });
        // a paper entry arXiv gave incomplete: not a site error, the paper's parse failed
        if (meta?.malformed)
            throw new Error("arXiv's entry for the paper is incomplete");
        if (!meta?.title) throw sourceError(meta?.status, "arXiv");
        const { title, authors, year } = meta;
        const author = authors.join(" and ");

        const pdfLink = `https://arxiv.org/pdf/${arxivId.replace("_", "/")}.pdf`;

        const key =
            authors[0].split(" ").last().toLowerCase() +
            year +
            firstNonStopLowercase(title);

        const id = `Arxiv-${arxivId.replace("/", "_")}`;

        let bibtex = "";
        bibtex += `@article{${key},\n`;
        bibtex += `    title={${title} },\n`;
        bibtex += `    author={${author} },\n`;
        bibtex += `    year={${year}},\n`;
        bibtex += `    journal={arXiv preprint arXiv: ${arxivId}}\n`;
        bibtex += `}`;

        const venue = "";

        return { author, bibtex, id, key, pdfLink, title, venue, year };
    }

    static toAbs(paper) {
        const pdf = paper.pdfLink;
        return pdf.replace("/pdf/", "/abs/").replace(".pdf", "");
    }

    static toPDF(paper) {
        let pdf = paper.pdfLink;
        pdf = pdf
            .replace("arxiv.org/abs/", "arxiv.org/pdf/")
            .replace(/\.pdf$/, "")
            .replace(/v\d+$/gi, "");
        pdf += ".pdf";
        return pdf;
    }
}
