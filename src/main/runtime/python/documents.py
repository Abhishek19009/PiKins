"""Bounded document reading/rendering only. Never execute macros, formulas or embedded scripts."""
import json
import sys
import zipfile
from pathlib import Path

MAX_EXPANDED = 100_000_000
MAX_MEMBER = 30_000_000
MAX_TEXT = 2_000_000
MAX_UNITS = 2000

def check_office(file, kind):
    required = {"docx": "word/document.xml", "pptx": "ppt/presentation.xml", "xlsx": "xl/workbook.xml"}[kind]
    with zipfile.ZipFile(file) as archive:
        entries = archive.infolist()
        if len(entries) > 10000 or sum(v.file_size for v in entries) > MAX_EXPANDED or any(v.file_size > MAX_MEMBER for v in entries):
            raise ValueError("Office archive exceeds safe expansion limits.")
        if required not in archive.namelist() or "[Content_Types].xml" not in archive.namelist():
            raise ValueError("Not a valid " + kind.upper() + " document.")
        for entry in entries:
            if entry.filename.lower().endswith((".xml", ".rels")):
                xml = archive.read(entry).upper()
                if b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
                    raise ValueError("XML document entities are not supported.")

class Text:
    def __init__(self):
        self.parts = []
        self.length = 0
        self.truncated = False
        self.warnings = []

    def add(self, value):
        value = str(value) + "\n"
        room = MAX_TEXT - self.length
        if len(value) > room:
            self.truncated = True
            value = value[:room]
        self.parts.append(value)
        self.length += len(value)
        return self.length < MAX_TEXT

    def result(self, offset, limit):
        full = "".join(self.parts)
        text = full[offset:offset + limit]
        more = offset + len(text) < len(full)
        warnings = list(self.warnings)
        if self.truncated:
            warnings.append("Extraction stopped at its safety limit; use focused Python processing or PDF page images for remaining content.")
        if not full.strip():
            warnings.append("No extractable text. Scanned PDFs may need ocr_pdf_pages for text; OCR was not performed.")
        return {"text": text, "totalCharacters": len(full), "nextOffset": offset + len(text) if more else None, "warnings": warnings}

def read_pdf(file, result):
    from pypdf import PdfReader
    reader = PdfReader(file)
    if reader.is_encrypted:
        raise ValueError("Password-protected PDFs are not supported. Attach an unlocked copy.")
    native_text = 0
    for index, page in enumerate(reader.pages):
        if index >= MAX_UNITS:
            result.truncated = True
            break
        result.add("\n[Page %d]" % (index + 1))
        text = page.extract_text() or ""
        native_text += len(text.strip())
        if not result.add(text):
            break
    if not native_text:
        result.warnings.append("No extractable native PDF text. This may be a scanned PDF; use ocr_pdf_pages with a vision-capable model for text. OCR was not performed.")
    result.warnings.append("PDF text extraction does not preserve all visual layout. Use ocr_pdf_pages for scanned text and render_pdf_pages for diagrams or page appearance.")

def read_docx(file, result):
    from docx import Document
    from docx.text.paragraph import Paragraph
    document = Document(file)
    for block in document.iter_inner_content():
        if isinstance(block, Paragraph):
            if not result.add(block.text):
                break
        else:
            for row in block.rows:
                if not result.add(" | ".join(cell.text for cell in row.cells)):
                    break
        if result.truncated:
            break
    for index, section in enumerate(document.sections):
        if index >= MAX_UNITS or result.truncated:
            break
        for label, area in (("Header", section.header), ("Footer", section.footer)):
            content = "\n".join(p.text for p in area.paragraphs)
            if content.strip():
                result.add("[%s section %d]\n%s" % (label, index + 1, content))
    result.warnings.append("Text/tables are extracted; tracked changes, embedded objects and rendered pagination are not reproduced.")

def slide_shapes(shapes, result):
    for shape in shapes:
        if hasattr(shape, "shapes"):
            slide_shapes(shape.shapes, result)
        if getattr(shape, "has_text_frame", False):
            result.add(shape.text_frame.text)
        if getattr(shape, "has_table", False):
            for row in shape.table.rows:
                result.add(" | ".join(cell.text for cell in row.cells))
        if getattr(shape, "has_chart", False):
            for series in shape.chart.series:
                result.add("[Chart series] %s: %s" % (series.name, list(series.values)))
        if result.truncated:
            return

