import { BasePaperSource } from "./base.js";
import { miniHash, noParamUrl } from "@pmu/functions.js";
import { fetchCrossRefDataForDoi } from "@pmu/parsers.js";

export class SpringerSource extends BasePaperSource {
    static name = "springer";
    static displayName = "Springer";
    static types = ["chapter", "article", "book", "referenceworkentry"];
    static patterns = [
        ...SpringerSource.types.map((type) => `link.springer.com/${type}/`),
        "link.springer.com/content/pdf/",
        // the URL Springer registers its DOIs to (doi.org): the DOI right after the host
        "link.springer.com/10.",
    ];

    static async urlToId(url, ctx) {
        const types = [...SpringerSource.types, "content/pdf"];
        let type = types.filter((c) => url.includes(`/${c}/`))[0];
        let doi = type
            ? noParamUrl(url).split(`/${type}/`)[1].replace(".pdf", "")
            : noParamUrl(url).split("link.springer.com/")[1];
        return ctx.findPaperForProperty(ctx.papers, "springer", miniHash(doi));
    }

    static async parse(url) {
        const types = [...SpringerSource.types, "content/pdf"];
        // no type: the URL Springer registers its DOIs to (link.springer.com/10.…)
        const springerType = types.find((c) => url.includes(`/${c}/`));
        const doi = springerType
            ? url.split(`/${springerType}/`)[1].split("?")[0].replace(".pdf", "")
            : noParamUrl(url).split("link.springer.com/")[1];

        const { data } = await fetchCrossRefDataForDoi(doi);

        if (!data) {
            throw new Error("Aborting Springer paper parsing, see error above");
        }

        const { author, bibtex, citationKey, year, title, venue } = data;

        const id = `Springer-${year}_${miniHash(doi)}`;
        const note = `Published @ ${venue} (${year})`;

        const pdfLink =
            data.pdf ??
            (springerType === "content/pdf"
                ? url
                : springerType
                  ? url.replace(`/${springerType}/`, "/content/pdf/") + ".pdf"
                  : `https://link.springer.com/content/pdf/${doi}.pdf`);

        return {
            author,
            bibtex,
            id,
            key: citationKey,
            note,
            pdfLink,
            title,
            venue,
            year,
            extra: { url: `https://doi.org/${doi}` },
        };
    }

    static toAbs(paper) {
        return paper.extra.url;
    }

    static toPDF(paper) {
        return paper.pdfLink;
    }
}
