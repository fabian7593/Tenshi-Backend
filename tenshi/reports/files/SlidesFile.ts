import { formatDate, localeOf } from "tenshi/i18n/Formats";
import { textsFor } from "tenshi/i18n/Texts";
import { ReportResult } from "tenshi/reports/ReportRunner";
import { columnTitle, rangeText, valueText } from "tenshi/reports/ReportWords";
import { BORDER, INK, MUTED, Shape, ValueWriter, chartHeight, chartShapes, fitted, tint, widthOf } from "tenshi/reports/files/ReportChart";
import { ReportDocument, ReportItem, ReportLogo, blocksOf, brandOf, commonRange, rowsFor } from "tenshi/reports/files/ReportDocument";
import { XML_HEAD, xmlText, zipOf } from "tenshi/reports/files/Zip";

/*
    3.1.25: the reports as a PowerPoint presentation (Office Open XML, ECMA-376) with the brand of the company: a first slide
    with its color and its logo (or its letter), the numbers in cards, two small charts side by side, and a slide for each other
    chart or table. Everything in it is a shape, a text, a picture or a table of PowerPoint, so it can be changed there. It opens
    in PowerPoint, Keynote, Google Slides and LibreOffice. No dependency.
*/

const say = textsFor("reports");

/** A slide of 16:9, in points. */
const SLIDE = { w: 960, h: 540 };
const MARGIN = 48;
/** Behind the cards of a slide, and how much a card leaves around what it has. */
const GROUND = "#f6f7f9";
const PAD = 24;
/** Where the cards begin and end, and the panel of the first slide. */
const [TOP, BOTTOM] = [98, 490];
const PANEL = 330;
/** The drawing is made in a smaller box and grown: on a slide its texts must be read from far away. */
const GROWN = 1.7;
/** The same for the cards that share a slide, the space between them, and the head of one of them. */
const SHARED = 1.45;
const GAP = 16;
const CARD_HEAD = { withDays: 60, alone: 46 };
const ROWS_A_SLIDE = 12;
const [NUMBERS_A_SLIDE, BARS_IN_HALF] = [4, 8];
const MOST_TABLE_SLIDES = 4;

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const emu = (points: number) => Math.round(points * 12_700);
const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color.slice(1).toUpperCase()}"/></a:solidFill>`;
const place = (x: number, y: number, w: number, h: number) => `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`;

interface TextStyle { bold?: boolean; align?: "left" | "center" | "right"; title?: boolean; /** How many lines it has, separated by a line break */ lines?: number }

/** The pieces of one slide, each with its own number. */
class Slide {
    private id = 1;
    private readonly parts: string[] = [];

    constructor(private readonly locale: string) {}

    private next(name: string, description: string = ""): string {
        this.id += 1;
        return `<p:cNvPr id="${this.id}" name="${xmlText(name)} ${this.id}"${description === "" ? "" : ` descr="${xmlText(description)}"`}/>`;
    }

    private run(text: string, size: number, color: string, bold: boolean): string {
        return `<a:r><a:rPr lang="${this.locale}" sz="${Math.round(size * 100)}" b="${bold ? 1 : 0}" dirty="0">${fill(color)}</a:rPr><a:t>${xmlText(text)}</a:t></a:r>`;
    }

