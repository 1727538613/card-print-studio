"""Developer evidence check for the files downloaded by tests/e2e.mjs.

Usage (from web/):  python tests/validate_exports.py artifacts/e2e
Requires Pillow, lxml, pypdf (the same bundled Python dependencies used for
the original Word/PDF work). Uses only synthetic downloaded artifacts.
"""

from __future__ import annotations

import io
import json
import sys
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

from lxml import etree
from PIL import Image
from pypdf import PdfReader
from pypdf.generic import ContentStream


NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
EMU_PER_MM = 36_000
PAGE_MM = (210, 297)
SAFE_MARGIN_MM = (6.5, 12.5)
PT_PER_MM = 72 / 25.4

CASES = [
    {"name": "mixed-batch", "pages": [9, 9, 2], "copies": 4, "unique_images": 5},
    {"name": "twelve-designs-4copies", "pages": [9, 9, 9, 9, 9, 3], "copies": 4, "unique_images": 12},
    {"name": "three-designs-9copies", "pages": [9, 9, 9], "copies": 9, "unique_images": 3},
    {"name": "portrait-screenshot", "pages": [4], "copies": 4, "unique_images": 1},
    {
        "name": "custom-layout",
        "pages": [12, 4],
        "copies": 4,
        "unique_images": 4,
        "card_size_mm": [46, 66],
        "gap_mm": 3,
    },
    {
        "name": "per-card-copies",
        "pages": [9, 9, 2],
        "copies_per_image": [4, 9, 6, 1],
        "unique_images": 4,
    },
]


def mat_mul(a, b):
    """Compose affine maps in PDF order: a then b; tuple = (a,b,c,d,e,f)."""
    return (
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
    )


def pdf_draw_matrices(page, reader):
    """Return draw bounds (mm, top-origin) for every image invocation on a page."""
    ops = ContentStream(page.get_contents(), reader).operations
    ctm = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    stack = []
    draws = []
    for operands, operator in ops:
        op = operator.decode()
        if op == "q":
            stack.append(ctm)
        elif op == "Q":
            ctm = stack.pop()
        elif op == "cm":
            ctm = mat_mul(ctm, tuple(float(v) for v in operands))
        elif op == "Do":
            assert str(operands[0]).startswith("/Image")
            a, b, c, d, e, f = ctm
            xs, ys = [], []
            for x, y in ((0, 0), (1, 0), (0, 1), (1, 1)):
                xs.append((a * x + c * y + e) / PT_PER_MM)
                ys.append((b * x + d * y + f) / PT_PER_MM)
            draws.append(
                {
                    "x": min(xs),
                    "y": PAGE_MM[1] - max(ys),
                    "w": max(xs) - min(xs),
                    "h": max(ys) - min(ys),
                }
            )
    return draws


def close(a, b, tolerance=0.015):
    return abs(a - b) <= tolerance


