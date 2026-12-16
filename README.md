# @doccloak/core

`@doccloak/core` is the UI-free document anonymization engine of the
[DocCloak](https://github.com/WLojek/DocCloak) ecosystem: local PII detection
(ONNX NER models, regex rules), session state and placeholder mapping,
document parsing (docx, legacy doc, OCR for images), and a transport-agnostic
worker protocol. Everything runs on the consumer's machine; no text ever
leaves the host application.

```sh
npm install @doccloak/core
```

The package ships built ESM plus type declarations and exposes three entry
points:

| Entry | Contents |
| --- | --- |
| `@doccloak/core` | Engine, detection pipeline, providers, regex rules, session/replacement state, model loader, `CoreEnv` contract |
| `@doccloak/core/dom` | DOM-dependent helpers: docx read/write, image-to-canvas OCR (works in DOM-less workers via `OffscreenCanvas` where available) |
| `@doccloak/core/worker-protocol` | `serveEngine` / `connectEngine`: run the engine behind any message port |

## Ecosystem split

| Repository | License | Role |
| --- | --- | --- |
| [DocCloak.Core](https://github.com/WLojek/DocCloak.Core) (this package) | Apache-2.0 | The engine, consumed by every shell |
| [DocCloak](https://github.com/WLojek/DocCloak) (web app) | AGPL-3.0 | Open-source web UI built on `@doccloak/core` |
| DocCloak browser extension | proprietary | Closed-source MV3 extension, also built on `@doccloak/core` |

The engine is permissively licensed (Apache-2.0) so both the AGPL web app and
the proprietary extension can depend on it.

## Models download at runtime

The ONNX detection models are **not bundled** in this package. On first use
the engine downloads them from Hugging Face and stores them in the
`CoreEnv.modelCache` you provide (the browser Cache Storage in the reference
hosts):

| Provider id | Model | Download |
| --- | --- | --- |
| `gliner` | GLiNER PII Small (multi-language, custom labels) | ~83 MB |
| `gliner-base` | GLiNER PII Base (custom labels) | ~197 MB |
| `bardsai` | BardS.ai EU PII v1 (24+ EU languages, 35 PII types) | ~279 MB |
| `bardsai-v2` | BardS.ai EU PII v2 (ModernBERT, 24 EU languages) | ~343 MB |
| `bardsai-v3` | BardS.ai EU PII v3 (ModernBERT, adds dates and URLs) | ~343 MB |
| `bardsai-v3-gpu` | BardS.ai EU PII v3, the unquantized graph on WebGPU (needs WebGPU; about 0.07 s for a 512-token window on an M4 Pro, also in a background tab) | ~1.27 GB |
| `gliner2-pii` | GLiNER2 Privacy Filter, okasi export (custom labels; a 1 MB graph the host serves, see `CoreEnv.assetBaseUrl`) | ~551 MB |
| `gliner2-pii-yethdev` | GLiNER2 Privacy Filter, yethdev export (custom labels) | ~462 MB |
| `openai-pf` | OpenAI Privacy Filter (8 categories, WebGPU only) | ~837 MB (q4f16) or ~945 MB (q4) |

`pickDefaultProvider(hardware)` chooses `gliner` on mobile devices or when
`deviceMemoryGB` is 4 or less, and `bardsai` otherwise. Download progress is
surfaced via `engine.onDownloadProgress(cb)`. Every model and both of its
tokenizer files are fetched from an immutable `resolve/<commit>` URL and
verified against a pinned SHA-256 and byte size; the pins are listed in
[documentation/model-provenance.md](../documentation/model-provenance.md)
of the DocCloak workspace.

To show which models are already on the device and to free the space of one,
`providerFileSets(id)` lists the files each provider downloads,
`isProviderCached(cache, id)` checks them and `removeProviderFromCache(cache, id)`
removes them with their verification markers, keeping files another cached
provider still needs. `cache` is a `ModelCacheIndex` (`has(url)`, `delete(url)`);
on the web, over the Cache Storage bucket:

```ts
const bucket = await caches.open('doccloak-models');
const index = { has: async (url) => (await bucket.match(url)) !== undefined, delete: async (url) => { await bucket.delete(url); } };
if (await isProviderCached(index, 'gliner2-pii-yethdev', { assetBaseUrl })) await removeProviderFromCache(index, 'gliner2-pii-yethdev', { assetBaseUrl });
```

ONNX Runtime also needs its WASM binaries at runtime; point
`CoreEnv.wasm.paths` at wherever your host serves the `onnxruntime-web`
`*.wasm` assets from. Since 0.18.1 serve two pairs from
`node_modules/onnxruntime-web/dist`: `ort-wasm-simd-threaded.wasm` and `.mjs`
(the plain build, loaded by every model that runs on the WASM execution
provider) and `ort-wasm-simd-threaded.asyncify.wasm` and `.mjs` (the WebGPU
build, loaded by `openai-pf` and `bardsai-v3-gpu` only). The split is for
Safari: with the WebGPU build its process held about 6 GB as soon as a
session existed and grew on, with the plain build 1.3 GB.

## API overview

- **Engine** - `createEngine(env, initialSettings?, options?)` returns a
  `DocCloakEngine`: `detect(text, signal?, onProgress?)` (an aborted
  `signal` stops the model at the next inference chunk and rejects with
  `DetectionAbortedError`; over the worker protocol the client sends
  `cancelDetect` and rejects once the host has stopped), `preload()`,
  `switchProvider(id)`, `getSettings()` / `updateSettings(patch)`,
  `onDownloadProgress` / `onDetectionProgress`, `release()`. Settings persist
  through `env.kv`. `options.autoLoad` (default `true`) lets `detect()`
  download and initialise the model on its own; with `autoLoad: false` the
  engine never downloads implicitly: `detect()` before a completed
  `preload()` (or `switchProvider()`) rejects with `ModelNotLoadedError`
  (a preload still in flight is awaited). Use `false` when model downloads
  are gated behind user consent and call `preload()` from the consent flow.
- **Detection pipeline** - `detectEntities`, `detectWithRegex`,
  `resolveOverlaps`, `filterFalsePositives`, `propagateEntities` for hosts
  that compose their own flow; `ALL_REGEX_RULES` and `REGEX_REGIONS` describe
  the built-in regex rule set (universal + per-country rules).
- **Session state** - `AnonymizationSession` maps detected entities to stable
  placeholders (labeled, blanked or surrogate) and back. In surrogate mode
  `registerDocumentValues(valuesOrEntities)` tells the session which values
  occur in the document so no surrogate ever equals a real value from it
  (`anonymizeText` does this automatically); `getAmbiguousValues()` lists the
  values whose person-variant match was a tie and therefore got a new
  placeholder instead of being merged with an existing person. `deanonymize(text)`
  writes the originals back; `restoreSpans(text)` gives the same restores as
  spans over the text (for writers that apply them to a document's text
  nodes) and `unresolvedTokens(text)` lists the placeholder-like tokens it
  could not restore.
- **Documents** (`/dom`) - `readDocx` / `writeAnonymizedDocx` /
  `writeAnonymizedDocxWithReport`, `writeRestoredDocx` /
  `writeRestoredDocxWithReport` (originals back into a pseudonymized docx,
  see below), `readXlsx` / `writeAnonymizedXlsx`,
  `analyzeOfficeFile` / `redactOfficeFile`, legacy `.doc` support on the main
  entry (`readDocText`, `writeAnonymizedDoc`, `inspectDoc`), OCR helpers
  (`loadImageToCanvas`, `recognizeCanvas`, `renderRedactedImage`) built on
  tesseract.js. See "Document API: refusals, warnings and consent" below for
  the error and result shapes.
- **Worker protocol** (`/worker-protocol`) - `serveEngine(engine, port)` on
  the side that owns the engine, `connectEngine(port)` on the UI side.
  `PortLike` is satisfied by thin wrappers over `Worker`, `MessagePort` or
  `chrome.runtime.Port`.
- **Model loader** - `fetchModelBlob` / `evictModelFromCache` implement
  cache-first model downloads with progress, resume, retry and SHA-256
  verification (`ModelIntegrityError` on a mismatch; the entry is evicted).
  Verified cache entries carry a marker `${sha256}:${size}` bound to the blob
  size, so a cache hit whose size changed is re-hashed instead of trusted.
  Each provider also pins its two tokenizer files (`GLINER_TOKENIZER_FILES`,
  `GLINER_BASE_TOKENIZER_FILES`, `BARDSAI_TOKENIZER_FILES`: immutable
  `resolve/<commit>` URL, sha256, size); `loadPinnedTokenizer` fetches them
  through the same path and hands the parsed JSON to `env.buildTokenizer`.

### Document API: refusals, warnings and consent

The readers and writers fail closed: a file the engine cannot redact
completely is refused with a typed error, or reported so the host can ask the
user, never exported under a false "redacted" label.

**`UnsupportedDocumentError`** (main entry and `/dom`) carries a stable
`code` and a `details: string[]` list for diagnostics. Map `code` to your own
localized message with a one-line remedy:

| `code` | Thrown by | Meaning | Remedy to show |
| --- | --- | --- | --- |
| `'unrecognized-namespace'` | `readDocx`, `readXlsx` | The main part uses an XML namespace the reader does not know (neither the transitional nor the strict OOXML set), so text could be missed | Open in Word/Excel and save again as .docx/.xlsx |
| `'invalid-package'` | `readDocx`, `readXlsx` | The zip or a required XML part cannot be parsed | Same |
| `'too-large'` | `readDocx`, `readXlsx` | The unpacked size of the package exceeds 200 MB (zip-bomb and memory guard) | Split the document |
| `'unredactable-parts'` | `writeAnonymizedDocx*`, `writeAnonymizedXlsx*`, `redactOfficeFile` | The package contains parts whose content cannot be redacted and the host did not pass `allowUnredactable: true` | Ask the user (see below) |
| `'fast-saved'` | `readDocText`, `writeAnonymizedDoc` | Legacy .doc saved incrementally: deleted text lives outside the piece table where no detector sees it | Open in Word, Save As (or save as .docx) |
| `'encrypted'` | `readDocText`, `writeAnonymizedDoc` | Legacy .doc is encrypted or XOR-obfuscated | Remove the password |

**Extraction results.** `readDocx` and `readXlsx` return, next to
`plainText` and the offset mappings:

- `unredactable: UnredactablePart[]` - parts the writer cannot redact, each
  with `part` (zip path), `kind` (`'embedded-object' | 'macros' |
  'html-chunk' | 'external-data' | 'printer-settings' | 'unknown'`) and a
  human `label` ("embedded Excel sheet"). The reader never throws for these;
  the writer refuses with `'unredactable-parts'` unless the host passes
  `{ allowUnredactable: true }`, in which case those parts are copied
  verbatim and one warning per part is returned. Only pass it after the user
  has been told which parts stay unchanged (informed consent); a host that
  does not ask keeps the fail-closed default. Layer zero still scrubs every
  known value from the XML parts of the package either way.
- `warnings: string[]` - parts that could not be parsed and were therefore
  skipped by the layer-zero scrub, and similar non-fatal findings (a sheet
  name containing an entity, for example). Show them to the user.
- `empty: boolean` - the document contains no text units at all; show
  "nothing to redact" instead of exporting.

**Write results.** `writeAnonymizedDocxWithReport` /
`writeAnonymizedXlsxWithReport` return `{ blob, warnings }`; the plain
`writeAnonymizedDocx` / `writeAnonymizedXlsx` return the `Blob` only.

**One-call path.** `analyzeOfficeFile(file, detect)` reads the package,
runs your detector and exposes `unredactable[]` and `warnings[]` next to the
entities. `redactOfficeFile(file, analysis, session, options)` applies the
session's replacements and writes the file:

- `options.onMismatch` (`'throw' | 'drop'`, default `'throw'`) decides what
  happens when an entity of the analysis no longer matches the text at its
  offsets (the document was re-read or edited in between): `'throw'` rejects
  with `StaleAnalysisError`, which lists the stale entities, so a stale
  analysis never yields a leaking "success"; `'drop'` skips those entities
  and reports them in `result.warnings`. `isStaleAnalysisError(err)` works
  across realms.
- `options.allowUnredactable` (default `false`) is required to export a file
  with embedded objects, macros, HTML chunks, external data or printer
  settings; `result.warnings` then names each part copied verbatim.

All of these are exported from `@doccloak/core/dom`.

**Legacy .doc.** `inspectDoc(buffer)` returns `{ encrypted, fastSaved,
streams: { data, objectPool, macros } }` without throwing, so a host can show
the same consent card for a .doc whose `ObjectPool` (embedded objects) or
`Macros` (VBA) storage will be copied unchanged.

### Restoring originals in a docx

A pseudonymized docx that an assistant edited can get its originals back in
place, formatting kept:

```ts
const extraction = await readDocx(editedFile);
const spans = session.restoreSpans(extraction.plainText);
const left = session.unresolvedTokens(extraction.plainText); // e.g. ['[PERSON_9]']
const blob = await writeRestoredDocx(extraction, spans);
```

The session is the one that produced the placeholders (or one rebuilt with
`AnonymizationSession.deserialize`). A placeholder split across runs is
restored once, into the first run; mangled tokens (`[person_1]`, `PERSON_1`)
are restored when they identify one key; unknown tokens stay as written and
are listed by `unresolvedTokens`, including a token of a built-in type the
map does not hold at all (`[COMPANY_1]` when no company was pseudonymized).
No clean-up step runs on this path, and
what the anonymizer removed on purpose (author metadata, picture
descriptions, mailto targets) is not brought back. Grammar is not adjusted:
the original is written as it was mapped. A value that ran across a
paragraph or line break (one placeholder for the end of a paragraph and the
start of the next) is written back as one piece where its placeholder
stands.

The spans cover the text `readDocx` mapped. Labels also sit outside it: in
the document properties (title, subject, keywords, description, custom
properties) and in the targets of links, where the anonymizer's scrub wrote
them or an assistant did (`mailto:[EMAIL_2]`). Pass `restoreText` to restore
those too, and use the reporting variant to see what is in them afterwards:

```ts
const { blob, outsideText } = await writeRestoredDocxWithReport(extraction, spans, {
  restoreText: (text) => session.deanonymize(text),
});
const leftOutside = session.unresolvedTokens(outsideText.join('\n'));
```

`outsideText` lists the property texts and the external link targets as they
are after the restore (link targets percent-decoded, so a label in one reads
as written); without `restoreText` nothing outside the text is changed and
the list shows the labels that are there. A value restored inside a URL is
percent-encoded the way the anonymizer encodes one; in a `mailto:` target
the address keeps its `@`. `writeRestoredDocx(extraction, spans, options)`
takes the same option and returns the `Blob` only; with two arguments it
writes the file exactly as before. Labels in attributes of the document
parts (the items of a drop-down, WordArt text) are not restored.

## PDF: redaction that keeps the text layer

`@doccloak/core/pdf` redacts PDFs without rasterizing them. The glyphs of a
detected value are cut out of the content stream; the placeholder is written
back as real text, in the document's own font whenever that font can show it
(every character must map to a code whose glyph is proven present), else in
a metrics-compatible Liberation face (Sans/Serif/Mono, matched by the font's
style flags and name) embedded as a subset. Everything else on the page
stays live text.

```ts
import { readPdf, writeAnonymizedPdfWithReport } from '@doccloak/core/pdf';

const assets = {
  pdfjsWorkerUrl: '/pdf/pdf.worker.mjs',       // node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs
  cMapUrl: '/pdf/cmaps/',                       // node_modules/pdfjs-dist/cmaps/
  standardFontDataUrl: '/pdf/standard_fonts/',  // node_modules/pdfjs-dist/standard_fonts/
  fontsUrl: '/pdf/fonts/',                      // node_modules/@doccloak/core/fonts/liberation/
};
const extraction = await readPdf(file, { assets });     // extraction.plainText -> detect
const entities = await engine.detect(extraction.plainText);
const replacements = entities.map((e) => ({ start: e.start, end: e.end, replacement: session.anonymize(e.value, e.type) }));
const { blob, warnings, removed, rasterizedPages, scanPages } = await writeAnonymizedPdfWithReport(
  extraction, replacements, session.getEntries(), { assets },
);
```

Or go through `redactOfficeFile(file, { session, detect, pdf: { assets } })`,
which now accepts `.pdf` next to `.docx` and `.xlsx`.

**Placeholder fitting.** A placeholder rarely has the width of what it
replaces. The writer keeps the original size when the placeholder fits the
gap. Otherwise it first moves the rest of the line right, as far as the next
column and the page's text edge (the farthest line end on the page, a proxy
for the right margin) allow; only what still does not fit is shrunk down to
75 % of the size, then condensed down to 80 % of its width (`Tz`), so a
short word on a left-aligned line gets a full-size placeholder and a line
that already reaches the margin (right-aligned, justified, a table cell)
gets a smaller one (`fit` option: `minSizeRatio`, `minHorizontalScale`,
`allowOverflow`). The page's text edge is a hard limit (Chrome and Word clip
their content boxes, so text pushed past the margin would be cut); against
it, as against a column, the placeholder gives up its floors (never below
4 pt). Of a value wrapped over several lines, the widest part carries the
placeholder and the other parts are excised, so "ul." at a line end never
has to hold "[ADDRESS_1]". A placeholder narrower than the gap closes the slack, so
"[PERSON_1], PESEL [ID_1], ..." reads without holes. Text on other lines and
text separated by a tab-sized gap on the same line never moves. Every other
occurrence of a session value is redacted too (layer zero, as for docx),
matched with whitespace, soft hyphens and ligatures ignored: a name wrapped
over a line end gets its placeholder on the first line, and the next line
closes up over the removed part.

**Safety.** Every show after an edited one in the same positioning scope is
re-anchored with an absolute text matrix computed from the original
geometry, so the surviving glyphs cannot encode what was removed. Text in
form XObjects, tiling pattern cells and soft-mask groups is walked too, and
glyphs are read in baseline order whatever the content order. Two
independent extractors read every page (our decoder and pdf.js): a page
whose text differs, or whose fonts cannot be read safely (CJK predefined
CMaps, unreadable ToUnicode, vertical writing, unparsable content), is rasterized
when it carries a redaction and blacked out in the pixels; such pages are
listed in `rasterizedPages`. After writing, the output is re-read by both
extractors and byte-scanned (every decoded stream and string, UTF-8, Latin-1,
UTF-16 BE/LE, plus the removed code sequences); any trace throws
`PdfVerifyError` and nothing is exported.

**What is removed.** The output is rebuilt as a fresh single-revision file:
document properties (`/Info`), XMP, bookmarks, interactive forms,
annotations (comments, links, widgets), attachments, JavaScript, named
destinations, page labels and the tagged-PDF structure tree are dropped and
listed in `removed`; the input's incremental-update history cannot survive.
ToUnicode maps of edited fonts are trimmed to the codes still used,
`ActualText`/`Alt` marked-content properties are stripped, dates are set to
2000-01-01 and the producer to `DocCloak`. Optional-content (layer)
configuration is dropped as well, so content of hidden layers becomes
visible (it is redacted like everything else).

**Scanned pages with an OCR text layer.** A scan with OCR shows a picture;
its text layer is invisible (render mode 3, fully transparent paint through
an ExtGState `/ca 0`, or text painted under the picture). Editing that layer
alone would leave every value visible in the picture, so the reader marks
such text (`GlyphRun.ocr`, `PdfPageInfo.ocrText`) and the writer renders a
page whose OCR text holds a redacted value at the scan's own resolution (at
least `rasterDpi`, at most 300 dpi) and paints the value over in the
picture: a cover in the paper colour, grown along the line to where the
value's ink really ends (OCR letters rarely have the scan's widths), and the
placeholder label in its place, on the value's baseline, sized from the
value's ink and fitted to the value's width, taking blank paper beside a
short value first (then squeezed, then shrunk). The
page is exported as a lossless image (gray for a gray scan) with an invisible
text layer holding its text, the placeholders in place of the values, so it
stays searchable, and listed in `scanPages`. Pages of the same file without any text are
not touched. Text the OCR layer does not have (a table or a stamp the OCR
could not read) cannot be found, so it stays in the picture: `readPdf`
renders each scan page with OCR text at 100 dpi, looks for rows of
letter-sized ink no OCR glyph covers and reports them in
`PdfPageInfo.ocrMissingLines` and `warnings` (`checkOcrCoverage: false` turns
the check off; Node hosts pass a `canvasFactory`, without one it is skipped).
A host with OCR passes `recognizeText(canvas, region)` (the web app hands in
Tesseract through `recognizeCanvasLines` from `@doccloak/core/dom`): the
words it reads there join the page as OCR text (`ocrReadWords`), and their
values are found and painted over like the rest.

