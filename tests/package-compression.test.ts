// @vitest-environment jsdom
/**
 * Exported packages are compressed (WLojek/DocCloak#9): a 39 KB document
 * came out as 815 KB because every entry was written with the ZIP method
 * STORE. The writers now build the archive anew with DEFLATE.
 *
 * Two things the export guaranteed while it stored must still hold, and the
 * compression option of JSZip alone breaks both (the control cases below
 * show it): no compressed bytes of the source file reach the output, and an
 * entry whose declared size is wrong is refused.
 */
import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { readDocx, writeAnonymizedDocxWithReport, writeRestoredDocxWithReport } from '../src/dom/docx.ts';
import { readXlsx, writeAnonymizedXlsxWithReport } from '../src/dom/xlsx.ts';
import { generatePackageBlob, normalizeZipEntries, ZIP_ENTRY_DATE } from '../src/dom/opc.ts';
import { assertNoTrace, indexOfBytes, toBytes, writeOutput } from './helpers/package-scan.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const STORE = 0;
const DEFLATE = 8;

// ---------------------------------------------------------------------------
// Raw zip access: the tests look at the headers and the bytes as written, not
// at what a zip library makes of them.
// ---------------------------------------------------------------------------

interface RawEntry {
  name: string;
  /** Method in the central directory. */
  method: number;
  /** Method in the local header. */
  localMethod: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  /** DOS time and date as written. */
  dosTime: number;
  dosDate: number;
  /** External file attributes as written. */
  externalAttributes: number;
  /** The entry's bytes as stored in the archive (compressed when method is DEFLATE). */
  data: Uint8Array;
}

function rawEntries(bytes: Uint8Array): RawEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('rawEntries: no end of central directory record');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries: RawEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('rawEntries: bad central header');
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const uncompressedSize = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (view.getUint32(local, true) !== 0x04034b50) throw new Error('rawEntries: bad local header');
    const localMethod = view.getUint16(local + 8, true);
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    entries.push({
      name,
      method,
      localMethod,
      crc,
      compressedSize,
      uncompressedSize,
      dosTime: view.getUint16(at + 12, true),
      dosDate: view.getUint16(at + 14, true),
      externalAttributes: view.getUint32(at + 38, true),
      data: bytes.slice(dataStart, dataStart + compressedSize),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Write a zip from raw entries exactly as given: sizes and methods are not checked. */
function rawZip(entries: RawEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, entry.method, true);
    lv.setUint16(12, 0x0021, true);
    lv.setUint32(14, entry.crc, true);
    lv.setUint32(18, entry.data.length, true);
    lv.setUint32(22, entry.uncompressedSize, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const header = new Uint8Array(46 + name.length);
    const cv = new DataView(header.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, entry.method, true);
    cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, entry.crc, true);
    cv.setUint32(20, entry.data.length, true);
    cv.setUint32(24, entry.uncompressedSize, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    header.set(name, 46);
    chunks.push(local, entry.data);
    central.push(header);
    offset += local.length + entry.data.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((sum, c) => sum + c.length, 0));
  let at = 0;
  for (const c of all) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function contains(haystack: Uint8Array, needle: string): boolean {
  return indexOfBytes(haystack, ascii(needle)) !== -1;
}

/** Change one entry of a zip and write it back raw. */
function alter(bytes: Uint8Array, name: string, change: (entry: RawEntry) => RawEntry): Uint8Array {
  const entries = rawEntries(bytes);
  const index = entries.findIndex((e) => e.name === name);
  if (index === -1) throw new Error(`alter: no entry ${name}`);
  entries[index] = change(entries[index]);
  return rawZip(entries);
}

function toFile(bytes: Uint8Array, name: string): File {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const file = new File([copy.buffer], name);
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', { value: async () => copy.buffer });
  }
  return file;
}

/**
 * Every entry with content is DEFLATE in both headers. A folder has none and
 * stays a STORE entry of zero bytes, as does an empty file.
 */
function expectCompressed(bytes: Uint8Array): RawEntry[] {
  const entries = rawEntries(bytes);
  expect(entries.length).toBeGreaterThan(0);
  for (const entry of entries) {
    if (entry.name.endsWith('/')) expect(entry.uncompressedSize, `${entry.name} is empty`).toBe(0);
    const expected = entry.uncompressedSize === 0 ? STORE : DEFLATE;
    expect(entry.method, `${entry.name} central method`).toBe(expected);
    expect(entry.localMethod, `${entry.name} local method`).toBe(expected);
  }
  return entries;
}

/** Load an archive and check the CRC of every entry against its content. */
function reload(bytes: Uint8Array): Promise<JSZip> {
  return JSZip.loadAsync(bytes, { checkCRC32: true });
}

/**
 * Names of the file entries, in archive order. The writers set parts with
 * JSZip's default options, which adds a folder entry for each parent path
 * after the source's own entries; that is as it was before.
 */
function fileNames(entries: RawEntry[]): string[] {
  return entries.map((e) => e.name).filter((name) => !name.endsWith('/'));
}

function unpackedTotal(entries: RawEntry[]): number {
  return entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
}

// ---------------------------------------------------------------------------
// Source packages, written the way an office suite writes them: every entry
// DEFLATE, dated, no folder entries.
// ---------------------------------------------------------------------------

const NAME = 'Zbigniew Przykladowy';
const MAIL = 'zbigniew@przyklad.example';
/** Bytes planted after the end of a DEFLATE stream of the source. */
const JUNK = 'HIDDEN-AFTER-STREAM-Halina-Ukryta-80010112345';
const SOURCE_DATE = new Date('2024-05-06T07:08:08Z');

/** Compressible bytes for a part no writer rewrites. */
function picture(): Uint8Array {
  const out = new Uint8Array(8192);
  for (let i = 0; i < out.length; i++) out[i] = (i * 7) % 13;
  return out;
}

async function pack(parts: Record<string, string | Uint8Array>, comment?: string): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(parts)) {
    zip.file(path, content, { date: SOURCE_DATE, createFolders: false });
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', ...(comment ? { comment } : {}) });
}

