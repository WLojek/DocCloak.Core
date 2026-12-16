// Pages with undecodable text that the OCR fallback must NOT release: in each case the host OCR
// returns less than the page shows, so accepting it would export visible text nobody detected.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, PDFName, StandardFonts, rgb, setTextRenderingMode, TextRenderingMode } from '@cantoo/pdf-lib';
import type { PDFDict, PDFFont, PDFPage } from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { readPdf, writeAnonymizedPdfWithReport } from '../src/pdf/index.ts';
import type { PdfAssetPaths, PdfExtraction, RecognizedLine } from '../src/pdf/index.ts';
import { nodeCanvasFactory } from './helpers/pdf-canvas.ts';
import { buildScanPdf } from './helpers/fixtures/pdf-scan.ts';

const FONTS = join(__dirname, '..', 'fonts', 'liberation');
const ASSETS: PdfAssetPaths = {
  loadFont: async (file) => new Uint8Array(readFileSync(join(FONTS, file))),
  standardFontDataUrl: join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
};
const options = { assets: ASSETS, canvasFactory: await nodeCanvasFactory() };
const liberation = () => new Uint8Array(readFileSync(join(FONTS, 'LiberationSans-Regular.ttf')));

/** Save, then drop /ToUnicode from every composite font: its text renders but cannot be decoded. */
async function withoutToUnicode(doc: PDFDocument): Promise<Uint8Array> {
  const again = await PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false });
  for (const [, obj] of again.context.enumerateIndirectObjects()) {
    const dict = obj as PDFDict;
    if (typeof dict.get === 'function' && dict.get(PDFName.of('Subtype'))?.toString() === '/Type0') dict.delete(PDFName.of('ToUnicode'));
  }
  return again.save({ useObjectStreams: false });
}

