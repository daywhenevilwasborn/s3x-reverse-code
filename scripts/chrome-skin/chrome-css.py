"""Write src/renderer/styles/chrome.css: the "chrome and glass" skin from the parts cut by extract.py.

Every frame is a border-image: the thorned ends (or corners) keep their shape, the smooth middle stretches, and
border-image-outset lets the thorns reach past the element without changing the layout. A part's body (the frame
without its thorns) is mapped onto the element's box, so the numbers below are derived, not hand-tuned.

Usage: python -I chrome-css.py ASSETS_DIR OUT_CSS
"""
import json, os, sys

ASSETS, OUT = sys.argv[1], sys.argv[2]
G = json.load(open(os.path.join(ASSETS, 'chrome-parts.json'), encoding='utf-8'))
S = ":root[data-skin='chrome']"
FO = S + "[data-frame='object']"  # variant A
R_THIN = 16
G_THIN = 14  # transparent margin round the panel, where the corner thorns sit
CORNER_THIN = 84  # the corner ornament: its arms run in the margin, only the thorn cluster reaches into the panel
CLEAR_THIN = 22  # extra room for the logo, window buttons and status text in the panel's corners
FT = S + "[data-frame='thin']"  # variant B


def px(v):
    return f'{v:.1f}px'.replace('.0px', 'px')


def pill(name, h, cap=0.75):
    """border-image for a horizontal part whose body becomes an element of height h; ends keep their shape."""
    g = G[name]
    bx0, by0, bx1, by1 = g['body']
    bh = by1 - by0
    s = h / bh
    c = bh * cap
    sl, sr = bx0 + c, (g['w'] - bx1) + c
    return (
        f"border-style: solid; border-color: transparent;\n"
        f"  border-image-source: url('../assets/chrome/{name}.png');\n"
        f"  border-image-slice: 0 {round(sr)} 0 {round(sl)} fill;\n"
        f"  border-image-width: 0 {px(sr * s)} 0 {px(sl * s)};\n"
        f"  border-image-outset: {px(by0 * s)} {px((g['w'] - bx1) * s)} {px((g['h'] - by1) * s)} {px(bx0 * s)};\n"
        f"  border-image-repeat: stretch;"
    )


def frame(name, scale, corner):
    """9-slice for a rectangular part: corners (with their thorns) at `scale`, edges stretch."""
    g = G[name]
    bx0, by0, bx1, by1 = g['body']
    t, r, b, l = by0 + corner, g['w'] - bx1 + corner, g['h'] - by1 + corner, bx0 + corner
    return (
        f"border-style: solid; border-color: transparent;\n"
        f"  border-image-source: url('../assets/chrome/{name}.png');\n"
        f"  border-image-slice: {t} {r} {b} {l} fill;\n"
        f"  border-image-width: {px(t * scale)} {px(r * scale)} {px(b * scale)} {px(l * scale)};\n"
        f"  border-image-outset: {px(by0 * scale)} {px((g['w'] - bx1) * scale)} {px((g['h'] - by1) * scale)} {px(bx0 * scale)};\n"
        f"  border-image-repeat: stretch;"
    )


D = json.load(open(os.path.join(ASSETS, 'chrome-derived.json'), encoding='utf-8'))  # derive.py: tabs, liquid
N = json.load(open(os.path.join(ASSETS, 'notify', 'notify-parts.json'), encoding='utf-8'))['scroll']  # notify-parts.py
SC = json.load(open(os.path.join(ASSETS, 'scene', 'scene-parts.json'), encoding='utf-8'))  # scene-parts.py
TK = json.load(open(os.path.join(ASSETS, 'talk', 'talk-parts.json'), encoding='utf-8'))  # talk-parts.py
PK = json.load(open(os.path.join(ASSETS, 'pick', 'pick-parts.json'), encoding='utf-8'))  # talk-parts.py


def frame9(folder, name, g, k, repeat='stretch'):
    """border-image for a frame whose element box is the frame's body (its rim); ornaments outside it are outset.
    k: css px per picture px."""
    t, r, b, l = g['slice']
    bx0, by0, bx1, by1 = g['body']
    return (
        f"border-style: solid; border-color: transparent; border-radius: 0; box-shadow: none; background: none;\n"
        f"  border-image-source: url('../assets/chrome/{folder}/{name}.png');\n"
        f"  border-image-slice: {t} {r} {b} {l} fill;\n"
        f"  border-image-width: {px(t * k)} {px(r * k)} {px(b * k)} {px(l * k)};\n"
        f"  border-image-outset: {px(by0 * k)} {px((g['w'] - bx1) * k)} {px((g['h'] - by1) * k)} {px(bx0 * k)};\n"
        f"  border-image-repeat: {repeat};"
    )


K_PANEL = 340 / (TK['panel']['body'][2] - TK['panel']['body'][0])   # the dock is 340px wide
K_BUBBLE = 0.42
K_CARD = 300 / (TK['card']['body'][2] - TK['card']['body'][0])      # the cards by the orb are 300px wide
K_BTN = 28 / (TK['yes']['body'][3] - TK['yes']['body'][1])          # yes / no capsules 28px high
K_STRIP = 34 / (TK['strip']['body'][3] - TK['strip']['body'][1])    # the voice line 34px high
K_LIST, K_CAL, K_TIME = 0.36, 0.5, 0.5
# the panel's header strip and where its glass begins, in panel.png px (bright rims down the middle, measured): the
# dock's title sits in the strip, its bar below the joint (on it, the autonomy row was crossed by the rims)
_PB = TK['panel']['body'][1]
PANEL_STRIP = ((53 - _PB) * K_PANEL, (130 - _PB) * K_PANEL)
PANEL_GLASS = (147 - _PB) * K_PANEL


def over(g, k):
    """A picture laid over an element that is exactly its body: the picture's box around the element, in css px at
    k css px per picture px."""
    x0, y0, x1, y1 = g['body']
    return f"left: {px(-x0 * k)}; top: {px(-y0 * k)}; width: {px(g['w'] * k)}; height: {px(g['h'] * k)};"


def body_size(g, k):
    x0, y0, x1, y1 = g['body']
    return f"width: {px((x1 - x0) * k)}; height: {px((y1 - y0) * k)};"


_mic, _stop, _play, _per = SC['mic'], SC['stop'], SC['play'], SC['persona']
MIC_IN = (_mic['size'] / _mic['body'] - 1) / 2 * 100   # how far the microphone's picture reaches past its glass, %
PLAY_K = 30 / (_play['body'][3] - _play['body'][1])     # «запустить» is 30px high (it sits in a line of small text)
PER_K = 0.4  # the switch sits between the two corner captions of the stage; at 0.5 it ran into them
_kn = _per['knob'] * PER_K
_pb = _per['body']
_split = (_per['llivel'][0] + _per['eye'][0]) / 2 * PER_K


def scroll_v(name, g):
    """An upright scrollbar part from its pieces (top end, stretched middle, bottom end): background layers, because
    Chromium draws a border-image on scrollbar parts as one stretched picture."""
    a, b = px(g['start'] / 2), px(g['end'] / 2)
    u = f"url('../assets/chrome/notify/{name}"
    return (
        f"border: 0; border-radius: 0; box-shadow: none; background-color: transparent;\n"
        f"  background-image: {u}-top.png'), {u}-bottom.png'), {u}-vmid.png');\n"
        f"  background-repeat: no-repeat;\n"
        f"  background-position: center top, center bottom, center {a};\n"
        f"  background-size: 100% auto, 100% auto, 100% calc(100% - {a} - {b});"
    )


def scroll_h(name, g):
    """The same lying down (left end = the upright bottom end)."""
    a, b = px(g['end'] / 2), px(g['start'] / 2)
    u = f"url('../assets/chrome/notify/{name}"
    return (
        f"border: 0; border-radius: 0; box-shadow: none; background-color: transparent;\n"
        f"  background-image: {u}-left.png'), {u}-right.png'), {u}-hmid.png');\n"
        f"  background-repeat: no-repeat;\n"
        f"  background-position: left center, right center, {a} center;\n"
        f"  background-size: auto 100%, auto 100%, calc(100% - {a} - {b}) 100%;"
    )


_rail, _sth, _stl, _stx = N['rail'], N['thumb'], N['thumb-lit'], N['thumb-hot']
SB = 14  # the scrollbar's width, css px (its pictures are 28 px wide)


def piece(name, h):
    """border-image for a piece cut by derive.py: its tube lands on an element of height h, its fixed ends keep their
    shape, its middle stretches, the thorns (on the end pieces) reach out past the element."""
    g = D[name]
    bx0, by0, bx1, by1 = g['body']
    s = h / (by1 - by0)
    fl, fr = g['fix']
    return (
        f"border-style: solid; border-color: transparent;\n"
        f"  border-image-source: url('../assets/chrome/{name}.png');\n"
        f"  border-image-slice: 0 {fr} 0 {fl} fill;\n"
        f"  border-image-width: 0 {px(fr * s)} 0 {px(fl * s)};\n"
        f"  border-image-outset: {px(by0 * s)} {px((g['w'] - bx1) * s)} {px((g['h'] - by1) * s)} {px(bx0 * s)};\n"
        f"  border-image-repeat: stretch;"
    )


def inner(name, h):
    """how far a piece's fixed ends reach into the element: room the text keeps clear of"""
    g = D[name]
    bx0, by0, bx1, by1 = g['body']
    s = h / (by1 - by0)
    return (g['fix'][0] - bx0) * s, (g['fix'][1] - (g['w'] - bx1)) * s


def _sine_keys(name, n, fn):
    """@keyframes text (single braces: it is put into the css as a finished value)"""
    out = [f'@keyframes {name} {{']
    for i in range(n + 1):
        t = i / n
        out.append(f'  {round(t * 100, 2)}% {{ {fn(t)} }}')
    out.append('}')
    return '\n'.join(out)


import math
# a glow that breathes and stars that twinkle need no more than 15 and 10 updates a second: the animations are
# stepped (steps() in their use: per keyframe, 8 keyframes, so steps(6) = 48 a loop), and their keyframes carry the ease
BREATHE_KEYS = _sine_keys('chrome-breathe', 8, lambda t: (lambda e: f"filter: drop-shadow(0 0 {5 + 6 * e:.2f}px rgba(225, 232, 255, {0.38 + 0.24 * e:.3f}));")(math.sin(math.pi * t) ** 2))
TWINKLE_KEYS = _sine_keys('chrome-twinkle', 8, lambda t: (lambda e: f"opacity: {0.35 + 0.65 * e:.3f}; background-position: {6 * e:.2f}px {-2 * e:.2f}px, {-5 * e:.2f}px {2 * e:.2f}px, {4 * e:.2f}px {3 * e:.2f}px, {-3 * e:.2f}px {-3 * e:.2f}px;")(math.sin(math.pi * t) ** 2))

