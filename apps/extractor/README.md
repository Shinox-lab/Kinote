# Extractor

Docling behind one endpoint. The worker sends a file's bytes and gets text with structure back; the service has no
storage, no database and no tenant knowledge, and in compose no network except the worker's.

- `POST /extract`: body = the file bytes; headers `X-File-Type` (`pdf docx pptx xlsx png jpeg webp gif`) and
  `X-File-Name` (URL-encoded, never trusted or logged). `200` with an `ExtractedDocument`
  (`packages/contracts`, `ExtractedDocumentSchema`), `422 {"error":"unreadable"}` for a file that is encrypted,
  damaged or of a type this service does not read, `422 {"error":"timed_out"}` for one that hit the time limit, `413 {"error":"too_large"}` when the text exceeds
  `MAX_EXTRACTED_CHARS`, `500 {"error":"internal"}` for anything else (never with file content).
- `POST /thumbnails`: body = the file bytes; header `X-File-Type` (`pdf png jpeg webp gif`). `200` with
  `{"320": …, "640": …}`, base64 WebP pictures of the file (a PDF's first page) whose longer side is at most that,
  upright and without the file's own notes (camera, place); `422 {"error":"none"}` when there is none to make: damaged,
  above 50 megapixels, or over its 20 seconds or 1 GB. Each is made in a process of its own (`app/thumbnails.py`), one at
  a time, beside `/extract`.
- `GET /health`.
- Only a complete Docling success is returned: a partial result (pages that failed, or the per-document time limit
  `EXTRACTOR_DOCUMENT_TIMEOUT_S`, default 200 s, kept under the worker's `EXTRACTOR_TIMEOUT_MS`) is a `422`,
  never a silently incomplete index.
- Every refused file writes one line to the log saying why (Docling's status and its first errors, with the file's type
  and size, never its name). A crash logs the exception's type and line, not its message.
- Pages: the page for a PDF, the sheet number for a spreadsheet, the slide number for a deck.
- `ocrUsed` is true for image uploads; Docling does not say whether a scanned PDF page needed OCR.
- TXT, MD and CSV never come here (the worker reads them); audio and video are only stored.

Run the unit tests: `pip install -r requirements-dev.txt && python -m pytest` (the real-pipeline tests in
`tests/test_docling.py` need the models: `EXTRACTOR_DOCLING_TESTS=1`, easiest inside the image:
`docker build -f apps/extractor/Dockerfile --target test -t lw-extractor-test . &&
docker run --rm -e EXTRACTOR_DOCLING_TESTS=1 lw-extractor-test`).