def read_pptx(file, result):
    from pptx import Presentation
    document = Presentation(file)
    for index, slide in enumerate(document.slides):
        if index >= MAX_UNITS:
            result.truncated = True
            break
        result.add("\n[Slide %d]" % (index + 1))
        slide_shapes(slide.shapes, result)
        if slide.has_notes_slide:
            frame = slide.notes_slide.notes_text_frame
            if frame and frame.text.strip():
                result.add("[Speaker notes]\n" + frame.text)
        if result.truncated:
            break
    result.warnings.append("Slide text, tables, chart series and notes are extracted; this is not a rendered slide preview.")

def read_xlsx(file, result):
    from openpyxl import load_workbook
    formulas = load_workbook(file, read_only=True, data_only=False, keep_links=False)
    values = load_workbook(file, read_only=True, data_only=True, keep_links=False)
    cells = 0
    try:
        for sheet in formulas.worksheets:
            result.add("\n[Sheet: %s%s]" % (sheet.title, " (hidden)" if sheet.sheet_state != "visible" else ""))
            cached = values[sheet.title]
            sheet.reset_dimensions()
            cached.reset_dimensions()
            for row, value_row in zip(sheet.iter_rows(), cached.iter_rows()):
                parts = []
                for cell, value in zip(row, value_row):
                    cells += 1
                    if cells > 200000:
                        result.truncated = True
                        break
                    if cell.value is not None:
                        item = "%s=%s" % (cell.coordinate, cell.value)
                        if cell.data_type == "f":
                            item += " [cached: %s]" % (value.value if value.value is not None else "unavailable")
                        parts.append(item)
                if parts:
                    result.add(" | ".join(parts))
                if result.truncated:
                    break
            if result.truncated:
                break
    finally:
        formulas.close()
        values.close()
    result.warnings.append("Formulas are not executed or recalculated; cached values may be absent or stale. Macros and external links are not executed.")

def render_pdf(file, pages, directory):
    import pypdfium2 as pdfium
    if not isinstance(pages, list) or not 1 <= len(pages) <= 8 or any(type(p) is not int or p < 1 for p in pages):
        raise ValueError("Choose 1 to 8 one-based PDF pages.")
    outputs = []
    with pdfium.PdfDocument(file) as document:
        for number in pages:
            if number > len(document):
                raise ValueError("PDF page %d does not exist (total %d)." % (number, len(document)))
            page = document[number - 1]
            try:
                width, height = page.get_size()
                if min(width, height) <= 0 or max(width, height) > 100000:
                    raise ValueError("Invalid PDF page dimensions.")
                bitmap = page.render(scale=min(2, 1800 / max(width, height)))
                try:
                    name = "page-%d.png" % number
                    bitmap.to_pil().save(Path(directory) / name)
                    outputs.append(name)
                finally:
                    bitmap.close()
            finally:
                page.close()
        return {"files": outputs, "totalPages": len(document)}

def main():
    action, file, kind, output = sys.argv[1:5]
    file = Path(file)
    if file.stat().st_size > 25_000_000:
        raise ValueError("Documents must be at most 25 MB.")
    if action == "read":
        offset, limit = map(int, sys.argv[5:7])
        if not 0 <= offset <= MAX_TEXT or not 1 <= limit <= 50000:
            raise ValueError("Invalid extraction range.")
        if kind != "pdf":
            check_office(file, kind)
        result = Text()
        {"pdf": read_pdf, "docx": read_docx, "pptx": read_pptx, "xlsx": read_xlsx}[kind](file, result)
        value = result.result(offset, limit)
    elif action == "render" and kind == "pdf":
        value = render_pdf(file, json.loads(sys.argv[5]), Path(output).parent)
    else:
        raise ValueError("Unsupported document operation.")
    Path(output).write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(type(error).__name__ + ": " + str(error), file=sys.stderr)
        sys.exit(1)