**Each page by what it holds.** With a host OCR, a page that is only a
picture (no text layer at all) is read whole with Tesseract's automatic
segmentation. With fewer than three words read at 30 % confidence or more
the page stays as it is; otherwise every word read is kept, the unsure ones
too (`PdfPageInfo.ocrWholePage` gives the count).
On undecodable pages, one or two words suffice if one scores at least 90%.
OCR must reproduce all visible, readable native text at its original position.
It must also cover visible glyphs the font cannot decode. DocCloak retries
missed regions once and keeps the page blocked if any remain uncovered.
Recovered pages are exported as searchable scans even without edits.
A page read this way is handled as a scan with an OCR layer, so a file can
mix vector text pages, OCR scans and pictures, each redacted its own way. Text
pages with images get the same coverage check, with the page's own glyphs
counted as covered: text that only an image shows is read, and a text page
with a value in an image is exported painted, like a scan; without such a
value it stays vector text. `ocrImagePages: false` turns the whole-page
reading off, and `onOcrProgress(done, total)` reports the pages read.

**Several pages at a time.** `ocrConcurrency` (default 1) is how many pages
`readPdf` renders and hands to `recognizeText` at the same time; the result
is the same as one page after another. `recognizeCanvasLines` reads with up
to `workers` Tesseract workers (default 1), one region each, and keeps them
until `releaseOcrWorker()`; give both the same number:

