"""Genera `content.md`: el texto del deck en Markdown, para revisarlo sin abrir
el editable. Sin COM y ajeno al player: nada de aquí llega a manifest.json.
"""
from __future__ import annotations

from .diagnostics import timed

import datetime as _dt
import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path

from lxml import etree
from pptx import Presentation

from . import __version__, metadata

log = logging.getLogger("pptx2web")

CONTENT_NAME = "content.md"
NO_TITLE = "(sin título)"
NO_TEXT = "_(sin texto)_"
MIN_WORDS = 8  # con menos palabras propias, la diapositiva se marca NO_TEXT

_A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
_C = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
_DGM = "{http://schemas.openxmlformats.org/drawingml/2006/diagram}"
_M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
_MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"
_P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
_R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

_SHAPE_TAGS = {f"{_P}{t}" for t in ("sp", "pic", "graphicFrame", "grpSp")}
_FOOTER_TYPES = {"dt", "ftr", "sldNum", "hdr"}


@dataclass
class Line:
    plain: str
    md: str


@dataclass
class Item:
    """Un párrafo; `lines` tiene más de una entrada si lleva saltos de línea."""
    lines: list[Line]
    level: int = 0
    marker: str | None = None  # None | "bullet" | "number"
    start: int = 1


@dataclass
class Block:
    """Contenido de un objeto. `items` se compone al final (viñetas y párrafos);
    `md` ya viene armado (tablas, gráficas, texto alternativo)."""
    items: list[Item] = field(default_factory=list)
    md: str = ""
    plain: list[str] = field(default_factory=list)  # texto propio, para contar


@timed("content.write")
def write(pptx_path: Path, out_dir: Path) -> list[str]:
    """Escribe content.md en la raíz de `out_dir` y devuelve los avisos."""
    text, warnings = build(pptx_path)
    (out_dir / CONTENT_NAME).write_text(text, encoding="utf-8", newline="\n")
    return warnings


def build(pptx_path: Path) -> tuple[str, list[str]]:
    prs = Presentation(str(pptx_path))
    warnings: list[str] = []
    title = (prs.core_properties.title or "").strip() or pptx_path.stem
    exported_at = _dt.datetime.now().astimezone().isoformat(timespec="seconds")
    header = "\n".join([
        "---",
        f"deck: {_yaml(metadata.normalize_alias(pptx_path.stem) or 'deck')}",
        f"title: {_yaml(title)}",
        f"slide_count: {len(prs.slides)}",
        f"generator: pptx2web {__version__}",
        f"exported_at: {exported_at}",
        "---",
    ])
    sections = [_section(s, i, warnings) for i, s in enumerate(prs.slides, start=1)]
    return "\n\n".join([header, *sections]) + "\n", warnings


def _yaml(value: str) -> str:
    """Escalar YAML: sin comillas si es inequívocamente texto; si no, entre
    comillas dobles (una cadena JSON es YAML válido)."""
    plain = re.fullmatch(r"(?:\d+-)?[^\W\d_][\w ,.()/·-]*", value)
    if plain and value == value.strip() and value.lower() not in {
        "true", "false", "yes", "no", "on", "off", "null", "y", "n"
    }:
        return value
    return json.dumps(value, ensure_ascii=False)


# ── diapositiva ──────────────────────────────────────────────────────────────

def _section(slide, index: int, warnings: list[str]) -> str:
    title_shape = slide.shapes.title
    title = ""
    if title_shape is not None:
        title = " ".join(title_shape.text_frame.text.split())

    blocks: list[Block] = []
    for shape in _iter_shapes(slide.shapes):
        if title and shape._element is title_shape._element:
            continue
        try:
            block = _block(shape, slide, index, warnings)
        except Exception as exc:  # un objeto ilegible no tumba la exportación
            log.warning("content.md: slide %s, objeto ilegible", index, exc_info=True)
            warnings.append(f"Slide {index}: no se pudo leer '{_name(shape)}' "
                            f"para {CONTENT_NAME} ({type(exc).__name__})")
            continue
        if block:
            blocks.append(block)

    words = _count_words([title, *(t for b in blocks for t in b.plain)])
    if not title:
        title = _take_first_line(blocks)

    parts = [f"## s{index:02d} · {_inline(title) if title else NO_TITLE}"]
    body = [md for b in blocks if (md := b.md or _render_items(b.items))]
    if words < MIN_WORDS:
        body.append(NO_TEXT)
    notes = _notes(slide)
    if notes:
        body.append(notes)
    # la primera línea va pegada al encabezado, como en el formato de referencia
    return "\n".join([*parts, "\n\n".join(body)]) if body else parts[0]


