import { config } from "@TenshiJS/index";
import { OrganizationBrandingService } from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { ExportFormat, ExportInput } from "@TenshiJS/builtin/reports/dtos/ReportDTO";
import { reportService, withPeriod } from "@TenshiJS/builtin/reports/services/ReportService";
import { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { pdfLanguageOf } from "@TenshiJS/payments/ReceiptFonts";
import { receiptLogo } from "@TenshiJS/payments/ReceiptPdf";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { reportZone } from "@TenshiJS/reports/ReportSettings";
import { imageInfoOf } from "@TenshiJS/tenancy/ImageInfo";
import { bucketOf } from "@TenshiJS/reports/ReportPeriods";
import { pdfFile } from "@TenshiJS/reports/files/PdfFile";
import { ReportDocument, ReportLogo } from "@TenshiJS/reports/files/ReportDocument";
import { pptxFile } from "@TenshiJS/reports/files/SlidesFile";
import { csvFile, xlsxFile } from "@TenshiJS/reports/files/SpreadsheetFile";

/* 3.1.25 (d38): the charts of a dashboard, or one of them, as a file: asked again with the permissions of who downloads it. */

const TYPES: Record<ExportFormat, string> = {
    csv: "text/csv; charset=utf-8",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pdf: "application/pdf",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export interface ReportFile {
    name: string;
    contentType: string;
    bytes: Buffer;
}

/** The logo in [bytes], when a PDF and a PowerPoint can carry it: a PNG or a JPEG (null: its place has the letter of the name). */
function logoIn(bytes: Buffer): ReportLogo | null {
    const info = imageInfoOf(bytes);
    return info === null || info.type === "webp" ? null : { bytes, type: info.type, width: info.width, height: info.height };
}

/** The logo of a company (the one its brand shows). A file that cannot be read never stops a report. */
async function companyLogo(brands: OrganizationBrandingService, url: string | null): Promise<ReportLogo | null> {
    if (url === null) return null;
    try {
        const stored = await brands.publicLogo(url.slice(url.lastIndexOf("/") + 1));
        if (stored === null) return null;
        const chunks: Buffer[] = [];
        for await (const chunk of stored.stream) chunks.push(Buffer.from(chunk));
        return logoIn(Buffer.concat(chunks));
    } catch {
        return null;
    }
}

/** Whose the file is: the company of the request with its brand when it applies, or the application (its logo: the one of the receipts). */
async function ownerOf(organizationId: string | null): Promise<Pick<ReportDocument, "owner" | "accent" | "logo" | "madeWith">> {
    const app = { owner: config.COMPANY?.NAME || "", accent: config.COMPANY?.MAIN_COLOR || null };
    if (organizationId === null) {
        const bytes = receiptLogo();
        return { ...app, logo: bytes === null ? null : logoIn(bytes), madeWith: null };
    }
    const brands = new OrganizationBrandingService();
    const brand = await brands.appliedOf(organizationId);
    if (brand !== null) {
        return { owner: brand.display_name, accent: brand.accent_color ?? app.accent, logo: await companyLogo(brands, brand.logo_url),
                 madeWith: brand.hide_powered_by ? null : app.owner || null };
    }
    const ds = await Database.getInstance();
    const rows: Array<{ name: string }> = await ds.query("SELECT name FROM organizations WHERE id = ?", [organizationId]);
    return { owner: rows[0]?.name ?? app.owner, accent: app.accent, logo: null, madeWith: app.owner || null };
}

/** A name every system accepts, with the day: "use-of-the-ai-2026-12-15.xlsx". */
export function reportFileName(title: string, format: ExportFormat, day: string): string {
    const plain = title.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
    return `${plain || "report"}-${day}.${format}`;
}

/** POST /reports/export: the file of [input] for [viewer]. A query that cannot be answered is its error, never half a file. */
export async function reportFile(viewer: RequestViewer, input: ExportInput, now: Date = new Date()): Promise<ReportFile> {
    const service = reportService();
    const person = await service.personOf(viewer);
    const rows = input.format === "csv" || input.format === "xlsx" ? config.REPORTS.MAX_EXPORT_ROWS : config.REPORTS.MAX_ROWS;
    const items: ReportDocument["items"] = [];
    // One after the other: a file is not in a hurry, and it never takes every connection
    for (const item of input.items) items.push({ title: item.title, result: await service.run(person, withPeriod(item.query, input.period), { rows }) });

    const name = reportFileName(input.title, input.format, bucketOf(now, "day", reportZone()));
    const answer = (bytes: Buffer): ReportFile => ({ name, contentType: TYPES[input.format], bytes });
    if (input.format === "csv") return answer(csvFile(items[0], person.language));
    if (input.format === "xlsx") return answer(xlsxFile(items, person.language));
    const document: ReportDocument = { title: input.title, ...(await ownerOf(person.organizationId)), language: person.language, date: now, zone: reportZone(), items };
    if (input.format === "pptx") return answer(pptxFile(document));
    // A language whose font is not there is drawn in the default one, as the receipts
    return answer(await pdfFile({ ...document, language: pdfLanguageOf(person.language) }));
}