```ts
const workers = 4;
const extraction = await readPdf(file, {
  ocrConcurrency: workers,
  // cropTo: the region copied to a canvas of its own (the lines come back relative to it)
  recognizeText: (canvas, region, dpi) => recognizeCanvasLines(cropTo(canvas, region), 'fr', assets, dpi, { workers }),
});
await releaseOcrWorker();
```

Each page in flight costs a 300 dpi render and Tesseract's working memory
(about 0.25 GB at peak in Chrome). Measured in Chrome on a 17-page scan,
1, 2, 4, 6 and 8 pages at a time took 51, 27, 14, 12 and 9 s. The web app
uses one worker per core but one: six at most with 8 GB of memory or more,
four when the browser does not report its memory, two on phones and tablets.

**Edits by hand: pages left out, areas hidden.** What no detector finds (a
signature, a handwritten name, a stamp, a page the OCR could not read) the
user takes out by hand. The host shows the pages, the user removes pages and
draws rectangles, and the extraction carries the result:

```ts
import { readPdf, openPdfPreview, pixelRectToUserRect, applyPdfEdits, mapKeptRange, writeAnonymizedPdfWithReport } from '@doccloak/core/pdf';

let extraction = await readPdf(file, { assets });
const preview = await openPdfPreview(extraction);            // pdf.js opened once
const { width, height } = await preview.pageSize(3);         // as shown, in points: lay out before rendering
const view = await preview.render(3, 2);                     // one page, when it is shown (scale 1 = 72 dpi)
// the user drags a rectangle on view.canvas (pixels, origin top-left):
const rect = pixelRectToUserRect(view.transform, { x0, y0, x1, y1 });

const edited = applyPdfEdits(extraction, { removedPages: [5], regions: [{ page: 3, rect }] });
if (edited.addedText) entities = await engine.detect(edited.extraction.plainText);
else entities = entities.flatMap((e) => {                     // nothing new: keep what still stands
  const at = mapKeptRange(edited.kept, e.start, e.end);
  return at ? [{ ...e, ...at }] : [];
});
extraction = edited.extraction;                               // plainText without the page and the area
await preview.close();
const { blob, removedPages, regionPages } = await writeAnonymizedPdfWithReport(extraction, replacements, session.getEntries(), { assets });
```

