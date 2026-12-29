"""content.md: el texto del deck en Markdown.

`fixtures/content-sample.pptx` lo guardó PowerPoint, así que su SmartArt es real.
"""
import re
import zipfile
from datetime import datetime
from pathlib import Path

import pytest
from lxml import etree
from pptx import Presentation
from pptx.util import Inches

from conftest import build_deck
from pptx2web import __version__, content, metadata, pipeline
from pptx2web.models import RenderedSlide

FIXTURES = Path(__file__).parent / "fixtures"
SAMPLE = FIXTURES / "content-sample.pptx"
BLANK, TITLE_AND_BODY = 6, 1


def sections(text: str) -> dict[str, str]:
    """ancla → sección completa, incluido su encabezado."""
    found = re.split(r"^(?=## s\d+ · )", text, flags=re.M)[1:]
    return {s.split()[1]: s.strip() for s in found}


@pytest.fixture(scope="module")
def sample() -> dict[str, str]:
    text, warnings = content.build(SAMPLE)
    assert warnings == []
    return sections(text)


@pytest.fixture
def deck(tmp_path):
    """Función que guarda un deck en blanco armado por `fill(slide)`."""
    def make(fill, layout=BLANK):
        prs = Presentation()
        fill(prs.slides.add_slide(prs.slide_layouts[layout]))
        path = tmp_path / "Técnicas Avanzadas.pptx"
        prs.save(str(path))
        return content.build(path)
    return make


def textbox(slide, text):
    box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(5), Inches(1))
    box.text_frame.text = text
    return box


# ── exportación ──────────────────────────────────────────────────────────────

def test_export_writes_17_ordered_sections_and_zips_them(tmp_path, monkeypatch):
    from PIL import Image

    def fake_render(pptx_path, tmp_dir, scale, on_slide):
        out = []
        for i in range(1, 18):
            png = tmp_dir / f"{i}.png"
            Image.new("RGB", (64, 36), "white").save(png)
            out.append(RenderedSlide(i, png, 64, 36))
        return out

    monkeypatch.setattr(pipeline, "render_slides", fake_render)
    pptx = build_deck(tmp_path / "deck.pptx", n_slides=17)
    out = tmp_path / "salida"
    pipeline.convert(pptx_path=pptx, out_dir=out, make_zip=True)

    text = (out / "content.md").read_text(encoding="utf-8")
    assert re.findall(r"^## (s\d+) · (.+)$", text, re.M) == [
        (f"s{i:02d}", f"Título {i}") for i in range(1, 18)
    ]
    assert (out / "manifest.json").is_file()
    with zipfile.ZipFile(tmp_path / "salida.zip") as zf:
        assert "content.md" in zf.namelist()


def test_yaml_header():
    text, _ = content.build(SAMPLE)
    lines = text.split("\n")
    assert lines[0] == lines[6] == "---"
    fields = dict(line.split(": ", 1) for line in lines[1:6])
    assert list(fields) == ["deck", "title", "slide_count", "generator", "exported_at"]
    assert fields["deck"] == "content-sample"
    assert fields["title"] == '"Técnicas: muestra de contenido"'  # los ':' van entre comillas
    assert fields["slide_count"] == "6"
    assert fields["generator"] == f"pptx2web {__version__}"
    assert datetime.fromisoformat(fields["exported_at"]).tzinfo is not None


@pytest.mark.parametrize("value, expected", [
    ("3-tecnicas-avanzadas", "3-tecnicas-avanzadas"),
    ("Técnicas Avanzadas", "Técnicas Avanzadas"),
    ("2027", '"2027"'), ("2027-01-05", '"2027-01-05"'), ("1e3", '"1e3"'),
    ("yes", '"yes"'), ("a #b", '"a #b"'), ("fin ", '"fin "'),
])
def test_yaml_scalars(value, expected):
    assert content._yaml(value) == expected


# ── estructura ───────────────────────────────────────────────────────────────

def test_bullets_and_table(sample):
    assert sample["s02"] == (
        "## s02 · Viñetas y tabla\n"
        "- **Principio:** pedir el proceso antes de la respuesta\n"
        "  - Frase clásica: «Piensa paso a paso»\n"
        "- Segundo punto\n\n"
        "| Sin CoT | Con CoT |\n"
        "|---|---|\n"
        "| Directo \\| con error | Desglosa el problema |"
    )


def test_smartart_keeps_hierarchy(sample):
    assert sample["s03"].split("\n")[1:] == [
        "- Planear", "  - Definir objetivo", "  - Elegir técnica", "- Ejecutar"]


