"""The built-in mascot from gui/src/mascot-figure.tsx, as standalone SVG, with its GUI keyframes.
The eyes are cut out with a mask so the figure works on any background."""

KEYFRAMES = """
@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-3.5px)}}
@keyframes blink{0%,91%,100%{transform:scaleY(1)}95.5%{transform:scaleY(.08)}}
@keyframes baton{0%{transform:rotate(14deg)}7.5%{transform:rotate(-6deg)}12.5%{transform:rotate(-32deg)}20.5%{transform:rotate(-16deg)}25%{transform:rotate(36deg)}33%{transform:rotate(18deg)}37.5%{transform:rotate(-16deg)}45.5%{transform:rotate(-24deg)}50%{transform:rotate(20deg)}57%{transform:rotate(-6deg)}62.5%{transform:rotate(-36deg)}68.5%{transform:rotate(-10deg)}75%{transform:rotate(38deg)}81.5%{transform:rotate(12deg)}87.5%{transform:rotate(-30deg)}94.5%{transform:rotate(-8deg)}100%{transform:rotate(14deg)}}
@keyframes cbody{0%{transform:translateY(3.5px) rotate(1.6deg)}7.5%{transform:translateY(-1.5px) rotate(0)}12.5%{transform:translateY(2.2px) rotate(-2.2deg)}20.5%{transform:translateY(-1.2px) rotate(-.8deg)}25%{transform:translateY(2.8px) rotate(2.5deg)}33%{transform:translateY(-1.5px) rotate(1deg)}37.5%{transform:translateY(-3.2px) rotate(-1.2deg)}45.5%{transform:translateY(-2px) rotate(-1.6deg)}50%{transform:translateY(4px) rotate(2deg)}57%{transform:translateY(-1.8px) rotate(0)}62.5%{transform:translateY(2.4px) rotate(-2.6deg)}68.5%{transform:translateY(-1px) rotate(-.5deg)}75%{transform:translateY(3px) rotate(2.8deg)}81.5%{transform:translateY(-1.2px) rotate(1.2deg)}87.5%{transform:translateY(-4px) rotate(-2deg)}94.5%{transform:translateY(-1.5px) rotate(0)}100%{transform:translateY(3.5px) rotate(1.6deg)}}
@keyframes ceyes{0%{transform:translate(4px,1.5px)}12.5%{transform:translate(-4px,-1px)}25%{transform:translate(9px,-.5px)}37.5%{transform:translate(1px,-3px)}50%{transform:translate(5px,2px)}62.5%{transform:translate(-5px,-1.5px)}75%{transform:translate(10px,-.5px)}87.5%{transform:translate(2px,-3.5px)}100%{transform:translate(4px,1.5px)}}
@keyframes tbody{0%,100%{transform:translateY(0) rotate(0)}30%{transform:translateY(-2.5px) rotate(-2deg)}70%{transform:translateY(-1px) rotate(1.8deg)}}
@keyframes teyes{0%,100%{transform:translate(26px,0)}35%{transform:translate(30px,-3.5px)}65%{transform:translate(22px,-2px)}85%{transform:translate(28px,1px)}}
@keyframes bbody{0%,14%{transform:translateY(0) rotate(0)}28%{transform:translateY(5.5px) rotate(11.5deg)}48%{transform:translateY(6.2px) rotate(12.2deg)}68%{transform:translateY(5.5px) rotate(11.5deg)}84%{transform:translateY(-1px) rotate(-.8deg)}92%,100%{transform:translateY(0) rotate(0)}}
@keyframes beo{0%,14%{opacity:1}26%,70%{opacity:0}82%,100%{opacity:1}}
@keyframes beb{0%,16%{opacity:0}28%,68%{opacity:1}80%,100%{opacity:0}}
@keyframes breath{0%,100%{transform:translateY(0) scale(1,1)}50%{transform:translateY(2px) scale(1.016,.965)}}
@keyframes z1{0%{transform:translate(0,10px) scale(.75);opacity:0}22%{opacity:.95}75%{opacity:.85}100%{transform:translate(12px,-24px) scale(1.12);opacity:0}}
@keyframes z2{0%{transform:translate(0,10px) scale(.8);opacity:0}22%{opacity:1}75%{opacity:.9}100%{transform:translate(16px,-30px) scale(1.18);opacity:0}}
"""