TAB_H = 30
TAB_L, _ = inner('tab-l', TAB_H)
_, TAB_R = inner('tab-r', TAB_H)
TAB_SEAM, _ = inner('tab-m', TAB_H)
# the light that glides between tabs (Tabs in ui.tsx): where the glass is in a tab, css px
_tg = D['tab-glass-at']
TG_S = TAB_H / _tg['body_h']                       # css px per full-size sheet px
_tgl = D['tab-glass-on']
TG_M = _tgl['margin'] * 2 * TG_S                   # the glow kept round the glass (the picture is half size)
TG_H = (_tg['body_h'] - _tg['top'] - _tg['bottom']) * TG_S + 2 * TG_M
TG_FIX = _tgl['fix'] * TG_H / _tgl['h']
# the table header: a thin chrome capsule along the header row (the frames sheet's long bar)
TH_H = 20
_th = G['thead']
TH_S = TH_H / (_th['body'][3] - _th['body'][1])
TH_SL = _th['body'][0] + 0.75 * (_th['body'][3] - _th['body'][1])
TH_SR = (_th['w'] - _th['body'][2]) + 0.75 * (_th['body'][3] - _th['body'][1])
TH_OT, TH_OB = _th['body'][1] * TH_S, (_th['h'] - _th['body'][3]) * TH_S
TH_OL, TH_OR = _th['body'][0] * TH_S, (_th['w'] - _th['body'][2]) * TH_S
TH_EDGE = round(TH_OL) + 2   # the capsule's ends sit this far inside the row, so the end thorns stay in the table
TH_MID = round(_th['w'] * 0.42)  # a middle cell shows only the plain middle of the bar (near its ends it swells)
# the loading bar: the bar's chrome tube, liquid chrome inside its glass
BAR_H = 14
_bar = G['bar']
BAR_S = BAR_H / (_bar['body'][3] - _bar['body'][1])
# the glass inside the tube, measured on the sheet (full size): 47 px below the tube's top, 28 above its bottom,
# 86 in from its ends
BAR_GT, BAR_GB, BAR_GX = round(23.5 * BAR_S, 1), round(14 * BAR_S, 1), round(43 * BAR_S, 1)
_liq = D['liquid']
LIQ_S = (BAR_H - BAR_GT - BAR_GB) / _liq['h']


def fit(name, w):
    """A part drawn whole as a background (toggles): the element takes the part's full size at width w."""
    g = G[name]
    return w, round(w * g['h'] / g['w'], 1)