function sourceDocx(comment?: string): Promise<Uint8Array> {
  const paragraphs: string[] = [];
  for (let i = 0; i < 300; i++) {
    paragraphs.push(`<w:p><w:r><w:t xml:space="preserve">Clause ${i}: the tenant ${NAME} answers at ${MAIL} within fourteen days.</w:t></w:r></w:p>`);
  }
  return pack({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${REL}">
  <Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}"><w:body>${paragraphs.join('')}</w:body></w:document>`,
    'word/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}">${'<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'.repeat(40)}</w:styles>`,
    'word/media/image1.png': picture(),
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${REL}">
  <Relationship Id="rId1" Type="${OFFICE_REL}/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="${OFFICE_REL}/image" Target="media/image1.png"/>
</Relationships>`,
  }, comment);
}

function sourceXlsx(): Promise<Uint8Array> {
  const rows: string[] = [];
  for (let i = 1; i <= 300; i++) {
    rows.push(`<row r="${i}"><c r="A${i}" t="inlineStr"><is><t>${NAME}</t></is></c><c r="B${i}" t="inlineStr"><is><t>row ${i} ${MAIL}</t></is></c></row>`);
  }
  return pack({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${REL}">
  <Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${SS}" xmlns:r="${OFFICE_REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${REL}">
  <Relationship Id="rId1" Type="${OFFICE_REL}/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="${OFFICE_REL}/styles" Target="styles.xml"/>
</Relationships>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${SS}"><sheetData>${rows.join('')}</sheetData></worksheet>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${SS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>${'<!-- pad -->'.repeat(60)}</styleSheet>`,
    'xl/media/image1.png': picture(),
  });
}

