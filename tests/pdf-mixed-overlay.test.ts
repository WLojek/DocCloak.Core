// A scan with an OCR layer that lacks one row, plus visible native text near that row.
// The row must still be found, read by the host OCR and reach the text.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib';
import type { PDFFont, PDFPage } from '@cantoo/pdf-lib';
import { readPdf } from '../src/pdf/index.ts';
import type { PdfAssetPaths } from '../src/pdf/index.ts';
import { nodeCanvasFactory } from './helpers/pdf-canvas.ts';
import { buildScanPdf, SCAN_DPI } from './helpers/fixtures/pdf-scan.ts';

const FONTS = join(__dirname, '..', 'fonts', 'liberation');
const ASSETS: PdfAssetPaths = {
  loadFont: async (file) => new Uint8Array(readFileSync(join(FONTS, file))),
  standardFontDataUrl: join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
};
const LINES = [['Umowa', 'zawarta', 'z', 'firma', 'Przyklad,', 'Warszawa.'], ['Telefon', 'kontaktowy', 'biura', 'w', 'godzinach', 'pracy.']];
const VALUE = '85010212342';
const UNREAD = [['Pesel', 'klienta', VALUE, 'Zenon']];

type Decorate = (page: PDFPage, font: PDFFont, rowBaseline: number, rowLeft: number) => void;

async function read(decorate: Decorate) {
  const factory = await nodeCanvasFactory();
  const scan = await buildScanPdf([{ kind: 'scan', layer: 'alpha', lines: LINES, unreadLines: UNREAD, values: [VALUE] }]);
  if (!scan || !factory) return;
  const doc = await PDFDocument.load(scan.bytes);
  const page = doc.getPage(0);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const unread = scan.words.filter((w) => w.unread);
  const k = SCAN_DPI / 72;
  decorate(page, font, page.getHeight() - unread[0].unread!.baseline / k, unread[0].x0 / k);
  // A host OCR that returns the printed words lying inside the region it is handed (300 dpi pixels).
  const recognizeText = async (_canvas: unknown, region: { x0: number; y0: number; x1: number; y1: number }) => {
    const inside = unread.filter((w) => w.x0 * 2 >= region.x0 && w.x1 * 2 <= region.x1 && w.y0 * 2 >= region.y0 && w.y1 * 2 <= region.y1);
    if (inside.length === 0) return [];
    const baseline = unread[0].unread!.baseline * 2 - region.y0;
    return [{
      baseline: { x0: inside[0].x0 * 2 - region.x0, y0: baseline, x1: inside[inside.length - 1].x1 * 2 - region.x0, y1: baseline },
      words: inside.map((w) => ({ text: w.text, confidence: 90, bbox: { x0: w.x0 * 2 - region.x0, y0: w.y0 * 2 - region.y0, x1: w.x1 * 2 - region.x0, y1: w.y1 * 2 - region.y0 } })),
    }];
  };
  return readPdf(await doc.save(), { assets: ASSETS, canvasFactory: factory, recognizeText });
}

describe('mixed pages: native text does not hide print the OCR layer lacks', () => {
  const cases: Array<[string, Decorate]> = [
    ['a small native footer elsewhere (control)', (page, font) => page.drawText('Strona 1 z 3', { x: 72, y: 40, size: 10, font })],
    ['a 14 pt native line right above the row', (page, font, y, x) => page.drawText('ZALACZNIK NR 1', { x, y: y + 11, size: 14, font })],
    ['a 16 pt native line right below the row', (page, font, y, x) => page.drawText('ZALACZNIK NR 1', { x, y: y - 15, size: 16, font })],
    ['a 24 pt native heading right above the row', (page, font, y, x) => page.drawText('ZALACZNIK NR 1', { x, y: y + 11, size: 24, font })],
    ['a 36 pt native heading right above the row', (page, font, y, x) => page.drawText('ZALACZNIK NR 1', { x, y: y + 11, size: 36, font })],
    ['a semi-transparent 72 pt native watermark across the row', (page, font, y) => page.drawText('DRAFT', { x: 60, y: y - 20, size: 72, font, color: rgb(0.5, 0.5, 0.5), opacity: 0.3 })],
  ];
  it.each(cases)('%s', async (_name, decorate) => {
    const ex = await read(decorate);
    if (!ex) return;
    expect(ex.pages[0]).toMatchObject({ imageOnly: false, ocrText: true });
    expect(ex.plainText).toContain(VALUE);
    // The native words themselves are never read a second time.
    for (const word of ['ZALACZNIK', 'DRAFT', 'Strona']) expect(ex.plainText.split(word).length - 1).toBeLessThanOrEqual(1);
  });
});