def _take_first_line(blocks: list[Block]) -> str:
    """Primera línea de texto de la diapositiva, para usarla como título. Si
    viene de un párrafo suelto se quita del cuerpo, para no repetirla."""
    for block in blocks:
        if not block.plain:
            continue
        if not block.items or block.md:
            return " ".join(block.plain[0].split())
        first = block.items[0]
        line = first.lines.pop(0)
        if not first.lines:
            block.items.pop(0)
        return line.plain
    return ""


def _count_words(texts: list[str]) -> int:
    return sum(1 for t in texts for w in t.split() if any(c.isalnum() for c in w))


def _notes(slide) -> str:
    lines = [
        line.strip()
        for paragraph in metadata.visible_notes(slide)
        for line in paragraph.splitlines()
        if line.strip() and not metadata.is_activity_line(line)
    ]
    if not lines:
        return ""
    first, *rest = [_escape_start(_inline(line)) for line in lines]
    return "\n>\n".join([f"> **Notas:** {first}", *(f"> {line}" for line in rest)])


# ── objetos ──────────────────────────────────────────────────────────────────

def _iter_shapes(shapes):
    """Objetos en orden, entrando en los grupos. A diferencia de `shapes`,
    también ve los envueltos en mc:AlternateContent (p. ej. con ecuaciones)."""
    for el in shapes._element:
        candidates = [el]
        if el.tag == f"{_MC}AlternateContent":
            choice = el.find(f"{_MC}Choice")
            candidates = [] if choice is None else list(choice)
        for candidate in candidates:
            if candidate.tag not in _SHAPE_TAGS:
                continue
            shape = shapes._shape_factory(candidate)
            if candidate.tag == f"{_P}grpSp":
                yield from _iter_shapes(shape.shapes)
            else:
                yield shape


def _name(shape) -> str:
    return getattr(shape, "name", None) or "objeto"


def _block(shape, slide, index: int, warnings: list[str]) -> Block | None:
    el = shape._element
    ph = el.find(f".//{_P}nvPr/{_P}ph")
    if ph is not None and ph.get("type") in _FOOTER_TYPES:
        return None
    if el.tag == f"{_P}pic":
        return _image(el)
    if el.tag == f"{_P}graphicFrame":
        data = el.find(f".//{_A}graphicData")
        uri = data.get("uri", "") if data is not None else ""
        if uri.endswith("/table"):
            return _table(shape.table)
        if uri.endswith("/diagram"):
            return _smartart(data, slide)
        if uri.endswith("/chartex"):
            warnings.append(f"Slide {index}: la gráfica '{_name(shape)}' usa un formato "
                            f"que {CONTENT_NAME} no lee; agrega su texto a mano")
            return None
        if uri.endswith("/chart"):
            return _chart(shape.chart._chartSpace)
        return None
    return _text(shape, slide) if shape.has_text_frame else None


def _image(el) -> Block | None:
    nv_pr = el.find(f"{_P}nvPicPr/{_P}nvPr")
    if nv_pr is not None and any(
        nv_pr.find(f"{_A}{t}") is not None for t in ("videoFile", "audioFile", "quickTimeFile")
    ):
        return None
    alt = " ".join((el.find(f"{_P}nvPicPr/{_P}cNvPr").get("descr") or "").split())
    if re.fullmatch(r"[^\s/]+\.(png|jpe?g|gif|bmp|tiff?|svg|webp|emf|wmf)", alt, re.I):
        return None  # algunas herramientas ponen el nombre del archivo
    # sin `plain`: el texto alternativo no cuenta como texto propio
    return Block(md=f"_Imagen: {_inline(alt)}_") if alt else None


def _table(table) -> Block | None:
    rows: list[list[str]] = []
    plain: list[str] = []
    for row in table.rows:
        cells = []
        for cell in row.cells:
            lines = [] if cell.is_spanned else [
                line for p in cell._tc.iter(f"{_A}p") for line in _lines(p)
            ]
            plain.extend(line.plain for line in lines)
            cells.append("<br>".join(line.md for line in lines).replace("|", "\\|"))
        rows.append(cells)
    if not plain:
        return None
    rows.insert(1, ["---"] * len(rows[0]))
    md = "\n".join(
        "|" + "|".join(cells) + "|" if i == 1 else "| " + " | ".join(cells) + " |"
        for i, cells in enumerate(rows)
    )
    return Block(md=md, plain=plain)