`applyPdfEdits(extraction, edits)` takes the FULL set of edits each time (it
replaces the set before; `{}` gives back the extraction as read) and reads
nothing again: no pdf.js, no OCR. Page indexes are those of the file as
read; a removed page stays in `pages` with `removed: true` and an empty text
range, so a page view can still list it. Rectangles are in the page's user
space (points, origin bottom-left, the space of `Glyph.x` / `Glyph.y`);
`pixelRectToUserRect` / `userRectToPixelRect` convert through
`RenderedPage.transform`, /Rotate and crop box included. The preview renders
the pages as the file has them (without annotations, which the writer drops
anyway); the host draws its own marks over them.

A hidden area takes every glyph whose box it touches out of the text: of an
OCR layer the whole word (the layer knows where a word is, not its letters),
of real text the letters touched, the rest of the word stays. Such a letter
is also painted over whole (`covered` lists those boxes for the page view):
a letter half under a rectangle would otherwise stay readable in the picture
while no detector could see it. Where text taken out stood between two
words, one space stays, so they do not read as one.

The writer leaves removed pages out (`removedPages`) and exports a page with
a hidden area as a picture, like a scan (`regionPages`, and `scanPages`, or
`rasterizedPages` when its text cannot be edited safely): the rectangles and
the letters they touch are black in the pixels, detected values are painted
over with their placeholders, and the remaining text stays as an invisible
layer written in shows that end where a hidden area begins. Many files keep
one resource dictionary for all pages, so a copied page would bring the scan
of a removed page along as an object nothing draws: whenever a page is not
copied as it is (left out, or painted over), the copied pages keep only the
resources their content names. Then the output is
checked, and `PdfVerifyError` is thrown unless: it has as many pages as were
kept; its text holds no run of 8 characters of a removed page that the kept
pages do not hold themselves; no stream of the input that only pages left
out use is in it (by fingerprint: their pictures, forms, fonts); every page
exported for a hidden area is one image plus invisible text; every hidden
area renders black (2 px in from its edges at 144 dpi) and no text of the
output lies in it. The writer applies the edits to its own fresh reading of
the bytes and refuses a text that differs (`StalePdfExtractionError`), as
without edits. A file without edits is written exactly as before.

