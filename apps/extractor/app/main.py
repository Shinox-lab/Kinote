"""POST /extract: bytes in, an ExtractedDocument out. POST /thumbnails: bytes in, small pictures out. No storage, no network, no tenant knowledge."""
from __future__ import annotations

import asyncio
import base64
import logging
import os
import traceback
from typing import Any, Callable, Dict, Optional

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app import thumbnails
from app.errors import TimedOut, TooLarge, Unreadable
from app.schema import ExtractedDocument

# What Docling reads here; TXT, MD and CSV never reach this service and audio and video are only stored.
READS = {"pdf", "docx", "pptx", "xlsx", "png", "jpeg", "webp", "gif"}

# Warnings and errors reach the container's log without any logging setup.
log = logging.getLogger("extractor")

Convert = Callable[[bytes, str], Dict[str, Any]]


def _error(status: int, error: str) -> JSONResponse:
    # Fixed bodies: nothing about the file or its name is ever echoed.
    return JSONResponse(status_code=status, content={"error": error})


def _where(err: BaseException) -> str:
    """The exception's type and the line that raised it. Never its message, which could quote the file."""
    frames = traceback.extract_tb(err.__traceback__)
    at = f" at {os.path.basename(frames[-1].filename)}:{frames[-1].lineno}" if frames else ""
    return f"{type(err).__name__}{at}"


def create_app(
    convert: Optional[Convert] = None,
    max_chars: Optional[int] = None,
    concurrency: Optional[int] = None,
) -> FastAPI:
    if convert is None:
        from app.docling_convert import convert_with_docling

        convert = convert_with_docling
    limit = max_chars if max_chars is not None else int(os.environ.get("MAX_EXTRACTED_CHARS", "2000000"))
    # Docling is heavy: one conversion at a time unless told otherwise.
    gate = asyncio.Semaphore(concurrency or int(os.environ.get("EXTRACTOR_CONCURRENCY", "1")))
    # Not behind the same gate: a list's pictures need not wait for a long PDF to be read.
    thumbnail_gate = asyncio.Semaphore(1)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    async def health() -> Dict[str, str]:
        return {"status": "ok"}

    @app.post("/extract")
    async def extract(request: Request) -> JSONResponse:
        file_type = request.headers.get("x-file-type", "")
        body = await request.body()
        # What the log says about a file: its type and size, never its name.
        about = f"{file_type if file_type in READS else 'unknown type'}, {len(body)} bytes"
        if file_type not in READS or len(body) == 0:
            log.warning("refused (%s): empty, or a type this service does not read", about)
            return _error(422, "unreadable")
        try:
            async with gate:
                raw = await run_in_threadpool(convert, body, file_type)
            doc = ExtractedDocument.model_validate(raw)
        except Unreadable as err:
            log.warning("unreadable (%s): %s", about, err)
            return _error(422, "unreadable")
        except TimedOut as err:
            log.warning("timed out (%s): %s", about, err)
            return _error(422, "timed_out")
        except TooLarge:
            return _error(413, "too_large")
        except (ValidationError, Exception) as err:  # noqa: BLE001 - never leak the cause to the caller
            log.error("failed (%s): %s", about, _where(err))
            return _error(500, "internal")
        if sum(len(s.text) for s in doc.sections) > limit:
            return _error(413, "too_large")
        return JSONResponse(status_code=200, content=doc.model_dump())

    @app.post("/thumbnails")
    async def small_pictures(request: Request) -> JSONResponse:
        file_type = request.headers.get("x-file-type", "")
        body = await request.body()
        try:
            async with thumbnail_gate:
                made = await run_in_threadpool(thumbnails.make, body, file_type)
        except Exception as err:  # noqa: BLE001 - never leak the cause to the caller
            log.error("thumbnails failed (%d bytes): %s", len(body), _where(err))
            return _error(500, "internal")
        if made is None:
            return _error(422, "none")
        return JSONResponse(status_code=200, content={str(size): base64.b64encode(data).decode("ascii") for size, data in made.items()})

    return app


def build() -> FastAPI:
    return create_app()
