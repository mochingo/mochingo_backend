import zlib from 'zlib';

export type Cell = string | number;

/** Text starting with these can run as a formula when the file is opened. A leading apostrophe turns it into plain text. */
const safe = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

export const toCsv = (header: string[], rows: Cell[][]): string => {
    const cell = (c: Cell) => {
        const s = typeof c === 'number' ? String(c) : safe(c);
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    // The BOM makes Excel read names in any script correctly.
    return '\uFEFF' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
};

const CRC = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

/** Minimal ZIP container (an .xlsx file is a ZIP of XML parts). */
const zip = (files: { name: string; content: string }[]): Buffer => {
    const locals: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const f of files) {
        const name = Buffer.from(f.name, 'utf8');
        const raw = Buffer.from(f.content, 'utf8');
        const data = zlib.deflateRawSync(raw);
        const common = Buffer.alloc(26);
        common.writeUInt16LE(20, 0); // version needed
        common.writeUInt16LE(0x0800, 2); // UTF-8 names
        common.writeUInt16LE(8, 4); // deflate
        common.writeUInt16LE(0, 6); // time
        common.writeUInt16LE(0x21, 8); // date: 1 Jan 1980
        common.writeUInt32LE(crc32(raw), 10);
        common.writeUInt32LE(data.length, 14);
        common.writeUInt32LE(raw.length, 18);
        common.writeUInt16LE(name.length, 22);
        locals.push(Buffer.from([0x50, 0x4b, 3, 4]), common, name, data);
        const tail = Buffer.alloc(14); // comment, disk and attributes stay zero
        tail.writeUInt32LE(offset, 10);
        central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, name);
        offset += 4 + 26 + name.length + data.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
};

const xml = (s: string) =>
    s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (i: number): string => (i >= 26 ? column(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';

/** One sheet with a bold, frozen header row. Text cells are stored as text, so they can never run as formulas. */
export const toXlsx = (title: string, header: string[], rows: Cell[][]): Buffer => {
    const cell = (c: Cell, ref: string, style: number) =>
        typeof c === 'number' ? `<c r="${ref}" s="${style}"><v>${c}</v></c>` : c === '' ? '' : `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(c)}</t></is></c>`;
    const row = (cells: Cell[], n: number, style: number) => `<row r="${n}">${cells.map((c, i) => cell(c, `${column(i)}${n}`, style)).join('')}</row>`;
    const widths = header.map((h, i) => Math.min(45, Math.max(h.length, ...rows.slice(0, 200).map((r) => String(r[i]).length)) + 3));
    return zip([
        {
            name: '[Content_Types].xml',
            content: `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
        },
        { name: '_rels/.rels', content: `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
        { name: 'xl/workbook.xml', content: `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${xml(title.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
        {
            name: 'xl/_rels/workbook.xml.rels',
            content: `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
        },
        {
            name: 'xl/styles.xml',
            content: `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
        },
        {
            name: 'xl/worksheets/sheet1.xml',
            content: `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${row(header, 1, 1)}${rows.map((r, i) => row(r, i + 2, 0)).join('')}</sheetData></worksheet>`,
        },
    ]);
};