Limits: text inside a tiling pattern or a soft mask has no place on the
page, so a hidden area does not take it out of the text (the reader warns;
the pixels are black all the same); a page hostile to a viewer cannot be
rasterized, so an area on it is refused; a picture page is larger than the
vector page it replaces (300 dpi for text pages).

**Refusals.** Encrypted files (`'encrypted'`, pass `password`), files over
50 MB or 500 pages (`'too-large'`), non-PDF bytes (`'invalid-package'`).
Pages that remain unreadable after any available OCR are listed in
`unredactable` (`'scanned-page'` or `'undecodable-text'`). Exporting them
as they are requires `allowUnredactable`. A file whose pages hold no text at all reads as
`empty`.

## What is removed or normalised in Office packages

Independently of what was detected, every exported .docx / .xlsx has:

- **Removed:** `cp:revision`, `cp:version`; every `w:rsid*` attribute in the
  content parts and `w:rsids` in `word/settings.xml`; the thumbnail
  (`docProps/thumbnail.*` with its relationship and content-type override);
  the attached template, mail-merge settings and document variables
  (`w:docVars`) in `word/settings.xml`; hyperlink tooltips; content-control
  tags without a data binding; alt text and titles of pictures and shapes
  in a document (`descr` / `title`, and `alt` / `title` / `o:title` of
  legacy VML shapes); `c:externalData` links in charts (the chart keeps its
  cached data).