    private textXml(text: string, x: number, y: number, w: number, size: number, color: string, how: TextStyle = {}): string {
        const align = { left: "l", center: "ctr", right: "r" }[how.align ?? "left"];
        const lines = how.lines ?? 1;
        const kind = how.title ? '><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr>' : ' txBox="1"/><p:nvPr/>';
        return `<p:sp><p:nvSpPr>${this.next(how.title ? "Title" : "Text")}<p:cNvSpPr${kind}</p:nvSpPr>`
            + `<p:spPr>${place(x, y, w, size * 1.3 * lines)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
            + `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>`
            + `${text.split("\n").map(line => `<a:p><a:pPr algn="${align}"/>${this.run(line, size, color, how.bold === true)}</a:p>`).join("")}</p:txBody></p:sp>`;
    }

    private figure(geometry: string, x: number, y: number, w: number, h: number, color: string, how: { radius?: number; border?: string } = {}): string {
        const round = geometry === "rect" && how.radius !== undefined && how.radius > 0;
        const corners = round ? `<a:avLst><a:gd name="adj" fmla="val ${Math.min(50_000, Math.round(((how.radius as number) / Math.max(1, Math.min(w, h))) * 100_000))}"/></a:avLst>` : "<a:avLst/>";
        return `<p:sp><p:nvSpPr>${this.next("Shape")}<p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${place(x, y, w, h)}<a:prstGeom prst="${round ? "roundRect" : geometry}">${corners}</a:prstGeom>`
            + `${fill(color)}${how.border === undefined ? "<a:ln><a:noFill/></a:ln>" : `<a:ln w="9525">${fill(how.border)}</a:ln>`}</p:spPr></p:sp>`;
    }

    /** A line through [points], or (without a width) the ground they close. */
    private path(points: Array<[number, number]>, color: string, width: number | null): string {
        const xs = points.map(point => point[0]);
        const ys = points.map(point => point[1]);
        const [x, y] = [Math.min(...xs), Math.min(...ys)];
        const [w, h] = [Math.max(...xs) - x, Math.max(...ys) - y];
        const at = ([px, py]: [number, number]) => `<a:pt x="${emu(px - x)}" y="${emu(py - y)}"/>`;
        return `<p:sp><p:nvSpPr>${this.next("Line")}<p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${place(x, y, w, h)}`
            + '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>'
            + `<a:path w="${emu(w)}" h="${emu(h)}"${width === null ? "" : ' fill="none"'}><a:moveTo>${at(points[0])}</a:moveTo>${points.slice(1).map(point => `<a:lnTo>${at(point)}</a:lnTo>`).join("")}${width === null ? "<a:close/>" : ""}</a:path></a:pathLst></a:custGeom>`
            + `${width === null ? `${fill(color)}<a:ln><a:noFill/></a:ln>` : `<a:noFill/><a:ln w="${emu(width)}" cap="rnd">${fill(color)}<a:round/></a:ln>`}</p:spPr></p:sp>`;
    }

    text(text: string, x: number, y: number, w: number, size: number, color: string, how: TextStyle = {}): void {
        this.parts.push(this.textXml(text, x, y, w, size, color, how));
    }

    bar(x: number, y: number, w: number, h: number, color: string, how: { radius?: number; border?: string } = {}): void {
        this.parts.push(this.figure("rect", x, y, w, h, color, how));
    }

    /** The logo of the presentation (the second relation of every slide). */
    logo(x: number, y: number, w: number, h: number, name: string): void {
        this.parts.push(`<p:pic><p:nvPicPr>${this.next("Logo", name)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
            + `<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${place(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    }

    /** The drawing as one group, with what it says for who listens to the slide. */
    chart(shapes: Shape[], x: number, y: number, w: number, h: number, description: string): void {
        const head = this.next("Chart", description);
        const inside = shapes.map(shape => {
            if (shape.kind === "rect") return this.figure("rect", shape.x, shape.y, shape.w, shape.h, shape.color, shape);
            if (shape.kind === "area") return this.path(shape.points, shape.color, null);
            if (shape.kind === "dot") return this.figure("ellipse", shape.x - shape.r, shape.y - shape.r, shape.r * 2, shape.r * 2, shape.color);
            if (shape.kind === "line") return this.path(shape.points, shape.color, shape.width);
            return this.textXml(shape.text, shape.x, shape.y, shape.w, shape.size, shape.color, { bold: shape.bold, align: shape.align });
        });
        this.parts.push(`<p:grpSp><p:nvGrpSpPr>${head}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/>`
            + `<a:chOff x="${emu(x)}" y="${emu(y)}"/><a:chExt cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm></p:grpSpPr>${inside.join("")}</p:grpSp>`);
    }

    table(titles: string[], rows: string[][], right: boolean[], x: number, y: number, w: number, accent: string): void {
        const widths = titles.map((title, at) => Math.max(8, Math.min(34, Math.max(title.length, ...rows.map(row => row[at].length)))));
        const total = widths.reduce((sum, value) => sum + value, 0);
        const height = 28;
        const border = ["L", "R", "T"].map(side => `<a:ln${side} w="0"><a:noFill/></a:ln${side}>`).join("") + `<a:lnB w="6350">${fill(BORDER)}</a:lnB>`;
        const cell = (text: string, at: number, head: boolean) => {
            const room = (widths[at] / total) * w - 20;
            return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${right[at] ? "r" : "l"}"/>${this.run(fitted(text, 13, room), 13, head ? MUTED : INK, head)}</a:p></a:txBody>`
                + `<a:tcPr marL="${emu(8)}" marR="${emu(8)}" marT="${emu(4)}" marB="${emu(4)}" anchor="ctr">${border}${fill(head ? tint(accent, 0.12) : "#ffffff")}</a:tcPr></a:tc>`;
        };
        const line = (cells: string[], head: boolean) => `<a:tr h="${emu(height)}">${cells.map((text, at) => cell(text, at, head)).join("")}</a:tr>`;
        this.parts.push(`<p:graphicFrame><p:nvGraphicFramePr>${this.next("Table")}<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>`
            + `<p:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(height * (rows.length + 1))}"/></p:xfrm>`
            + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/>'
            + `<a:tblGrid>${widths.map(value => `<a:gridCol w="${emu((value / total) * w)}"/>`).join("")}</a:tblGrid>${line(titles, true)}${rows.map(row => line(row, false)).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
    }

    xml(): string {
        return `${XML_HEAD}<p:sld ${NS}><p:cSld>${treeOf(this.parts.join(""))}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    }
}

function treeOf(content: string): string {
    return '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
        + `${content}</p:spTree>`;
}

/** The place of the titles, in the layout and in the master. */
const TITLE_PLACE = '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
    + `<p:spPr>${place(MARGIN, 36, SLIDE.w - MARGIN * 2, 40)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;

const relations = (items: Array<[string, string]>) => `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([type, target], index) =>
    `<Relationship Id="rId${index + 1}" Type="${REL}/${type}" Target="${target}"/>`).join("")}</Relationships>`;

function themeXml(accent: string): string {
    const color = (name: string, value: string) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
    const font = '<a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/>';
    const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    const lines = [6350, 12700, 19050].map(width => `<a:ln w="${width}">${solid}</a:ln>`).join("");
    return `${XML_HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Report"><a:themeElements><a:clrScheme name="Report">`
        + color("dk1", "191919") + color("lt1", "FFFFFF") + color("dk2", "404040") + color("lt2", "F2F2F2") + color("accent1", accent.slice(1).toUpperCase())
        + color("accent2", "F47230") + color("accent3", "00B894") + color("accent4", "F2A600") + color("accent5", "EE7FAC") + color("accent6", "008A17")
        + color("hlink", "257DE0") + color("folHlink", "6A4CE2") + `</a:clrScheme><a:fontScheme name="Report"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>`
        + `<a:fmtScheme name="Report"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${lines}</a:lnStyleLst>`
        + `<a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

function presentationFiles(slides: Slide[], accent: string, logo: ReportLogo | null): Map<string, string | Buffer> {
    const type = (part: string, kind: string) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`;
    const files = new Map<string, string | Buffer>([
        ["[Content_Types].xml", `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
            + (logo === null ? "" : `<Default Extension="${logo.type}" ContentType="image/${logo.type}"/>`)
            + type("/ppt/presentation.xml", "presentationml.presentation.main") + type("/ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster")
            + type("/ppt/slideLayouts/slideLayout1.xml", "presentationml.slideLayout") + type("/ppt/theme/theme1.xml", "theme")
            + slides.map((_slide, index) => type(`/ppt/slides/slide${index + 1}.xml`, "presentationml.slide")).join("") + "</Types>"],
        ["_rels/.rels", relations([["officeDocument", "ppt/presentation.xml"]])],
        ["ppt/presentation.xml", `${XML_HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>`
            + slides.map((_slide, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 3}"/>`).join("")
            + `</p:sldIdLst><p:sldSz cx="${emu(SLIDE.w)}" cy="${emu(SLIDE.h)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
        ["ppt/_rels/presentation.xml.rels", relations([["slideMaster", "slideMasters/slideMaster1.xml"], ["theme", "theme/theme1.xml"],
            ...slides.map((_slide, index): [string, string] => ["slide", `slides/slide${index + 1}.xml`])])],
        ["ppt/slideMasters/slideMaster1.xml", `${XML_HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>${treeOf(TITLE_PLACE)}</p:cSld>`
            + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
            + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>'],
        ["ppt/slideMasters/_rels/slideMaster1.xml.rels", relations([["slideLayout", "../slideLayouts/slideLayout1.xml"], ["theme", "../theme/theme1.xml"]])],
        ["ppt/slideLayouts/slideLayout1.xml", `${XML_HEAD}<p:sldLayout ${NS} type="titleOnly" preserve="1"><p:cSld name="Title">${treeOf(TITLE_PLACE)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
        ["ppt/slideLayouts/_rels/slideLayout1.xml.rels", relations([["slideMaster", "../slideMasters/slideMaster1.xml"]])],
        ["ppt/theme/theme1.xml", themeXml(accent)],
    ]);
    slides.forEach((slide, index) => {
        files.set(`ppt/slides/slide${index + 1}.xml`, slide.xml());
        files.set(`ppt/slides/_rels/slide${index + 1}.xml.rels`, relations([["slideLayout", "../slideLayouts/slideLayout1.xml"],
            ...(logo === null ? [] : [["image", `../media/logo.${logo.type}`] as [string, string]])]));
    });
    if (logo !== null) files.set(`ppt/media/logo.${logo.type}`, logo.bytes);
    return files;
}

/** [shape] of the small box, at its place and size on the slide. */
function grown(shape: Shape, x: number, y: number, by: number): Shape {
    const at = (px: number, py: number): [number, number] => [x + px * by, y + py * by];
    if (shape.kind === "line") return { ...shape, points: shape.points.map(([px, py]) => at(px, py)), width: shape.width * by };
    if (shape.kind === "area") return { ...shape, points: shape.points.map(([px, py]) => at(px, py)) };
    const [px, py] = at(shape.x, shape.y);
    if (shape.kind === "dot") return { ...shape, x: px, y: py, r: shape.r * by };
    if (shape.kind === "rect") return { ...shape, x: px, y: py, w: shape.w * by, h: shape.h * by, radius: (shape.radius ?? 0) * by };
    return { ...shape, x: px, y: py, w: shape.w * by, size: shape.size * by };
}

/** [text] in lines of [width] (at most [most]; the last one is cut): how high a title is must be known before it is written. */
function linesOf(text: string, size: number, width: number, most: number): string[] {
    const lines: string[] = [];
    // A title without spaces (Chinese, Japanese) is cut by its signs
    const words = /\s/.test(text) ? text.split(/\s+/).map(word => `${word} `) : [...text];
    let line = "";
    for (const word of words) {
        if (line !== "" && widthOf((line + word).trimEnd(), size) > width) {
            lines.push(line.trimEnd());
            line = "";
        }
        line += word;
    }
    lines.push(line.trimEnd());
    return lines.length <= most ? lines : [...lines.slice(0, most - 1), fitted(lines.slice(most - 1).join(" "), size, width)];
}

/** The presentation of [report]. */
export function pptxFile(report: ReportDocument): Buffer {
    const { language } = report;
    const locale = localeOf(language);
    const brand = brandOf(report);
    const common = commonRange(report);
    const width = SLIDE.w - MARGIN * 2;
    const date = formatDate(report.date, language, report.zone);
    const writerOf = (result: ReportResult): ValueWriter => (row, index) => valueText(result, row, index, language);

    // The first slide: a panel with the color of the brand, its logo on white (or its letter) and its name; beside it, the title
    const first = new Slide(locale);
    first.bar(0, 0, PANEL, SLIDE.h, brand.color);
    const big = brand.logoIn(190, 80);
    first.bar(MARGIN, MARGIN, (big?.w ?? 40) + 32, (big?.h ?? 40) + 32, "#ffffff", { radius: 14 });
    if (big !== null) first.logo(MARGIN + 16, MARGIN + 16, big.w, big.h, report.owner);
    else first.text(brand.letter, MARGIN, MARGIN + 15, 72, 34, brand.color, { bold: true, align: "center" });
    first.text(fitted(report.owner, 22, PANEL - MARGIN * 2), MARGIN, SLIDE.h - MARGIN - 30, PANEL - MARGIN * 2, 22, brand.on, { bold: true });
    const beside = { x: PANEL + 60, w: SLIDE.w - PANEL - 60 - MARGIN };
    const lines = linesOf(report.title, 40, beside.w, 3);
    const begin = 250 - lines.length * 26;
    first.bar(beside.x, begin - 26, 56, 5, brand.color);
    first.text(lines.join("\n"), beside.x, begin, beside.w, 40, INK, { bold: true, title: true, lines: lines.length });
    first.text(common === null ? date : common, beside.x, begin + lines.length * 52 + 12, beside.w, 18, MUTED);
    first.text([...(common === null ? [] : [date]), ...(report.madeWith ? [say(language, "words.made_with", { app: report.madeWith })] : [])].join(" · "),
        beside.x, SLIDE.h - MARGIN - 18, beside.w, 12, MUTED);
    const slides = [first];

    const underTitle = (result: ReportResult) => [common === null ? rangeText(result.range, language) : "", result.reach === "own" ? say(language, "words.only_mine") : ""]
        .filter(part => part !== "").join(" · ");
    /** A slide with its title, the brand in its corner and its foot. */
    const start = (title: string, under: string): Slide => {
        const slide = new Slide(locale);
        slide.bar(0, 0, SLIDE.w, SLIDE.h, GROUND);
        slide.bar(0, 0, SLIDE.w, 6, brand.color);
        const small = brand.logoIn(120, 34);
        if (small !== null) slide.logo(SLIDE.w - MARGIN - small.w, 34 + (34 - small.h) / 2, small.w, small.h, report.owner);
        else {
            slide.bar(SLIDE.w - MARGIN - 34, 34, 34, 34, brand.color, { radius: 8 });
            slide.text(brand.letter, SLIDE.w - MARGIN - 34, 40, 34, 17, brand.on, { bold: true, align: "center" });
        }
        slide.text(fitted(title, 26, width - 150), MARGIN, under === "" ? 40 : 30, width - 150, 26, INK, { bold: true, title: true });
        if (under !== "") slide.text(under, MARGIN, 68, width - 150, 14, MUTED);
        slides.push(slide);
        slide.text(fitted(`${report.owner} · ${report.title}`, 11, width - 120), MARGIN, SLIDE.h - 34, width - 120, 11, MUTED);
        slide.text(String(slides.length), SLIDE.w - MARGIN - 80, SLIDE.h - 34, 80, 11, MUTED, { align: "right" });
        return slide;
    };
    /** What a chart says, for who listens to the slide. */
    const heard = ({ title, result }: ReportItem) => {
        const write = writerOf(result);
        const shown = result.columns.map((_column, index) => index).filter(index => result.columns[index].role !== "currency");
        return `${title}. ${result.rows.slice(0, 12).map(row => shown.map(index => write(row, index)).join(": ")).join("; ")}`.slice(0, 900);
    };
    const card = (slide: Slide, x: number, y: number, w: number, h: number) => slide.bar(x, y, w, h, "#ffffff", { radius: 12, border: BORDER });
    const drawn = (slide: Slide, item: ReportItem, x: number, y: number, w: number, h: number, by: number) => {
        const shapes = chartShapes(item.result, { x: 0, y: 0, w: w / by, h: h / by }, writerOf(item.result), language, report.accent) ?? [];
        slide.chart(shapes.map(shape => grown(shape, x, y, by)), x, y, w, h, heard(item));
    };
    /** How many cards of [items] go side by side: four are two and two. */
    const acrossOf = (items: ReportItem[]) => (items.length === 4 ? 2 : items.length);
    const headOf = (items: ReportItem[]) => (items.some(item => underTitle(item.result) !== "") ? CARD_HEAD.withDays : CARD_HEAD.alone);
    /** How high the cards of [items] are, all of them, when they are grown [by]. */
    const heightOf = (items: ReportItem[], by: number) => {
        const down = Math.ceil(items.length / acrossOf(items));
        return (headOf(items) + Math.max(...items.map(({ result }) => chartHeight(result, 999))) * by + PAD) * down + GAP * (down - 1);
    };
    /** Cards side by side from [top], each with its title. */
    const cards = (slide: Slide, items: ReportItem[], top: number, by: number) => {
        const across = acrossOf(items);
        const down = Math.ceil(items.length / across);
        const w = (width - GAP * (across - 1)) / across;
        const h = (Math.min(BOTTOM - top, heightOf(items, by)) - GAP * (down - 1)) / down;
        items.forEach((item, index) => {
            const [x, y] = [MARGIN + (index % across) * (w + GAP), top + Math.floor(index / across) * (h + GAP)];
            const under = underTitle(item.result);
            card(slide, x, y, w, h);
            slide.text(fitted(item.title, 16, w - PAD * 2), x + PAD, y + 16, w - PAD * 2, 16, INK, { bold: true });
            if (under !== "") slide.text(fitted(under, 12, w - PAD * 2), x + PAD, y + 37, w - PAD * 2, 12, MUTED);
            drawn(slide, item, x + PAD, y + headOf(items), w - PAD * 2, h - headOf(items) - PAD / 2, by);
        });
    };

    const half = ((width - GAP) / 2 - PAD * 2) / GROWN;
    const blocks = blocksOf(report, half, { numbers: NUMBERS_A_SLIDE, bars: BARS_IN_HALF }, writerOf);
    for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index];
        if (block.kind === "numbers" || block.kind === "pair") {
            const slide = start(report.title, common ?? "");
            // The chart of bars (or the two) after the numbers goes under them when there is room
            const next = block.kind === "numbers" ? blocks[index + 1] : undefined;
            const after = next === undefined || next.kind === "table" || next.kind === "numbers" ? [] : next.kind === "pair" ? next.items : [next.item];
            const top = TOP + heightOf(block.items, SHARED) + GAP;
            if (after.length > 0 && after.every(({ result }) => result.rows.length > 0) && top + heightOf(after, SHARED) <= BOTTOM) {
                cards(slide, block.items, TOP, SHARED);
                cards(slide, after, top, SHARED);
                index += 1;
            } else cards(slide, block.items, TOP, GROWN);
            continue;
        }
        const { title, result } = block.item;
        const inner = width - PAD * 2;
        if (block.kind === "chart") {
            const slide = start(title, common ?? underTitle(result));
            if (result.rows.length === 0) {
                card(slide, MARGIN, TOP, width, 90);
                slide.text(say(language, "words.empty"), MARGIN + PAD, TOP + 34, inner, 18, MUTED);
                continue;
            }
            const most = BOTTOM - TOP - PAD * 2;
            // A few bars are drawn bigger
            const by = Math.max(GROWN, Math.min(2.4, most / chartHeight(result, 999)));
            const tall = Math.min(most, chartHeight(result, 999) * by);
            card(slide, MARGIN, TOP, width, tall + PAD * 2);
            drawn(slide, block.item, MARGIN + PAD, TOP + PAD, inner, tall, by);
            continue;
        }
        const write = writerOf(result);
        const shown = result.columns.map((_column, index) => index).filter(index => result.columns[index].role !== "currency");
        const { rows: fitting, left: more } = rowsFor(result, ROWS_A_SLIDE * MOST_TABLE_SLIDES);
        const rows = fitting.map(row => shown.map(index => write(row, index)));
        for (let from = 0; from < rows.length; from += ROWS_A_SLIDE) {
            const slide = start(title, common ?? underTitle(result));
            slide.table(shown.map(index => columnTitle(result.columns[index], language)), rows.slice(from, from + ROWS_A_SLIDE),
                shown.map(index => ["number", "money"].includes(result.columns[index].type)), MARGIN, TOP, width, brand.color);
            if (from + ROWS_A_SLIDE >= rows.length && more !== null) {
                slide.text(say(language, more, { n: rows.length }), MARGIN, BOTTOM - 8, width, 12, MUTED);
            }
        }
    }
    return zipOf(presentationFiles(slides, brand.color, report.logo ?? null));
}