function spansFor(text: string, pairs: Array<[string, string]>): Array<{ start: number; end: number; replacement: string }> {
  const spans: Array<{ start: number; end: number; replacement: string }> = [];
  for (const [value, replacement] of pairs) {
    let at = text.indexOf(value);
    while (at !== -1) {
      spans.push({ start: at, end: at + value.length, replacement });
      at = text.indexOf(value, at + value.length);
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

const PAIRS: Array<[string, string]> = [[NAME, '[PERSON_1]'], [MAIL, '[EMAIL_1]']];
const VALUES = PAIRS.map(([value, replacement]) => ({ value, replacement }));

async function anonymizedDocx(source: Uint8Array): Promise<Uint8Array> {
  const extraction = await readDocx(toFile(source, 'source.docx'));
  const result = await writeAnonymizedDocxWithReport(extraction, spansFor(extraction.plainText, PAIRS), VALUES);
  return toBytes(result.blob);
}

async function anonymizedXlsx(source: Uint8Array): Promise<Uint8Array> {
  const extraction = await readXlsx(toFile(source, 'source.xlsx'));
  const result = await writeAnonymizedXlsxWithReport(extraction, spansFor(extraction.plainText, PAIRS), VALUES);
  return toBytes(result.blob);
}

async function restoredDocx(anonymized: Uint8Array): Promise<Uint8Array> {
  const extraction = await readDocx(toFile(anonymized, 'anonymized.docx'));
  const back: Array<[string, string]> = PAIRS.map(([value, label]) => [label, value]);
  const result = await writeRestoredDocxWithReport(extraction, spansFor(extraction.plainText, back));
  return toBytes(result.blob);
}

/** The source with bytes planted after the DEFLATE stream of entries no writer rewrites. */
function withJunkAfterStreams(source: Uint8Array, names: string[]): Uint8Array {
  let out = source;
  for (const name of names) {
    out = alter(out, name, (entry) => {
      expect(entry.method, `${name} is DEFLATE in the source`).toBe(DEFLATE);
      const data = new Uint8Array(entry.data.length + JUNK.length);
      data.set(entry.data);
      data.set(ascii(JUNK), entry.data.length);
      return { ...entry, data };
    });
  }
  return out;
}

// ---------------------------------------------------------------------------

describe('generatePackageBlob', () => {
  it('writes every file entry with DEFLATE and keeps names, order, dates, comments and folder entries', async () => {
    const source = new JSZip();
    const text = '<a>' + 'compressible text '.repeat(400) + '</a>';
    source.file('z-first.xml', text, { date: new Date('2024-05-06T07:08:08Z'), comment: 'note one', createFolders: false });
    source.file('deep/er/part.xml', '<p/>', { date: new Date('2019-12-31T23:59:58Z'), createFolders: false });
    source.file('empty/', null, { dir: true, date: new Date('2021-01-02T03:04:06Z'), createFolders: false });
    source.file('zażółć gęślą.xml', '<u/>', { date: new Date('2022-02-02T02:02:02Z'), comment: 'jaźń', createFolders: false });
    source.file('a-last.bin', new Uint8Array([0, 1, 2, 3, 255]), { date: new Date('2023-03-03T03:03:04Z'), createFolders: false });
    const loaded = await JSZip.loadAsync(await source.generateAsync({ type: 'uint8array' }));
    const names = Object.keys(loaded.files);
    expect(names).toEqual(['z-first.xml', 'deep/er/part.xml', 'empty/', 'zażółć gęślą.xml', 'a-last.bin']);

    const bytes = await toBytes(await generatePackageBlob(loaded, { mimeType: DOCX_MIME }));
    const entries = expectCompressed(bytes);
    // Same entries in the same order; no folder entry is added for a parent path.
    expect(entries.map((e) => e.name)).toEqual(names);
    const folder = entries.find((e) => e.name === 'empty/')!;
    expect(folder.compressedSize).toBe(0);
    expect(folder.uncompressedSize).toBe(0);
    const first = entries.find((e) => e.name === 'z-first.xml')!;
    expect(first.uncompressedSize).toBe(text.length);
    expect(first.compressedSize).toBeLessThan(text.length / 10);

    const out = await reload(bytes);
    for (const name of names) {
      expect(out.files[name].date.getTime(), `${name} date`).toBe(loaded.files[name].date.getTime());
      expect(out.files[name].comment || '', `${name} comment`).toBe(loaded.files[name].comment || '');
      expect(out.files[name].dir, `${name} dir`).toBe(loaded.files[name].dir);
      expect(out.files[name].dosPermissions, `${name} attributes`).toBe(loaded.files[name].dosPermissions);
    }
    expect(await out.file('z-first.xml')!.async('string')).toBe(text);
    expect(await out.file('zażółć gęślą.xml')!.async('string')).toBe('<u/>');
    expect(Array.from(await out.file('a-last.bin')!.async('uint8array'))).toEqual([0, 1, 2, 3, 255]);
  });

  it('gives the Blob the MIME type', async () => {
    const zip = new JSZip();
    zip.file('x.xml', '<x/>');
    const blob = await generatePackageBlob(zip, { mimeType: DOCX_MIME });
    expect(blob.type).toBe(DOCX_MIME);
  });

  it('writes what generateAsync wrote with STORE: same entries, order, dates, attributes, CRCs and content', async () => {
    const source = new JSZip();
    const options = { createFolders: false };
    source.file('word/document.xml', '<a>' + 'text '.repeat(5000) + '</a>', { ...options, date: new Date('2024-05-06T07:08:08Z') });
    source.file('10', 'ten', options);
    source.file('2', 'two', options);
    source.file('empty.xml', '', options);
    source.file('folder/', null, { ...options, dir: true });
    source.file('read-only.bin', new Uint8Array([9, 8, 7]), { ...options, dosPermissions: 0x21, comment: 'kept' });
    source.file('hidden.bin', new Uint8Array(3000).fill(5), { ...options, dosPermissions: 0x22, compression: 'DEFLATE' });
    source.file('unix.sh', '#!/bin/sh', { ...options, unixPermissions: 0o755 });
    for (const platform of ['DOS', 'UNIX'] as const) {
      const bytes = await source.generateAsync({ type: 'uint8array', platform, comment: 'archive note' });
      // As a writer leaves it: one part replaced by text, one part added (which adds a folder entry).
      const prepare = async (): Promise<JSZip> => {
        const zip = await JSZip.loadAsync(bytes);
        zip.file('word/document.xml', '<a>za\u017c\u00f3\u0142\u0107 \u{1F600} replaced</a>');
        zip.file('docProps/added.xml', '<added/>');
        for (const entry of Object.values(zip.files)) entry.date = new Date(ZIP_ENTRY_DATE.getTime());
        return zip;
      };
      const stored = await (await prepare()).generateAsync({ type: 'uint8array' });
      const compressed = await toBytes(await generatePackageBlob(await prepare(), { mimeType: DOCX_MIME }));

      const before = rawEntries(stored);
      const after = expectCompressed(compressed);
      const header = (e: RawEntry) => ({ name: e.name, crc: e.crc, size: e.uncompressedSize, time: e.dosTime, date: e.dosDate, attributes: e.externalAttributes });
      expect(after.map(header), platform).toEqual(before.map(header));
      expect(before.every((e) => e.method === STORE)).toBe(true);
      expect(after.find((e) => e.name === 'empty.xml')!.method).toBe(STORE);
      // JS lists integer-like keys first: the order is JSZip's own, in both outputs.
      expect(after.map((e) => e.name).slice(0, 2)).toEqual(['2', '10']);

      const a = await reload(stored);
      const b = await reload(compressed);
      expect((b as unknown as { comment: string | null }).comment, platform).toBe('archive note');
      for (const name of Object.keys(a.files)) {
        expect(b.files[name].comment || '', `${name} comment`).toBe(a.files[name].comment || '');
        expect(b.files[name].dir, `${name} dir`).toBe(a.files[name].dir);
        if (a.files[name].dir) continue;
        expect(Array.from(await b.file(name)!.async('uint8array')), `${name} content`).toEqual(Array.from(await a.file(name)!.async('uint8array')));
      }
    }
  });

  it('leaves the loaded archive as it was, so a second export gives the same bytes', async () => {
    const zip = await JSZip.loadAsync(await sourceDocx('archive note'));
    const keys = Object.keys(zip.files);
    const objects = Object.values(zip.files);
    const first = await toBytes(await generatePackageBlob(zip, { mimeType: DOCX_MIME }));
    const second = await toBytes(await generatePackageBlob(zip, { mimeType: DOCX_MIME }));
    expect(Array.from(second)).toEqual(Array.from(first));
    expect(Object.keys(zip.files)).toEqual(keys);
    expect(Object.values(zip.files).every((entry, i) => entry === objects[i])).toBe(true);
    expect((zip as unknown as { comment: string }).comment).toBe('archive note');
  });

  it('does not inflate or write an entry whose name resolves to nothing', async () => {
    // JSZip keeps an entry named "." under the empty key: its own generator
    // never writes it and the unpacked-size guard never counts it.
    const hidden: RawEntry = {
      name: '.',
      method: DEFLATE,
      localMethod: DEFLATE,
      crc: 0,
      // Not a DEFLATE stream, and a size no guard has seen: inflating it would throw.
      data: ascii(JUNK),
      compressedSize: JUNK.length,
      uncompressedSize: 0x7fffffff,
      dosTime: 0,
      dosDate: 0x21,
      externalAttributes: 0,
    };
    const source = rawZip([...rawEntries(await sourceDocx()), hidden]);
    const zip = await JSZip.loadAsync(source);
    expect(Object.keys(zip.files)).toContain('');

    const bytes = await toBytes(await generatePackageBlob(zip, { mimeType: DOCX_MIME }));
    expect(fileNames(expectCompressed(bytes))).toEqual(fileNames(rawEntries(await sourceDocx())));
    expect(contains(bytes, JUNK)).toBe(false);

    // Through the writers, as on a file that carries such an entry.
    const anonymized = await anonymizedDocx(source);
    expect(contains(anonymized, JUNK)).toBe(false);
    expect(rawEntries(anonymized).some((e) => e.name === '.' || e.name === '')).toBe(false);
    const restored = await toBytes((await writeRestoredDocxWithReport(await readDocx(toFile(source, 'hidden.docx')), [])).blob);
    expect(contains(restored, JUNK)).toBe(false);
  });

  it('writes parts the writer set as text in UTF-8, as JSZip did', async () => {
    const source = new JSZip();
    source.file('x.xml', '<x/>');
    const zip = await JSZip.loadAsync(await source.generateAsync({ type: 'uint8array' }));
    zip.file('x.xml', '<x>zażółć 日本 \u{1F600}</x>');
    const out = await JSZip.loadAsync(await toBytes(await generatePackageBlob(zip, { mimeType: DOCX_MIME })));
    expect(await out.file('x.xml')!.async('string')).toBe('<x>zażółć 日本 \u{1F600}</x>');
  });

  it('keeps the archive comment when none is given and writes none for an empty string', async () => {
    const source = new JSZip();
    source.file('x.xml', '<x/>');
    const bytes = await source.generateAsync({ type: 'uint8array', comment: 'archive note' });

    const kept = await JSZip.loadAsync(await toBytes(await generatePackageBlob(await JSZip.loadAsync(bytes), { mimeType: DOCX_MIME })));
    expect((kept as unknown as { comment: string | null }).comment).toBe('archive note');

    // Unlike JSZip's generateAsync, an empty comment is not replaced by the loaded one.
    const cleared = await toBytes(await generatePackageBlob(await JSZip.loadAsync(bytes), { mimeType: DOCX_MIME, comment: '' }));
    expect((await JSZip.loadAsync(cleared) as unknown as { comment: string | null }).comment || '').toBe('');
    expect(contains(cleared, 'archive note')).toBe(false);
  });

  it('does not carry compressed bytes of the source into the output', async () => {
    const text = '<a>' + 'compressible text '.repeat(400) + '</a>';
    const clean = await pack({ 'a.xml': text, 'b.xml': '<b/>' });
    const planted = withJunkAfterStreams(clean, ['a.xml']);
    expect(contains(planted, JUNK)).toBe(true);
    // The planted archive reads as the clean one: nothing that looks at parts sees the bytes.
    expect(await (await JSZip.loadAsync(planted)).file('a.xml')!.async('string')).toBe(text);

    // Control: with the compression option alone JSZip copies the entry as it is in the source.
    const copied = await (await JSZip.loadAsync(planted)).generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    expect(contains(copied, JUNK)).toBe(true);

    const bytes = await toBytes(await generatePackageBlob(await JSZip.loadAsync(planted), { mimeType: DOCX_MIME }));
    expect(contains(bytes, JUNK)).toBe(false);
    expectCompressed(bytes);
    expect(await (await reload(bytes)).file('a.xml')!.async('string')).toBe(text);
  });

  it('rejects an entry whose declared size is wrong, DEFLATE or STORE', async () => {
    const zip = new JSZip();
    zip.file('deflated.xml', '<a>' + 'text '.repeat(200) + '</a>', { compression: 'DEFLATE' });
    zip.file('stored.bin', new Uint8Array(64).fill(7), { compression: 'STORE' });
    const clean = await zip.generateAsync({ type: 'uint8array' });
    await expect(generatePackageBlob(await JSZip.loadAsync(clean), { mimeType: DOCX_MIME })).resolves.toBeInstanceOf(Blob);

    for (const name of ['deflated.xml', 'stored.bin']) {
      for (const delta of [1, -1]) {
        const lying = alter(clean, name, (entry) => ({ ...entry, uncompressedSize: entry.uncompressedSize + delta }));
        const loaded = await JSZip.loadAsync(lying);
        await expect(generatePackageBlob(loaded, { mimeType: DOCX_MIME }), `${name} ${delta}`).rejects.toThrow(/size mismatch/);
      }
    }

    // Control: with the compression option alone JSZip writes the DEFLATE entry without inflating it.
    const lying = alter(clean, 'deflated.xml', (entry) => ({ ...entry, uncompressedSize: entry.uncompressedSize + 1 }));
    await expect((await JSZip.loadAsync(lying)).generateAsync({ type: 'uint8array', compression: 'DEFLATE' })).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe('exported packages are compressed (WLojek/DocCloak#9)', () => {
  it('anonymized docx: every file entry is DEFLATE and the export is about the size of its source', async () => {
    const source = await sourceDocx();
    const bytes = await anonymizedDocx(source);
    await writeOutput('docx-t386-compressed.docx', bytes);

    const entries = expectCompressed(bytes);
    expect(fileNames(entries)).toEqual(fileNames(rawEntries(source)));
    // Stored, the export was the sum of its unpacked parts: here 20 times the source.
    expect(unpackedTotal(entries)).toBeGreaterThan(source.length * 10);
    // About the size of the source: the folder entries add a few hundred bytes of headers.
    expect(bytes.length).toBeLessThan(source.length * 1.25);
    expect(bytes.length).toBeLessThan(unpackedTotal(entries) / 10);

    await assertNoTrace(bytes, [NAME, MAIL, 'Zbigniew', 'Przykladowy']);
    const out = await reload(bytes);
    expect(await out.file('word/document.xml')!.async('string')).toContain('the tenant [PERSON_1] answers at [EMAIL_1]');
    expect(Array.from(await out.file('word/media/image1.png')!.async('uint8array'))).toEqual(Array.from(picture()));
    for (const entry of Object.values(out.files)) {
      expect(entry.date.getTime(), `${entry.name} date`).toBe(ZIP_ENTRY_DATE.getTime());
    }
  });

  it('anonymized xlsx: every file entry is DEFLATE and the export is about the size of its source', async () => {
    const source = await sourceXlsx();
    const bytes = await anonymizedXlsx(source);
    await writeOutput('xlsx-t386-compressed.xlsx', bytes);

    const entries = expectCompressed(bytes);
    expect(fileNames(entries)).toEqual(fileNames(rawEntries(source)));
    expect(unpackedTotal(entries)).toBeGreaterThan(source.length * 10);
    // About the size of the source: the folder entries add a few hundred bytes of headers.
    expect(bytes.length).toBeLessThan(source.length * 1.25);
    expect(bytes.length).toBeLessThan(unpackedTotal(entries) / 10);

    await assertNoTrace(bytes, [NAME, MAIL, 'Zbigniew', 'Przykladowy']);
    const out = await reload(bytes);
    expect(await out.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('[PERSON_1]');
    expect(Array.from(await out.file('xl/media/image1.png')!.async('uint8array'))).toEqual(Array.from(picture()));
  });

  it('restored docx: every file entry is DEFLATE, the originals are back, source dates and archive comment are kept', async () => {
    const source = await sourceDocx();
    const anonymized = await anonymizedDocx(source);
    const restored = await restoredDocx(anonymized);
    await writeOutput('docx-t386-restored-compressed.docx', restored);

    const entries = expectCompressed(restored);
    expect(fileNames(entries)).toEqual(fileNames(rawEntries(source)));
    expect(restored.length).toBeLessThan(unpackedTotal(entries) / 10);
    const out = await reload(restored);
    const xml = await out.file('word/document.xml')!.async('string');
    expect(xml).toContain(`the tenant ${NAME} answers at ${MAIL}`);
    expect(xml).not.toContain('[PERSON_1]');

    // The restore direction does not normalise the container: what it did not rewrite keeps its date.
    const again = await readDocx(toFile(await sourceDocx('archive note'), 'source.docx'));
    const direct = await JSZip.loadAsync(await toBytes((await writeRestoredDocxWithReport(again, [])).blob));
    expect(direct.file('word/media/image1.png')!.date.getTime()).toBe(SOURCE_DATE.getTime());
    expect(direct.file('word/styles.xml')!.date.getTime()).toBe(SOURCE_DATE.getTime());
    expect((direct as unknown as { comment: string | null }).comment).toBe('archive note');
  });

  it('bytes after the end of a DEFLATE stream in the source reach no export', async () => {
    const untouched = ['word/styles.xml', 'word/media/image1.png'];
    const planted = withJunkAfterStreams(await sourceDocx(), untouched);
    expect(contains(planted, JUNK)).toBe(true);

    const anonymized = await anonymizedDocx(planted);
    expect(contains(anonymized, JUNK)).toBe(false);
    await assertNoTrace(anonymized, [JUNK, 'Halina', NAME, MAIL]);

    // Restore direction, on the planted file itself and on the anonymized one.
    const direct = await toBytes((await writeRestoredDocxWithReport(await readDocx(toFile(planted, 'planted.docx')), [])).blob);
    expect(contains(direct, JUNK)).toBe(false);
    expect(contains(await restoredDocx(anonymized), JUNK)).toBe(false);

    const sheet = withJunkAfterStreams(await sourceXlsx(), ['xl/styles.xml', 'xl/media/image1.png']);
    expect(contains(sheet, JUNK)).toBe(true);
    const anonymizedSheet = await anonymizedXlsx(sheet);
    expect(contains(anonymizedSheet, JUNK)).toBe(false);
    await assertNoTrace(anonymizedSheet, [JUNK, 'Halina', NAME, MAIL]);
  });

  it('a part with a wrong declared size is refused by every writer, also when no writer reads it', async () => {
    const lie = (source: Uint8Array, name: string): Uint8Array =>
      alter(source, name, (entry) => ({ ...entry, uncompressedSize: entry.uncompressedSize + 1 }));

    const docx = lie(await sourceDocx(), 'word/media/image1.png');
    await expect(anonymizedDocx(docx)).rejects.toThrow(/size mismatch/);
    const extraction = await readDocx(toFile(docx, 'lying.docx'));
    await expect(writeRestoredDocxWithReport(extraction, [])).rejects.toThrow(/size mismatch/);

    const xlsx = lie(await sourceXlsx(), 'xl/media/image1.png');
    await expect(anonymizedXlsx(xlsx)).rejects.toThrow(/size mismatch/);
  });

  it('two exports of the same file are the same bytes', async () => {
    const docx = await sourceDocx();
    expect(Array.from(await anonymizedDocx(docx))).toEqual(Array.from(await anonymizedDocx(docx)));
    const xlsx = await sourceXlsx();
    expect(Array.from(await anonymizedXlsx(xlsx))).toEqual(Array.from(await anonymizedXlsx(xlsx)));
  });

  it('an export read again and exported again stays compressed and keeps its content', async () => {
    const first = await anonymizedDocx(await sourceDocx());
    const extraction = await readDocx(toFile(first, 'first.docx'));
    const second = await toBytes((await writeAnonymizedDocxWithReport(extraction, [], [])).blob);
    expectCompressed(second);
    const a = await reload(first);
    const b = await reload(second);
    expect(Object.keys(b.files)).toEqual(Object.keys(a.files));
    expect(Array.from(await b.file('word/media/image1.png')!.async('uint8array'))).toEqual(Array.from(picture()));
    expect(await b.file('word/document.xml')!.async('string')).toContain('[PERSON_1]');
  });

  it('normalizeZipEntries followed by generatePackageBlob leaves no date, comment or archive comment of the source', async () => {
    const source = new JSZip();
    source.file('a/one.xml', '<one/>', { date: SOURCE_DATE, comment: 'entry note', createFolders: false });
    const zip = await JSZip.loadAsync(await source.generateAsync({ type: 'uint8array', comment: 'archive note' }));
    normalizeZipEntries(zip);
    const bytes = await toBytes(await generatePackageBlob(zip, { mimeType: DOCX_MIME, comment: '' }));
    expect(contains(bytes, 'entry note')).toBe(false);
    expect(contains(bytes, 'archive note')).toBe(false);
    const out = await reload(bytes);
    expect(out.file('a/one.xml')!.date.getTime()).toBe(ZIP_ENTRY_DATE.getTime());
  });
});
