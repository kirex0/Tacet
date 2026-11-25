import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from textpath import text_path
from mascot import figure, style, standalone

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

BLUE = "#2f7df6"
INK = "#8b949e"   # reads on GitHub's light and dark backgrounds
THEMES = {
    "dark":  {"text": "#f2f2f4", "muted": "#a8a8b2", "faint": "#74747f", "staff": "#3b3b42", "body": BLUE, "ink": "#f2f2f4"},
    "light": {"text": "#17171b", "muted": "#5a5a66", "faint": "#868692", "staff": "#d4d4dc", "body": BLUE, "ink": "#17171b"},
}

def write(name, svg):
    with open(os.path.join(OUT, name), "w") as f:
        f.write(svg)
    print(name, len(svg))

# ---------- Banner ----------
def banner(theme):
    c = THEMES[theme]
    W, H = 1200, 360
    s = 1.45                       # mascot scale
    mx, my = 262, 190              # where mascot point (160,125) lands
    sp = 48 * s                    # staff spacing: the bars span lines 2-4, as a multi-bar rest does
    lines = "".join(f'<line x1="40" x2="1160" y1="{my + k*sp:.1f}" y2="{my + k*sp:.1f}"/>' for k in (-2, -1, 0, 1, 2))
    word, ww = text_path("Tacet", "InterDisplay-SemiBold.otf", 132, 0, 0, tracking=-0.02)
    tx = 512
    tag1, _ = text_path("Every agent. Every workflow you already use.", "Inter-Regular.otf", 30, 0, 0)
    tag2, _ = text_path("All running in parallel, from one chat.", "Inter-Regular.otf", 30, 0, 0)
    note, _ = text_path("tacet  ·  the marking for a part that stays silent", "Inter-Italic.otf", 19, 0, 0)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t">
<title id="t">Tacet: every agent and every workflow you already use, all running in parallel from one chat</title>
<style>{style("conducting")}</style>
<defs><linearGradient id="fade" x1="40" x2="1160" y1="0" y2="0" gradientUnits="userSpaceOnUse">
<stop offset="0" stop-color="{c['staff']}" stop-opacity="0"/><stop offset=".08" stop-color="{c['staff']}"/>
<stop offset=".35" stop-color="{c['staff']}"/><stop offset=".42" stop-color="{c['staff']}" stop-opacity="0"/>
<stop offset="1" stop-color="{c['staff']}" stop-opacity="0"/></linearGradient></defs>
<g stroke="url(#fade)" stroke-width="2">{lines}</g>
<g transform="translate({mx - 160*s:.1f} {my - 125*s:.1f}) scale({s})">{figure("conducting", c['body'], c['ink'])}</g>
<path transform="translate({tx} 180)" fill="{c['text']}" d="{word}"/>
<path transform="translate({tx+4} 232)" fill="{c['muted']}" d="{tag1}"/>
<path transform="translate({tx+4} 272)" fill="{c['muted']}" d="{tag2}"/>
<path transform="translate({tx+5} 322)" fill="{c['faint']}" d="{note}"/>
</svg>
"""

for t in THEMES:
    write(f"tacet-banner-{t}.svg", banner(t))

# ---------- Poses ----------
TITLES = {
    "conducting": "The Tacet mascot conducting",
    "thinking": "The Tacet mascot thinking",
    "bow": "The Tacet mascot taking a bow",
    "asleep": "The Tacet mascot asleep",
    "waiting": "The Tacet mascot waiting",
}
for pose, title in TITLES.items():
    write(f"mascot-{pose}.svg", standalone(pose, BLUE, INK, title))