tw, th = fit('toggle-off', 50)
WS = 1.15  # the window frame's scale on screen
W_TOP, W_STRIP, W_LEFT, W_RIGHT, W_BOTTOM = round(46 * WS), round(34 * WS), round(36 * WS), round(34 * WS), round(35 * WS)
# the black panel the app sits on: the inner edge of the chrome tube
P_TOP, P_RIGHT, P_BOTTOM, P_LEFT, P_RADIUS = round(34 * WS), round(32 * WS), round(33 * WS), round(33 * WS), round(20 * WS)
WS_T, WS_R, WS_B, WS_L = 92, 100, 80, 80
WW_T, WW_R, WW_B, WW_L = (round(v * WS) for v in (WS_T, WS_R, WS_B, WS_L))
KNOB_X, KNOB_Y, KNOB_R = 537, 65, 13
KNOB_D = round(2 * KNOB_R * WS)
KNOB_RIGHT = round((G['window']['w'] - KNOB_X - KNOB_R) * WS)
KNOB_TOP = round((KNOB_Y - KNOB_R) * WS)
W_KNOB_ROOM = KNOB_RIGHT + KNOB_D - W_RIGHT + 8
css = f"""/*
 * Chrome and glass: the skin made from Lelouch's chrome-and-glass UI sheets (D:\\S3X_Branding\\reverse_ui).
 * GENERATED by scripts/chrome-skin/chrome-css.py from the parts cut by extract.py; edit those, not this file.
 * On when <html data-skin="chrome"> (Settings → Вид); the previous look is the same app without the attribute.
 * The glow (glass lit from inside, stars twinkling) means "on": the active section, a checked toggle, an active chip.
 */

@property --chrome-turn {{
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}}
@keyframes chrome-turn {{
  to {{ --chrome-turn: 360deg; }}
}}

{TWINKLE_KEYS}

/* a section just switched on: its stars flare once, then settle into the slow twinkle */
@keyframes chrome-burst {{
  0% {{ opacity: 0; transform: scale(0.6); filter: none; }}
  35% {{ opacity: 1; transform: scale(1.12); filter: brightness(2.2) drop-shadow(0 0 4px #fff); }}
  100% {{ opacity: 0.35; transform: none; filter: none; }}
}}

{BREATHE_KEYS}

/* the window's edge turns as a layer (compositor only), not by repainting the whole edge every frame */
@keyframes chrome-spin {{
  to {{ transform: rotate(360deg); }}
}}

/* Every plate is drawn in layers that fade, never swapped at once: the resting chrome is on the element itself,
   ::before is the lit glass ("on"), ::after the hover frame, or the stars once the glass is lit. Both layers sit
   behind the text (isolation) and ease in and out. */
{S} .navitem,
{S} .chip,
{S} .btn {{
  isolation: isolate;
  transition: color 0.35s var(--ease), filter 0.35s var(--ease), transform 0.16s var(--ease);
}}
{S} .navitem::before, {S} .navitem::after,
{S} .chip::before, {S} .chip::after,
{S} .btn::before, {S} .btn::after {{
  content: '';
  position: absolute;
  inset: 0;
  left: 0;
  top: 0;
  width: auto;
  height: auto;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  background: none;
  box-shadow: none;
  border-radius: 0;
  transform: scaleX(0.94);
  transition: opacity 0.4s var(--ease), transform 0.4s var(--ease);
  animation: none;
}}
{S} .navitem__label,
{S} .navitem__sigil,
{S} .navitem__index,
{S} .navitem__badge {{ transition: color 0.35s var(--ease), stroke 0.35s var(--ease); }}

/* stars inside lit glass: a few points of light that drift and twinkle */
{S} .navglow__stars,
{S} .chip.chip--active::after,
{S} .btn--primary:hover:not(:disabled)::after {{
  border-image: none;
  border-width: 0;
  inset: 4px 14px;
  border-radius: 999px;
  background:
    radial-gradient(circle at 18% 40%, #fff 0 0.8px, transparent 1.6px),
    radial-gradient(circle at 46% 70%, #fff 0 0.7px, transparent 1.4px),
    radial-gradient(circle at 71% 30%, #fff 0 1px, transparent 2px),
    radial-gradient(circle at 88% 62%, #fff 0 0.6px, transparent 1.3px);
  transform: none;
  animation: chrome-twinkle 2.6s steps(3) infinite;
}}

/* ---------------------------------------------------------------- sidebar sections */
{S} .navitem {{
  height: 32px;
  width: calc(100% - 26px);
  margin: 4px 13px;
  background: none;
  border-width: 0;
}}
{S} .navitem:hover,
{S} .navitem--active {{ background: none; box-shadow: none; }}
{S} .navitem::after {{
  {pill('nav-hover', 32)}
}}
{S} .navitem:hover:not(.navitem--active) {{ color: var(--text); }}
{S} .navitem:hover::after {{ opacity: 1; transform: none; }}
{S} .navitem--active {{
  color: #07090d;
  font-weight: var(--weight-medium);
}}
{S} .navitem--active::after,
{S} .navitem--active:hover::after {{ opacity: 0; }}
/* the lit glass of the active section is one plate that glides to the section you pick (SideNav.tsx) */
{S} .sidenav__scroll {{ position: relative; }}
{S} .navglow {{
  display: block;
  position: absolute;
  left: 13px;
  right: 13px;
  top: 0;
  height: 32px;
  z-index: 0;
  pointer-events: none;
  transform: translateY(var(--glow-y, 0px));
  transition: transform 0.5s cubic-bezier(0.3, 0.75, 0.2, 1), opacity 0.35s var(--ease);
  {pill('btn-glow', 32)}
  animation: chrome-breathe 3.2s steps(6) infinite;
}}
{S} .navglow[data-still] {{ transition: opacity 0.35s var(--ease); }}
{S} .navglow--off {{ opacity: 0; }}
{S} .navglow__stars {{
  position: absolute;
  animation: chrome-burst 0.8s ease-out, chrome-twinkle 2.6s steps(3) 0.8s infinite;
}}
{S} .navitem--active .navitem__sigil {{ stroke: #07090d; }}
{S} .navitem--active .navitem__label {{ color: #07090d; text-shadow: none; }}
{S} .navitem--active .navitem__index,
{S} .navitem--active .navitem__badge {{ color: #2a2f38; }}

/* live plates (LiveNavPlate.tsx): a WebGL canvas behind the section draws the chrome and the liquid glass, so the
   picture layers, the gliding glow and the css glint step aside */
{S} .liveplate {{ display: none; }}
{S} .liveplates {{ position: absolute; left: 0; top: 0; z-index: 0; pointer-events: none; display: block; }}
{S}[data-plates='live'] .sidenav__scroll {{ position: relative; }}
{S}[data-plates='live'] .navglow,
{S}[data-plates='live'] .navitem::before,
{S}[data-plates='live'] .navitem::after {{ display: none; }}
{S}[data-plates='live'] .navitem .navitem__label,
{S}[data-plates='live'] .navitem .navitem__sigil {{ transition: color 0.5s var(--ease) 0.15s, stroke 0.5s var(--ease) 0.15s; }}

/* the glint: a soft spot of light that follows the cursor along the plate (--mx is set by lib/glint.ts) */
{S} .navitem::before,
{S} .btn:not(.btn--primary)::before {{
  border-image: none;
  border-width: 0;
  inset: 3px 8px;
  border-radius: 999px;
  z-index: 0;
  mix-blend-mode: screen;
  transform: none;
  background: radial-gradient(56px 24px at var(--mx, 50%) 50%, rgba(255, 255, 255, 0.42), rgba(200, 215, 255, 0.14) 45%, transparent 72%);
  transition: opacity 0.3s var(--ease);
}}
{S} .navitem:hover::before,
{S} .btn:not(.btn--primary):hover:not(:disabled)::before {{ opacity: 1; }}

/* ---------------------------------------------------------------- buttons */
{S} .btn {{
  position: relative;
  box-shadow: none;
  height: 30px;
  padding: 0 18px;
  background: none;
  overflow: visible;
  {pill('btn-thin', 30)}
}}
{S} .btn:hover:not(:disabled),
{S} .btn:active:not(:disabled) {{ background: none; box-shadow: none; }}
/* hover: the glass behind the chrome lights up a little and the plate glows, so it reads as "under the cursor" */
{S} .btn::before {{
  {pill('btn-glow', 30)}
}}
{S} .btn:hover:not(:disabled) {{ filter: drop-shadow(0 0 6px rgba(225, 232, 255, 0.35)); }}
{S} .btn:active:not(:disabled) {{ transform: scale(0.97); }}
/* ghost: the chrome itself is a layer, faint at rest and full under the cursor */
{S} .btn--ghost,
{S} .btn--ghost:hover:not(:disabled) {{ border-image: none; border-color: transparent; }}
{S} .btn--ghost::after {{
  {pill('btn-thin', 30)}
  opacity: 0.45;
  transform: none;
}}
{S} .btn--ghost:hover:not(:disabled)::after {{ opacity: 1; }}
{S} .btn--primary,
{S} .btn--primary:hover:not(:disabled) {{
  color: #fff;
  overflow: visible;
  box-shadow: none;
  background: none;
  font-weight: var(--weight-medium);
  {pill('btn', 30)}
}}
{S} .btn--primary:hover:not(:disabled) {{
  color: #07090d;
  filter: drop-shadow(0 0 8px rgba(225, 232, 255, 0.5));
}}
{S} .btn--primary:hover:not(:disabled)::before {{ opacity: 1; }}
{S} .btn--primary:active:not(:disabled)::before {{
  {pill('btn-star', 30)}
}}
{S} .btn--small {{
  height: 24px;
  padding: 0 14px;
  {pill('btn-thin', 24)}
}}
{S} .btn--small.btn--primary::before {{
  {pill('btn-glow', 24)}
}}
{S} .btn--small.btn--ghost {{ border-image: none; }}
{S} .btn--small.btn--ghost::after {{
  {pill('btn-thin', 24)}
}}
{S} .btn:disabled::before,
{S} .btn:disabled::after {{ opacity: 0; }}

/* ---------------------------------------------------------------- chips */
{S} .chip {{
  position: relative;
  height: 24px;
  padding: 0 12px;
  margin: 0 3px;
  background: none;
  border-style: solid;
  border-color: transparent;
  border-width: 0;
}}
{S} .chip:hover,
{S} .chip--active {{ background: none; }}
{S} .chip::before {{
  {pill('chip-on', 24, 0.6)}
}}
{S} .chip::after {{
  {pill('chip', 24, 0.6)}
}}
{S} .chip:hover::after {{ opacity: 1; transform: none; }}
{S} .chip--active {{ color: #07090d; }}
{S} .chip--active::before {{
  opacity: 1;
  transform: none;
  animation: chrome-breathe 3.2s steps(6) 0.4s infinite;
}}
{S} .chip.chip--active::after {{ inset: 4px 8px; }}

/* ---------------------------------------------------------------- toggle: the part itself, lit when on */
{S} .toggle input {{
  width: {tw}px;
  height: {th}px;
  border: 0;
  border-radius: 0;
  background: url('../assets/chrome/toggle-off.png') center / 100% 100% no-repeat;
}}
{S} .toggle input::after {{ content: none; }}
{S} .toggle input:checked {{
  background-image: url('../assets/chrome/toggle-on.png');
  animation: chrome-breathe 3.2s steps(6) infinite;
}}

/* ---------------------------------------------------------------- live controls */
/* buttons, chips and toggles drawn by code (lib/live-controls.ts, Settings → «Кнопки, чипы, переключатели»): each
   has a canvas of its own behind its label; once it holds a picture (.is-live) the cut-out picture, its layers and
   the css glint step aside */
.livectl {{ display: none; }}
.tabs__glow {{ display: none; }}
{S}[data-controls='live'] .livectl {{ display: block; position: absolute; z-index: -1; pointer-events: none; }}
{S}[data-controls='live'] .is-live,
{S}[data-controls='live'] .is-live:hover {{ border-image: none !important; }}
{S}[data-controls='live'] .is-live::before,
{S}[data-controls='live'] .is-live::after {{ display: none !important; }}
{S}[data-controls='live'] .btn.is-live:hover:not(:disabled) {{ filter: none; }}
{S} .toggle__box {{ position: relative; display: inline-flex; flex: none; isolation: isolate; }}
{S}[data-controls='live'] .toggle__box.is-live input,
{S}[data-controls='live'] .toggle__box.is-live input:checked {{ background: none; animation: none; }}
/* the Office stage buttons live (live/prep-scene.py): their pictures and the switch's layers step aside; stop sinks in
   when pressed */
{S} .mic, {S} .stopbtn, {S} .persona__start, {S} .persona {{ isolation: isolate; }}
{S}[data-controls='live'] .mic.is-live .mic__dot,
{S}[data-controls='live'] .persona.is-live .persona__rail,
{S}[data-controls='live'] .persona.is-live .persona__fill,
{S}[data-controls='live'] .persona.is-live .persona__knob {{ display: none; }}
{S}[data-controls='live'] .stopbtn .livectl {{ transition: transform 0.25s ease, filter 0.25s ease; }}
{S}[data-controls='live'] .stopbtn.is-live:active .livectl {{ transform: scale(0.95); filter: brightness(0.8); transition-duration: 0.06s; }}
{S}[data-motion='reduced'] .stopbtn .livectl {{ transition: none; }}
/* live glass (lib/live-glass.ts): what glows when switched on is drawn by code, its picture steps aside */
{S}[data-controls='live'] .picklist__row.is-glass::after,
{S}[data-controls='live'] .timelist__row.is-glass::after {{ display: none; }}
{S}[data-controls='live'] .cal__day.is-glass.is-on {{ background-image: url('../assets/chrome/pick/cell.png'); }}
{S}[data-controls='live'] .tabs__glow.is-glass {{ border-image: none; animation: none; }}
{S}[data-controls='live'] .meter__fill.is-glass,
{S}[data-controls='live'] .job__fill.is-glass {{ border-image: none; background: none; }}
/* the stage buttons' icons (components/scene-buttons.tsx): silver on the glass, dark on the white liquid of «запустить» */
.scene-ico {{ display: none; }}
{S} .scene-ico {{
  display: block;
  position: absolute;
  z-index: 1;
  inset: 0;
  margin: auto;
  width: 18px;
  height: 18px;
  color: #dfe4ec;
  pointer-events: none;
  filter: drop-shadow(0 0 1.5px rgba(0, 0, 0, 0.9)) drop-shadow(0 0 5px rgba(225, 232, 255, 0.35));
  transition: color 0.3s ease, filter 0.3s ease;
}}
{S} .stopbtn .scene-ico {{ width: 15px; height: 15px; }}
{S} .persona__start .scene-ico {{ width: 13px; height: 13px; left: 2px; }}
{S} .mic:hover .scene-ico,
{S} .mic--on .scene-ico,
{S} .stopbtn:not(.stopbtn--idle) .scene-ico {{ color: #fff; filter: drop-shadow(0 0 1.5px rgba(0, 0, 0, 0.8)) drop-shadow(0 0 7px rgba(235, 240, 255, 0.7)); }}
{S} .persona__start:disabled .scene-ico {{ color: #0b0d12; filter: none; }}

/* ---------------------------------------------------------------- text fields */
{S} .input,
{S} .select {{
  height: 32px;
  padding-left: 16px;
  padding-right: 16px;
  background-color: transparent;
  {pill('input', 32, 0.55)}
}}
{S} .select {{ padding-right: 26px; }}
/* the stage's voice and speed: small pills beside the message field */
{S} .llivel__controls .select {{ height: 28px; padding-left: 12px; padding-right: 22px; font-size: 11px; }}
/* the fields made by hand on some screens get the same pill: no square box of the old look may show round it */
{S} .today__taskadd,
{S} .mgx__find input,
{S} .palette__input {{
  height: 32px;
  padding: 0 16px;
  background: transparent;
  backdrop-filter: none;
  {pill('input', 32, 0.55)}
}}
{S} .palette__input {{ width: calc(100% - 36px); margin: 12px 18px 6px; }}
{S} .webpanel__url {{
  height: 26px;
  padding: 0 14px;
  background: transparent;
  {pill('input', 26, 0.55)}
}}
{S} .dirline {{ align-items: center; }}
{S} .dirline__input {{
  height: 26px;
  padding: 0 14px;
  background: transparent;
  {pill('input', 26, 0.55)}
}}
/* a text area (several lines: the chat with the Eye, notes, letters) is a small chrome frame, its glass dark */
{S} .textarea {{
  padding: 12px 16px;
  background: transparent;
  border-radius: 0;
  {frame('card', 0.2, 70)}
}}
/* focus: the old look drew a square ring round the box; here the plate itself glows */
{S} .input:focus,
{S} .select:focus,
{S} .textarea:focus,
{S} .today__taskadd:focus,
{S} .mgx__find input:focus,
{S} .palette__input:focus,
{S} .webpanel__url:focus,
{S} .dirline__input:focus {{
  outline: none;
  box-shadow: none;
  filter: drop-shadow(0 0 5px rgba(225, 232, 255, 0.42));
}}
{S} :is(.btn, .chip, .tab, .navitem):focus-visible {{
  outline: none;
  filter: drop-shadow(0 0 5px rgba(225, 232, 255, 0.55));
}}
{S} .toggle input:focus-visible {{ outline: none; }}
{S} .toggle__box:has(input:focus-visible) {{ filter: drop-shadow(0 0 5px rgba(225, 232, 255, 0.55)); }}

/* ---------------------------------------------------------------- tabs */
/* one chrome tube split into glass segments, the open tab's segment lit (the controls sheet, cut by derive.py) */
{S} .tabs {{
  display: inline-flex;
  align-self: flex-start;
  gap: 0;
  border-bottom: 0;
  margin: 8px 0 8px 22px;
}}
{S} .tab {{
  height: {TAB_H}px;
  margin: 0;
  padding: 0 {px(TAB_SEAM + 8)};
  color: var(--muted);
  transition: color 0.3s var(--ease), filter 0.3s var(--ease);
  {piece('tab-m', TAB_H)}
}}
{S} .tab:first-of-type {{
  padding-left: {px(TAB_L + 6)};
  {piece('tab-l', TAB_H)}
}}
{S} .tab:last-child {{
  padding-right: {px(TAB_R + 6)};
  {piece('tab-r', TAB_H)}
}}
/* in the narrow Eye dock the same tube, its segments tighter */
{S} .dock__tabs {{ margin: 6px 12px; padding: 0; }}
{S} .dock__tabs .tab {{ padding: 0 {px(TAB_SEAM + 1)}; font-size: 10px; letter-spacing: 0.06em; }}
{S} .dock__tabs .tab:first-of-type {{ padding-left: {px(TAB_L + 1)}; }}
{S} .dock__tabs .tab:last-child {{ padding-right: {px(TAB_R + 1)}; }}
{S} .tab {{ white-space: nowrap; }}
@media (max-width: 1280px) {{
  {S} .tab {{ padding: 0 {px(TAB_SEAM + 2)}; font-size: 10px; letter-spacing: 0.05em; }}
  {S} .tab:first-of-type {{ padding-left: {px(TAB_L + 2)}; }}
  {S} .tab:last-child {{ padding-right: {px(TAB_R + 2)}; }}
  {S} .tabs {{ margin-left: 12px; }}
}}
/* the narrowest windows: a long tab name ends in «…» (the whole name shows on hover) so the tube stays one line */
@media (max-width: 1100px) {{
  {S} .tab {{ letter-spacing: 0.03em; }}
  {S} .tab__label {{ max-width: 15ch; overflow: hidden; text-overflow: ellipsis; }}
}}
{S} .tab:hover:not(.tab--active) {{ color: var(--text); filter: brightness(1.18); }}
{S} .tab--active {{ color: #07090d; transition: color 0.3s var(--ease) 0.22s; }}
{S} .tab--active .tab__count {{ color: #2a2f38; }}
/* the open tab's light is one piece of lit glass that flows along the tube to the tab you pick, like liquid: its
   leading edge runs ahead, the trailing one catches up; stars flare when it arrives (Tabs in ui.tsx sets --gl/--gr) */
{S} .tabs {{
  position: relative;
  isolation: isolate;
  --tg-first: {px(_tg['first'] * TG_S)};
  --tg-seam-l: {px(_tg['seam_l'] * TG_S)};
  --tg-seam-r: {px(_tg['seam_r'] * TG_S)};
  --tg-last: {px(_tg['last'] * TG_S)};
  --tg-m: {px(TG_M)};
}}
{S} .tab__label,
{S} .tab__count {{ position: relative; z-index: 2; }}
{S} .tabs__glow {{
  display: block;
  position: absolute;
  z-index: 1;
  top: {px(_tg['top'] * TG_S - TG_M)};
  height: {px(TG_H)};
  left: var(--gl, 0px);
  right: var(--gr, 100%);
  pointer-events: none;
  border-style: solid;
  border-color: transparent;
  border-image-source: url('../assets/chrome/tab-glass-on.png');
  border-image-slice: 0 {_tgl['fix']} 0 {_tgl['fix']} fill;
  border-image-width: 0 {px(TG_FIX)} 0 {px(TG_FIX)};
  border-image-repeat: stretch;
  animation: chrome-breathe 3.2s steps(6) infinite;
}}
{S} .tabs[data-dir='right'] .tabs__glow {{
  transition: right 0.34s cubic-bezier(0.3, 0.7, 0.2, 1), left 0.58s cubic-bezier(0.5, 0, 0.2, 1) 0.06s;
}}
{S} .tabs[data-dir='left'] .tabs__glow {{
  transition: left 0.34s cubic-bezier(0.3, 0.7, 0.2, 1), right 0.58s cubic-bezier(0.5, 0, 0.2, 1) 0.06s;
}}
{S} .tabs[data-still] .tabs__glow,
{S}[data-motion='reduced'] .tabs__glow {{ transition: none; }}
{S} .tabs[data-glow='off'] .tabs__glow {{ opacity: 0; }}
{S} .tabs__stars {{
  position: absolute;
  inset: 3px 12px;
  border-radius: 999px;
  background:
    radial-gradient(circle at 18% 40%, #fff 0 0.8px, transparent 1.6px),
    radial-gradient(circle at 46% 70%, #fff 0 0.7px, transparent 1.4px),
    radial-gradient(circle at 71% 30%, #fff 0 1px, transparent 2px),
    radial-gradient(circle at 88% 62%, #fff 0 0.6px, transparent 1.3px);
  animation: chrome-burst 0.8s ease-out 0.32s backwards, chrome-twinkle 2.6s steps(3) 1.1s infinite;
}}
{S}[data-motion='reduced'] .tabs__stars {{ animation: none; opacity: 0.6; }}

/* ---------------------------------------------------------------- notices */
/* the frames sheet's small pill with a star in its glass */
{S} .notice {{
  min-height: 32px;
  padding: 6px 18px 6px 30px;
  /* a notice floats over the screen: dark under its glass, so the rows below do not show through its text */
  background: rgba(4, 5, 8, 0.86);
  border-radius: 999px;
  {pill('toast', 32, 0.6)}
}}
{S} .notice::before {{ display: none; }}
{S} .notice--ok::before,
{S} .notice--warn::before {{ display: block; }}

/* ---------------------------------------------------------------- table headers */
/* the header row lies in one thin chrome capsule: each header cell draws its stretch of it, the first and the last
   their thorned ends (::before, behind the text; the cell keeps its black ground for when rows scroll under it) */
{S} .table th {{ border-bottom: 0; color: var(--muted); }}
{S} .table th::before {{
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: calc(50% - {px(TH_H / 2)});
  height: {TH_H}px;
  z-index: -1;
  pointer-events: none;
  border-style: solid;
  border-color: transparent;
  border-image-source: url('../assets/chrome/thead.png');
  border-image-slice: 0 {TH_MID} 0 {TH_MID} fill;
  border-image-width: 0;
  border-image-outset: {px(TH_OT)} 0 {px(TH_OB)} 0;
  border-image-repeat: stretch;
}}
{S} .table th:first-child::before {{
  left: {TH_EDGE}px;
  border-image-slice: 0 {TH_MID} 0 {round(TH_SL)} fill;
  border-image-width: 0 0 0 {px(TH_SL * TH_S)};
  border-image-outset: {px(TH_OT)} 0 {px(TH_OB)} {px(TH_OL)};
}}
{S} .table th:last-child::before {{
  right: {TH_EDGE}px;
  border-image-slice: 0 {round(TH_SR)} 0 {TH_MID} fill;
  border-image-width: 0 {px(TH_SR * TH_S)} 0 0;
  border-image-outset: {px(TH_OT)} {px(TH_OR)} {px(TH_OB)} 0;
}}
{S} .table th:only-child::before {{
  border-image-slice: 0 {round(TH_SR)} 0 {round(TH_SL)} fill;
  border-image-width: 0 {px(TH_SR * TH_S)} 0 {px(TH_SL * TH_S)};
  border-image-outset: {px(TH_OT)} {px(TH_OR)} {px(TH_OB)} {px(TH_OL)};
}}
{S} .table th:first-child {{ padding-left: {round(TH_EDGE + (TH_SL - _th['body'][0]) * TH_S + 6)}px; }}
{S} .table th:last-child {{ padding-right: {round(TH_EDGE + (TH_SR - (_th['w'] - _th['body'][2])) * TH_S + 6)}px; }}
/* a first column of checkboxes (the leads' «select all»): wide enough for the capsule's thorned end and the box, the
   rows' boxes under it (26.11: the box hid under the thorns) */
{S} .table th:first-child:has(> .check) {{ width: {round(TH_EDGE + (TH_SL - _th['body'][0]) * TH_S + 6) + 22}px !important; }}
{S} .table td:first-child:has(> .check) {{ padding-left: {round(TH_EDGE + (TH_SL - _th['body'][0]) * TH_S + 6)}px; }}

/* ---------------------------------------------------------------- loading bars */
/* the bar's chrome tube with liquid chrome running in its glass, its wavy front and flare always at the end */
{S} .meter__track {{
  height: {BAR_H}px;
  background: none;
  {pill('bar', BAR_H, 0.6)}
}}
{S} .meter__fill,
{S} .meter--full .meter__fill {{
  top: {px(BAR_GT)};
  bottom: {px(BAR_GB)};
  left: {px(BAR_GX)};
  height: auto;
  max-width: calc(100% - {px(2 * BAR_GX)});
  background: none;
  border-style: solid;
  border-color: transparent;
  border-image-source: url('../assets/chrome/liquid.png');
  border-image-slice: 0 {_liq['fix'][1]} 0 {_liq['fix'][0]} fill;
  border-image-width: 0 {px(_liq['fix'][1] * LIQ_S)} 0 {px(_liq['fix'][0] * LIQ_S)};
  border-image-repeat: stretch;
}}

/* the background tasks' bars (the jobs tray: the agents' office, lead search, site checks) are the same tube; the
   liquid fills its glass, and a task of unknown length sends a short run of it along the glass */
{S} .job__bar {{
  position: relative;
  height: {BAR_H}px;
  margin: 8px {px(BAR_GX)};
  padding: {px(BAR_GT)} {px(BAR_GX)} {px(BAR_GB)};
  box-sizing: border-box;
  background: none;
  border-radius: 0;
  {pill('bar', BAR_H, 0.6)}
}}
{S} .job__bar--mini {{ width: 70px; margin: 0 {px(BAR_GX)}; vertical-align: middle; }}
{S} .job__fill {{
  height: 100%;
  background: none;
  border-style: solid;
  border-color: transparent;
  border-image-source: url('../assets/chrome/liquid.png');
  border-image-slice: 0 {_liq['fix'][1]} 0 {_liq['fix'][0]} fill;
  border-image-width: 0 {px(_liq['fix'][1] * LIQ_S)} 0 {px(_liq['fix'][0] * LIQ_S)};
  border-image-repeat: stretch;
}}
{S} .job--error .job__fill {{ background: none; opacity: 0.55; filter: grayscale(1) brightness(0.7); }}

/* ---------------------------------------------------------------- small chrome */
/* what there are hundreds of (tags in every row, the map's tiles) gets a thin chrome ring and dark glass, no thorns, so
   a table does not turn into a thicket; the few small controls (checks, radios) are the sheets' own parts */
{S} {{
  --chrome-line: linear-gradient(135deg, #f4f7fa 0%, #6b7380 28%, #dfe3e9 50%, #4b525c 74%, #c9ced6 100%);
  --glass-dark: linear-gradient(180deg, rgba(24, 26, 32, 0.94), rgba(8, 9, 12, 0.94));
  --glass-lit: linear-gradient(180deg, rgba(74, 80, 92, 0.95), rgba(30, 33, 40, 0.95));
}}
{S} .badge,
{S} .fo__yes,
{S} .fo__no {{
  border-color: transparent;
  border-radius: 999px;
  padding: 0 8px;
  background: var(--glass-dark) padding-box, var(--chrome-line) border-box;
}}
{S} .badge--accent {{ box-shadow: 0 0 5px rgba(225, 232, 255, 0.18); }}
{S} .badge--ok {{
  background: var(--glass-lit) padding-box, var(--chrome-line) border-box;
  box-shadow: 0 0 6px rgba(225, 232, 255, 0.22);
}}
{S} .badge--warn {{
  background: var(--glass-dark) padding-box, linear-gradient(135deg, #ffd9d9 0%, #7a3a3a 30%, #e9b4b4 52%, #5a2a2a 76%, #d9a5a5 100%) border-box;
}}
/* checks: the menu sheet's square glass slot, lit when checked */
{S} .check,
{S} input[type='checkbox']:not(.toggle__box input):not(.check) {{
  appearance: none;
  width: 18px;
  height: 18px;
  margin: 0;
  border: 0;
  border-radius: 0;
  vertical-align: middle;
  background: url('../assets/chrome/slot.png') center / contain no-repeat;
  transition: filter 0.25s var(--ease);
}}
{S} .check:checked,
{S} input[type='checkbox']:not(.toggle__box input):not(.check):checked {{
  background-image: url('../assets/chrome/slot-on.png');
  filter: drop-shadow(0 0 3px rgba(225, 232, 255, 0.5));
}}
{S} .check:checked::after {{ content: none; }}
/* radios: the round part, a lit pearl inside when chosen */
{S} input[type='radio'] {{
  appearance: none;
  width: 18px;
  height: 18px;
  margin: 0;
  border: 0;
  vertical-align: middle;
  background: url('../assets/chrome/round.png') center / contain no-repeat;
  transition: filter 0.25s var(--ease);
}}
{S} input[type='radio']:checked {{
  background:
    radial-gradient(circle, #fff 0 17%, rgba(225, 232, 255, 0.75) 25%, rgba(225, 232, 255, 0) 40%),
    url('../assets/chrome/round.png') center / contain no-repeat;
  filter: drop-shadow(0 0 3px rgba(225, 232, 255, 0.55));
}}
/* the settings' own menu: like the main menu's sections in their picture look */
{S} .settings__item {{
  position: relative;
  isolation: isolate;
  margin: 3px 14px;
  width: calc(100% - 28px);
  border-radius: 0;
  background: none;
  transition: color 0.3s var(--ease);
}}
{S} .settings__item::after {{
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.3s var(--ease);
  {pill('nav-hover', 30)}
}}
{S} .settings__item:hover {{ background: none; }}
{S} .settings__item:hover::after {{ opacity: 1; }}
{S} .settings__item--active {{ background: none; box-shadow: none; color: #07090d; }}
{S} .settings__item--active::after {{
  opacity: 1;
  {pill('btn-glow', 30)}
}}
/* the lit plate glides from item to item (settings/ui.tsx); the items' own plate stays for hover only */
{S} .settings__glide {{
  left: 14px;
  right: 14px;
  border-radius: 0;
  background: none;
  box-shadow: none;
  {pill('btn-glow', 30)}
}}
{S} .settings__nav--glide .settings__item--active::after {{ opacity: 0; }}
/* the title bar's round buttons: a small chrome ring under the cursor */
{S} .winbtn:hover,
{S} .navbtn:hover:not(:disabled),
{S} .navbtn--on {{
  border-color: transparent;
  background: url('../assets/chrome/badge.png') center / 26px 26px no-repeat;
  color: var(--text);
}}
{S} .winbtn--close:hover {{
  background: url('../assets/chrome/badge.png') center / 26px 26px no-repeat;
  color: var(--text);
  filter: drop-shadow(0 0 4px rgba(225, 232, 255, 0.6));
}}
/* sliders: a thin chrome rail with a glass pill on it (the frames sheet's scroll bar) */
{S} input[type='range'] {{ appearance: none; height: 16px; background: transparent; }}
{S} input[type='range']::-webkit-slider-runnable-track {{
  height: 4px;
  border-radius: 4px;
  background: linear-gradient(180deg, #4b525c, #c9ced6 50%, #4b525c);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
}}
{S} input[type='range']::-webkit-slider-thumb {{
  appearance: none;
  width: 24px;
  height: 12px;
  margin-top: -4px;
  border-radius: 999px;
  border: 1px solid #e8ecf1;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.55), rgba(150, 160, 178, 0.35) 55%, rgba(255, 255, 255, 0.4));
  box-shadow: 0 0 6px rgba(225, 232, 255, 0.5);
}}
/* the map's tiles (lead search): thin chrome squares, lit where there is something */
{S} .usmap__tile {{
  border-color: transparent;
  border-radius: 6px;
  background: var(--glass-dark) padding-box, var(--chrome-line) border-box;
}}
{S} .usmap__tile--lit {{ background: var(--glass-lit) padding-box, var(--chrome-line) border-box; }}
{S} .usmap__tile--picked {{ box-shadow: 0 0 7px rgba(225, 232, 255, 0.55); }}
{S} .usmap__tile--current {{ background: linear-gradient(180deg, rgba(110, 118, 132, 0.95), rgba(44, 48, 58, 0.95)) padding-box, var(--chrome-line) border-box; }}
/* boxes inside screens (the altar's list and text, its publications, the market's key) are small chrome frames */
{S} .altar__list,
{S} .altar__body,
{S} .altar__pub,
{S} .market__key {{
  background: transparent;
  border-radius: 0;
  {frame('card', 0.16, 70)}
}}

/* ---------------------------------------------------------------- panels and windows */
{S} .panel {{
  padding: 16px 22px 18px;
  background: none;
  {frame('card', 0.26, 70)}
}}
{S} .modal {{
  padding: 10px 16px;
  background: rgba(6, 7, 10, 0.92);
  /* the dark ground follows the frame's rounded corners: a square one showed past them */
  border-radius: 14px;
  {frame('modal', 0.3, 80)}
}}
/* boxes that float over the screen with the new controls in them: the command palette (Ctrl+K), the «Ещё» list, the
   background tasks; the folded tasks pill is the fields' pill */
{S} .palette,
{S} .more__list,
{S} .jobs-tray:not(.jobs-tray--min) {{
  background: rgba(6, 7, 10, 0.94);
  border-radius: 14px;
  box-shadow: none;
  {frame('modal', 0.24, 80)}
}}
{S} .jobs-tray__pill {{
  height: 30px;
  padding: 0 18px;
  background: transparent;
  {pill('input', 30, 0.55)}
}}

/* ---------------------------------------------------------------- the window, variant A: a chrome object */
/* the whole app sits inside the big chrome frame from the frames sheet: thorned corners, a glass title strip
   that holds the title bar, and the strip's round chrome knob is the close button */
{FO} {{ --titlebar-h: {W_STRIP}px; }}
/* the window is transparent (main/window.ts): only the frame and the panel inside it are drawn, the desktop shows
   around the thorns */
{FO},
{FO} body,
{FO} #root {{ background: transparent; }}
{FO} .shell {{
  padding: {W_TOP}px {W_RIGHT}px {W_BOTTOM}px {W_LEFT}px;
  background: transparent;
  isolation: isolate;
}}
{FO} .shell::before {{
  content: '';
  position: absolute;
  inset: {P_TOP}px {P_RIGHT}px {P_BOTTOM}px {P_LEFT}px;
  border-radius: {P_RADIUS}px;
  background: var(--bg);
  z-index: -1;
}}
{FO} .frame {{
  border-style: solid;
  border-color: transparent;
  border-image-source: url('../assets/chrome/window.png');
  border-image-slice: {WS_T} {WS_R} {WS_B} {WS_L};
  border-image-width: {WW_T}px {WW_R}px {WW_B}px {WW_L}px;
  border-image-repeat: stretch;
}}
{FO} .frame__br,
{FO} .frame__ruler {{ display: none; }}
{FO} .titlebar {{ background: transparent; border-bottom: 0; }}
{FO} .titlebar__window {{ padding-right: {W_KNOB_ROOM}px; }}
{FO} .winbtn--close {{
  position: fixed;
  right: {KNOB_RIGHT}px;
  top: {KNOB_TOP}px;
  width: {KNOB_D}px;
  height: {KNOB_D}px;
  border-radius: 50%;
  z-index: 80;
  background: transparent;
  -webkit-app-region: no-drag;
}}
{FO} .winbtn--close svg {{ display: none; }}
{FO} .winbtn--close:hover {{
  background: radial-gradient(circle, rgba(255, 255, 255, 0.35), rgba(255, 255, 255, 0) 70%);
  box-shadow: 0 0 12px rgba(225, 232, 255, 0.8);
}}

/* ---------------------------------------------------------------- the window, variant B: a thin chrome edge */
/* a black panel with rounded corners (the window is transparent, main/window.ts), a 2px polished chrome edge
   following its curve, and small thorn clusters on its corners */
{FT},
{FT} body,
{FT} #root {{ background: transparent; }}
{FT} {{ --frame-gap: {G_THIN}px; --frame-r: {R_THIN}px; --frame-clear: {CLEAR_THIN}px; }}
/* maximized: the panel fills the screen edge to edge, no margin, no rounding, no thorns over the content */
{FT}[data-max] {{ --frame-gap: 0px; --frame-r: 0px; --frame-clear: 0px; }}
{FT}[data-max] .frame__br {{ display: none; }}
/* the window is resized by the visible edge itself (WindowEdges.tsx), not by the invisible margin outside it */
{FT} .winedge {{
  position: fixed;
  z-index: 90;
  -webkit-app-region: no-drag;
}}
{FT} .winedge--n, {FT} .winedge--s {{ left: calc(var(--frame-gap) + 12px); right: calc(var(--frame-gap) + 12px); height: 8px; cursor: ns-resize; }}
{FT} .winedge--e, {FT} .winedge--w {{ top: calc(var(--frame-gap) + 12px); bottom: calc(var(--frame-gap) + 12px); width: 8px; cursor: ew-resize; }}
{FT} .winedge--n {{ top: calc(var(--frame-gap) - 4px); }}
{FT} .winedge--s {{ bottom: calc(var(--frame-gap) - 4px); }}
{FT} .winedge--w {{ left: calc(var(--frame-gap) - 4px); }}
{FT} .winedge--e {{ right: calc(var(--frame-gap) - 4px); }}
{FT} .winedge--nw, {FT} .winedge--ne, {FT} .winedge--sw, {FT} .winedge--se {{ width: 16px; height: 16px; }}
{FT} .winedge--nw {{ left: calc(var(--frame-gap) - 4px); top: calc(var(--frame-gap) - 4px); cursor: nwse-resize; }}
{FT} .winedge--se {{ right: calc(var(--frame-gap) - 4px); bottom: calc(var(--frame-gap) - 4px); cursor: nwse-resize; }}
{FT} .winedge--ne {{ right: calc(var(--frame-gap) - 4px); top: calc(var(--frame-gap) - 4px); cursor: nesw-resize; }}
{FT} .winedge--sw {{ left: calc(var(--frame-gap) - 4px); bottom: calc(var(--frame-gap) - 4px); cursor: nesw-resize; }}
/* the panel sits {G_THIN}px inside the transparent window: the corner thorns live in that margin, over the desktop,
   instead of over the logo, the eyes and the window buttons */
{FT} .shell {{
  padding: var(--frame-gap);
  background: transparent;
  isolation: isolate;
}}
{FT} .shell::before {{
  content: '';
  position: absolute;
  inset: var(--frame-gap);
  border-radius: var(--frame-r);
  background: var(--bg);
  z-index: -1;
}}
{FT} .titlebar {{ border-radius: var(--frame-r) var(--frame-r) 0 0; }}
{FT} .sidenav {{ border-bottom-left-radius: var(--frame-r); }}
{FT} .statusbar,
{FT} .dock {{ border-bottom-right-radius: var(--frame-r); }}
{FT} .overlay {{ inset: calc(var(--titlebar-h) + var(--frame-gap)) var(--frame-gap) var(--frame-gap); border-radius: 0 0 var(--frame-r) var(--frame-r); }}
/* what sits in the panel's corners keeps clear of the thorns that reach in */
{FT} .titlebar__brand {{ padding-left: calc(var(--space-4) + var(--frame-clear)); }}
{FT} .titlebar__window {{ padding-right: var(--frame-clear); }}
{FT} .statusbar {{ padding-right: calc(var(--space-5) + var(--frame-clear)); }}
/* liquid chrome round the edge (the Hyprland border, Lelouch's ask): dark metal at rest, revealed by two bright glints
   on opposite sides that travel slowly round the window. The glints are a conic gradient on a big layer that turns
   (a transform: the compositor moves it, nothing is repainted) inside a 2px ring; their light is the same in a 4px
   ring, blurred and screened a little into the window. */
.frame__edge,
.frame__glow {{ display: none; }}
{FT} .frame__edge,
{FT} .frame__glow {{
  display: block;
  position: absolute;
  inset: var(--frame-gap);
  border-radius: var(--frame-r);
  overflow: hidden;
  pointer-events: none;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
}}
{FT} .frame__edge {{ padding: 2px; }}
{FT} .frame__glow {{
  padding: 4px;
  filter: blur(5px);
  mix-blend-mode: screen;
}}
{FT} .frame__spin {{
  position: absolute;
  left: calc(50% - 100vmax);
  top: calc(50% - 100vmax);
  width: 200vmax;
  height: 200vmax;
  background: conic-gradient(#4d545e 0deg, #4d545e 28deg, #9aa2ae 35deg, #ffffff 39deg, #ffffff 41deg,
    #9aa2ae 45deg, #4d545e 52deg, #4d545e 208deg, #9aa2ae 215deg, #ffffff 219deg, #ffffff 221deg, #9aa2ae 225deg, #4d545e 232deg,
    #4d545e 360deg);
  /* 60 turns of the layer a second are smooth for a 14 s round; the screen's 120 only doubled the compositing */
  animation: chrome-spin 14s steps(840) infinite;
  will-change: transform;
}}
{FT}[data-motion='reduced'] .frame__spin {{ animation: none; }}
@media (prefers-reduced-motion: reduce) {{ {FT} .frame__spin {{ animation: none; }} }}
{FT} .frame__br {{
  width: {CORNER_THIN}px;
  height: {CORNER_THIN}px;
  border: 0;
  background: center / contain no-repeat;
  filter: drop-shadow(0 0 4px rgba(225, 232, 255, 0.3));
}}
{FT} .frame__br--tl {{ left: 0; top: 0; background-image: url('../assets/chrome/corner-tl.png'); }}
{FT} .frame__br--tr {{ right: 0; top: 0; background-image: url('../assets/chrome/corner-tr.png'); }}
{FT} .frame__br--bl {{ left: 0; bottom: 0; background-image: url('../assets/chrome/corner-bl.png'); }}
{FT} .frame__br--br {{ right: 0; bottom: 0; background-image: url('../assets/chrome/corner-br.png'); }}
{FT} .frame__ruler {{ display: none; }}
{FT} .titlebar::before {{
  content: '';
  position: absolute;
  left: 50%;
  bottom: -9px;
  width: min(62%, 760px);
  height: 18px;
  transform: translateX(-50%);
  background: url('../assets/chrome/divider.png') center / 100% 100% no-repeat;
  pointer-events: none;
  z-index: 5;
}}
{FT} .titlebar {{ position: relative; }}

/* ---- the Office stage buttons, from the three button sheets of 26.11 (his choice of each): the microphone (dark /
   lit silver under the pointer / blue glass with rings of light while she listens), stop (dark at rest, red glass
   while something runs, sunk in when pressed), «запустить» (dark / lit / liquid light pouring in while it starts),
   and who answers (a knob that slides: violet glass and a violet knob for Лливель, a white knob for the Eye). The
   same microphone and stop in the voice line in the corner. scene-parts.py cuts them. */
{S} .mic {{
  position: relative;
  overflow: visible;
  /* the picture reaches past the glass (claws, the rings of light): room for it beside its neighbours */
  margin: 0 10px;
  border: 0;
  border-radius: 50%;
  background: none;
  box-shadow: none;
  animation: none;
}}
{S} .mic::before,
{S} .mic::after,
{S} .mic .mic__dot {{
  content: '';
  position: absolute;
  inset: -{MIC_IN:.2f}%;
  width: auto;
  height: auto;
  border-radius: 0;
  background: url('../assets/chrome/scene/mic-off.png') center / 100% 100% no-repeat;
  opacity: 1;
  pointer-events: none;
  transition: opacity 0.3s ease;
}}
{S} .mic .mic__dot {{ background-image: url('../assets/chrome/scene/mic-hover.png'); opacity: 0; }}
{S} .mic::after {{ background-image: url('../assets/chrome/scene/mic-on.png'); opacity: 0; }}
{S} .mic:hover .mic__dot {{ opacity: 1; }}
{S} .mic--on::after {{ opacity: 1; animation: scene-listen 1.6s ease-in-out infinite; }}
{S} .mic--on .mic__dot {{ opacity: 0; }}
@keyframes scene-listen {{ 50% {{ opacity: 0.78; }} }}

{S} .stopbtn {{
  position: relative;
  {body_size(_stop, 0.5)}
  margin: 0 {px(_stop['body'][0] * 0.5)};
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  font-size: 0;
  color: transparent;
  opacity: 1;
}}
{S} .stopbtn::before,
{S} .stopbtn::after {{
  content: '';
  position: absolute;
  {over(_stop, 0.5)}
  background: url('../assets/chrome/scene/stop-on.png') center / 100% 100% no-repeat;
  pointer-events: none;
  transition: opacity 0.35s ease;
}}
{S} .stopbtn::after {{ background-image: url('../assets/chrome/scene/stop-idle.png'); opacity: 0; }}
{S} .stopbtn--idle::after {{ opacity: 1; }}
{S} .stopbtn:active::before {{ background-image: url('../assets/chrome/scene/stop-press.png'); }}
{S} .stopbtn--idle:active::after {{ opacity: 0; }}
{S} .stopbtn:hover {{ background: none; }}
{S} .stopbtn:focus-visible {{ outline: 1px solid rgba(225, 232, 255, 0.6); outline-offset: 4px; border-radius: 22px; }}

{S} .persona__start {{
  position: relative;
  display: block;
  {body_size(_play, PLAY_K)}
  /* on a line of its own under the caption, its claws inside the stage */
  margin: 8px {px(_play['body'][0] * PLAY_K + 4)} 0 auto;
  padding: 0;
  border: 0;
  font-size: 0;
  color: transparent;
}}
{S} .persona__start::before,
{S} .persona__start::after {{
  content: '';
  position: absolute;
  {over(_play, PLAY_K)}
  background: url('../assets/chrome/scene/play-idle.png') center / 100% 100% no-repeat;
  pointer-events: none;
  transition: opacity 0.3s ease;
}}
{S} .persona__start::after {{ background-image: url('../assets/chrome/scene/play-hover.png'); opacity: 0; }}
{S} .persona__start:hover::after {{ opacity: 1; }}
{S} .persona__start:disabled {{ opacity: 1; }}
{S} .persona__start:disabled::after {{
  background-image: url('../assets/chrome/scene/play-pour.png');
  opacity: 1;
  animation: scene-pour 0.9s cubic-bezier(0.3, 0.6, 0.3, 1) both;
}}
@keyframes scene-pour {{ from {{ clip-path: inset(0 100% 0 0); }} to {{ clip-path: inset(0 0 0 0); }} }}

{S} .persona {{
  width: {px(_per['w'] * PER_K)};
  height: {px(_per['h'] * PER_K)};
  padding: 0;
  gap: 0;
  border: 0;
  background: none;
}}
{S} .persona__rail,
{S} .persona__fill {{
  position: absolute;
  inset: 0;
  background: url('../assets/chrome/scene/persona-rail.png') center / 100% 100% no-repeat;
  pointer-events: none;
}}
{S} .persona__fill {{
  background-image: url('../assets/chrome/scene/persona-fill.png');
  opacity: 0;
  transition: opacity 0.5s ease;
}}
{S} .persona[data-who='llivel'] .persona__fill {{ opacity: 1; }}
{S} .persona__knob {{
  position: absolute;
  width: {px(_kn)};
  height: {px(_kn)};
  left: {px(_per['eye'][0] * PER_K - _kn / 2)};
  top: {px(_per['eye'][1] * PER_K - _kn / 2)};
  border-radius: 50%;
  pointer-events: none;
  filter: drop-shadow(0 0 7px rgba(235, 240, 255, 0.75));
  transition: left 0.55s cubic-bezier(0.5, 0, 0.2, 1), top 0.55s cubic-bezier(0.5, 0, 0.2, 1), filter 0.55s ease;
}}
{S} .persona[data-who='llivel'] .persona__knob {{
  left: {px(_per['llivel'][0] * PER_K - _kn / 2)};
  top: {px(_per['llivel'][1] * PER_K - _kn / 2)};
  filter: drop-shadow(0 0 7px rgba(170, 120, 240, 0.8));
}}
{S} .persona__knob::before,
{S} .persona__knob::after {{
  content: '';
  position: absolute;
  inset: 0;
  background: url('../assets/chrome/scene/knob-eye.png') center / 100% 100% no-repeat;
  transition: opacity 0.55s ease;
}}
{S} .persona__knob::after {{ background-image: url('../assets/chrome/scene/knob-llivel.png'); opacity: 0; }}
{S} .persona[data-who='llivel'] .persona__knob::after {{ opacity: 1; }}
{S} .persona__btn {{
  position: absolute;
  top: {px(_pb[1] * PER_K)};
  height: {px((_pb[3] - _pb[1]) * PER_K)};
  padding: 0;
  font-size: 0;
  color: transparent;
  background: none;
  border-radius: 18px;
}}
{S} .persona__btn:nth-of-type(1) {{ left: {px(_pb[0] * PER_K)}; width: {px(_split - _pb[0] * PER_K)}; }}
{S} .persona__btn:nth-of-type(2) {{ left: {px(_split)}; width: {px(_pb[2] * PER_K - _split)}; }}
{S} .persona__btn--on {{ background: none; }}
{S} .persona__btn .persona__sigil {{ font-size: 0; }}
{S} .persona__btn:focus-visible {{ outline: 1px solid rgba(225, 232, 255, 0.6); outline-offset: 2px; }}
{S} .persona__btn--on {{ cursor: default; }}
:root:not([data-skin='chrome']) .persona__rail,
:root:not([data-skin='chrome']) .persona__fill,
:root:not([data-skin='chrome']) .persona__knob {{ display: none; }}
html[data-motion='reduced'] .persona__knob,
html[data-motion='reduced'] .persona__knob::before,
html[data-motion='reduced'] .persona__knob::after,
html[data-motion='reduced'] .persona__fill {{ transition: none; }}
html[data-motion='reduced'] .mic--on::after {{ animation: none; }}

/* ---- conversation (26.11, his sheet with the sound-wave ornament, neutral silver): the Eye's dock and the session
   window as a tall panel, her and my messages as bubbles, the cards by the orb, yes / no, the voice line and its meter */
{S} .dock {{
  {frame9('talk', 'panel', TK['panel'], K_PANEL)}
}}
{S} .sdock {{
  {frame9('talk', 'panel', TK['panel'], K_PANEL, 'round stretch')}
}}
{S} .dock__head,
{S} .sdock__head {{
  box-sizing: border-box;
  margin-top: {px(PANEL_STRIP[0])};
  height: {px(PANEL_STRIP[1] - PANEL_STRIP[0])};
  padding-top: 0;
  padding-bottom: 0;
  border-bottom: 0;
}}
{S} .dock__bar {{ margin-top: {px(PANEL_GLASS - PANEL_STRIP[1] + 10)}; padding-left: 40px; padding-right: 36px; }}
{S} .sdock__head + * {{ margin-top: {px(PANEL_GLASS - PANEL_STRIP[1] + 6)}; }}
/* the front office's agent cards wear the screens' box frame, like the panels (26.11: they were the old thin lines) */
{S} .fo__agent,
{S} .pf-tile {{
  border-style: solid; border-color: transparent; border-radius: 0;
  border-image-source: url('../assets/chrome/card.png');
  border-image-slice: 96 97 92 98 fill;
  border-image-width: 25px 25.2px 23.9px 25.5px;
  border-image-outset: 6.8px 7px 5.7px 7.3px;
  border-image-repeat: stretch;
}}
/* the memory galaxy's square buttons become live chrome plates (lib/live-glass.ts); the square box steps aside */
{S}[data-controls='live'] .mgx__tools > button.is-live,
{S}[data-controls='live'] .mgx__back.is-live,
{S}[data-controls='live'] .mgx__open.is-live {{ border-color: transparent; background: none; backdrop-filter: none; }}
/* the voice switches (26.11, Lelouch): a framed panel over the corner microphone; «ухо» and «поверх» are full
   plates lit when on, the modes are chips (the lit one is the mode), «посмотреть на экран» a thin plate. Live with
   the live controls (lib/live-glass.ts). */
{S} .voicehud > .pctl {{
  gap: 16px;
  padding: 18px 30px 16px;
  background: rgba(6, 7, 10, 0.9);
  border-radius: 14px;
  border-style: solid; border-color: transparent;
  border-image-source: url('../assets/chrome/modal.png');
  border-image-slice: 106 105 106 106 fill;
  border-image-width: 31.8px 31.5px 31.8px 31.8px;
  border-image-outset: 7.8px 7.5px 7.8px 7.8px;
  border-image-repeat: stretch;
}}
{S} .pctl__toggles {{ gap: 34px; padding: 0 16px; }}
{S} .pctl__modes {{ border: 0; background: none; gap: 20px; padding: 0 10px; }}
{S} .pctl__toggle,
{S} .pctl__look,
{S} .pctl__mode {{ position: relative; isolation: isolate; border-radius: 0; background: none; color: #c9d2db; }}
{S} .pctl__toggle {{ padding: 5px 14px; {pill('btn', 24)} }}
{S} .pctl__toggle.on {{ color: #07090d; {pill('btn-glow', 24)} }}
{S} .pctl__look {{ padding: 4px 14px; margin: 0 16px; {pill('btn-thin', 22)} }}
{S} .pctl__mode {{
  padding: 3px 10px;
  border-style: solid; border-color: transparent;
  border-image-source: url('../assets/chrome/chip.png');
  border-image-slice: 0 58 0 57 fill;
  border-image-width: 0 24.7px 0 24.3px;
  border-image-outset: 5.1px 10.3px 6.4px 9.9px;
  border-image-repeat: stretch;
}}
{S} .pctl__mode.on {{
  color: #07090d;
  border-image-source: url('../assets/chrome/chip-on.png');
  border-image-slice: 0 63 0 62 fill;
  border-image-width: 0 22.8px 0 22.4px;
  border-image-outset: 4.4px 8.4px 4px 8px;
}}
{S} .voicehud .stopbtn,
{S} .voicehud .mic {{ flex: none; }}
/* on the Office screen its own stage has the microphone and stop: the corner ones would be a second pair */
{S} .shell:has(.llivel__stage) .voicehud > .mic,
{S} .shell:has(.llivel__stage) .voicehud > .stopbtn {{ display: none; }}
/* one world (26.11, Lelouch): the cosmos behind every screen shows everywhere — no black boards. The screen's header
   and toolbar, the menu and Settings' list are a dark veil over it (what scrolls under them stays readable); the Office
   stage, where the orb and the Eye are, has no board at all; table headers keep a veil for the rows under them. */
{S} .screen__header,
{S} .screen__toolbar {{ background: linear-gradient(rgba(3, 3, 5, 0.62), rgba(3, 3, 5, 0.5)); }}
{S} .sidenav {{ background-image: linear-gradient(rgba(3, 3, 6, 0.55), rgba(2, 2, 4, 0.62)) !important; }}
{S} .settings__nav {{ background: rgba(3, 3, 5, 0.45); }}
{S} .llivel__stage,
{S} .llivel__stage--eye {{ background: none !important; }}
{S} .table th {{ background: rgba(3, 3, 5, 0.86); }}
{S} .main {{ background: transparent; }}
{S} .statusbar {{ background: rgba(3, 3, 5, 0.55); }}
/* the space lies inside the window's panel only (the desktop shows round the thorns), the same shape as its ground */
{S}[data-frame='object'] .ambient--cosmos {{ clip-path: inset(39px 37px 38px 38px round 23px); }}
{S}[data-frame='thin'] .ambient--cosmos {{ clip-path: inset(var(--frame-gap) round var(--frame-r)); }}
/* the jobs tray folded into its pill lies over the status bar's left end: the hints start after it (26.11) */
{S} .shell:has(> .jobs-tray--min) .statusbar__hints {{ padding-left: 195px; }}
/* the session window's tabs and its × inside the frame's strip, clear of the corner ornaments (26.11: × was hidden) */
{S} .sdock__head {{ padding-left: 34px; padding-right: 46px; }}
{S} .sdock__x {{ position: relative; z-index: 1; color: #e8ecf1; }}
/* the session window in the new look (26.11, Lelouch): readable limits over the strip, the tabs and buttons as chrome
   plates (live with the live controls, lib/live-glass.ts), the terminal and the footer inside the frame's glass */
{S} .sdock__head {{ color: #d5dbe3; text-shadow: 0 1px 2px #000, 0 0 6px rgba(0, 0, 0, 0.9); }}
{S} .sdock__usage {{ font-weight: 600; }}
{S} .sdock__pct.is-ok {{ color: #eef2f6; }}
{S} .sdock__usage.is-none {{ color: #aab2bc; }}
{S} .sdock__tabs {{ gap: 30px; margin-left: 12px; }}
{S} .sdock__row, {S} .sdock__foot {{ gap: 30px; }}
{S} .sdock__foot > .sdock__btn:first-child, {S} .sdock__row > .sdock__btn:first-child {{ margin-left: 14px; }}
{S} .sdock__tabs button,
{S} .sdock__btn {{ position: relative; }}
{S} .sdock__tabs button,
{S} .sdock__btn,
{S} .sdock__fab {{
  isolation: isolate;
  border-radius: 0;
  background: none;
  {pill('btn-thin', 26)}
}}
{S} .sdock__tabs button.is-on,
{S} .sdock__btn.is-main,
{S} .sdock__fab.is-on {{ {pill('btn-glow', 26)} }}
{S} .sdock__tabs button {{ padding: 5px 14px; color: #c9d2db; }}
{S} .sdock__tabs button.is-on {{ background: none; color: #07090d; }}
{S} .sdock__btn {{ padding: 7px 16px; }}
{S} .sdock__btn.is-main {{ background: none; color: #07090d; }}
/* the terminal is a black pane set into the glass (26.11, Lelouch: «пускай окно будет черным, но вырезать красивее»):
   below the glass's wavy top, clear of its sides, rounded like the glass, a thin chrome-grey edge and an inner shade;
   the footer sits on the glass above the bottom lip (the glass window: prep-glass.py, panel) */
{S} .sdock__term {{
  margin: 30px 32px 0 32px;
  padding: 10px 8px 4px 12px;
  border-radius: 18px;
  overflow: hidden;
  background: #000;
  box-shadow: 0 0 0 1px rgba(205, 212, 222, 0.28), inset 0 0 18px rgba(0, 0, 0, 0.9), 0 0 14px rgba(0, 0, 0, 0.6);
}}
{S} .sdock__term .xterm-viewport {{ border-radius: 0 12px 12px 0; }}
{S} .sdock__empty {{ padding: 28px 48px; }}
{S} .sdock__foot {{ margin: 0 44px 36px 44px; padding: 14px 0 0; border-top: 0; }}
{S} .sdock__note {{ color: #8b939e; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
{S} .sdock__fab {{ padding: 8px 14px; color: #e8ecf1; }}
{S} .sdock__fab.is-on {{ background: none; color: #07090d; }}
{S} .dock__user,
{S} .say--me {{
  {frame9('talk', 'bubble-mine', TK['mine'], K_BUBBLE)}
  padding: 8px 14px;
  color: #0b0d12;
}}
{S} .dock__eye,
{S} .say--her {{
  {frame9('talk', 'bubble-her', TK['her'], K_BUBBLE)}
  padding: 10px 14px;
}}
{S} .say--her.say--think {{
  border-image: none;
  padding: 6px 0 6px 48px;
  min-height: 34px;
  background: url('../assets/chrome/talk/think.png') left center / auto 34px no-repeat;
  animation: chrome-think 1.6s ease-in-out infinite;
}}
@keyframes chrome-think {{ 50% {{ opacity: 0.6; }} }}
{S} .offercard,
{S} .presence__cards .taskcard,
{S} .hintcard {{
  {frame9('talk', 'card', TK['card'], K_CARD)}
  backdrop-filter: none;
  /* the waves along the card's top edge stay clear of its first line */
  padding: 40px 18px 16px;
}}
{S} .offercard::after,
{S} .presence__cards .taskcard::after {{ content: none; }}
{S} .offercard__yes,
{S} .offercard__no {{
  position: relative;
  isolation: isolate;
  min-height: 28px;
  padding: 0 18px;
  {frame9('talk', 'yes', TK['yes'], K_BTN)}
  color: var(--text);
  transition: color 0.25s ease;
}}
{S} .offercard__yes::after {{
  content: '';
  position: absolute;
  inset: {px(-TK['yes']['body'][1] * K_BTN)} {px(-(TK['yes']['w'] - TK['yes']['body'][2]) * K_BTN)} {px(-(TK['yes']['h'] - TK['yes']['body'][3]) * K_BTN)} {px(-TK['yes']['body'][0] * K_BTN)};
  border-style: solid;
  border-color: transparent;
  border-image: url('../assets/chrome/talk/yes-lit.png') {TK['yes-lit']['slice'][0]} {TK['yes-lit']['slice'][1]} {TK['yes-lit']['slice'][2]} {TK['yes-lit']['slice'][3]} fill / 0 {px(TK['yes-lit']['slice'][1] * K_BTN)} 0 {px(TK['yes-lit']['slice'][3] * K_BTN)} stretch;
  opacity: 0;
  z-index: -1;
  pointer-events: none;
  transition: opacity 0.3s ease;
}}
{S} .offercard__yes:hover {{ color: #0b0d12; }}
{S} .offercard__yes:hover::after {{ opacity: 1; }}
{S} .offercard__no {{
  {frame9('talk', 'no', TK['no'], K_BTN)}
}}
{S} .offercard__no:active {{ border-image-source: url('../assets/chrome/talk/no-press.png'); }}
{S} .voicehud__line {{
  {frame9('talk', 'strip', TK['strip'], K_STRIP)}
  backdrop-filter: none;
  min-height: 34px;
  padding: 7px 18px 7px {px(TK['strip']['slice'][3] * K_STRIP + 4)};
  justify-content: center;
}}
{S} .micmeter__bar i {{
  width: 5px;
  height: 13px;
  background: url('../assets/chrome/talk/bar.png') center / 100% 100% no-repeat;
}}
{S} .micmeter__bar i.on {{ background-image: url('../assets/chrome/talk/bar-on.png'); }}
{S} .micmeter__bar i.on.hot {{ background-image: url('../assets/chrome/talk/bar-on.png'); filter: drop-shadow(0 0 3px rgba(194, 88, 95, 0.9)); }}

/* ---- the app's own dropdowns and pickers (components/pickers.tsx): the list in thorns and stars (choosing from a
   list, like the fields themselves), the calendar, the time list and the colour rings in crescent claws (choosing a
   moment or a colour, like the stage buttons) */
{S} .pop {{ animation-duration: 0.2s; }}
/* the pickers' pictures are fetched with the app, not when a panel first opens (it showed a moment without its frame) */
{S} body::after {{
  content: '';
  position: fixed;
  left: -4px;
  top: -4px;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
  background-image: {', '.join(f"url('../assets/chrome/pick/{n}.png')" for n in ('list', 'row-lit', 'check', 'cal', 'prev', 'next', 'cell', 'cell-dim', 'cell-today', 'cell-on', 'time', 'time-lit', 'swatch', 'swatch-on'))}, url('../assets/chrome/talk/yes-lit.png'), url('../assets/chrome/talk/no-press.png');
}}
{S} .pop--list {{
  {frame9('pick', 'list', PK['list'], K_LIST)}
  padding: 12px 10px;
}}
{S} .picklist,
{S} .timelist {{ isolation: isolate; }}
{S} .picklist__row {{ border-radius: 0; padding-left: 28px; transition: color 0.2s ease; }}
{S} .picklist__row::after,
{S} .timelist__row::after {{
  content: '';
  position: absolute;
  inset: -2px 0;
  z-index: -1;
  opacity: 0;
  background: url('../assets/chrome/pick/row-lit.png') center / 100% 100% no-repeat;
  transition: opacity 0.2s ease;
}}
{S} .timelist__row::after {{ background-image: url('../assets/chrome/pick/time-lit.png'); }}
{S} .picklist__row.is-active,
{S} .timelist__row.is-active {{ background: none; color: #0b0d12; }}
{S} .picklist__row.is-active::after,
{S} .timelist__row.is-active::after {{ opacity: 1; }}
{S} .picklist__row.is-chosen::before {{
  content: '';
  top: 50%;
  left: 6px;
  width: 16px;
  height: 16px;
  margin-top: -8px;
  background: url('../assets/chrome/pick/check.png') center / contain no-repeat;
}}
{S} .pop--cal {{
  {frame9('pick', 'cal', PK['cal'], K_CAL)}
  padding: 14px 14px 10px;
}}
{S} .cal__head {{ padding-bottom: 8px; border-bottom: 1px solid rgba(232, 236, 241, 0.14); }}
{S} .cal__nav {{
  width: 30px;
  height: 30px;
  border: 0;
  background: url('../assets/chrome/pick/prev.png') center / 100% 100% no-repeat;
  transition: filter 0.2s ease;
}}
{S} .cal__nav::before {{ content: none; }}
{S} .cal__nav--next {{ background-image: url('../assets/chrome/pick/next.png'); }}
{S} .cal__nav:hover {{ filter: brightness(1.35) drop-shadow(0 0 4px rgba(225, 232, 255, 0.5)); }}
{S} .cal__day {{
  height: 34px;
  border-radius: 0;
  background: url('../assets/chrome/pick/cell.png') center / 30px 30px no-repeat;
  transition: filter 0.15s ease, color 0.15s ease;
}}
{S} .cal__day.is-other {{ background-image: url('../assets/chrome/pick/cell-dim.png'); }}
{S} .cal__day.is-today {{ box-shadow: none; background: url('../assets/chrome/pick/cell-today.png') center / 38px 38px no-repeat; }}
{S} .cal__day.is-active {{ background-color: transparent; filter: brightness(1.4); }}
{S} .cal__day.is-on {{ background: url('../assets/chrome/pick/cell-on.png') center / 40px 40px no-repeat; color: #0b0d12; }}
{S} .pop--time {{
  {frame9('pick', 'time', PK['time'], K_TIME)}
  padding: 14px 8px 10px;
}}
{S} .timelist__row {{ text-align: center; padding: 6px 10px; border-radius: 0; }}
{S} .pop--color {{
  {frame9('pick', 'cal', PK['cal'], K_CAL)}
  padding: 14px;
}}
{S} .swatch {{
  width: 30px;
  height: 30px;
  border: 0;
  background:
    radial-gradient(circle, var(--c, #000) 0 40%, transparent 41%),
    url('../assets/chrome/pick/swatch.png') center / 100% 100% no-repeat;
  transition: filter 0.2s ease;
}}
{S} .swatch:hover {{ filter: brightness(1.25); }}
{S} .swatch.is-on {{
  box-shadow: none;
  background:
    radial-gradient(circle, var(--c, #000) 0 34%, transparent 35%),
    url('../assets/chrome/pick/swatch-on.png') center / 120% 120% no-repeat;
}}

"""