/** One 400 x 200 pt page: the title "Client Jan Kowalski" in the undecodable font, plus what `draw` adds. */
async function page(draw: (page: PDFPage, undecodable: PDFFont, readable: PDFFont, doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  const undecodable = await doc.embedFont(liberation(), { subset: false });
  const readable = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([400, 200]);
  p.drawText('Client Jan Kowalski', { x: 40, y: 100, size: 14, font: undecodable });
  draw(p, undecodable, readable, doc);
  return withoutToUnicode(doc);
}

/** The title as an OCR reads it on the page rendered at 300 dpi, and nothing else on the page. */
const TITLE: RecognizedLine = {
  baseline: { x0: 167, y0: 417, x1: 678, y1: 417 },
  words: [['Client', 167, 316], ['Jan', 333, 427], ['Kowalski', 443, 678]].map(([text, x0, x1]) => ({ text: text as string, confidence: 95, bbox: { x0: x0 as number, y0: 375, x1: x1 as number, y1: 418 } })),
};
const onlyTitle = async (_canvas: unknown, region: { x0: number; y0: number }): Promise<RecognizedLine[]> => (region.x0 > 0 || region.y0 > 0 ? [] : [TITLE]);

async function expectBlocked(ex: PdfExtraction): Promise<void> {
  expect(ex.unredactable.map((u) => u.kind)).toEqual(['undecodable-text']);
  await expect(writeAnonymizedPdfWithReport(ex, [], [], options)).rejects.toMatchObject({ code: 'unredactable-parts' });
}

describe.skipIf(!options.canvasFactory)('undecodable pages the OCR fallback must keep blocked', () => {
  it('white text on a coloured band that the OCR did not read', async () => {
    for (const font of ['readable', 'undecodable'] as const) {
      const bytes = await page((p, undecodable, readable) => {
        p.drawRectangle({ x: 30, y: 150, width: 340, height: 34, color: rgb(0.78, 0.78, 0.78) });
        p.drawText('Anna Nowak 85010212342', { x: 40, y: 160, size: 14, font: font === 'readable' ? readable : undecodable, color: rgb(1, 1, 1) });
      });
      await expectBlocked(await readPdf(bytes, { ...options, recognizeText: onlyTitle }));
    }
  });

  it('text shown with a font the page does not declare (pdf.js draws it, the walker has no run for it)', async () => {
    const bytes = await page((p, _u, _r, doc) => {
      p.node.addContentStream(doc.context.register(doc.context.stream('BT /F9 14 Tf 40 160 Td (Anna Nowak 85010212342) Tj ET')));
    });
    await expectBlocked(await readPdf(bytes, { ...options, recognizeText: onlyTitle }));
  });

  it('undecodable text in a tiling pattern', async () => {
    const bytes = await page((p, undecodable, _r, doc) => {
      const ctx = doc.context;
      const pattern = ctx.register(ctx.stream(`BT /F1 14 Tf 10 10 Td ${undecodable.encodeText('Anna Nowak').toString()} Tj ET`, {
        Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 160, 30], XStep: 160, YStep: 30,
        Resources: ctx.obj({ Font: ctx.obj({ F1: undecodable.ref }) }),
      }));
      p.node.Resources()!.set(PDFName.of('Pattern'), ctx.obj({ P1: pattern }));
      p.node.addContentStream(ctx.register(ctx.stream('q /Pattern cs /P1 scn 40 130 320 60 re f Q')));
    });
    await expectBlocked(await readPdf(bytes, { ...options, recognizeText: onlyTitle }));
  });

  it('a scan whose hidden OCR layer is undecodable is held to the same word count as a scan without a layer', async () => {
    const lines = [['Umowa', 'zawarta', 'z', 'Kowalski', 'Jan,', 'Warszawa.'], ['Telefon', 'kontaktowy', '600123456', 'oraz', 'adres', 'domowy.']];
    const scan = await buildScanPdf([{ kind: 'scan', lines, values: ['Kowalski', '600123456'], layer: 'none' }]);
    if (!scan) return;
    const doc = await PDFDocument.load(scan.bytes, { updateMetadata: false });
    doc.registerFontkit(fontkit);
    const font = await doc.embedFont(liberation(), { subset: false });
    const p = doc.getPage(0);
    p.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
    for (const w of scan.words) p.drawText(w.text, { x: w.x0 * 0.48, y: p.getHeight() - (w.y0 + (w.y1 - w.y0) / 1.3) * 0.48, size: 11, font });
    // Two words of twelve, both read with confidence.
    const twoWords = async (): Promise<RecognizedLine[]> => scan.words.slice(0, 2).map((w) => {
      const baseline = (w.y0 + (w.y1 - w.y0) / 1.3) * 2;
      return { baseline: { x0: w.x0 * 2, y0: baseline, x1: w.x1 * 2, y1: baseline }, words: [{ text: w.text, confidence: 95, bbox: { x0: w.x0 * 2, y0: w.y0 * 2, x1: w.x1 * 2, y1: w.y1 * 2 } }] };
    });
    const withLayer = await readPdf(await withoutToUnicode(doc), { ...options, recognizeText: twoWords });
    const withoutLayer = await readPdf(scan.bytes, { ...options, recognizeText: twoWords });
    expect(withoutLayer.unredactable.map((u) => u.kind)).toEqual(['scanned-page']);
    await expectBlocked(withLayer);
  });

  it('a page that stays blocked still reports text its images show', async () => {
    const built = await buildScanPdf([{ kind: 'text', lines: ['Zalacznik do umowy'], image: { lines: [['Pesel', '85010212342', 'numer', 'dowodu', 'ABC123456']], values: ['85010212342'] } }]);
    if (!built) return;
    const doc = await PDFDocument.load(built.bytes, { updateMetadata: false });
    doc.registerFontkit(fontkit);
    doc.getPage(0).drawText('Jan Kowalski', { x: 72, y: 60, size: 12, font: await doc.embedFont(liberation(), { subset: false }) });
    const bytes = await withoutToUnicode(doc);
    for (const recognizeText of [undefined, async () => []]) {
      const ex = await readPdf(bytes, { ...options, recognizeText });
      expect(ex.unredactable.map((u) => u.kind)).toEqual(['undecodable-text']);
      expect(ex.pages[0].ocrMissingLines).toBe(1);
    }
  });
});
