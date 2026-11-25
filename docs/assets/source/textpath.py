"""Shape text with HarfBuzz and emit it as SVG path data, so the artwork does not depend on the viewer's fonts."""
import uharfbuzz as hb
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

INTER = "/usr/share/fonts/opentype/inter/"
_cache = {}

def _load(name):
    if name not in _cache:
        path = INTER + name
        blob = hb.Blob.from_file_path(path)
        face = hb.Face(blob)
        font = hb.Font(face)
        tt = TTFont(path)
        _cache[name] = (font, tt, tt.getGlyphSet(), tt["head"].unitsPerEm)
    return _cache[name]

def text_path(text, font_name, size, x=0, y=0, anchor="start", tracking=0.0):
    """Returns (d, width). y is the baseline. tracking is in em."""
    font, tt, gs, upem = _load(font_name)
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    hb.shape(font, buf, {"kern": True, "liga": True})
    scale = size / upem
    order = tt.getGlyphOrder()
    total = sum(p.x_advance for p in buf.glyph_positions) * scale + tracking * size * (len(buf.glyph_infos) - 1)
    if anchor == "middle": x -= total / 2
    elif anchor == "end": x -= total
    pen = SVGPathPen(gs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
    cx = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        name = order[info.codepoint]
        t = TransformPen(pen, (scale, 0, 0, -scale, x + cx + pos.x_offset * scale, y - pos.y_offset * scale))
        gs[name].draw(t)
        cx += pos.x_advance * scale + tracking * size
    return pen.getCommands(), total
