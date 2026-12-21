"""What a Docling result means for us: only a complete success is indexed. Stubs, no models."""
from types import SimpleNamespace as NS

import pytest

from app.docling_convert import interpret
from app.errors import TimedOut, Unreadable


class TextItem(NS):
    pass


def result(status, texts=("hello",)):
    doc = NS(
        pages={1: object()},
        iterate_items=lambda: [(TextItem(text=t, prov=[NS(page_no=1)]), 0) for t in texts],
    )
    return NS(status=NS(name=status), document=doc)


def test_a_success_is_mapped():
    doc = interpret(result("SUCCESS"), "pdf")
    assert doc["pageCount"] == 1 and doc["ocrUsed"] is False
    assert [s["text"] for s in doc["sections"]] == ["hello"]


def test_an_image_reports_ocr():
    assert interpret(result("SUCCESS"), "png")["ocrUsed"] is True


@pytest.mark.parametrize("status", ["PARTIAL_SUCCESS", "FAILURE", "SKIPPED", "PENDING", "STARTED"])
def test_anything_short_of_success_is_unreadable_never_a_silent_partial_index(status):
    with pytest.raises(Unreadable):
        interpret(result(status), "pdf")


def error(category, message, page_no=1):
    return NS(
        component_type=NS(value="pipeline"),
        module_name="StandardPdfPipeline",
        error_message=message,
        category=NS(value=category),
        page_no=page_no,
    )


def refused(status, errors):
    return NS(status=NS(name=status), document=None, errors=errors)


def test_running_out_of_time_is_told_apart_from_an_unreadable_file():
    with pytest.raises(TimedOut):
        interpret(refused("PARTIAL_SUCCESS", [error("timeout", "document timeout exceeded")]), "pdf")


def test_a_refusal_carries_why_for_the_log():
    with pytest.raises(Unreadable) as caught:
        interpret(refused("FAILURE", [error("unknown", "not enough\nmemory: " + "x" * 1000, page_no=3)]), "pdf")
    reason = str(caught.value)
    assert reason.startswith("status=FAILURE; StandardPdfPipeline unknown page 3: not enough memory: xxx")
    assert "\n" not in reason and len(reason) < 500


def test_a_long_document_logs_a_few_errors_and_counts_the_rest():
    with pytest.raises(Unreadable) as caught:
        interpret(refused("FAILURE", [error("unknown", "bad", page_no=n) for n in range(1, 101)]), "pdf")
    assert str(caught.value).endswith("page 3: bad; and 97 more")


def test_the_log_keeps_the_end_of_an_ordinary_message_where_the_cause_is():
    long = "backend_failure: docling-parse could not load document " + "a" * 64 + ": Failed to load document (PDFium: Incorrect password)."
    with pytest.raises(Unreadable) as caught:
        interpret(refused("FAILURE", [error("backend_failure", long, page_no=None)]), "pdf")
    assert "Incorrect password" in str(caught.value)