def test_chart_title_and_categories(sample):
    assert "**Gráfica:** Ventas del trimestre" in sample["s04"]
    assert "**Categorías:** Enero, Febrero, Marzo" in sample["s04"]


def test_image_only_slide_is_marked_even_with_long_alt_text(sample):
    assert sample["s05"].startswith("## s05 · (sin título)\n_Imagen: Logotipo de ejemplo")
    assert sample["s05"].endswith("_(sin texto)_")


def test_image_without_alt_text(deck):
    text, _ = deck(lambda s: s.shapes.add_picture(str(FIXTURES / "logo.png"), 0, 0))
    assert text.endswith("## s01 · (sin título)\n_(sin texto)_\n")


def test_first_line_becomes_title_without_repeating(sample):
    assert sample["s06"].startswith("## s06 · Esta línea sirve de título\nEste párrafo")
    assert sample["s06"].count("Esta línea") == 1
    assert "_(sin texto)_" not in sample["s06"]


@pytest.mark.parametrize("words, marked", [(7, True), (8, False)])
def test_word_threshold(deck, words, marked):
    text, _ = deck(lambda s: textbox(s, " ".join(["palabra"] * words)))
    assert ("_(sin texto)_" in text) is marked


def test_numbering_nests_and_paragraphs_stay_apart(deck):
    def fill(slide):
        slide.shapes.title.text = "Título"
        tf = slide.placeholders[1].text_frame
        tf.text = "Uno"
        for text, level in (("Detalle", 1), ("Dos", 0), ("Suelto", 0)):
            p = tf.add_paragraph()
            p.text, p.level = text, level
        for i, tag in ((0, "buAutoNum"), (2, "buAutoNum"), (3, "buNone")):
            el = etree.SubElement(tf.paragraphs[i]._p.get_or_add_pPr(), content._A + tag)
            if tag == "buAutoNum":
                el.set("type", "arabicPeriod")

    text, _ = deck(fill, TITLE_AND_BODY)
    assert "1. Uno\n   - Detalle\n2. Dos\n\nSuelto" in text


def test_grouped_shapes_are_included(deck):
    def fill(slide):
        group = slide.shapes.add_group_shape()
        box = group.shapes.add_textbox(0, 0, Inches(2), Inches(1))
        box.text_frame.text = "Dentro del grupo"

    text, _ = deck(fill)
    assert "## s01 · Dentro del grupo" in text


def test_markdown_characters_are_escaped(deck):
    def fill(slide):
        slide.shapes.title.text = "Título"
        textbox(slide, "# no es título\nusa <etiqueta> y *asterisco* en mi_variable")

    text, _ = deck(fill, 5)
    assert "\\# no es título" in text
    assert "usa \\<etiqueta> y \\*asterisco\\* en mi_variable" in text


# ── notas ────────────────────────────────────────────────────────────────────

def test_notes_without_activity_line(sample):
    assert sample["s06"].endswith(
        "> **Notas:** Primera nota del orador\n>\n> Segunda nota")
    assert "actividad" not in sample["s06"]


def test_quiz_is_left_out_but_malformed_quiz_stays_as_notes(deck):
    def notes(text):
        return lambda s: setattr(s.notes_slide.notes_text_frame, "text", text)

    assert "Notas:" not in deck(notes("[quiz]\n¿Cuál?\n- a\n+ b"))[0]
    assert "única" in deck(notes("[quiz]\n+ única"))[0]  # igual que en el player


# ── robustez ─────────────────────────────────────────────────────────────────

def test_unreadable_object_warns_and_continues(monkeypatch):
    def broken(*args):
        raise ValueError("xml roto")

    monkeypatch.setattr(content, "_smartart", broken)
    text, warnings = content.build(SAMPLE)
    assert len(sections(text)) == 6
    assert len(warnings) == 1 and warnings[0].startswith("Slide 3: no se pudo leer")


def test_unsupported_chart_format_warns(deck):
    def fill(slide):
        table = slide.shapes.add_table(1, 1, 0, 0, Inches(1), Inches(1))
        data = table._element.find(f".//{content._A}graphicData")
        data.set("uri", "http://schemas.microsoft.com/office/drawing/2014/chartex")

    _, warnings = deck(fill)
    assert len(warnings) == 1 and "Slide 1" in warnings[0]


def test_player_text_does_not_change():
    """El texto rescatado es solo para content.md; el buscador sigue igual."""
    deck = metadata.extract(SAMPLE)
    assert deck.slides[2].search_text == "Proceso en SmartArt"
    assert deck.slides[3].search_text == "Resultados en gráfica"