# Per pose: which parts show and which animations run. The bow loops here (with a rest) because an image has no state.
POSES = {
    "waiting":    {"baton": False, "zs": False, "eyes": "open", "anim": {".mb": "bob 2.5s ease-in-out infinite", ".bl": "blink 3.6s ease-in-out infinite"}},
    "conducting": {"baton": True,  "zs": False, "eyes": "open", "anim": {".mb": "cbody 4.1026s cubic-bezier(.36,.04,.64,.96) infinite", ".bt": "baton 4.1026s cubic-bezier(.36,.04,.64,.96) infinite", ".me": "ceyes 4.1026s ease-in-out infinite"}},
    "thinking":   {"baton": False, "zs": False, "eyes": "open", "shift": 26, "anim": {".mb": "tbody 3.2s ease-in-out infinite", ".me": "teyes 3.2s ease-in-out infinite"}},
    "bow":        {"baton": False, "zs": False, "eyes": "bow",  "anim": {".mb": "bbody 4.5s cubic-bezier(.37,0,.63,1) infinite", ".eo": "beo 4.5s ease-in-out infinite", ".eb": "beb 4.5s ease-in-out infinite"}},
    "asleep":     {"baton": False, "zs": True,  "eyes": "shut", "anim": {".mb": "breath 4.2s ease-in-out infinite", ".z1": "z1 3.4s ease-out infinite", ".z2": "z2 3.4s ease-out 1.7s infinite"}},
}

def style(pose, animate=True):
    p = POSES[pose]
    css = [
        ".mb,.me,.bl,.bt,.z1,.z2{transform-box:view-box}",
        ".mb,.me,.bl{transform-origin:160px 125px}",
        ".bt{transform-origin:247px 78px}",
        ".z1{transform-origin:252px 58px}.z2{transform-origin:274px 44px}",
    ]
    if p.get("shift"):
        css.append(f".me{{transform:translate({p['shift']}px,0)}}")
    if p["eyes"] == "bow" and animate:
        css.append(".eb{opacity:0}")
    if animate:
        css.append(KEYFRAMES.strip())
        rules = "".join(f"{sel}{{animation:{a}}}" for sel, a in p["anim"].items())
        css.append("@media (prefers-reduced-motion:no-preference){" + rules + "}")
    return "\n".join(css)

def figure(pose, body, ink, uid="m", animate=True):
    """The figure's markup in mascot coordinates (body roughly x 59..261, y 77..173; baton up to y 20)."""
    p = POSES[pose]
    eyes = p["eyes"]
    open_ = '<g class="eo"><circle cx="136" cy="125" r="11"/><circle cx="184" cy="125" r="11"/></g>'
    bow = ('<g class="eb" fill="none" stroke="#000" stroke-width="6.5" stroke-linecap="round">'
           '<path d="M124 128 A12 11 0 0 1 148 128"/><path d="M172 128 A12 11 0 0 1 196 128"/></g>')
    shut = '<g><rect x="124" y="121.75" width="24" height="6.5" rx="3.25"/><rect x="172" y="121.75" width="24" height="6.5" rx="3.25"/></g>'
    if eyes == "open":
        holes = open_
    elif eyes == "bow":
        holes = (open_ + bow) if animate else bow
    else:
        holes = shut
    zs = ""
    if p["zs"]:
        zs = (f'<g fill="none" stroke="{ink}" stroke-linecap="round" stroke-linejoin="round">'
              '<path class="z1" d="M245 50 H259 L245 64 H259" stroke-width="3.6"/>'
              '<path class="z2" d="M265 32 H284 L265 53 H284" stroke-width="4.4"/></g>')
    baton = ""
    if p["baton"]:
        baton = f'<line class="bt" x1="247" y1="78" x2="275" y2="20" stroke="{ink}" stroke-width="5.5" stroke-linecap="round"/>'
    return f"""<defs><mask id="{uid}-eyes" maskUnits="userSpaceOnUse" x="0" y="0" width="320" height="220">
<rect x="0" y="0" width="320" height="220" fill="#fff"/>
<g class="me"><g class="bl" fill="#000">{holes}</g></g>
</mask></defs>
{zs}
<g class="mb">{baton}<g fill="{body}" mask="url(#{uid}-eyes)">
<rect x="59" y="77" width="28" height="96" rx="14"/><rect x="233" y="77" width="28" height="96" rx="14"/><rect x="73" y="103" width="174" height="44"/>
</g></g>"""

def standalone(pose, body, ink, title, animate=True):
    """A single-file pose that reads on light and dark backgrounds."""
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="36 8 272 204" width="272" height="204" role="img" aria-labelledby="t">
<title id="t">{title}</title>
<style>{style(pose, animate)}</style>
{figure(pose, body, ink, animate=animate)}
</svg>
"""