def _smartart(data, slide) -> Block | None:
    """El texto vive en el XML del diagrama: puntos (dgm:pt) unidos por
    conexiones padre-hijo (dgm:cxn sin type, o parOf)."""
    rid = data.find(f"{_DGM}relIds").get(f"{_R}dm")
    parser = etree.XMLParser(resolve_entities=False)
    root = etree.fromstring(slide.part.related_part(rid).blob, parser)

    points = {pt.get("modelId"): pt for pt in root.iter(f"{_DGM}pt")}
    children: dict[str, list[tuple[int, str]]] = {}
    for cxn in root.iter(f"{_DGM}cxn"):
        if cxn.get("type", "parOf") == "parOf":
            children.setdefault(cxn.get("srcId"), []).append(
                (int(cxn.get("srcOrd", 0)), cxn.get("destId")))

    items: list[Item] = []
    seen: set[str] = set()

    def visit(model_id: str, level: int) -> None:
        if model_id in seen or model_id not in points:
            return
        seen.add(model_id)
        point = points[model_id]
        if point.get("type", "node") in ("node", "asst"):
            lines = [line for p in point.iterfind(f"{_DGM}t/{_A}p") for line in _lines(p)]
            if lines:
                items.append(Item(lines, level, "bullet"))
                level += 1
        for _, child in sorted(children.get(model_id, [])):
            visit(child, level)

    for model_id, point in points.items():
        if point.get("type") == "doc":
            visit(model_id, 0)
    return _items_block(items)


def _chart(space) -> Block | None:
    chart = space.find(f"{_C}chart")
    title = _chart_title(chart)
    categories: list[str] = []
    for cat in chart.iter(f"{_C}cat"):
        fmt = cat.findtext(f".//{_C}formatCode") or ""
        for pt in cat.iter(f"{_C}pt"):
            label = " ".join((pt.findtext(f"{_C}v") or "").split())
            if cat.find(f"{_C}numRef") is not None:
                label = _number_label(label, fmt)
            if label and label not in categories:
                categories.append(label)
    md = []
    if title:
        md.append(f"**Gráfica:** {_inline(title)}")
    if categories:
        prefix = "**Categorías:**" if title else "**Gráfica, categorías:**"
        md.append(f"{prefix} {_inline(', '.join(categories))}")
    plain = [t for t in (title, *categories) if t]
    return Block(md="\n\n".join(md), plain=plain) if md else None


def _chart_title(chart) -> str:
    el = chart.find(f"{_C}title")
    if el is None:
        return ""
    lines = [line.plain for p in el.iterfind(f"{_C}tx/{_C}rich/{_A}p") for line in _lines(p)]
    text = " ".join(lines) or " ".join(v.text or "" for v in el.iterfind(f"{_C}tx//{_C}v"))
    if not text:
        # título automático: PowerPoint muestra el nombre de la serie única
        series = list(chart.iter(f"{_C}ser"))
        if len(series) == 1:
            text = " ".join(v.text or "" for v in series[0].iterfind(f"{_C}tx//{_C}v"))
    return " ".join(text.split())


def _number_label(value: str, fmt: str) -> str:
    """Las fechas de Excel llegan como número de serie (45292 → 2024-01-01)."""
    if re.search(r"[ymd]", re.sub(r'"[^"]*"|\[[^\]]*\]', "", fmt.lower())):
        try:
            return (_dt.date(1899, 12, 30) + _dt.timedelta(days=int(float(value)))).isoformat()
        except (ValueError, OverflowError):
            pass
    return value


# ── texto ────────────────────────────────────────────────────────────────────

def _text(shape, slide) -> Block | None:
    styles = _list_styles(shape, slide)
    items = []
    for p in shape.text_frame._txBody.iterfind(f"{_A}p"):
        lines = _lines(p)
        if not lines:
            continue
        ppr = p.find(f"{_A}pPr")
        level = int(ppr.get("lvl", 0)) if ppr is not None else 0
        marker, start = _marker(ppr, level, styles)
        items.append(Item(lines, level, marker, start))
    return _items_block(items)


def _items_block(items: list[Item]) -> Block | None:
    if not items:
        return None
    return Block(items=items, plain=[line.plain for i in items for line in i.lines])