- **Blanked:** `creator`, `lastModifiedBy`, `title`, `subject`,
  `description`, `keywords`, `category`, `contentStatus`, `identifier`
  (`docProps/core.xml`); `Company`, `Manager`, `HyperlinkBase`, `Template`
  and every heading / sheet / defined-name title in `TitlesOfParts` and
  `HeadingPairs` (`docProps/app.xml`); custom property values (names kept,
  `docProps/custom.xml`); the comment-author registry (`word/people.xml`)
  and `w:author` / `w:initials` on comments and tracked changes.
- **Normalised:** `dcterms:created`, `dcterms:modified` and `cp:lastPrinted`
  to `2000-01-01T00:00:00Z`; `w:date` on comments, insertions, deletions and
  property-change records to `2000-01-01T00:00:00Z` (the only visible
  effect: comment and revision dates in the downloaded file); page, word,
  character, line and paragraph counts and `TotalTime` to 0; every ZIP entry
  dated `1980-01-01` with entry and archive comments removed, so the output
  no longer reveals which parts were touched; `mailto:` relationship targets
  replaced by `mailto:redacted@example.invalid`.
- **Layer zero:** every value of the session (with its variants and name
  tokens of 4+ characters) is scrubbed from the text nodes and attribute
  values of every XML, `.rels` and `.vml` part of the package (charts,
  diagrams, customXml, glossary, docProps, pivot caches), never touching
  element names, `[Content_Types].xml`, relationship `Type`s, ids, schema
  names (`uri`) or numeric layout attributes. In the parts the readers map
  (document body, headers, notes, worksheets, comments, drawings) the mapped
  text is left to the positional replacements, so a place the user kept
  visible stays visible; everything else in those parts is scrubbed by
  value: attribute values (alt text, validation prompts, filter criteria,
  drop-down items) and text the reader does not map (data validation and
  conditional format formulas). There an attribute value that is one word
  is replaced only as a whole (`bottomLeft` keeps its Otto), and in a
  formula a value is replaced inside string literals, never in a function
  name.

## Known limits

**PDF**

- The width of a redacted region stays observable: the placeholder (or the
  closed slack) tells how wide the original text was. This is inherent to
  every layout-preserving redaction; only rasterizing or re-typesetting the
  paragraph would hide it.
- Subset fonts keep their glyph repertoire (which characters occurred
  somewhere in the document), not the removed text.
- Pages with predefined CJK CMaps, unreadable ToUnicode maps, vertical
  writing or text our decoder cannot confirm against pdf.js are rasterized
  when they carry a redaction (their text layer is gone on that page).
  Type3 fonts are edited like other simple fonts (their text comes from the
  encoding names); a placeholder is never drawn with a Type3 font unless the
  font itself showed every character of it. Digital signatures are
  invalidated by any change.
- Images are copied unchanged. Without a host OCR, text inside pictures is
  not OCR-scanned; with one, see "Each page by what it holds" above.
- Forms, annotations, bookmarks and attachments are dropped, not redacted.
- Right-to-left text: pdf.js reports it in visual order, so the cross-check
  compares the characters of such pages as a set; detection runs on our
  logical-order text.
- Placeholders are set in the document's font or a Liberation face: a
  placeholder character neither can show (CJK, emoji) is written as `?`
  and reported in `warnings`.
- A page whose text only pdf.js can read, and only as glyph ids, controls or
  replacement characters (fonts without a usable encoding or ToUnicode), is
  reported as unredactable: no detector could find a value in it.
- Limits: 50 MB, 500 pages, 1.5 million glyphs (`maxBytes`, `maxPages`,
  `maxGlyphs`), 32 MB of decoded content and 20 000 form draws per page.
  Memory: the glyph model of the whole file is held during write and verify
  (a 200-page text-heavy file peaks around 0.8 GB of heap in Node).