def check_case(directory: Path, case: dict) -> dict:
    name = case["name"]
    docx_path, pdf_path = directory / f"{name}.docx", directory / f"{name}.pdf"
    assert docx_path.is_file() and pdf_path.is_file(), f"missing exported {name}"
    expected_counts = case["pages"]
    total = sum(expected_counts)
    copies_per_image = case.get("copies_per_image", [case.get("copies", 4)] * case["unique_images"])
    assert len(copies_per_image) == case["unique_images"]
    assert sum(copies_per_image) == total
    card_width, card_height = case.get("card_size_mm", (63, 88))
    gap = case.get("gap_mm", 4)
    usable_width = PAGE_MM[0] - 2 * SAFE_MARGIN_MM[0]
    usable_height = PAGE_MM[1] - 2 * SAFE_MARGIN_MM[1]
    cols = int((usable_width + gap) / (card_width + gap) + 1e-9)
    rows = int((usable_height + gap) / (card_height + gap) + 1e-9)
    assert cols >= 1 and rows >= 1
    block_width = cols * card_width + (cols - 1) * gap
    block_height = rows * card_height + (rows - 1) * gap
    left = (PAGE_MM[0] - block_width) / 2
    top = (PAGE_MM[1] - block_height) / 2
    slots_per_page = cols * rows
    assert len(expected_counts) == (total + slots_per_page - 1) // slots_per_page
    assert all(count == slots_per_page for count in expected_counts[:-1])
    assert 0 < expected_counts[-1] <= slots_per_page
    hits = {
        "name": name,
        "exportedPages": len(expected_counts),
        "exportedPlacements": total,
        "docxBytes": docx_path.stat().st_size,
        "pdfBytes": pdf_path.stat().st_size,
    }
    with ZipFile(docx_path) as z:
        assert z.testzip() is None
        root = etree.fromstring(z.read("word/document.xml"))
        rels = etree.fromstring(z.read("word/_rels/document.xml.rels"))
        rid_to_media = {r.get("Id"): "word/" + r.get("Target") for r in rels}
        paragraphs = root.findall("./w:body/w:p", NS)
        assert len(paragraphs) == len(expected_counts)
        assert [len(p.findall(".//wp:anchor", NS)) for p in paragraphs] == expected_counts
        assert not root.findall(".//wp:inline", NS)
        breaks = [p.find("./w:pPr/w:pageBreakBefore", NS) for p in paragraphs]
        assert breaks[0] is not None and breaks[0].get(f"{{{NS['w']}}}val") == "false"
        assert all(b is not None and b.get(f"{{{NS['w']}}}val") in (None, "true", "1") for b in breaks[1:])
        sect = root.find(".//w:sectPr", NS)
        pg_sz, pg_mar = sect.find("w:pgSz", NS), sect.find("w:pgMar", NS)
        assert pg_sz.get(f"{{{NS['w']}}}w") == "11906" and pg_sz.get(f"{{{NS['w']}}}h") == "16838"
        assert all(pg_mar.get(f"{{{NS['w']}}}{edge}") == "0" for edge in ("top", "bottom", "left", "right", "header", "footer", "gutter"))

        media = {n: z.read(n) for n in z.namelist() if n.startswith("word/media/")}
        assert len(media) == case["unique_images"]
        dims = {}
        for filename, data in media.items():
            image = Image.open(io.BytesIO(data))
            dims[filename] = image.size
        docx_pages = []
        uses = Counter()
        docpr_ids = []
        for page in paragraphs:
            page_boxes = []
            anchors = page.findall(".//wp:anchor", NS)
            for slot, anchor in enumerate(anchors):
                rid = anchor.find(".//a:blip", NS).get(f"{{{NS['r']}}}embed")
                media_name = rid_to_media[rid]
                uses[media_name] += 1
                pw, ph = dims[media_name]
                extent = anchor.find("wp:extent", NS)
                width, height = int(extent.get("cx")) / EMU_PER_MM, int(extent.get("cy")) / EMU_PER_MM
                expected_scale = min(card_width / pw, card_height / ph)
                assert close(width, pw * expected_scale) and close(height, ph * expected_scale)
                assert width <= card_width + 1e-5 and height <= card_height + 1e-5
                x = int(anchor.find("wp:positionH/wp:posOffset", NS).text) / EMU_PER_MM
                y = int(anchor.find("wp:positionV/wp:posOffset", NS).text) / EMU_PER_MM
                col, row = slot % cols, slot // cols
                expected_x = left + col * (card_width + gap) + (card_width - width) / 2
                expected_y = top + row * (card_height + gap) + (card_height - height) / 2
                assert close(x, expected_x) and close(y, expected_y), (name, media_name, x, expected_x, y, expected_y)
                assert anchor.find("wp:wrapNone", NS) is not None
                assert anchor.get("behindDoc") in (None, "0", "false")
                docpr_ids.append(anchor.find("wp:docPr", NS).get("id"))
                page_boxes.append({"x": x, "y": y, "w": width, "h": height, "media": media_name})
            # no overlaps within a page
            for i, a in enumerate(page_boxes):
                for b in page_boxes[i + 1 :]:
                    ox = min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"])
                    oy = min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"])
                    assert not (ox > 0.001 and oy > 0.001)
            docx_pages.append(page_boxes)
        assert len(set(docpr_ids)) == total
        assert sorted(uses.values()) == sorted(copies_per_image), uses
        hits["docxUniqueImages"] = len(media)
        hits["docxCopiesPerImage"] = copies_per_image if "copies_per_image" in case else case["copies"]
        hits["docxDrawingIdsUnique"] = True

    pdf = PdfReader(str(pdf_path))
    assert len(pdf.pages) == len(expected_counts)
    pdf_pages = []
    unique_xrefs = set()
    for page in pdf.pages:
        assert close(float(page.mediabox.width) / PT_PER_MM, PAGE_MM[0], 0.005)
        assert close(float(page.mediabox.height) / PT_PER_MM, PAGE_MM[1], 0.005)
        for ref in page["/Resources"]["/XObject"].values():
            obj = ref.get_object()
            if obj.get("/Subtype") == "/Image":
                unique_xrefs.add(ref.idnum)
        pdf_pages.append(pdf_draw_matrices(page, pdf))
    assert len(unique_xrefs) == case["unique_images"]
    assert [len(p) for p in pdf_pages] == expected_counts
    # Same positions and fit as the Word document, page by page and slot by slot.
    max_error = 0.0
    for dp, pp in zip(docx_pages, pdf_pages):
        for d, p in zip(dp, pp):
            for key in ("x", "y", "w", "h"):
                max_error = max(max_error, abs(d[key] - p[key]))
                assert close(d[key], p[key], 0.02), (name, key, d, p)
    hits["pdfUniqueImages"] = len(unique_xrefs)
    hits["maxWordPdfCoordinateErrorMm"] = round(max_error, 5)
    hits["wordPdfMatch"] = True
    return hits


if __name__ == "__main__":
    directory = Path(sys.argv[1] if len(sys.argv) > 1 else "artifacts/e2e")
    results = [check_case(directory, case) for case in CASES]
    output = directory / "layout-validation.json"
    output.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    for row in results:
        print("PASS", json.dumps(row, ensure_ascii=False))
    print(f"Saved {output}")
