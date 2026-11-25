"""The README's terminal UI sketch, drawn as an SVG terminal window. Glyphs are outlined once and reused."""
import os, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

JB = "/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-{}.ttf"
FONTS = {w: TTFont(JB.format(w)) for w in ("Regular", "Bold")}
SIZE = 15
CW = SIZE * 0.6
LH = SIZE * 1.32

PAL = {
  "dark":  {"win": "#000000", "edge": "#29292e", "bar": "#0e0e10", "text": "#f2f2f4", "muted": "#a8a8b2", "faint": "#74747f",
            "border": "#3b3b42", "accent": "#5b9bff", "ok": "#4fcf8b", "warn": "#f0b454", "a2": "#c58af9", "cardbg": "#0b1526"},
  "light": {"win": "#ffffff", "edge": "#d9d9e0", "bar": "#f3f3f5", "text": "#17171b", "muted": "#5a5a66", "faint": "#868692",
            "border": "#c9c9d1", "accent": "#1f63d6", "ok": "#1c9558", "warn": "#b06f0c", "a2": "#8b3fd1", "cardbg": "#eef4ff"},
}

W = 88
L, R = 60, 28

def seg(t, c="text", b=False): return (t, c, b)

def top(title, width):
    inner = width - 2
    t = f"─ {title} "
    return [seg("┌" + "─", "border"), seg(f" {title} ", "text", True), seg("─" * (inner - len(title) - 3) + "┐", "border")]

def row(cells, width):
    used = sum(len(t) for t, _, _ in cells)
    return [seg("│ ", "border")] + cells + [seg(" " * (width - 4 - used)), seg(" │", "border")]

def bottom(width): return [seg("└" + "─" * (width - 2) + "┘", "border")]

left_rows = [
    [seg("you: Start on PROJ-142 and look into BUG-77", "accent")],
    [seg("worker 4044be57 started on PROJ-142 (kiro)", "faint")],
    [seg("worker 9c1d22aa started on BUG-77 (kiro)", "faint")],
    [seg("conductor: Started both. I'll report as they finish.")],
]
right_rows = [
    [seg("● ", "ok"), seg("running ", "muted"), seg("PROJ-142 ", "text", True), seg("kiro", "faint")],
    [seg("● ", "warn"), seg("waiting ", "muted"), seg("BUG-77   ", "text", True), seg("kiro", "faint")],
    [], [],
]

lines = []
lines.append(top("Tacet · conductor kiro · workers kiro", L) + top("Workers", R))
for a, b in zip(left_rows, right_rows):
    lines.append(row(a, L) + row(b, R))
lines.append(bottom(L) + bottom(R))
cardw = W
lines.append([seg("╭" + "─" * (cardw - 2) + "╮", "accent")])
def crow(cells):
    used = sum(len(t) for t, _, _ in cells)
    return [seg("│ ", "accent")] + cells + [seg(" " * (cardw - 4 - used)), seg(" │", "accent")]
lines.append(crow([seg("Worker 9c1d22aa on BUG-77 asks ", "text", True), seg("(acceptance criteria)", "muted")]))
lines.append(crow([seg("Should an expired session redirect to login or show a banner?")]))
hint = "press a number or type /a <answer>"
opts = [seg("1", "accent", True), seg(" Redirect    "), seg("2", "accent", True), seg(" Banner")]
gap = cardw - 4 - sum(len(t) for t, _, _ in opts) - len(hint)
lines.append(crow(opts + [seg(" " * gap), seg(hint, "faint")]))
lines.append([seg("╰" + "─" * (cardw - 2) + "╯", "accent")])
status = [seg("┣━•━•━┫ ", "muted"), seg("conductor idle", "muted"), seg(" · ", "faint"), seg("1 running", "ok"), seg(" · ", "faint"), seg("1 card", "warn")]
used = 3 + sum(len(t) for t, _, _ in status) + 1
lines.append([seg(" > ", "accent", True), seg("█", "text")] + [seg(" " * (W - used - 1))] + status)

def build(theme):
    P = PAL[theme]
    glyphs = {}   # (char, bold) -> id
    defs = []
    uses = {}     # colour -> list
    for y, line in enumerate(lines):
        x = 0
        for text, colour, bold in line:
            for ch in text:
                if ch != " ":
                    key = (ch, bold)
                    if key not in glyphs:
                        f = FONTS["Bold" if bold else "Regular"]
                        gs = f.getGlyphSet(); name = f.getBestCmap()[ord(ch)]
                        pen = SVGPathPen(gs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
                        s = SIZE / f["head"].unitsPerEm
                        gs[name].draw(TransformPen(pen, (s, 0, 0, -s, 0, 0)))
                        gid = f"g{len(glyphs)}"; glyphs[key] = gid
                        defs.append(f'<path id="{gid}" d="{pen.getCommands()}"/>')
                    uses.setdefault(P[colour], []).append(f'<use href="#{glyphs[key]}" x="{x*CW:.1f}" y="{y*LH:.1f}"/>')
                x += 1
    ox, oy = 28, 52 + SIZE * 1.02
    width = int(W * CW + ox * 2)
    height = int(len(lines) * LH + 52 + 28)
    # The card's background, behind its glyphs.
    card_top = 6
    cardbg = f'<rect x="{ox + CW*0.5:.1f}" y="{oy + (card_top-1)*LH + LH*0.45:.1f}" width="{(W-1)*CW:.1f}" height="{LH*4.1:.1f}" rx="6" fill="{P["cardbg"]}"/>'
    body = "".join(f'<g fill="{c}">{"".join(u)}</g>' for c, u in uses.items())
    shadow = "" if theme == "dark" else '<filter id="sh" x="-5%" y="-5%" width="110%" height="120%"><feDropShadow dx="0" dy="6" stdDeviation="9" flood-color="#17171b" flood-opacity=".12"/></filter>'
    dots = "".join(f'<circle cx="{24 + i*20}" cy="20" r="6" fill="{P["edge"] if theme=="dark" else P["border"]}"/>' for i in range(3))
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width+24} {height+24}" width="{width+24}" height="{height+24}" role="img" aria-labelledby="t d">
<title id="t">The Tacet terminal UI</title>
<desc id="d">A chat pane where you ask for two tasks and the conductor starts a worker for each, a Workers pane showing one running and one waiting, and a card asking whether an expired session should redirect to login or show a banner.</desc>
<defs>{shadow}{"".join(defs)}</defs>
<g transform="translate(12 6)">
<rect width="{width}" height="{height}" rx="12" fill="{P["win"]}" stroke="{P["edge"]}" {'filter="url(#sh)"' if shadow else ''}/>
<path d="M12 .5 H{width-12} A11.5 11.5 0 0 1 {width-.5} 12 V40 H.5 V12 A11.5 11.5 0 0 1 12 .5Z" fill="{P["bar"]}"/>
<line x1="0" x2="{width}" y1="40" y2="40" stroke="{P["edge"]}"/>
{dots}
{cardbg}
<g transform="translate({ox} {oy})">{body}</g>
</g></svg>
"""

out = sys.argv[1]
for t in PAL:
    svg = build(t)
    open(os.path.join(out, f"tui-{t}.svg"), "w").write(svg)
    print(t, len(svg))
