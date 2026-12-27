"""Real files through the real child process: nothing here is replaced."""
import base64
import struct
import time
import zlib
from io import BytesIO

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import thumbnails
from app.main import create_app


def saved(img, fmt, **kw):
    out = BytesIO()
    img.save(out, fmt, **kw)
    return out.getvalue()


def opened(data):
    img = Image.open(BytesIO(data))
    assert img.format == "WEBP"
    return img


def halves(width, height, left, right):
    img = Image.new("RGB", (width, height), left)
    img.paste(right, (width // 2, 0, width, height))
    return img


def near(pixel, colour):
    return all(abs(a - b) < 24 for a, b in zip(pixel, colour))


RED, BLUE, GREEN = (220, 20, 20), (20, 20, 220), (20, 200, 20)


def test_a_picture_in_two_sizes():
    made = thumbnails.make(saved(halves(1600, 800, RED, BLUE), "PNG"), "png")
    assert set(made) == {320, 640}
    assert opened(made[320]).size == (320, 160)
    large = opened(made[640]).convert("RGB")
    assert large.size == (640, 320)
    assert near(large.getpixel((20, 100)), RED) and near(large.getpixel((620, 100)), BLUE)


def test_a_turned_photo_is_upright_and_carries_no_notes():
    img = halves(1200, 800, RED, BLUE)
    notes = Image.Exif()
    notes[0x0112] = 6  # Turned a quarter: the left of the file is the top of the photo.
    notes[0x010F] = "SecretCamera"
    data = saved(img, "JPEG", exif=notes, quality=95)
    assert b"SecretCamera" in data
    made = thumbnails.make(data, "jpeg")
    out = opened(made[640]).convert("RGB")
    assert out.size == (427, 640)
    assert near(out.getpixel((200, 30)), RED) and near(out.getpixel((200, 610)), BLUE)
    for data in made.values():
        assert b"SecretCamera" not in data
        assert not opened(data).getexif()
        assert "icc_profile" not in opened(data).info


def test_the_first_frame_of_a_moving_gif():
    frames = [Image.new("RGB", (700, 700), c) for c in (GREEN, RED, BLUE)]
    out = opened(thumbnails.make(saved(frames[0], "GIF", save_all=True, append_images=frames[1:], duration=50), "gif")[320])
    assert getattr(out, "n_frames", 1) == 1
    assert near(out.convert("RGB").getpixel((100, 100)), GREEN)


def test_what_is_see_through_stays_so():
    img = Image.new("RGBA", (800, 800), (0, 0, 0, 0))
    img.paste((*RED, 255), (0, 0, 400, 800))
    out = opened(thumbnails.make(saved(img, "WEBP", lossless=True), "webp")[320]).convert("RGBA")
    assert out.getpixel((300, 100))[3] == 0
    assert out.getpixel((50, 100))[3] == 255


@pytest.mark.parametrize("mode", ["P", "L", "1", "CMYK", "I;16"])
def test_every_kind_of_colour(mode):
    img = Image.new("L", (800, 600), 128).convert("I;16").point(lambda v: v * 256) if mode == "I;16" else halves(800, 600, RED, BLUE).convert(mode)
    fmt = "JPEG" if mode == "CMYK" else "PNG"
    out = opened(thumbnails.make(saved(img, fmt), fmt.lower())[320])
    assert out.size == (320, 240)
    if mode == "I;16":
        assert near(out.convert("RGB").getpixel((100, 100)), (128, 128, 128))


def test_a_small_picture_is_not_made_larger():
    made = thumbnails.make(saved(Image.new("RGB", (90, 60), GREEN), "PNG"), "png")
    assert opened(made[320]).size == (90, 60)
    assert opened(made[640]).size == (90, 60)


def test_a_very_long_picture_keeps_a_pixel():
    assert opened(thumbnails.make(saved(Image.new("RGB", (4000, 2), GREEN), "PNG"), "png")[320]).size == (320, 1)


def test_the_first_page_of_a_pdf():
    pages = [Image.new("RGB", (600, 800), c) for c in (GREEN, RED)]
    out = opened(thumbnails.make(saved(pages[0], "PDF", save_all=True, append_images=pages[1:]), "pdf")[640])
    assert max(out.size) == 640 and min(out.size) == 480
    assert near(out.convert("RGB").getpixel((200, 200)), GREEN)


def bomb(width, height):
    """A PNG that says it is that large, in a few hundred bytes."""

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    row = zlib.compressobj(9)
    body = b"".join([row.compress(b"\0" * (width // 8 + 1) * 1000) for _ in range(3)]) + row.flush()
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 1, 0, 0, 0, 0)) + chunk(b"IDAT", body) + chunk(b"IEND", b"")


@pytest.mark.parametrize(
    "data, kind",
    [
        (saved(Image.new("1", (10_000, 6_000)), "PNG"), "png"),
        (bomb(60_000, 60_000), "png"),
        (b"\x89PNG\r\n\x1a\nnot a picture at all", "png"),
        (saved(Image.new("RGB", (900, 900), RED), "PNG")[:200], "png"),
        (b"%PDF-1.7\nnot a document", "pdf"),
        (b"PK\x03\x04", "docx"),
        # A picture of another kind than was said: only that kind is tried.
        (saved(Image.new("RGB", (9, 9)), "TIFF"), "png"),
        (b"", "png"),
    ],
    ids=["60 megapixels", "gigapixels", "not a picture", "cut short", "not a pdf", "word", "another kind", "empty"],
)
def test_none_is_made_of(data, kind):
    assert thumbnails.make(data, kind) is None


def test_one_that_runs_past_its_time_is_stopped():
    data = saved(Image.effect_noise((6900, 6900), 90), "PNG")
    start = time.monotonic()
    assert thumbnails.make(data, "png", seconds=0.2) is None
    assert time.monotonic() - start < 3


def test_one_that_needs_too_much_memory_is_stopped():
    assert thumbnails.make(saved(Image.new("RGB", (6000, 6000), RED), "PNG"), "png", memory_mb=96) is None


def client():
    return TestClient(create_app(convert=lambda *a: {}), raise_server_exceptions=False)


def test_over_http():
    res = client().post("/thumbnails", content=saved(Image.new("RGB", (800, 400), GREEN), "PNG"), headers={"x-file-type": "png"})
    assert res.status_code == 200
    assert set(res.json()) == {"320", "640"}
    assert opened(base64.b64decode(res.json()["640"])).size == (640, 320)


def test_over_http_none():
    res = client().post("/thumbnails", content=b"broken", headers={"x-file-type": "png"})
    assert res.status_code == 422
    assert res.json() == {"error": "none"}