def _list_styles(shape, slide) -> list:
    """Elementos con lvlNpPr de los que un párrafo hereda la viñeta, del más
    cercano al más lejano: la caja, el diseño, el patrón."""
    styles = []
    current = shape
    while current is not None:
        lst = current._element.find(f"{_P}txBody/{_A}lstStyle")
        if lst is not None:
            styles.append(lst)
        current = getattr(current, "_base_placeholder", None)

    ph = shape._element.find(f".//{_P}nvPr/{_P}ph")
    if ph is None:
        name = "otherStyle"
    elif ph.get("type") in ("title", "ctrTitle"):
        name = "titleStyle"
    else:
        name = "bodyStyle"
    master = slide.slide_layout.slide_master._element
    style = master.find(f"{_P}txStyles/{_P}{name}")
    if style is not None:
        styles.append(style)
    return styles


def _marker(ppr, level: int, styles: list) -> tuple[str | None, int]:
    for props in (ppr, *(s.find(f"{_A}lvl{level + 1}pPr") for s in styles)):
        if props is None:
            continue
        if props.find(f"{_A}buNone") is not None:
            return None, 1
        number = props.find(f"{_A}buAutoNum")
        if number is not None:
            return "number", int(number.get("startAt", 1))
        if props.find(f"{_A}buChar") is not None or props.find(f"{_A}buBlip") is not None:
            return "bullet", 1
    return None, 1


def _lines(p) -> list[Line]:
    """Líneas no vacías de un a:p, con las negritas explícitas marcadas."""
    lines: list[list[tuple[str, bool]]] = [[]]
    for child in p:
        if child.tag == f"{_A}br":
            lines.append([])
            continue
        if child.tag in (f"{_A}r", f"{_A}fld"):
            text = child.findtext(f"{_A}t") or ""
            rpr = child.find(f"{_A}rPr")
            bold = rpr is not None and rpr.get("b") in ("1", "true")
        else:  # ecuaciones: solo su texto
            text, bold = "".join(t.text or "" for t in child.iter(f"{_M}t")), False
        for i, piece in enumerate(re.split(r"[\v\n]", text)):
            if i:
                lines.append([])
            if piece:
                lines[-1].append((piece, bold))

    result = []
    for runs in lines:
        plain = " ".join("".join(text for text, _ in runs).split())
        if plain:
            result.append(Line(plain, _escape_start(_bold_runs(runs))))
    return result


def _bold_runs(runs: list[tuple[str, bool]]) -> str:
    merged: list[tuple[str, bool]] = []
    for text, bold in runs:
        # los espacios sueltos no cortan una negrita
        if merged and (merged[-1][1] == bold or not text.strip()):
            merged[-1] = (merged[-1][0] + text, merged[-1][1])
        else:
            merged.append((text, bold))
    out = ""
    for text, bold in merged:
        core = text.strip()
        if bold and core:
            # Markdown no admite espacios pegados por dentro de los **
            lead = text[: len(text) - len(text.lstrip())]
            tail = text[len(text.rstrip()):]
            out += f"{lead}**{_inline(core)}**{tail}"
        else:
            out += _inline(text)
    return " ".join(out.split())


def _inline(text: str) -> str:
    """Escapa solo lo que Markdown interpretaría dentro de una línea."""
    text = re.sub(r"\\(?=[^\w\s])", r"\\\\", text)
    text = re.sub(r"([*`<])", r"\\\1", text)
    return re.sub(r"(?<![^\W_])_|_(?![^\W_])", r"\\_", text)


def _escape_start(md: str) -> str:
    """Un texto que empieza por '#', '-' o '1.' no es título ni lista."""
    md = re.sub(r"^(#{1,6}(?=\s|$)|[-+](?=\s|$)|-{3,}$|={3,}$|>)", r"\\\1", md)
    return re.sub(r"^(\d+)([.)])(?=\s|$)", r"\1\\\2", md)


def _render_items(items: list[Item]) -> str:
    out: list[str] = []
    stack: list[tuple[int, int]] = []  # (nivel, columna donde empieza su texto)
    counters: dict[int, int] = {}
    previous_marker = None
    for item in items:
        if item.marker is None:
            stack, counters = [], {}
            indent, prefix = 0, ""
        else:
            while stack and stack[-1][0] >= item.level:
                stack.pop()
            counters = {k: v for k, v in counters.items() if k <= item.level}
            if item.marker == "number":
                counters[item.level] = counters.get(item.level, item.start - 1) + 1
                prefix = f"{counters[item.level]}. "
            else:
                counters.pop(item.level, None)
                prefix = "- "
            indent = stack[-1][1] if stack else 0
            stack.append((item.level, indent + len(prefix)))
        pad = "\n" + " " * (indent + len(prefix))
        if out and (item.marker is None or previous_marker is None):
            out.append("")
        out.append(" " * indent + prefix + pad.join(line.md for line in item.lines))
        previous_marker = item.marker
    return "\n".join(out)