SCROLL_OUT = os.path.join(os.path.dirname(OUT), 'chrome-scrollbars.css')
scroll_css = f"""/*
 * GENERATED by scripts/chrome-skin/chrome-css.py from the parts cut by notify-parts.py; edit those, not this file.
 * The chrome skin's scrollbars. Not in chrome.css: this Chromium drops a scrollbar rule that has both an ancestor
 * (`:root[data-skin='chrome'] ...`) and a state (`:vertical`, `:hover`, `:start`), so these rules are written
 * bare and the app adds this sheet only while the chrome skin is on (renderer/lib/chrome-scrollbars.ts).
 */
/* scrollbars, from the second sheets (26.11): a chrome rail with hooks at its ends, a glass capsule
   held by crescent claws riding in it (lit liquid glass under the pointer, white while dragged), the thorned arrows of
   the first scrollbar sheet at both ends */
::-webkit-scrollbar {{ width: {SB}px; height: {SB}px; background: transparent; }}
::-webkit-scrollbar-corner {{ background: transparent; }}
::-webkit-scrollbar-track:vertical {{
  {scroll_v('scroll-rail', _rail)}
}}
::-webkit-scrollbar-track:horizontal {{
  {scroll_h('scroll-rail', _rail)}
}}
::-webkit-scrollbar-thumb:vertical {{
  {scroll_v('scroll-thumb', _sth)}
}}
::-webkit-scrollbar-thumb:vertical:hover {{
  {scroll_v('scroll-thumb-lit', _stl)}
}}
::-webkit-scrollbar-thumb:vertical:active {{
  {scroll_v('scroll-thumb-hot', _stx)}
}}
::-webkit-scrollbar-thumb:horizontal {{
  {scroll_h('scroll-thumb', _sth)}
}}
::-webkit-scrollbar-thumb:horizontal:hover {{
  {scroll_h('scroll-thumb-lit', _stl)}
}}
::-webkit-scrollbar-thumb:horizontal:active {{
  {scroll_h('scroll-thumb-hot', _stx)}
}}
/* one arrow at each end (the start's decrement, the end's increment); the doubled ones hidden */
::-webkit-scrollbar-button {{ width: 0; height: 0; display: none; }}
::-webkit-scrollbar-button:vertical:start:decrement {{
  display: block;
  height: {px(N['arrow-up']['h'] / 2)};
  background: url('../assets/chrome/notify/scroll-arrow-up.png') center / {SB}px auto no-repeat;
}}
::-webkit-scrollbar-button:vertical:end:increment {{
  display: block;
  height: {px(N['arrow-down']['h'] / 2)};
  background: url('../assets/chrome/notify/scroll-arrow-down.png') center / {SB}px auto no-repeat;
}}
::-webkit-scrollbar-button:horizontal:start:decrement {{
  display: block;
  width: {px(N['arrow-up']['h'] / 2)};
  background: url('../assets/chrome/notify/scroll-arrow-left.png') center / auto {SB}px no-repeat;
}}
::-webkit-scrollbar-button:horizontal:end:increment {{
  display: block;
  width: {px(N['arrow-down']['h'] / 2)};
  background: url('../assets/chrome/notify/scroll-arrow-right.png') center / auto {SB}px no-repeat;
}}
"""
with open(SCROLL_OUT, 'w', encoding='utf-8', newline='\n') as f:
    f.write(scroll_css)
print('wrote', SCROLL_OUT, len(scroll_css), 'bytes')

with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
    f.write(css)
print('wrote', OUT, len(css), 'bytes')
