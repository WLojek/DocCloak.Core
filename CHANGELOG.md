# Changelog

All notable changes to `@doccloak/core` are documented here. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.18.3] - 2026-12-21

Two fixes that users reported: models load in Safari 27.3 again
(found by [@pommedeterresautee](https://github.com/pommedeterresautee), who
also fixed the first part), and an exported DOCX or XLSX is no longer many
times larger than its source (reported by
[@BiGHeaDMaX](https://github.com/BiGHeaDMaX)). A browser without Safari's
limit loads its model exactly as in 0.18.2. Nothing a 0.18.2 host uses was
changed; a host that writes model blobs to Cache Storage itself should read
"Added".

### Fixed

- **Models above 100 MiB did not load in Safari 27.3**
  ([#10](https://github.com/WLojek/DocCloak.Core/pull/10), found and fixed
  for the hash check and GLiNER2 yethdev by
  [@pommedeterresautee](https://github.com/pommedeterresautee); the other
  providers follow here). That Safari fails any whole read of an in-memory
  or Cache Storage blob above 104,857,600 bytes: `blob.arrayBuffer()`, a
  `fetch` of its object URL, `new Response(blob)`. The download and the
  hash passed and the model then failed with "The I/O read operation
  failed" or "Load failed". The SHA-256 check and every provider now read
  the file the way they did (a whole read; an object URL for the session
  of GLiNER Small, GLiNER Base and BardS.ai) and read it in 8 MiB slices
  when that fails, so a browser without the limit loads exactly as before.
  The external weights of GLiNER2 and OpenAI Privacy Filter go to ONNX
  Runtime as bytes, not as a Blob it would read whole.
- **An exported DOCX or XLSX was many times larger than the file it came
  from** ([DocCloak#9](https://github.com/WLojek/DocCloak/issues/9),
  reported by [@BiGHeaDMaX](https://github.com/BiGHeaDMaX)). Every entry of
  the exported package was written with the ZIP method STORE, so the file
  was as large as its unpacked parts: a 39 KB document came out as 815 KB.
  `writeAnonymizedDocx`, `writeAnonymizedXlsx`, `writeRestoredDocx` and
  their `WithReport` forms now write every entry that has content with
  DEFLATE (zlib level 6). For 38 documents and workbooks of 0.98 MB in all,
  the exports went from 17.98 MB to 0.93 MB. The unpacked content of every
  entry, the entry names, their order, dates, comments and attributes are
  what they were. Nothing in the public interface changed.
- The archive is built anew from inflated content, never by copying
  compressed bytes of the source. JSZip's own `compression` option copies
  an entry that is DEFLATE in the source and that the writer did not
  rewrite as it is, without inflating it: bytes after the end of its
  DEFLATE stream would reach the export, and its declared size would not
  be checked. An entry whose declared size is wrong is still refused, and
  a STORE entry with a wrong declared size is now refused too (it was
  copied with the wrong size in its header). As before, an entry that
  declares 0 bytes is read as empty and written empty, whatever follows
  its header.

### Added

- `modelResponse(blob)`, `readModelBytes(blob)` and
  `sessionFromModelBlob(blob, factory, options)` are exported. A host that
  writes model blobs to Cache Storage with `cache.put(url, new
  Response(blob))` needs a second attempt with `modelResponse(blob)`:
  without it the write fails in Safari 27.3 and the model is downloaded on
  every start.

### Known limits

- Compressing costs time on a package that holds much data that does not
  compress, such as photos: about 3 s more for every 100 MB of them, and
  at the peak about one unpacked size more memory than before. A package
  of mostly XML or other data that compresses takes less memory than
  before. Documents of a few megabytes export as fast as they did.

## [0.18.2] - 2026-12-18

One fix for PDFs that mix real text with scanned pictures, contributed by
[@pommedeterresautee](https://github.com/pommedeterresautee). Nothing a
0.18.1 host uses was changed.

### Fixed

- **A PDF page with its own text and a picture that carries OCR text was
  read twice**
  ([#8](https://github.com/WLojek/DocCloak.Core/pull/8), found and fixed by
  [@pommedeterresautee](https://github.com/pommedeterresautee)). One hidden
  OCR word over a picture was enough, for example a page number over a
  footer image: the page was then checked like a scan, every line of its
  real text counted as "missing from the OCR layer", the host's OCR read
  those lines again and the text came out a second time, with a second set
  of placeholders. On a 14-page terms-and-conditions file this was 656
  lines on 13 pages and 13 OCR passes for nothing, and `plainText` twice as
  long as the document. On such a page the real text now counts in the
  coverage check and in the comparison of OCR words with what is already
  there, and the size of missing print is still measured on the OCR layer,
  so a large heading does not raise it. The same file is now read once,
  with no OCR pass.
- **Print that the OCR layer lacks is still found next to real text.**
  Counting real text as coverage must not hide small print in the picture
  around it. A glyph much larger than the OCR text (a heading, a watermark)
  covers its own letters only, not small print inside its box, and the
  boxes of real glyphs are no longer grown by a third of an em the way OCR
  boxes are (an OCR layer sits a little off the print, real text does not).
  A row with a personal number that the OCR layer lacks is read and painted
  over with a 14 pt line right above it, a 16 pt line right below it, a 24
  or 36 pt heading above it and a 72 pt watermark across it, as in 0.18.1.

### Known limits

- Real text printed directly across a row that the OCR layer lacks hides
  that row from the check, as it already does on a text page with a
  picture. 0.18.1 read such a row on a scan in most cases.
- A word that stands at the same place both as visible real text and as
  hidden OCR text is added a third time when the host's OCR reads the
  region around it (twice in 0.18.1). The result is a duplicate
  placeholder, never an unprotected value.

## [0.18.1] - 2026-11-25

One fix, for Safari. Nothing a 0.18.0 host uses was removed, but a host must
now serve one more pair of runtime files (see below).

### Fixed

- **Safari held gigabytes of memory as soon as a model was loaded.** Every
  provider loaded the WebGPU build of ONNX Runtime (`onnxruntime-web/webgpu`,
  the asyncify binary), also the ones that only ever run on the WASM
  execution provider. In Safari 18.3 a session made with that build cost
  about 6 GB (BardS.ai v3, a 309 MB file; 2.6 GB with the 83 MB GLiNER
  Small), the process then grew on with nothing running and by about a
  gigabyte a second during detection, and Safari reloaded a background tab
  "because it was using significant memory". A bare page with ONNX Runtime
  alone shows the same; the same session made with the plain build
  (`onnxruntime-web/wasm`) holds 1.3 GB, flat over a long run, and is ready
  in 0.8 s instead of 5.5 s. Providers on the WASM execution provider
  (`gliner`, `gliner-base`, `bardsai`, `bardsai-v2`, `bardsai-v3`, both
  GLiNER2) now load the plain build; `openai-pf` and `bardsai-v3-gpu` keep
  the WebGPU build. Outputs are the same to the last bit (logits checksum in
  Chrome and Safari), Chrome is no slower (674 ms a window against 687 ms on
  four threads) and uses less memory (1.25 GB against 1.47 GB).

### Changed

- **Hosts serve two pairs of ONNX Runtime files** under `CoreEnv.wasm.paths`:
  `ort-wasm-simd-threaded.wasm` / `.mjs` (13 MB, for the WASM models) next to
  `ort-wasm-simd-threaded.asyncify.wasm` / `.mjs` (for the WebGPU models). A
  host that serves only the asyncify pair fails to load a WASM model.

## [0.18.0] - 2026-11-25

A faster model on the graphics card, PDF pages left out and areas hidden by
hand, and three fixes: a leak in redacted PDFs whose pages share resources,
private data left behind a removed `/PieceInfo`, and words hyphenated at a
line end. Nothing a 0.17.1 host uses was removed.

### Added

- **BardS.ai EU PII v3 at full precision on WebGPU** (provider
  `bardsai-v3-gpu`, [#5](https://github.com/WLojek/DocCloak.Core/issues/5)):
  the unquantized ONNX export of v3 (`onnx/model.onnx`, 1 230 934 625 bytes,
  the same pinned commit, tokenizer, labels and threshold as `bardsai-v3`)
  on the WebGPU execution provider. The int8 file gains almost nothing from
  WebGPU; the float file runs on the graphics card: 74 ms for a 512-token
  window against 2.65 s for the int8 file on one WASM thread and 0.68 s on
  four (Chrome 158, Apple M4 Pro), and the same 74 ms in a hidden tab, where
  Chrome lowers the priority of the page's process but not of the GPU
  process. On the 112-document corpus (`eval/multilang.mts --provider
  bardsai-v3-gpu`, the float graph on the CPU kernels) F1 91.8, strict
  recall 86.6, precision 97.7, against 91.6 / 85.9 / 98.1 for the int8 file.
  Flagged `requiresWebGpu`; without an adapter it refuses with
  `WebGpuUnavailableError` before anything is downloaded.
  `BardsaiV2Provider` takes `executionProvider` (eval: the float graph on
  WASM); `WebGpuUnavailableError` takes the model's name.
- **PDF: pages left out and areas hidden by hand** (`@doccloak/core/pdf`,
  [#6](https://github.com/WLojek/DocCloak.Core/issues/6)). For what no
  detector finds: a signature, a handwritten name, a page the OCR could not
  read. `applyPdfEdits(extraction, { removedPages, regions })` returns the
  extraction without the removed pages' text and without the glyphs a
  rectangle touches (`plainText`, `pages`, `runs`), with `kept` (how old
  offsets map to new ones, see `mapKeptRange`), `addedText` (detection must
  run again) and `covered` (the letters painted over with the rectangles).
  It takes the full set of edits each time and reads nothing again (no
  pdf.js, no OCR); `readPdf(file, { edits })` does the same while reading.
  The extraction carries the edits (`edits`, `unedited`), a removed page
  stays listed in `pages` with `removed: true`.
- `openPdfPreview(extraction)` opens the file with pdf.js once and renders a
  page when asked (`pageSize`, `render`, `close`), for a host's page view;
  `pixelRectToUserRect` / `userRectToPixelRect` convert a rectangle between
  the pixels of a render and the page's user space, /Rotate included.
- `writeAnonymizedPdfWithReport` leaves removed pages out and exports a page
  with a hidden area as a picture with the area, and every letter it
  touches, black in the pixels; values on such a page are painted over as on
  a scan and its remaining text stays as an invisible layer. The result
  lists `removedPages` and `regionPages` (also on `redactOfficeFile`'s
  report). With edits, the copied pages keep only the resources their
  content names, so the picture or text of a page left out cannot ride along
  in a resource dictionary the pages share.
- The post-write check refuses (`PdfVerifyError`) an edited file unless the
  page count is right, no text of a removed page is in the output beyond
  what kept pages hold, no stream only a page left out uses is in it, every
  page exported for a hidden area is one image plus invisible text, and
  every hidden area renders black with no text inside (`VerifyFinding.pass`:
  `page-count`, `removed-page`, `foreign-stream`, `region-page`,
  `region-pixels`, `region-text`).

### Fixed

- **A word hyphenated at a line end is one value** (`joinHyphenatedWords`, in
  `detectEntities`). Values stop at line breaks, so "ALTA-" at the end of a
  line and "MIR" at the start of the next were two values with two labels.
  The halves are short enough to stand inside words that are no value, and
  the post-write check of a PDF then found "ris" (of "Pa-" / "ris") in
  another word and "MO-" in a PDF name: a 17-page scanned judgment
  ([#1](https://github.com/WLojek/DocCloak.Core/issues/1)) was refused
  outright, with every model. Where a found value ends with the hyphen or
  starts right after the break, the whole broken word is now one value (the
  type of the unbroken word where it was found elsewhere, else of the half
  the detector was surer of). A broken word of which no half is found stays
  as it is.
- **A redacted PDF could carry the original of a page it had painted over,
  as an object nothing draws.** The output is built by copying pages, and a
  copied page brings every entry of its resource dictionary. In a file whose
  pages share one resource dictionary (FPDF, TCPDF and many scanners write
  them so), a page that was copied brought along what only a painted page
  drew: the original picture of a scan whose values were covered in the
  picture (`scanPages`, since 0.14.0; a text page with a value inside an
  image, since 0.15.0), and the form XObjects of a rasterized page
  (`rasterizedPages`, since 0.13.0), with the redacted text in them. The
  picture is pixels and the form's text may be glyph ids, so the byte scan
  of the post-write check did not see either: the value was covered on the
  page and still in the file. Files whose pages each have their own
  resources were not affected, and a page copied as live text never was.
  The writer now takes out of the copied pages' resources every entry their
  content does not name that leads to a stream of a page not copied, and
  the post-write check refuses (`PdfVerifyError`, `foreign-stream`) an
  output that holds such a stream. Where a copied page's content could not
  be read to the end, nothing is taken out and such a file is refused
  instead of exported.
- **Private application data under `/PieceInfo` of a copied XObject stayed
  in the output** (since 0.13.0). The entry was removed, the streams it
  referred to were still written, unreferenced (Illustrator keeps a copy of
  the whole drawing there). They are removed with the entry.

A file without edits whose pages share nothing with a painted page, and
without such private data, is written exactly as before.

## [0.17.1] - 2026-11-13

Two defects found by an independent review of the live product.

### Fixed

- **A redacted workbook kept original values outside its cells.** A
  worksheet repeats cell values in places the reader does not map as text:
  a data validation list (`<formula1>"Thomas Whitlow,Margaret Harrington"`)
  with its prompt and error message, AutoFilter criteria (`filter@val`,
  `customFilter@val`), a conditional format formula and its `text`, the alt
  text of a shape in `xl/drawings`. The worksheets, comments and drawings
  were written with the positional replacements only and then skipped by
  the package scrub, so a name replaced in every cell stayed readable
  there. `writeAnonymizedXlsx*` now scrubs every content part by value
  outside its mapped text: attribute values under the attribute rule of the
  package scrub (values with letters, numbers of nine digits or more; never
  ids, relationship ids, cell references or layout numbers), and text the
  reader does not map (formulas, text of elements it does not know). A
  replaced value becomes its label: a validation list stays one quoted
  string (`"[PERSON_3],[PERSON_1]"`), and a filter whose criterion was
  replaced no longer matches its rows until it is applied again (the rows
  it hid stay hidden as stored).
- **The mapped text is never scrubbed by value.** Cells, comments and text
  boxes get the positional replacements and nothing else: a place the user
  kept visible stays visible, while the copies of the value outside the
  cells (validation list, filter, alt text) are replaced, because no user
  can keep or see those as places.
- **The same in a docx.** The content parts the reader maps in full (body,
  headers, footers, notes, comments) are scrubbed by value outside the
  mapped text too: a known value in any attribute (the items of a drop-down
  content control, WordArt text of a legacy watermark, a screen tip, a
  table caption) and in text of elements the reader does not know (a shape
  pasted from a slide). The alt text and titles of legacy (VML) shapes
  (`alt`, `title`, `o:title`) are removed like `descr` and `title` of a
  drawing: `alt="Signature of Margaret Harrington"` stayed in the file.
- **A restored docx kept labels in its properties and link targets, and the
  host could not know.** `writeRestoredDocx(extraction, spans)` restores the
  mapped text. Labels also sit outside it, where the anonymizer's scrub
  wrote them or an assistant did: `docProps` (`<dc:title>Memo for
  [PERSON_1]</dc:title>`, subject, keywords, description, category, company,
  custom properties) and external link targets (`mailto:[EMAIL_2]`,
  `https://crm.example/%5BPERSON_1%5D`). `writeRestoredDocx` takes a third
  argument, `{ restoreText }`: each such string is passed through it and
  written back when it changed. A value restored inside a URL is
  percent-encoded the way the anonymizer encodes one, every other character
  of the target is kept; in a `mailto:` target the address keeps its `@`,
  and a value restored at the start of a target (a target that was one
  label) is written as the link it is. The
  new `writeRestoredDocxWithReport(extraction, spans, options?)` returns
  `{ blob, outsideText }`: the property texts and the link targets
  (percent-decoded) as they are after the restore, with or without
  `restoreText`, so a host can list the labels that stayed
  (`session.unresolvedTokens(outsideText.join('\n'))`). With two arguments
  `writeRestoredDocx` writes the file exactly as before. Mail addresses the
  anonymizer replaced (`mailto:redacted@example.invalid`) do not come back:
  only a label in a target is restored. Labels in attributes of the
  document parts (drop-down items, WordArt text) are not restored. Types
  `DocxRestoreOptions`, `DocxRestoreResult`.

### Changed

- **Names that read like a piece of the format.** In the content parts an
  attribute value that is one word is replaced only when it is a known
  value as a whole (`val="Harrington"` in a filter), never in part: Otto is
  in `activePane="bottomLeft"`, Elin in `w:val="baseline"`, Page in
  `w:val="nextPage"`, and a rewritten keyword is no longer one the format
  allows. Attributes that address cells (`sqref`, `ref`, `activeCell`,
  `topLeftCell`) are left alone. The package scrub of the other parts keeps
  its rule.
- **Formulas are scrubbed as formulas** (`scrubFormulaValues`, exported):
  cell formulas, data validation and conditional format formulas, chart
  ranges. A value is replaced inside string literals; the name of a
  function and a cell reference are never rewritten (a person called Vera
  turned `AVERAGE` into `A[PERSON_1]GE`, which is not a formula any more);
  a known number outside a literal becomes a string literal holding the
  label (`A1="[SSN_1]"`); a value in a defined name or a table column is
  replaced as written, as before.
- An attribute named `uri` is a schema name and is never rewritten, in any
  part: a company called Microsoft changed
  `http://schemas.microsoft.com/office/word` in `w:compatSetting@w:uri`
  (`word/settings.xml`), and would have changed the `a:graphicData@uri` of
  every text box in the body.

## [0.17.0] - 2026-11-13

**Restoring originals inside a docx** (WLojek/DocCloak#3, T254). A
pseudonymized docx goes to an assistant and comes back edited; the
placeholders in it can now be replaced with the originals in place.

- `AnonymizationSession.restoreSpans(text)` returns the restores the session
  performs on a text as sorted, non-overlapping spans (`start`, `end`,
  `replacement`, the map key as `token`, `exact`): exact keys first, then
  the tokens an assistant mangled (case, spacing, markdown, dropped
  brackets) that identify one key. `deanonymize(text)` is built on these
  spans and gives the same results as before.
- `AnonymizationSession.unresolvedTokens(text)` lists the tokens that look
  like the session's placeholders but identify no key or more than one
  (`[PERSON_9]` when the map has `[PERSON_1]`), so a host can show what
  stayed in the document, variant-shaped ones included (`[PERSON_1_FIRST]`
  written by analogy with `[PERSON_1_LAST]`). A token of one of DocCloak's
  own types is listed whatever the map holds: `[COMPANY_1]` against a map
  without companies (a text redacted with companies kept visible), or against
  an empty map, is a label that stayed, not an all-clear. Bracket text of
  other families (`[Table 1]`) is not listed.
- `writeRestoredDocx(extraction, spans)` (`/dom`) applies the spans to the
  text nodes `readDocx` mapped (body, tables, headers, footers, footnotes,
  comments, text boxes) and repackages the file. A placeholder split across
  runs is restored once; none of the anonymizer's clean-up steps run, the
  rest of the file is kept as it is. What the anonymizer removed on purpose
  (author metadata, picture descriptions, mailto targets) is not brought
  back, and a value that ran across a paragraph break comes back as one
  piece where its placeholder stands.

**A detected value never runs across a line break** (T260). Word-level models
merge neighbouring words of one type, and the end of a paragraph or table
cell got glued to the start of the next ("Banque Phocéenne de Crédit\n40",
"18 000,00\nB"). `detectEntities` now passes model spans through
`splitAtLineBreaks(text, entities)` (exported): each line's part is its own
value, so a two-line address is two values that go back where they were, the
redacted text keeps its lines, and a document keeps the start of the next
paragraph. A part too short to be a value joins the model span it touches on
its line (the house number joins its address), otherwise it is dropped.

**Spreadsheet dates** (T176 step 2, T265). Excel stores a date as a day count
and shows it through the cell's number format, so a column of birth dates
was a column of numbers no detector read. `readXlsx` now resolves each
cell's style (`xl/styles.xml`, built-in and custom formats, the 1904
calendar) and a cell shown as a date enters the text as `YYYY-MM-DD`; ISO
date cells (`t="d"`) are in the text too. `writeAnonymizedXlsx*` turns a
replaced date into an inline string (dropping a formula that would bring the
date back) and writes every other date cell back as the number it was.
`XlsxExtraction.stats` counts the date cells, the long-integer identifier
cells and the other number cells (amounts and counts, which stay out of the
text), so a host can tell the user. `excelSerialToIsoDate` is exported.

**Sheets named after a replaced value** (T265). Replacing the value in a
sheet name gave `[PERSON_1]`, which Excel refuses as a sheet name, and
`'[PERSON_1]'!A1` reads as a reference to another workbook: the file opened
only after a repair. `writeAnonymizedXlsx*` now renames such a sheet to a
valid name (`PERSON_1`, at most 31 characters, unique in the workbook;
`safeSheetName` is exported) and rewrites every reference to it: formulas,
defined names, data validation and conditional formatting formulas, chart
ranges, hyperlink locations, pivot cache sources. The new names are in
`result.renamedSheets`.

`canonicalPlaceholderForm` is exported: the form in which restore compares
labels (`[PERSON_2]`, `[person 2]` and `Person-2` are one label), so a host
can refuse a rename that restore would read as another value's label.

`readXlsx` also returns `uncheckedCells`: sheet name, cell address and value
of the number cells that are not part of the text (the first
`XLSX_UNCHECKED_LISTED`, 200; the count in `stats.otherNumberCells` is always
complete). They stay readable in the exported workbook, and a host can now
show which they are.

### Fixed

- Legacy comments stored as `xl/comments/commentN.xml` and their VML drawing
  under any name (the layout openpyxl writes) are read and redacted like
  Excel's `xl/commentsN.xml`; they were reported as unknown parts and copied
  unchanged.
- A replacement that ends inside a run with other formatting no longer moves
  the words after it into the first run: they stay in their own run and keep
  their formatting (`applyTextReplacements`, so `writeAnonymizedDocx*` too).

## [0.16.0] - 2026-11-04

**Which models are on the device, removing one** (T250).
`providerFileSets(id, assetBaseUrl?)` lists the pinned files each built-in
provider downloads (one set per ONNX variant for OpenAI Privacy Filter).
`isProviderCached(cache, id)` tells whether one set is in the host's model
cache, and `removeProviderFromCache(cache, id)` removes the provider's files
and their verification markers, keeping files another cached provider still
needs (the two GLiNER2 exports share one tokenizer). Both take a small
`ModelCacheIndex` (`has`, `delete`), so a host checks without reading a model.

**Faster OCR: several pages at a time** (DocCloak.Core#4, T248). `readPdf`
takes `ocrConcurrency` (default 1, as before): the pages it reads with the
host's OCR are rendered and read that many at a time, and the result is the
same as one after another (pages, text, warnings and progress in page
order). `recognizeCanvasLines` takes `workers` (default 1) and keeps up to
that many Tesseract workers, one region each; `releaseOcrWorker()` ends them
all. Concurrent renders keep the host's canvas factory.

Five more detection models, requested in DocCloak.Core#3 (T240-T242). Each
is pinned to a commit and verified by SHA-256 and size like the others.

- **BardS.ai EU PII v2 and v3** (`bardsai-v2`, `bardsai-v3`, ~309 MB +
  34 MB tokenizer): ModernBERT models, 24 EU languages, the 35 types of v1
  (v3 adds dates and URLs). Their word-level decoder follows the model
  card's `pii_detector.py`: 512-token windows overlapping by 128,
  probabilities averaged per word with B and I pooled, neighbours merged,
  format checks, regex e-mails. The text is tokenized piece by piece
  between spaces because transformers.js tokenizes runs of spaces
  differently from Python. A legal form's final "." stays with the company
  name. Default thresholds from a sweep on the corpus: v3 0.5 (F1 91.6, the
  same as without a threshold, and it drops the low-scored junk a court
  header gives: "DE", "COMMERCE" at 0.31-0.37), v2 0.3 (its scores run
  lower: F1 88.2 at 0.3, 82.1 at 0.5).
- **GLiNER2 Privacy Filter** (`gliner2-pii`, ~550 MB, and
  `gliner2-pii-yethdev`, ~462 MB): fastino's GLiNER2 PII model through two
  community ONNX exports of the same weights. Zero-shot, so custom labels
  work. Built-in labels: the model card's trained names plus "company",
  "date" and "money_amount", and addresses asked for whole and in parts
  (street, city, postal code); F1 95.4 on the corpus against 83.1 with the
  trained names alone. The ~550 MB export bakes 7 labels into its graph; DocCloak serves
  a 1 MB derived graph that takes them as an input (new
  `CoreEnv.assetBaseUrl` for such files) and reads the export's weights
  file unchanged (ONNX external data).
- **OpenAI Privacy Filter** (`openai-pf`, ~809 MB): a 1.4B-parameter
  mixture-of-experts token classifier, 8 categories, WebGPU only (q4f16
  where the GPU has `shader-f16`, q4 otherwise). Official constrained
  BIOES Viterbi decoding over the whole document, windows of 1024 tokens
  with 256 tokens of context on each side. `account_number` spans are
  sorted into IBAN, card or ID by shape. No company category.
- `ProviderEntry` gains `customLabels` and `requiresWebGpu`.
- **Company, street and postal-code rules no longer take whole phrases**
  (T246). Their patterns accept any run of letters before the legal form
  or street word, so on prose they matched "elle a réalisé de nombreuses
  rotations de camions pour le compte de la SCI", "Herr Klaus Müller wohnt
  in der Königstraße 45" or, with every region on, "c intérêts au taux
  prévu par l'article L" (Spanish "C/") and "1996 also succeeds" (a 4-digit
  postal code). A match is now cut to its name: capitalised words with
  lowercase connectors (de, et, von, sp. z o.o. ...), at most 6 words of a
  company and 3 of a street before its street word; a company needs a
  name and a known legal form as separate words ("ACAS" is not "AC" + "AS");
  a city after a postal code starts with a capital; a one-letter lowercase
  street type is prose. What the cut leaves is searched again, so two
  companies in one match are both kept. The patterns themselves are
  unchanged.
- **Only a person's single words spread through the text.** Propagation
  also took the words of companies, addresses and titles: "travail" of
  "France Travail" covered "code du travail", "Krakowie" of an address the
  court "Sąd Rejonowy ... w Krakowie". A company is still found again
  without its legal form ("McAllister Landscaping LLC", then "McAllister
  Landscaping"). On the 60 text-bearing files of the model test kit
  (BardS.ai v3, the same model output through both pipelines): protected
  phrases hit 173 -> 125 of 398, leaks 203 -> 200 of 2,128.
- **The verifier no longer refuses an export over PDF vocabulary** (T247).
  GLiNER PII Small took the word "Page" of the footers ("Page 1") for a
  value, and the verifier found it in every page dictionary (`/Type
  /Page`): no PDF with such a footer could be exported with that model.
  Standard dictionary keys and the names of keys like `/Type`, `/Subtype`,
  `/Filter` and `/ProcSet` are no longer searched; any other name (a
  custom key, a resource name) still is. In embedded font programs a value
  is only searched when it has at least 8 characters (with a digit, or
  several words): glyph data holds digit runs by chance ("3333", "88288"),
  and a short amount refused the export of a Dutch bank statement with
  BardS.ai.
- A model value that is only a name particle ("DE", "van", "von") is no
  longer taken as a person (`PERSON_SHORT_STOPLIST`): BardS.ai v3 returned
  "DE" of "TRIBUNAL DE COMMERCE", and propagation replaced every "DE".
- Measured on the 14-language gold corpus (raw model output, F1): GLiNER2
  95.4 (95.5 for the yethdev export), BardS.ai v3 91.6, v1 89.4, v2 88.2,
  OpenAI 82.0
  (`eval/results/multilang-*.json`). Parity with the research references
  in Node: OpenAI 12/12 sentences, BardS.ai v2 12/12, GLiNER2 every kept
  span.

## [0.15.0] - 2026-10-23

0.14.1 was tagged but never published to npm, so this is the first release
on npm after 0.14.0 and it carries the 0.14.1 changes too (listed under
0.14.1 below). New `readPdf` options (`ocrImagePages`, `onOcrProgress`),
hence the minor version; nothing a 0.14.0 host uses was removed.

Each PDF page is handled by what it holds (T239). The founder's mixed scan
had a picture page without any text layer between two OCR scans: its
personal data came out untouched.

- **Pages without a text layer are read with the host's OCR.** With a
  `recognizeText`, `readPdf` reads a picture page that has no text at all on
  the whole page (Tesseract's automatic segmentation only). A page with fewer
  than three words read with 30 % confidence or more (a photo, a stamp,
  noise) stays as it is, still listed as a scanned page. Otherwise every word
  read is kept: Tesseract is least sure of elided words ("d'avril 2009",
  "rachat d'actions"), and a word left out could be neither found nor
  covered (seen on the issue file). A page read this way becomes a scan
  with an OCR layer (`ocrText`, `PdfPageInfo.ocrWholePage` = the words
  read): its values are detected, painted over in the picture and the page
  keeps an invisible searchable layer. `ocrImagePages: false` turns this
  off; without a host OCR nothing changes.
- **Text inside images on text pages.** The coverage check now also runs on
  text pages with images, with every glyph of the page's own layer as
  covered, so only text the images show is found and read. A text page with
  a value inside an image is painted (rendered at 300 dpi) like a scan; a
  text page whose images hold no value stays vector text, edited in place.
  Its note says "an image on the page shows text its text layer does not
  have", and the generic "contains images; text inside images is not
  scanned" is no longer given for the pages a host OCR checked.
- **Values glued to an elision whose apostrophe OCR dropped.**
  `propagateEntities` also finds a capitalised value right after a
  lowercase "d", "l", "qu" and the other French and Italian elisions that
  start a word ("dALTAMIR GERANCE", "lAltamir"); "McAltamir", "daltamir" and
  "mALTAMIRE" are still left alone.
- **A value inside an OCR word is covered from its first letter.** Where a
  value starts or ends inside a word ("ALTAMIR" of "d'ALTAMIR"), the cover
  ended in the valley between two letters nearest the OCR's estimate,
  either way. Tesseract placed that "A" from its middle, the nearest valley
  was the one after it, and the "A" stayed visible ("d'A[PERSON_13]"). The
  valley is now looked for on the side away from the value only (up to
  0.8 em out, 0.05 em in): at worst the cover takes one letter of the rest
  of the word, never leaves one of the value.
- **OCR progress.** `onOcrProgress(done, total)` reports the pages read so
  far; the web app shows "page X of Y" while a scanned file loads.
- **One Tesseract worker per file.** `recognizeCanvasLines` keeps its worker
  between pages (`releaseOcrWorker()` ends it) and takes `wholePage`; word
  confidences are passed on in `RecognizedLine`.
- **The verifier no longer reads character codes in a font's ToUnicode map
  as text.** The fallback font's map holds `<2019>` (the code of a closing
  quote), so a detected year "2019" refused the export of the issue file. In
  a CMap stream the hex strings are skipped; any other text in it is still
  searched.
- Tests: each page kind (a picture read whole and painted, its values
  covered when the OCR is unsure of their words, a picture with only noise,
  a mixed file, a text page with an image with and without a value, no host
  OCR); a value glued to an elision; a value whose first letter the OCR
  places half a letter late; a value in a CMap's hex codes and in its
  comment.

## [0.14.1] - 2026-10-22 (not published; shipped in 0.15.0)

Two fixes found by the acceptance run of web 0.15.0 on the preview (T237).

- **Long values on scans whose OCR letters are narrower than the print.** A
  cover grew at most one em past the OCR layer's end. A layer 15 % narrower
  than the print ends about 2 em short of a 13 em e-mail address, so its
  last letters (".com") stayed visible. The cover may now grow by one em or
  35 % of the value's length, whichever is more, still stopping at the first
  word space. Measured on synthetic scans with two long values: clean down to
  OCR letters at 75 % of the print's width (at 70 % a fragment remains).
- **The verifier no longer searches picture pixels for values.** It scanned
  the decoded bytes of every stream not compressed with an image codec,
  pixels of Flate pictures included, so a short value (the street number
  "36") could match two neighbouring gray levels (51, 54) by chance and
  refuse the export. Painted scan pages are such pictures, and so are Flate
  logos and scans in any PDF. Image samples are skipped; the image
  dictionary's strings are still searched.
- Tests: a long e-mail on the narrow-OCR scan; the verifier ignores a value's
  bytes in an image's samples and finds them in the image dictionary and in
  another stream.

Found by the next preview runs on real Tesseract scans (T238):

- **Values ending at punctuation glued to them in an OCR word.** Tesseract
  gives every glyph of its invisible font the same width, so a value that
  stops before glued punctuation ("+48 527 870 616," "12/4,") ended at a
  guessed point inside its last letter, and the cover's growth stopped at the
  0.23 em gap after a narrow "1": half of the last digit stayed visible.
  Glued punctuation is now covered with the value, so the cover ends where
  the OCR word does, and painted again around the placeholder
  ("[PHONE_1]," "([PHONE_1])."), so the picture reads like the redacted
  text; on the line a value wraps onto, at the end of that line's cover,
  where it was printed.
- **Diacritics standing apart above a value.** The cover's height follows
  the letters' ink up to the first blank row, so the dot of "Ż" in
  "Krzysztof Żółć" (and an accent over a word without ascenders) stayed in
  the picture above the label. Small marks just above the letters that do
  not run on into the line above get a cover of their own.
- **Short values' labels use the blank paper next to them.** A placeholder
  never took more room than its value, so the label for "ul." or "Kraków,"
  was squeezed and shrunk until it was hard to read. It now first takes the
  blank paper after the value, then before it (a right-aligned line), up to
  a word space before the next ink, half the gap to the next value on the
  line and never outside the text column (where the page's OCR words start
  and end, a margin note or a stamp left out), so a label never grows into
  the margin. Values with no room on either side keep the squeezed label;
  the text layer holds every placeholder in full.
- **Table rules the OCR read as "|" no longer hide a cell's word from
  detection.** "|Kraków" (a vertical rule glued to the city in a scanned
  table) was missed by the model while the same city without the rule was
  found. On OCR text those characters read as spaces in the flat text, one
  for one, so every offset still maps to its glyph (the layer keeps them).
- **Polish street addresses take in the flat number** (`regex:pl:street`):
  "ul. Słoneczna 7 m. 12" and "al. Jerozolimskie 44 lok. 3B" match whole. On
  a scan of a letter the model found "ul. Słoneczna 7" without "m. 12",
  which stayed in the picture; the text PDF of the same letter got all of it.
- **Tesseract stretches each word with its trailing space.** Its shows hold
  the word and a space, stretched together over the word's box, so a word's
  last letter reaches past its own advance (the "7" of "31-147" stuck out).
  When only whitespace follows a value in an OCR show, the end of the show
  bounds where the value's ink may be (`PaintMark.reach`): ink up to there is
  covered across gaps; in layers that are not stretched that space is blank
  and nothing more is covered.
- **Text a scan's OCR layer does not have is reported.** A table or a stamp
  the OCR could not read is not in the layer, so it cannot be found and stays
  in the picture. `readPdf` now renders each page with OCR text at 100 dpi
  and looks for rows of letter-sized ink that no OCR glyph covers
  (`src/pdf/coverage.ts`); it sets `PdfPageInfo.ocrMissingLines` and adds a
  warning. Rules, frames, signatures and pictures are larger than letters and
  never count, nor do single marks or rows shorter than 2 em. Calibrated on
  the scans of the acceptance run: the two tables Tesseract could not read
  are reported, the court judgment (signature, stamp) and complete scans are
  not. Options: `checkOcrCoverage` (default true), `canvasFactory` for Node
  hosts; without a canvas the check is skipped.
- **Hosts can read that text with their own OCR.** `readPdf` takes an
  optional `recognizeText(canvas, region)`: the page rendered at 300 dpi and
  the region around the missing lines. The words it returns (lines with
  baselines and letter boxes) that do not lie under the layer's own glyphs
  join the page as hidden OCR runs after its text (`PdfPageInfo.ocrReadWords`,
  `PdfExtraction.extraOcr`); the writer re-creates the same runs, so their
  values are detected and painted like the layer's. `@doccloak/core/dom`
  adds `recognizeCanvasLines`, which tries Tesseract's automatic,
  single-column and single-block segmentation on the crop and keeps the
  reading with the most letters (the same crop reads in one mode and gives
  nothing in another). The tables Tesseract garbled on full pages read
  cleanly this way. The region reaches 2.5 em above and below the missing
  lines: a row whose only OCR text is junk ("[miesiąc | opowiezany ema Je |")
  looks covered and is never reported missing itself. A word read there is
  dropped only when the layer's glyphs under it spell about the same word
  (60 % of the letters in order); under junk it is added.
- **Values inside a longer OCR word.** In a Tesseract word ("2026/03/017")
  the letters of a value that is only part of it are placed by Helvetica
  proportions over the printed word, and the cover ends in the blank gap
  between two letters nearest that point, with a pixel of margin: "2026" of
  "2026/03/017" leaves "/03/017" whole (before, the cover grew through "/0").
- **Painted scan pages stay searchable.** Their text, every redacted value
  replaced by its placeholder, is written as an invisible layer (render mode
  3, Liberation Sans) over the picture: each run on its own baseline,
  stretched to its original width, so search and selection work as on the
  input and sit over the printed words, on rotated pages too (the layer is
  mapped through the same transform that placed the page in the picture).
  A placeholder spans its whole value even when the OCR wrote the value as
  several shows (Tesseract: one per word), and the punctuation after it
  follows on the same line ("Telefon: [PHONE_1], e-mail").
  The verifier reads the new layer like any text.
- The stretched-space reach applies only to shows whose glyphs all have the
  same advance (Tesseract's invisible font): in a layer set in a real font
  the trailing space is the gap before the next word, and the cover took in
  the next word's first letter.
- Tests: glued punctuation and the Tesseract word reach (unit, fail without
  the fixes), a Tesseract-style synthetic layer (one show per word with its
  trailing space, equal letter widths, values red with black punctuation),
  the missing-text finder (unit) and `readPdf` on a scan with a line the
  layer lacks.

## [0.14.0] - 2026-10-22

Scanned PDF pages with an OCR text layer are redacted where a reader sees
them: in the picture. Additive for hosts (`PdfPageInfo.ocrText`,
`GlyphRun.ocr`, `PdfWriteResult.scanPages`, `scanPages` from
`redactOfficeFile`); one behaviour change: such pages are no longer reported
as unredactable `'scanned-page'` parts, because they are now redacted.
`CoreEnv.loadTokenizer` still works with its deprecation warning; its
removal, announced for this release, moves to a later one.

### Scanned pages with an OCR text layer are redacted in the picture (T235)

Reported in DocCloak.Core#1: a court judgment scanned with an OCR text layer
(Lutecia / 3-Heights: the text sits in a form XObject under an ExtGState
with `/ca 0`) was "redacted" in its invisible text layer only; the picture,
which is what a reader sees, still showed every name.

- **Transparent text is hidden text.** The state machine follows `gs` and
  keeps the fill and stroke alpha (`ca` / `CA`); text painted at alpha below
  0.02 counts as hidden, like render mode 3 and white text. Text painted
  before an opaque image that covers it ("text under the page image") is
  hidden too.
- **OCR text.** Hidden text over an image is marked `GlyphRun.ocr`, and its
  page `PdfPageInfo.ocrText`. A scan page with OCR text is no longer an
  unredactable part; a scan page without any text still is
  (`'scanned-page'`, exported as is with `allowUnredactable`), and a file
  without any text still reads as `empty`.
- **Painted placeholders.** A page whose OCR text holds a redacted value is
  rendered at the scan's resolution (from the images' size and placement, at
  least `rasterDpi`, at most 300 dpi, within a 40 Mpx budget). Each value is
  covered in the paper colour (median of the pixels around it) and its
  placeholder is painted on the value's baseline. The cover grows along the
  line to where the value's ink ends (stopping at a word space, at most one
  em), because OCR layers set letters in their own font and a value's last
  letters can run past the layer's end; its height and the label's size come
  from the value's ink, because OCR layers often stretch their font size to
  the line height. The label fits the value's width: squeezed down to 60 %,
  then shrunk. Pieces of a value on one line join under one label; a value
  wrapped to the next line is covered there without a label. All covers are
  painted before any label, so a cover never clips the line above.
- The page is embedded as a lossless Flate image (gray when the page is
  gray), not a PNG: page 1 of the reported file stays the size of the scan.
  It has no text layer. The writer lists it in the new
  `PdfWriteResult.scanPages` (and `redactOfficeFile` in `scanPages`), with
  a warning; `rasterizedPages` keeps meaning pages blacked out because
  their text could not be edited safely.
- Text-layer PDFs are unchanged: the founder's kit files 01-08 read
  identically (text, pages, parts, warnings) to 0.13.0.
- Tests: `pdf-scan.test.ts` (synthetic scans with values painted red: alpha,
  render mode 3 and text-under-image layers, OCR letters narrower than the
  scan, a mixed scan / picture-only / text file; transparent text without an
  image; alpha in the state machine; cover growth; mark joining).

## [0.13.0] - 2026-09-25

PDF-to-PDF redaction that keeps the text layer (new `@doccloak/core/pdf`
entry point, see "Added" below), cancelable detection, and detection fixes
found while testing real PDFs: Polish landline phones, catch-all numbers
that swallowed a PESEL and a phone, regex spans without surrounding
whitespace, placeholder fitting, OCR tokens split by a lost character,
kerned punctuation after a redacted value, and overlapping detections that
dropped part of a value.
Host-facing additions are optional (`signal` on detect, `cancelDetect` in
the worker protocol, the PDF entry point); nothing a 0.12.x host uses was
removed. The new PDF dependencies are pinned exactly like the others:
`@cantoo/pdf-lib` 2.11.1, `@cantoo/fontkit` 2.0.12, `pdfjs-dist` 6.3.289.

### Found by the first CI corpus run on real LibreOffice PDFs (T233)

- **PDF writer: kerned punctuation after a redacted value.** LibreOffice
  writes `[(... Müller) 40 (, wohnhaft)] TJ`: the comma is pulled 0.48 pt
  into the value's span. When a narrower placeholder closed the slack, the
  rest of the line moved left but the comma, starting just before the end
  of the removed span, counted as "left of the gap" and kept its old x,
  landing inside "wohnhaft" ("wohn,haft", "[PHO,NE_1]"). A kept glyph now
  moves with the text after a gap when it starts past the gap's middle; a
  TJ that really jumps back still draws its text before the gap.
- **Overlap resolution keeps what a losing entity covers past the winner.**
  `resolveOverlaps` dropped the loser whole. In a PDF exported from a
  spreadsheet a clipped cell is glued to the next one ("31-147
  Krakók.wisniewska@firma.pl"): the model took "31-147 Krakók", the e-mail
  rule the whole token, and ".wisniewska@firma.pl" stayed in clear. Now the
  rest of a regex match is re-run through its rule and kept where it still
  matches (the e-mail does; "before 2025" left over from a bogus
  "00 before 2025" date does not), and the rest of a model span is kept
  without its edge punctuation. Detection never covers less than before.
- Tests: the corpus matches needles in PDFs across the line breaks a PDF
  export puts inside a value (a space turned newline, a long e-mail broken
  in a narrow cell, "Pawlak-" / "Dudek"), so wrapped values are replaced
  and asserted absent instead of being counted as present and left alone;
  values that LibreOffice Calc clips at a cell border are listed under
  `optionalFor.pdf` in two seeds. PDF outputs of tests that redact only
  some values on purpose (the desktop fixtures, the office invoice) are
  written as `pdf-*`, so the CI poppler step opens them without grepping
  the corpus needles.

### OCR image redaction covers both halves of a token OCR split (T232)

- Tesseract can drop a character inside a token and return two words: in
  the kit's scanned letter "t.zielinski@zielinski-kancelaria.pl" came back
  as "t" + "zielinski@zielinski-kancelaria.pl." with the dot's pixels in the
  second box. The e-mail rule matched the second word only and boxes are
  drawn per OCR word, so the "t" stayed visible (with "jan.kowalski@..." it
  would be a first name). `selectRedactionBoxes` now spreads a selection to
  same-line neighbours that `findSplitTokens` (exported) marks as one token:
  the gap between their boxes is at most 0.3 of the line's median word gap
  (height-based fallback on short lines; touching boxes included), and
  boxes taller than 1.6x the line's median height (OCR noise such as a
  26 px "w" on an 11 px line) never join. On seven OCR runs (the scan plus
  kit pages 01/02 at 1000/1700/2500 px, about 1 150 words) exactly one pair
  joins: the split e-mail. An ink test for a lost glyph left in a
  normal-width gap was tried and dropped: Tesseract often cuts a letter's
  edge out of its own box, which reads the same ("w terminie", "nr wpisu").
  `renderRedactedImage`'s signature is unchanged.

### A catch-all regex span yields to the specific detections it overlaps (T230)

- `universal:long_number` (confidence 0.5) admits whitespace, so a PESEL cell
  followed by a phone cell without "+48" ("90050598761 512 987 654") was one
  23-character span that overlap resolution preferred (same start, longer)
  over PESEL 0.9 + PHONE 0.8: the row came out as a single [SSN] and the
  phone was "not detected". `detectEntities` now runs `splitCatchAlls`
  first: a regex entity at or below confidence 0.5 that overlaps specific
  detections (confidence >= 0.8, ML or regex) is replaced by its leftovers,
  which are re-run through the same rule (an unknown long number next to a
  phone is still caught); the specific spans then win. Catch-alls nothing
  specific overlaps are untouched, and so is every other overlap (the
  leak-averse "earlier start, longer span" order is unchanged).
  Tests: tests/regex/catch-all-split.test.ts. No corpus expectation changed.

### Polish landlines without +48; stricter postal-code-plus-city (T227)

- `regex:pl:phone` only knew the 3-3-3 mobile grouping, so Polish landlines
  written without the country code ("22 555 01 02", "(22) 555-01-02",
  "71 777 88 99") fell through to `universal:long_number` and came out as
  [SSN_n] under region pl. The rule now also accepts the 2-3-2-2 landline
  grouping with an optional bracketed area code, with or without +48, and
  the "+" of a "+48" prefix is part of the match (the mobile branch used to
  start at "48"). A PESEL, a NIP, a bank account and a date still do not
  match; an 11-digit number starting with 48 is no longer taken for a phone.
- `regex:universal:postal_city` matched "05/2026 Maria" (date-like prefix)
  and "111 222 przegląd" (lowercase word) and stole the start of a phone or
  a person name. The code must now stand at the start of the line or after
  whitespace (so nothing glued to a digit, "/", "." or "-" matches), a
  4-2 / 4-4 hyphenated shape ("2025-03", "2024-2025") is skipped and the
  city must start with an uppercase letter. "00-950 Warszawa", "75008 Paris"
  and "1010 Wien" still match; a code glued to an opening bracket
  ("(75008 Paris)") no longer does through this rule (country packs still
  cover it). The rule stays lookbehind-free (pattern dialect lint) by
  consuming the leading whitespace, which `runRule` trims (T226).
- Web regression corpus `universal.json` case `u-03-generic-identifiers`:
  "987654321 remains" was a baked-in postal_city false positive; the number
  is now PHONE "987654321" via `regex:pl:phone` (0.8 beats
  `universal:long_number` 0.5 and the other 9-digit rules on the same span).

### Regex matches never carry whitespace (T226)

- The IBAN rule ended its match on a word boundary after a class that admits
  whitespace, so "PL61 1090 1014 0000 0712 1981 2874 w terminie" matched
  with the trailing space and the redaction produced "[IBAN_1]w terminie"
  (text, DOCX and PDF alike). The pattern now ends on a letter or digit, and
  `runRule` trims whitespace at both ends of every regex match as a general
  safety net (start/end adjusted; a validator sees the trimmed value).

### Placeholder fit: move before shrink (T225)

- The planner now moves the rest of the line before it shrinks a placeholder:
  room up to the next column and up to the page's text edge is used at full
  size first; only the remainder is shrunk (floor raised from 65 % to 75 %)
  and condensed (80 %). Short words on left-aligned lines ("NIP", "Kraków")
  no longer get half-size placeholders; lines that already reach the margin
  behave as before. `fit.minSizeRatio` default is 0.75. The page's text edge
  is a hard limit (content boxes are clipped by Chrome and Word), and of a
  value wrapped over several lines the widest part now carries the
  placeholder (before: always the first part).

### Cancelable detection (T222)

- `DetectionProvider.detect(text, onProgress?, signal?)`: the three built-in
  providers check the signal between inference chunks and reject with the new
  `DetectionAbortedError` (also thrown by `engine.detect` for a signal aborted
  before or after the ML pass; it used to be a plain `Error('Detection aborted')`).
- Worker protocol: new `cancelDetect { requestId }` request; the cancelled
  call answers `detectError { aborted: true }`. `connectEngine().detect` with
  an aborted signal now sends `cancelDetect` and rejects with
  `DetectionAbortedError` once the host has acknowledged, so a rejection
  means the worker is idle again (before, it rejected at once and the host
  kept computing).

PDF-to-PDF redaction that keeps the text layer (T206-T218, founder decision
2026-09-24 reversing the 2026-08-30 desktop-only split).

### Added

- New entry point **`@doccloak/core/pdf`**: `readPdf(file, { assets })` and
  `writeAnonymizedPdfWithReport(extraction, replacements, values, options)`.
  The redacted glyphs are cut out of the content streams, the placeholder is
  written back as real text in the document's own font when that font can
  show it (codes proven present in the subset), else in a metrics-compatible
  Liberation face (SIL OFL, shipped under `fonts/liberation`) embedded as a
  subset. Placeholders are fitted to the redacted span: same size when it
  fits, then shrunk to 65 %, then condensed to 80 % width, then the rest of
  the line moves right by the overflow; a narrow placeholder closes the slack
  so no hole is left. Every later show in the positioning scope is
  re-anchored absolutely, so residual glyph positions cannot encode the
  removed text (USENIX 2022 "Story Beyond the Eye").
- Fonts: simple Type1/TrueType/Type3 (Standard/WinAnsi/MacRoman/Differences,
  ToUnicode), composite Type0 with Identity-H/V or embedded CMaps (Chrome,
  Word, macOS output), standard-14 metrics for non-embedded fonts.
- Two independent extractors: our decoder and pdf.js. A page whose text
  differs between them, or whose fonts cannot be read safely, is rasterized
  (pixels blacked out) when it carries a redaction, and listed in
  `rasterizedPages`. Text of such pages comes from pdf.js so detection still
  sees it.
- Output is rebuilt as a fresh single-revision document: Info, XMP,
  outlines, forms, annotations, attachments, JavaScript, named destinations,
  structure tree, page labels and the incremental-update history of the
  input never reach the output (reported in `removed`); ToUnicode maps of
  edited fonts are trimmed to the codes still used; ActualText/Alt marked
  content is stripped; dates normalised to 2000-01-01, producer `DocCloak`.
- Verification after every write: re-extraction with both extractors plus a
  byte scan of every decoded stream and string (UTF-8, Latin-1, UTF-16 BE/LE)
  and of the removed code sequences; any trace throws `PdfVerifyError` and
  nothing is exported.
- `office.ts`: `officeFileKind` returns `'pdf'`; `analyzeOfficeFile` and
  `redactOfficeFile` handle PDFs through a lazy import of the PDF module
  (`options.pdf` carries assets, password, fit policy); results gain
  `removed` and `rasterizedPages`.
- `UnredactablePart.kind` gains `'scanned-page'` and `'undecodable-text'`.
- Dependencies: `@cantoo/pdf-lib`, `@cantoo/fontkit`, `pdfjs-dist`. Hosts
  serve the pdf.js worker, its CMaps and standard fonts, and the Liberation
  TTFs same-origin (see README, "PDF").

### Second review (T219, same release)

- Layer zero searches the flat text in the verifier's normal form (whitespace,
  soft hyphens and zero-width characters dropped, ligatures spelled out, case
  folded), so a value wrapped over a line end ("Jan" / "Kowalski" on the next
  line), spaced differently by the layout or set with a ligature is redacted
  instead of blocking the export with `PdfVerifyError`. Segments of a value
  on other lines close up over the removed glyphs.
- A fallback font needed inside a form XObject that has no `/Resources` of
  its own goes into the page resources (where viewers resolve it); duplicated
  forms with identical bytes all receive it.
- Lexer: inline image data ends the way pdf.js finds it (`EI` need not follow
  whitespace, must be followed by ASCII; DCT data ends at its EOI marker,
  ASCIIHex at `>`, ASCII85 at `~>`; `/L` honoured); an image without an end
  makes the rest of the stream unsafe instead of a silent opaque operator;
  arrays/dicts nested deeper than 64 are unsafe instead of a stack overflow;
  `--5` reads as -5 (pdf.js, Acrobat); raw CR inside literal strings is kept.
- CMap parser tolerates what pdf.js tolerates: a missing `endcmap`, a bfrange
  destination array shorter than the range, bounds of different byte lengths.
  Rewritten ToUnicode maps keep the source codespace and skip empty
  destinations. Glyph list gains the AGL combining-mark names.
- `readPdf` enforces the byte cap before pdf.js parses the file. Files that
  carry only an owner password (print/copy restrictions) open without one.
- Fonts: a placeholder reuses a simple font only through its encoding (glyph
  names), never through ToUnicode, and only for codes whose ToUnicode entry
  agrees with the glyph, so the page shows what the text layer says; composite
  placeholders take the code byte length from the encoding CMap (Identity-H:
  2), not from the ToUnicode codespace; the lowest code wins ties in the
  reverse map (space is 32, not 160); an empty ToUnicode destination falls
  back to the encoding; TrueType fonts without `/Encoding` default the way
  pdf.js does (Standard when Nonsymbolic, WinAnsi without the flag, MacRoman
  for symbolic non-embedded); a symbolic embedded font our decoder cannot
  read is rasterized on edit (pdf.js reads it), no longer refused; direct
  font dictionaries no longer share a cache entry; right-to-left pages are
  compared with pdf.js as a bag of characters (pdf.js hands them back in
  visual order).
- Style matching: weight and slant words count only as whole words
  ("Kobold", "Digital", "Hospital" are not bold/italic), `/StemV` is no
  longer read as a weight (Chrome writes 130+ for regular Georgia), Computer
  Modern / Nimbus / Cascadia names map to their families.
- Verifier: the removed-code-sequence pass only checks the complete code
  sequence of a whole value (a fragment of a value split over two shows
  legitimately occurs elsewhere) and deduplicates sequences; layer zero and
  the placement planner are linear in the number of replacements (a 200-page
  file with 32 000 replacements writes in under 2 s instead of 90 s).
- Layout: text pushed right by an overflowing placeholder stops before the
  next column (the placeholder gives up its size floors rather than overlap);
  a continuation line that starts with the tail of a wrapped value closes up
  as a whole, justified word gaps included.
- `fitPlaceholder` rejects non-finite input and clamps a policy that would
  enlarge the placeholder.

### Third review (T220, same release)

- Text that lives in tiling pattern cells and ExtGState soft-mask groups is
  walked like form XObjects: it reaches detection, is edited in place, and
  never shares a line with page text (it was invisible to both extractors).
- Glyphs are kept in reading order along the baseline: a value shown back to
  front, or words drawn from the right, reads as "Jan Kowalski" in the text a
  detector sees; overlapping glyphs keep content order.
- The pdf.js cross-check no longer replaces our text when pdf.js read less
  (a font it rejects, pattern text) or misread a font we decoded completely;
  such pages keep our text and are rasterized on edit with our glyph
  geometry for the black boxes (pdf.js item widths can be wrong). A page
  whose only reading comes from pdf.js as glyph ids, controls, U+FFFD or
  private-use characters is unredactable instead of "fine".
- Fonts: a placeholder never reuses a code the font advances by zero;
  /Differences names without metrics (/.notdef, /gNN) advance like the base
  encoding's glyph and blank glyphs are not "unreadable"; symbolic embedded
  TrueType fonts without /Encoding decode through MacRoman (pdf.js); glyph
  text is folded at decode time (ﬁ -> fi, Kangxi radicals -> ideographs).
- Matching: layer zero, the verifier's text passes and its byte passes share
  one search (whitespace, hyphens and ligatures ignored, case folded) that
  requires token boundaries: "Nowak" is not "Nowakowski", "kid" is not /Kids;
  a value hyphenated at a line end is still found. The verifier also scans
  name objects and, for multi-word or numeric values, font programs.
- Layout: two placeholders on one line, or a value touching another in one
  show, each get their placeholder and their shift; consecutive TJ
  adjustments add up; the room before the next column accounts for shifts
  already planned; a placeholder never goes below 4 pt (a warning reports an
  unavoidable overlap); text on a rotated baseline crossing a line no longer
  drags that line's cells.
- Output hygiene: XMP on any copied object, /PieceInfo, font descriptor
  family/charset strings and layer names are removed from the output (and
  the orphaned objects from the file); ToUnicode maps are rewritten for every
  edited font, including fonts whose edited shows were deleted whole.
- Files with only an owner password open; Type3 fonts never take standard-14
  metrics.

### Fourth review (T221, same release)

- Randomized invariants (`tests/pdf-fuzz.test.ts`, seeded generator of
  layouts with out-of-order text, kerning, wrapped and touching values,
  ligatures, diacritics, fallback faces; 2000-document campaigns) found and
  fixed: narrow glyphs drawn back to front filed after their neighbour;
  shifts inside a TJ applied by array order instead of position (a jump-back
  adjustment moved the wrong text, even off the page); overlapping runs
  losing their word separator; two values touching in one show
  over-estimating the room before the next column; layer zero handling a
  shorter value before a longer one that contains it (the surname stayed);
  verifier byte passes counting a Latin-1 letter (ó, ü) or a kerning number
  as a token boundary ("Nowak" refused because of "Nowaków"); the
  code-sequence pass without boundaries (now single-byte codes at token
  boundaries only).
- Second real-world corpus (44 files: Acrobat, iText, Aspose, Scribus,
  TCPDF, wkhtmltopdf, pdfTeX/xdvipdfmx, LibreOffice/OpenOffice, ArcGIS,
  PDF 2.0 samples): pdfTeX Type1 fonts without /Encoding are decoded through
  the font program's cleartext encoding (LaTeX documents are edited in place
  instead of rasterized); a rasterized vertical-writing page is covered whole
  (the value stayed legible before); the verifier scans only string operands
  of content streams (a house number equal to a font size no longer refuses
  the export), recognises font programs by their magic bytes (TrueType table
  tags in the fallback subset are not values), and ignores a value that only
  survives inside its own placeholder ("We" in "[WE]"); raster boxes on
  pdf.js-read pages cover the value plus one glyph each side instead of the
  whole item; scanned pages with a hidden OCR layer are described as such;
  consecutive unredactable pages collapse into one entry ("pages 2-22").
- Robustness (byte mutations, hostile structures): page-tree errors and
  every pdf.js failure surface as typed errors; a page pdf.js cannot read
  fails verification closed; rasterization failures are typed; replacement
  ranges outside the text are refused instead of clamped to the whole
  document; caps on decoded content per page (32 MB), form XObject draws per
  page (20 000) and glyphs per document (1.5 million, runs weighted) turn
  Flate bombs and exponential XObject graphs into `too-large` or a refused
  page, and pdf.js is never asked about such a page; every pdf.js page
  operation has a 60 s deadline (effective where pdf.js runs in a worker);
  layer zero, the placement planner (baseline index) and the byte scan
  (native string search) are linear again for thousands of replacements.
- Verifier: pages both extractors read identically are settled by our own
  pass; pdf.js is consulted only for pages with issues (its spacing
  heuristics reported "Jan" inside a kerned "Janusz"), and its items are read
  in baseline order (words drawn from the right no longer spell a value); the
  removed-code-sequence pass runs only when our extractor cannot re-read the
  output.
- pdf.js never registers document fonts with the browser's FontFace API:
  reading a 100-font file in Chromium dropped from 4.2 s to 0.8 s and the
  export is no longer dominated by font round trips.
- Web: a damaged PDF gets its own message (the docx one told users to open
  the file in Word); a failed upload while another file is loaded shows its
  message.

### Tests

- 15 synthetic PDF fixtures (standard-14, Type0 Liberation, TJ kerning,
  split shows, short names, form XObject, hidden text, ActualText,
  annotations, AcroForm, outlines/Info/XMP, embedded file, incremental
  update, object streams, rotated page with rise/Tz/Tw), the desktop's 10
  standard-14 fixtures and a Chrome/Skia Type0 fixture; `assertNoTrace`
  understands PDF (inflated streams, object streams, strings, UTF-16 BE).
- Fixture zips no longer carry implicit folder entries: JSZip stamped them
  with the current time, so the "is deterministic" check failed when two
  builds straddled a 2-second boundary (seen once under full-suite load).

## [0.12.1] - 2026-09-24

First run of the real-file corpus job (LibreOffice-generated docx, doc and
xlsx) on CI after 0.12.0 was published. One reader/writer gap and three test
expectations came out of it; no published API changed.

### Fixed

- **xlsx: identifiers stored as numbers (T176, minimal).** A PESEL, phone or
  account number typed into a cell is a numeric `<v>`. Numbers of seven or
  more digits are now part of the extracted text, and a replaced numeric cell
  is written as an inline string cell without its formula, so Excel opens
  the workbook without repair. Shorter numbers (amounts, counts, date
  serials) are left alone.

### Tests

- Corpus assertions distinguish consented parts (OLE ObjectPool and Macros
  storages in .doc reported by `inspectDoc`; embedded parts in docx/xlsx
  reported by the readers) from the rest of the package, and account for
  occurrences inside tracked deletions that `acceptTrackedChanges` drops.
- A .doc whose PII sits only in frames or text boxes re-parses clean but
  placeholder-free (the legacy writer overwrites those stories in place);
  the suite checks for surviving needles instead of a placeholder count.
- Timing tests guard linearity with budgets that tolerate shared CI runners.
- Part-name inventory refreshed from the LibreOffice corpus.

## [0.12.0] - 2026-09-24

Security remediation release (audit `SECURITY_REPORT-2026-09.md`, plan
`documentation/security-remediation-plan-2026-09-v2.md`). Every change is
fail-closed: what Core cannot redact is refused or reported, never copied in
silence.

### Breaking for hosts

- **`CoreEnv.buildTokenizer(tokenizerJson, tokenizerConfig)` (T185):**
  providers now download `tokenizer.json` and `tokenizer_config.json` from
  their pinned commit through `fetchModelBlob` (SHA-256 and size verified,
  cached in `doccloak-models`, resumable) and hand the parsed JSON to the
  host, which constructs the tokenizer (`new PreTrainedTokenizer(json,
  config)` on the web). `CoreEnv.loadTokenizer(hfModelId)` still works in
  0.12.0 as a deprecated fallback (one console warning) and is removed in
  0.13.0. The `AutoTokenizer.from_pretrained` probe to `resolve/main` on
  every start is gone, so a fully cached model loads with zero requests.
- **`redactOfficeFile` throws `StaleAnalysisError` (T179)** when an entity
  no longer matches the fresh extraction, instead of silently dropping it
  and exporting the value. Pass `onMismatch: 'drop'` for the old behaviour.
- **Files with unredactable parts are refused by the writers (T177)** unless
  `allowUnredactable: true` is passed (`writeAnonymizedDocx*`,
  `writeAnonymizedXlsx*`, `redactOfficeFile`). `readDocx` / `readXlsx`
  report them in `extraction.unredactable` (`part`, `kind`, `label`) so a
  host can ask the user first; when allowed, `result.warnings` names every
  part copied verbatim.

### Added

- **Package-wide value scrub, "layer zero" (T172):** after the offset
  replacements, every known session value (entries, variants, name tokens)
  is replaced in every text node and attribute of every XML part of the
  package (`charts`, `diagrams`, `customXml`, `pivotCache`, `docProps`,
  rels and more), with a safety rule that never touches identifiers,
  geometry or layout attributes. `writeAnonymizedDocxWithReport` /
  `writeAnonymizedXlsxWithReport` return `{ blob, warnings }`.
- **New text parts and units (T174, T175):** charts (`c:v` caches, titles),
  SmartArt (`dgm:t`), DrawingML text (`a:t`), `customXml/item*.xml` leaf
  text, the whole `word/glossary/**` set, `numbering.xml` level text,
  `webSettings.xml` frame titles, `w:delInstrText`, OMML `m:t`; attribute
  units for field instruction arguments, content-control aliases, drawing
  alt text and bookmark names (renamed bookmarks keep `REF`, `PAGEREF`,
  `NOTEREF`, `HYPERLINK \l` and anchors valid). Tabs, breaks and
  non-breaking hyphens are emitted as separators, text boxes are separated
  from their host paragraph, `mc:Fallback` twins are redacted too, and a
  replacement never crosses a paragraph break.
- **Part policy (T177):** `classifyPart` tables for docx and xlsx (text /
  structural / unredactable / unknown), `describeUnredactableParts`,
  200 MB unpacked-size guard (`UnsupportedDocumentError` code
  `'too-large'`).
- **`UnsupportedDocumentError`** with codes `unrecognized-namespace`,
  `invalid-package`, `unredactable-parts`, `too-large`, `fast-saved`,
  `encrypted`; `extraction.empty`, `extraction.warnings`.
- **Engine (T185):** `createEngine(env, factories, { autoLoad: false })` makes
  `detect()` throw `ModelNotLoadedError` until the host calls `preload()`
  (hosts implement consent above Core); `serveEngine` validates every
  message and answers unknown or malformed ones with an `error` frame;
  verification markers carry `sha256:size` and are re-checked against the
  cached blob size.
- **Session (T182, T183):** `registerDocumentValues`, `lastAmbiguous()` /
  `getAmbiguousValues()`; surrogates are never a value (or a name token)
  that occurs in the document; single-pass exact restore with script-aware
  word boundaries; literal `[TYPE_N]` tokens in the input never collide
  with generated ones.
- **Tests:** `assertNoTrace` helper scanning every part and the raw archive
  in UTF-8, latin1 and UTF-16LE, 33 synthetic Office / .doc fixtures, a
  real-file corpus generated by LibreOffice in CI with an independent
  extraction check, a 30-document end-to-end session suite, adversarial
  regex inputs.

### Changed

- Regex rules are enabled by default (`regexEnabled` defaults to `true` when neither the host nor a saved setting says otherwise). Structured identifiers no longer depend on the model alone in a fresh profile (T203).
- ML spans are trimmed of surrounding punctuation before merging: a whitespace-split provider such as BardS.ai returned `Anna Nowak,` and the redacted text lost the comma (T204).

- **Strict OOXML is supported (T172):** transitional and
  `purl.oclc.org` namespaces are both read; a main part without a
  recognised body is refused (`unrecognized-namespace`) instead of being
  exported untouched.
- **Regex detection runs per line (T180)** (rules with `multiline: true`
  run on the whole text), which removes the multi-minute stalls on long
  prose; postal/city rules end on a letter and use a Unicode look-ahead
  instead of `\b` (T181).
- **False-positive filter (T181):** CJK / Thai values of 2 characters and
  Latin PERSON values of 2 characters (`Li`, `Ng`, `J.`) are kept; a short
  stoplist drops titles (`Mr`, `Dr`, `Jr`...). Propagation uses Unicode
  boundaries, exact offsets after `İ`, exact case for terms of 2
  characters, and skips lowercase hits of common-word names (`bill`,
  `mark`, `will`...).
- **Restore (T182):** `renameLabel` rejects empty and colliding labels;
  `importEntries` / `deserialize` validate every entry and cap at 10 000;
  `personTokens` is linear. Surrogate pools no longer contain common
  English words or names of 3 letters or fewer.
- **Metadata (T179):** `contentStatus`, `identifier`, `created`,
  `modified`, `lastPrinted`, `revision`, `version`, document statistics,
  `TitlesOfParts` / `HeadingPairs` are blanked, zeroed or normalised;
  comment and revision dates are set to 2000-01-01; `w:rsid*` attributes
  are removed; ZIP entries are dated 1980-01-01 with no comments.
- **Always scrubbed without detection (T174):** hyperlink tooltips,
  `mailto:` relationship targets, `w:docVars`, content-control tags without
  data binding.
- **Legacy .doc hardening (T178, security report 2026-09 H5, H6, M5, L2):**
  `readDocText` and `writeAnonymizedDoc` now throw `UnsupportedDocumentError`
  (`code: 'fast-saved'`) for incrementally saved files (`fComplex`, or
  `cQuickSaves > 0` on Word 97 files) and (`code: 'encrypted'`) for
  `fEncrypted` / `fObfuscated` files instead of returning partial or
  ciphertext output. `writeAnonymizedDoc` takes an optional
  `valueReplacements` list (same shape as `writeAnonymizedDocx`) and destroys
  every remaining byte occurrence of each original value and its 4+ character
  tokens, any case, in `WordDocument` (UTF-16LE), `Table` (UTF-16LE and
  cp1252) and `Data` (UTF-16LE), length-preserving. `SttbfRMark`,
  `GrpXstAtnOwners`, `SttbfBkmk`, `SttbSavedBy` and `AutosaveSource` are
  scrubbed alongside `SttbfAssoc`. New `inspectDoc(buffer)` reports the
  refusal flags and the presence of `Data`, `ObjectPool` and `Macros`
  streams (the latter two are still copied through; see README "Known
  limits: legacy .doc"). `UnsupportedDocumentError` is also exported from
  the main entry.

## [0.11.0] - 2026-09-23

### Changed

- **Variant-faithful restore (T171):** person variants still share one
  identity, but every distinct variant now gets its own token, so
  `deanonymize` writes back exactly what was there instead of the longest
  known form. In labeled mode the token keeps the group's number and adds
  a positional suffix: `[PERSON_2]` for "John Smith", `[PERSON_2_LAST]`
  for "Smith", `[PERSON_2_FIRST]` for "John", `_MIDDLE` / `_SHORT` /
  `_FULL` / `_ALT` for the other shapes, with a counter on collisions
  (`[PERSON_2_LAST_2]` for "smith"). In surrogate mode a variant that is a
  strict part of the canonical name takes the matching words of the
  surrogate with the variant's casing ("Smith" -> "Nowak", "smith" ->
  "nowak"); fuller forms and reshaped surrogates fall back to the group
  surrogate as before. Blanked mode is unchanged. The tolerant restore
  pass resolves mangled variant tokens like any other.
- **PERSON pre-pass in `anonymizeText`:** people are mapped before other
  entities, fullest name first and then in reading order, so a variant
  group always forms around the full name and several people are numbered
  in the order they appear (`[PERSON_1]` is now the first person in the
  text; other entity types keep their historical numbering order).
- **`renameLabel` returns the applied `[oldLabel, newLabel]` pairs** (was
  `void`). Renaming a group's base token re-derives its variant tokens
  (`[PERSON_1]` -> `[CLIENT]` takes `[PERSON_1_LAST]` to `[CLIENT_LAST]`);
  renaming a variant token renames only that token and detaches it from
  the group.
- `deserialize` / `importEntries` re-link variant tokens to their base and
  keep legacy many-to-one maps restoring the longest variant.

### Fixed

- **Office value scrubbing applies longer values first and sees URL-encoded
  forms:** hyperlink targets, field instructions and formula literals in
  .docx / .xlsx exports are scrubbed with the longest sensitive value first,
  so a name variant listed before the full name ("Kowalski" before
  "Jan Kowalski") no longer leaves "Jan" behind. External relationship
  targets also match the percent-encoded form of each value, so
  "Jan%20Kowalski" in a link is removed as a whole. `.docx` and `.xlsx`
  writers now share one `replaceSensitiveValues` implementation.

## [0.10.0] - 2026-09-23

### Added

- **GLiNER PII Base provider (T122):** new `gliner-base` provider for
  `knowledgator/gliner-pii-base-v1.0` (~197 MB quint8, Apache-2.0,
  pinned revision + SHA-256). Span-level (`markerV0`) decoding with
  zero-shot custom labels; strongest option for English and dates.
  Exported as `GlinerBaseProvider` plus `GLINER_BASE_MODEL_URL` /
  `_REVISION` / `_SHA256`, `buildSpanIndices` and `decodeSpanLogits`.
  `ProviderId` now includes `'gliner-base'` and `createEngine` registers it.

- **Office file redaction (T110):** `@doccloak/core/dom` gains
  `readXlsx` / `writeAnonymizedXlsx` / `isExcelFile` and a
  detection-driven `redactOfficeFile` / `analyzeOfficeFile` flow for
  .docx and .xlsx that keeps placeholders consistent with a live
  `AnonymizationSession`. `writeAnonymizedDocx` accepts an option to
  accept tracked changes (deletions dropped, insertions unwrapped,
  author/date change records removed). Defaults preserve the previous
  output byte-for-byte.

### Changed

- **Light model swapped (T121):** the `gliner` provider now loads
  `knowledgator/gliner-pii-small-v1.0` (~83 MB, same tokenizer family)
  instead of `gliner-pii-edge-v1.0`. Cached copies of the old edge model
  are evicted best-effort on load. Labels read "GLiNER PII Small".

- **Provider descriptions (T127):** registry copy reflects the 2026-08
  14-language benchmark. `pickDefaultProvider` is unchanged: `bardsai` on
  capable devices, `gliner` on mobile / low-memory devices.

- **ONNX Runtime 1.29.0:** providers import `onnxruntime-web/webgpu`
  (native WebGPU EP with wasm fallback). Hosts that self-host the ORT
  runtime files must now serve `ort-wasm-simd-threaded.asyncify.wasm`
  and `.asyncify.mjs` instead of the plain / `.jsep` pair.

### Fixed

- **bardsai with transformers.js 4.x:** subtoken alignment no longer calls
  the removed `tokenizer.model.convert_ids_to_tokens` (which made
  detection throw on transformers.js 4); it uses `tokenizer.tokenize()`.

## [0.9.0] - 2026-08-21

### Added

- **Secrets & credentials detection (T099/T116):** new `SECRET` and
  `API_KEY` entity types plus eleven universal regex rules covering AWS
  access keys, GitHub/Slack tokens, OpenAI/Anthropic/Google API keys,
  PEM private-key blocks, JWTs, connection strings with embedded
  credentials, `secret=`-style assignments and high-entropy tokens, and
  a GB driving-licence rule. Credentials never receive realistic
  stand-ins, even in surrogate mode they always fall back to typed
  placeholders, since a same-shape fake key still reads as a live
  credential.

- **Tolerant restore-token matching (T098):** new side-effect-free
  `@doccloak/core/restore-tokens` export that restores placeholders LLM
  replies have mangled, case changes (`[person_1]`), separator swaps
  (`[PERSON 1]`), markdown wrapping (`**[PERSON_1]**`), dropped brackets
  and stray edge punctuation. Restoration only happens on an unambiguous
  canonical hit; anything ambiguous is left exactly as the model wrote
  it, because a wrong restore silently corrupts the document while a
  missed one is visible and recoverable.

- **Model integrity verification:** `fetchModelBlob` verifies downloads
  against a pinned SHA-256 when the caller provides one and rejects
  mismatches with a dedicated `ModelIntegrityError` (the corrupt copy is
  discarded; verified cache entries carry a marker so they are not
  re-hashed). The GLiNER and bardsai providers export their pinned
  `*_MODEL_URL` / `*_MODEL_REVISION` / `*_MODEL_SHA256` constants.

- **Multilingual surrogates (T073):** realistic stand-ins now follow the
  original's language beyond EN/PL. New locale packs matching every
  region the web app's language picker offers: German, French, Spanish,
  Italian, Czech, Ukrainian, Dutch, Portuguese, Swedish, Norwegian,
  Danish, Finnish, Japanese and Chinese: given-name/surname pools with
  gender detection and surname feminization (-ova, -ska/-cka), month
  names for date shifting (genitive forms where dates inflect), street
  formats (Hauptstrasse 5 / 12 rue des Lilas / Calle del Sol 3 / Via dei
  Tigli 10 / vul. Zelena 98) and company pools with locale-detecting
  legal suffixes (GmbH, SARL, S.r.l., s.r.o., TOV) kept verbatim.
  Locale detection scores name-pool and surname matches per token
  (shared names like "Marie" resolve to the best-matching language);
  Cyrillic script resolves decisively. Non-Latin surrogate names fall
  back to an unrelated ASCII identity in derived email local parts.
  CJK names compose surname-first without spaces via a per-pack
  formatPerson hook (Chinese given-name length mirrored; kana decides
  Japanese, surname-prefix scoring separates kanji-only Japanese from
  Chinese, a Han script fallback catches unpooled surnames); CJK dates
  (2024\u5e743\u670815\u65e5) shift in place; Finnish dates keep the partitive.
  Bare legal suffixes (AB/AS) now require a preceding space, so 'SAAB'
  never sheds an 'AB'. Adding further locales is data-only (one
  LocalePack entry).

- **Person-variant unification (T057):** repeated mentions of the same
  person share one replacement. When a new PERSON value is a name-variant
  of an already-mapped one (case-insensitive token subset with at least
  one substantive shared token: "John" and "Smith" both match
  "John Smith"; "Mr. Smith" and "Person 11" do not), the session reuses
  its placeholder/surrogate instead of issuing a new one. The reverse map
  keeps the LONGEST variant, so restore always yields the fullest known
  form; `renameLabel` renames the whole variant group; `deserialize`
  keeps the longest variant canonical regardless of entry order.

- **Surrogate replacement mode (T043):** `AnonymizationSession` accepts a
  new `'surrogate'` mode in which replacements are realistic,
  shape-preserving stand-ins instead of typed placeholders: locale-aware
  fake names (EN + PL, gendered Polish surname endings), emails whose
  local part mirrors the in-session person surrogate on reserved example
  domains, dates shifted by a per-session day offset while keeping their
  format, phones/IBANs/IDs/cards that keep their shape (IBAN mod-97,
  PESEL and Luhn checksums valid; generated PESELs encode a 19th-century
  birth date and SSN shapes use the never-allocated 900-999 area, so a
  generated identifier can never be a real living person's). Generation
  is deterministic per session (seeded by a per-session salt, new
  `src/surrogates.ts` module) and collision-safe against every original
  value and every already-issued replacement in the session. The default
  mode remains `'labeled'` (typed placeholders); restore is unchanged
  exact-literal lookup. Surrogate-mode `serialize()` wraps the entry
  array in `{ mode, salt, entries }` so `deserialize()` reproduces the
  mode and salt; placeholder/blanked sessions keep the plain-array
  Python-parity schema byte-identically.

### Changed

- **Breaking (user-visible output):** `AnonymizationSession` now generates
  typed placeholders with per-type counters, e.g. `[PERSON_1]`, `[EMAIL_1]`,
  `[DATE_2]`, instead of the global `<<REDACTED_N>>`. Typed placeholders
  keep LLM answers coherent (pronouns, date reasoning, formatting), make
  protected text human-readable, and avoid the `<<...>>` token that
  Markdown-rendering chats can mangle. Placeholder type names are the
  stable uppercase `EntityType` ids, so every generated token matches
  `\[[A-Z_]+_\d+\]`.
- Blanked-mode replacements no longer consume counter numbers, so labeled
  placeholders number contiguously per type.
- `AnonymizationSession.deserialize` rebuilds the per-type counters from
  `[TYPE_N]` placeholders in the map, and `anonymize` skips any number
  already present in the reverse map (renamed labels included), so freshly
  issued placeholders never collide with restored or renamed ones.

### Backward compatibility

- Restoring is unchanged: `deanonymize` performs exact-literal replacement
  of whatever placeholder strings the map contains. Maps serialized before
  0.9.0 (or by the Python CLI's `save_map`) with `<<REDACTED_N>>` tokens
  still deserialize and restore old-format text byte-identically.
- The serialization schema (`original` / `replacement` / `entity_type`,
  Python `save_map` parity) is unchanged.

## [0.8.0] - 2026-07-27

First public release. The engine was extracted from the DocCloak web app
(https://github.com/WLojek/DocCloak) into this standalone Apache-2.0 package.

### Added

- `CoreEnv` environment abstraction (`kv`, `modelCache`, `fetch`, `wasm`,
  `loadTokenizer`, `hardware`, `persistStorage`) so the engine runs in web,
  extension and Node hosts without touching browser globals; in-memory
  `memoryKV()` / `memoryBlobCache()` helpers.
- Detection providers: GLiNER PII Edge (`gliner`, multi-language, custom
  labels) and BardS.ai EU PII (`bardsai`, 24 EU languages, 35 PII types),
  both on ONNX Runtime Web. Models download at runtime and are cached via
  `CoreEnv.modelCache`; they are not bundled.
- Regex rule set: universal rules plus 17 country-specific rule groups,
  selectable via `REGEX_REGIONS`.
- Detection pipeline: `detectEntities`, `detectWithRegex`,
  `resolveOverlaps`, `filterFalsePositives`, `propagateEntities`.
- `AnonymizationSession` placeholder mapping (labeled / blanked modes).
- Document handling: docx read/write and legacy `.doc` text extraction;
  OCR helpers for images (tesseract.js) behind the `./dom` entry.
- Engine assembly: `createEngine()` with settings persistence, provider
  registry, threshold defaults and hardware-based default-model heuristic.
- Transport-agnostic worker protocol (`./worker-protocol`):
  `serveEngine()` / `connectEngine()` over any `PortLike` port.
- Build pipeline: ESM + type declarations in `dist/` for the `.`, `./dom`
  and `./worker-protocol` entry points; tarball verified with publint and
  arethetypeswrong.