- A page whose content would make a viewer work forever (an exponential
  chain of form XObjects, a decompression bomb) is never handed to pdf.js and
  cannot be rasterized; pdf.js page operations time out after 60 s where it
  runs in a worker (in Node's fake worker a hostile file can still block).

**Office packages (.docx, .xlsx)**

- Images inside documents (`media/*`) are copied unchanged; text in pictures
  is not OCR-scanned. Hosts can run the OCR helpers on extracted images.
- Embedded objects (`embeddings/*`), VBA projects, `altChunk` HTML fragments,
  external data connections, external links and printer settings cannot be
  redacted. They are reported in `extraction.unredactable` and exported
  verbatim only with `allowUnredactable: true` (see above). Removing them
  (instead of copying them) is planned for a later release (T199), gated on
  the real-file corpus (T196); 0.13.0 keeps the report-and-ask behaviour.
- Spreadsheets: text cells, comments, headers and footers, text boxes and
  chart texts are read; so are cells shown as dates (as `YYYY-MM-DD`) and
  integers of seven or more digits. Other numbers (amounts, counts, short
  codes) stay out of the text and are never replaced; `extraction.stats`
  counts each kind and `extraction.uncheckedCells` lists the cells left out
  (sheet, address, value; the first 200), so a host can show what stays
  readable in the exported workbook. Sheet names, defined names, table column names, data
  validation lists and prompts, AutoFilter criteria, conditional format
  formulas, alt text of shapes and pivot caches are not read as text: a
  value detected elsewhere is replaced there too (by value), a value that
  occurs only there stays. A filter whose criterion was replaced no longer
  matches its rows until it is applied again. A sheet whose name holds a replaced value is renamed to a
  valid name (`PERSON_1`) and the references to it follow
  (`result.renamedSheets`). A replaced number or date cell becomes text, so
  a formula that used it shows an error (T176).
- A bookmark rename keeps the identifier valid (`PERSON_1`, never
  `[PERSON_1]`); field instructions are replaced only inside their quoted
  arguments and bookmark tokens.

**Legacy .doc**

`writeAnonymizedDoc(buffer, replacements, valueReplacements?)` rewrites the
piece table for main-text replacements, overwrites subdocument ranges in
place, space-fills the OLE property sets and the Table string tables
(`SttbfAssoc`, `SttbfRMark`, `GrpXstAtnOwners`, `SttbfBkmk`, `SttbSavedBy`,
`AutosaveSource`) and then destroys every remaining byte occurrence of each
original value (the value, its whitespace tokens of 4+ characters, any case)
without moving a single structure: `WordDocument` and `Data` are scanned as
UTF-16LE, `Table` as UTF-16LE and cp1252. What it does not do:

- **Fast-saved files are refused** (`code: 'fast-saved'`; `fComplex`, or
  `cQuickSaves > 0` on Word 97 files). Deleted text of an incremental save
  lives outside the piece table, so detection never sees it. Ask the user to
  open the file in Word and Save As (or save as .docx).
- **Encrypted or XOR-obfuscated files are refused** (`code: 'encrypted'`).
- **cp1252 remnants in `Data` and `WordDocument` are not searched.** Hyperlink
  field data and OLE previews store text as UTF-16; a cp1252 search would hit
  bytes inside embedded pictures and corrupt them.
- **`ObjectPool/*` (embedded OLE objects), `Macros/*` (VBA) and `\x01CompObj`
  are copied through unchanged.** Call `inspectDoc(buffer)` and warn when
  `streams.objectPool` or `streams.macros` is `true`.
- A token that also occurs inside a replacement (for example `Person` in
  `[PERSON_1]`) is not scrubbed on its own so placeholders survive; the full
  original value always is.

**Detection and restore**

- No model catches every name; hosts should keep a review step and let users
  add manual entities or dictionary terms.
- Regex rules run per line since 0.12.0 (except rules flagged `multiline`),
  so a pattern split across a line break (postal code on one line, city on
  the next) is not matched as one entity.
- Surrogate mode preserves structure by design: name token count, gender and
  locale; the phone country prefix; the date format and a constant per-session
  day shift (so one known date reveals the shift for all dates); the IBAN
  country and letter positions; the email shape. Surrogate restore matches
  by value and is best-effort; placeholder mode is exact.

## Host integration: CoreEnv

The engine never touches `localStorage`, Cache Storage, `navigator` or
`import.meta` directly. Every host supplies a `CoreEnv` describing how the
engine talks to the outside world:

```ts
interface CoreEnv {
  kv: KVStore;                    // async string KV for settings persistence
  modelCache: BlobCache;          // blob cache for downloaded model + tokenizer files
  fetch: typeof fetch;            // injectable for tests/proxies
  wasm: { paths: string; numThreads?: number };  // onnxruntime-web asset location
  buildTokenizer?(tokenizerJson: unknown, tokenizerConfig: unknown): unknown | Promise<unknown>;
  /** @deprecated since 0.12.0, removal planned for a later release; used only when buildTokenizer is absent */
  loadTokenizer?(hfModelId: string): Promise<unknown>;
  hardware?: HardwareHints;       // deviceMemoryGB / isMobile, feeds provider default
  persistStorage?: () => Promise<boolean>;  // e.g. navigator.storage.persist()
}
```

`memoryKV()` and `memoryBlobCache()` provide in-memory implementations for
tests and short-lived Node processes.

### buildTokenizer

Core downloads the tokenizer files itself. Every provider pins
`tokenizer.json` and `tokenizer_config.json` at the same immutable commit as
its ONNX model, with a SHA-256 and byte size, and fetches them through
`fetchModelBlob` (resume, retry, `modelCache`, verification marker,
`ModelIntegrityError`). The host only turns the two verified, parsed objects
into a tokenizer instance:

```ts
import { PreTrainedTokenizer } from '@huggingface/transformers';

buildTokenizer: (tokenizerJson, tokenizerConfig) =>
  new PreTrainedTokenizer(tokenizerJson as never, tokenizerConfig as never),
```

Pick the class from `tokenizerConfig.tokenizer_class` if your library needs
a specific subclass (`PreTrainedTokenizerFast` for GLiNER PII Small,
`DebertaV2Tokenizer` for GLiNER PII Base, `XLMRobertaTokenizer` for BardS.ai);
`PreTrainedTokenizer` handles all three in `@huggingface/transformers`.
With `buildTokenizer` the host never contacts the network for tokenizers, a
warm `modelCache` works offline, and the only URLs fetched on a cold start
are the three pinned `resolve/<commit>/...` files of the active provider.

`loadTokenizer(hfModelId)` (0.11 and earlier) is still honoured in 0.13.0
when `buildTokenizer` is absent, with a one-time deprecation warning. It
lets the host library probe the mutable `resolve/main` branch and keep an
unverified second cache, so migrate now: the removal is planned for a later release,
where `buildTokenizer` becomes required.

### autoLoad and ModelNotLoadedError

```ts
import { createEngine, ModelNotLoadedError } from '@doccloak/core';

const engine = createEngine(env, undefined, { autoLoad: false });
try {
  await engine.detect(text);
} catch (err) {
  if (err instanceof ModelNotLoadedError) {
    // ask the user for consent, then:
    await engine.preload();
  }
}
```

With `autoLoad: false` no code path of the engine downloads a model unless
the host calls `preload()` or `switchProvider()`; `ModelNotLoadedError`
carries the `providerId` that needs loading. The default (`autoLoad: true`)
keeps the 0.11 behaviour where `detect()` loads on demand.

### Web app quickstart

```ts
import { createEngine, type CoreEnv } from '@doccloak/core';
import { PreTrainedTokenizer } from '@huggingface/transformers';

const env: CoreEnv = {
  kv: {
    async get(k) { return localStorage.getItem(k); },
    async set(k, v) { localStorage.setItem(k, v); },
    async remove(k) { localStorage.removeItem(k); },
  },
  modelCache: {
    async match(url) { return (await caches.open('models')).match(url).then((r) => r?.blob()); },
    async put(url, blob) {
      try { await (await caches.open('models')).put(url, new Response(blob)); return true; }
      catch { return false; }  // quota refused: engine falls back to no cache
    },
    async delete(url) { await (await caches.open('models')).delete(url); },
  },
  fetch: (...args) => fetch(...args),
  wasm: { paths: '/', numThreads: 1 },  // serve onnxruntime-web *.wasm under /
  buildTokenizer: (json, config) => new PreTrainedTokenizer(json as never, config as never),
  hardware: { isMobile: /Mobile/i.test(navigator.userAgent) },
};

const engine = createEngine(env);
await engine.ready;
const entities = await engine.detect('John Smith lives in Warsaw.');
```

In practice the web app runs the engine inside a Web Worker and talks to it
through the worker protocol:

```ts
// detection.worker.ts (worker side)
import { createEngine } from '@doccloak/core';
import { serveEngine, type PortLike } from '@doccloak/core/worker-protocol';

const port: PortLike = {
  postMessage: (msg) => self.postMessage(msg),
  onMessage: (cb) => {
    const h = (e: MessageEvent) => void cb(e.data);
    self.addEventListener('message', h);
    return () => self.removeEventListener('message', h);
  },
};
serveEngine(createEngine(env), port);

// main thread (client side)
import { connectEngine } from '@doccloak/core/worker-protocol';
const worker = new Worker(new URL('./detection.worker.ts', import.meta.url), { type: 'module' });
const engine = connectEngine({
  postMessage: (msg) => worker.postMessage(msg),
  onMessage: (cb) => {
    const h = (e: MessageEvent) => void cb(e.data);
    worker.addEventListener('message', h);
    return () => worker.removeEventListener('message', h);
  },
});
```

### Browser extension (MV3) quickstart

An extension host is the same wiring with extension primitives: back `kv`
with `chrome.storage.local`, keep `modelCache` on Cache Storage (available in
extension contexts), serve the onnxruntime-web WASM assets from the extension
bundle (`chrome.runtime.getURL('...')` as `wasm.paths`), and run the engine in
an offscreen document or service worker. Bridge `chrome.runtime.Port` to
`PortLike` for `serveEngine` / `connectEngine`:

```ts
import { serveEngine } from '@doccloak/core/worker-protocol';

chrome.runtime.onConnect.addListener((chromePort) => {
  serveEngine(engine, {
    postMessage: (msg) => chromePort.postMessage(msg),
    onMessage: (cb) => {
      const h = (msg: unknown) => void cb(msg);
      chromePort.onMessage.addListener(h);
      return () => chromePort.onMessage.removeListener(h);
    },
  });
});
```

### Node quickstart

The detection providers run on `onnxruntime-web`'s WASM backend, which works
in Node 20+ (global `fetch` required). The in-memory env helpers make a
minimal setup:

```ts
import { createEngine, memoryKV, memoryBlobCache } from '@doccloak/core';
import { PreTrainedTokenizer } from '@huggingface/transformers';

const engine = createEngine({
  kv: memoryKV(),
  modelCache: memoryBlobCache(),
  fetch: (...args) => fetch(...args),
  wasm: { paths: 'node_modules/onnxruntime-web/dist/', numThreads: 1 },
  buildTokenizer: (json, config) => new PreTrainedTokenizer(json as never, config as never),
});
await engine.ready;
console.log(await engine.detect('Contact jane.doe@example.com or +48 601 123 456.'));
```

Pure functions (regex pipeline, `AnonymizationSession`, docx/doc parsing via
`Blob`/`ArrayBuffer`) have no environment requirements at all. The `/dom`
entry needs DOM APIs (`DOMParser`, canvas); in Node use it under jsdom or
stick to the DOM-free main entry.

## Development

In-repo consumers (the web app, the extension) link this package via
`file:../DocCloak.Core` and compile the TypeScript source directly; the
committed `package.json` points at `src/`. Packing (`npm pack` / `npm
publish`) builds `dist/` and rewrites the entry points to the built output
via the `prepack` script, then `postpack` restores the source paths.

```sh
npm install
npm test           # vitest
npm run typecheck
npm run build      # emits ESM + d.ts into dist/
npm pack           # builds + produces the publishable tarball
```

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Contributions are
accepted under Apache-2.0 (inbound = outbound); no CLA.
