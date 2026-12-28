"""Small pictures of a picture or of a PDF's first page. The file is opened in a process of its own, with a limit on its
time and its memory: one that unpacks to gigabytes, or never ends, takes only that process with it."""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
from io import BytesIO
from typing import Any, Dict, Optional

SIZES = (640, 320)
# By what the file was found to be: only that reader is tried.
FORMATS = {"png": "PNG", "jpeg": "JPEG", "webp": "WEBP", "gif": "GIF"}
MAKES = {*FORMATS, "pdf"}
# A picture of more pixels is not opened: at four bytes each this is 200 MB.
MAX_PIXELS = 50_000_000
SECONDS = 20.0
MEMORY_MB = 1024


def make(data: bytes, file_type: str, seconds: float = SECONDS, memory_mb: int = MEMORY_MB) -> Optional[Dict[int, bytes]]:
    """WebP by its longest side in pixels, or None when there is none to make."""
    if file_type not in MAKES or not data:
        return None
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.thumbnails", file_type, str(memory_mb)],
            input=data,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=seconds,
            cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        )
    except subprocess.TimeoutExpired:
        return None
    if done.returncode != 0:
        return None
    return {int(size): base64.b64decode(picture) for size, picture in json.loads(done.stdout).items()}


def _limit(memory_mb: int) -> None:
    import resource

    limit = memory_mb * 1024 * 1024
    resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # Reading text for search comes first.
    os.nice(10)


def _picture(data: bytes, file_type: str) -> Any:
    from PIL import Image, ImageOps

    # Ours, checked before a pixel is read; Pillow's own only warns at this size.
    Image.MAX_IMAGE_PIXELS = None
    img = Image.open(BytesIO(data), formats=[FORMATS[file_type]])
    if img.width * img.height > MAX_PIXELS:
        raise ValueError("too many pixels")
    # A JPEG can be read smaller at once.
    img.draft("RGB", (SIZES[0] * 2, SIZES[0] * 2))
    img.load()
    turned = ImageOps.exif_transpose(img)
    if turned.mode.startswith("I;16"):
        return turned.point(lambda v: v * (1 / 256)).convert("L").convert("RGB")
    return turned.convert("RGBA" if turned.has_transparency_data else "RGB")


def _first_page(data: bytes) -> Any:
    import pypdfium2

    page = pypdfium2.PdfDocument(data)[0]
    width, height = page.get_size()
    return page.render(scale=SIZES[0] / max(width, height, 1)).to_pil().convert("RGB")


def _child(file_type: str, memory_mb: int) -> None:
    _limit(memory_mb)
    data = sys.stdin.buffer.read()
    img = _first_page(data) if file_type == "pdf" else _picture(data, file_type)
    from PIL import Image

    out: Dict[int, str] = {}
    for size in SIZES:
        # Never larger than it was; each from the one before, which is quicker and looks the same.
        img.thumbnail((size, size), Image.Resampling.LANCZOS)
        made = BytesIO()
        img.save(made, "WEBP", quality=80, exif=b"", icc_profile=b"", xmp=b"")
        out[size] = base64.b64encode(made.getvalue()).decode("ascii")
    sys.stdout.write(json.dumps(out))


if __name__ == "__main__":
    _child(sys.argv[1], int(sys.argv[2]))
