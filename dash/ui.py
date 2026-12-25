"""Text cleaning, display widths, colours and the few drawing primitives."""
import curses
import re
import unicodedata

SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
# (256 colour code, fallback) for agents added by the user
AGENT_PALETTE = ((80, curses.COLOR_CYAN), (141, curses.COLOR_MAGENTA), (211, curses.COLOR_WHITE),
                 (149, curses.COLOR_GREEN), (180, curses.COLOR_YELLOW), (75, curses.COLOR_BLUE))

_ESCAPES = re.compile(
    r"\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)?"          # OSC (titles, links, clipboard)
    r"|\x1b[P_^X][^\x1b]*(?:\x1b\\)?"              # DCS, APC, PM, SOS
    r"|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?"          # CSI
    r"|\x1b[ -/]*[0-~]?"                           # any other escape
)


def clean(text):
    """Make untrusted text safe for the screen. Newlines are kept, everything else
    that could move the cursor, recolour or reorder text is dropped."""
    text = _ESCAPES.sub("", str(text))
    if text.isascii() and text.replace("\n", "").isprintable():
        return text
    out = []
    for ch in unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\t", "  ")):
        if ch == "\n":
            out.append(ch)
        elif ch in "\r\u2028\u2029":
            out.append(" ")
        elif unicodedata.category(ch)[0] != "C" and not "\ufe00" <= ch <= "\ufe0f":
            out.append(ch)
    return "".join(out)


def one_line(text):
    return " ".join(clean(text).split())


def char_width(ch):
    if ch < "\u0300":
        return 1
    if unicodedata.category(ch) in ("Mn", "Me"):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1


def width(text):
    return len(text) if text.isascii() else sum(char_width(c) for c in text)


def cut(text, limit):
    """The longest prefix that fits in limit cells."""
    if limit <= 0:
        return ""
    if text.isascii():
        return text[:limit]
    used = 0
    for i, ch in enumerate(text):
        used += char_width(ch)
        if used > limit:
            return text[:i]
    return text


def clip(text, limit):
    """Cut to limit cells, marking the cut with an ellipsis."""
    if width(text) <= limit:
        return text
    return cut(text, limit - 1) + "…" if limit > 0 else ""


def fit(text, limit):
    """Exactly limit cells: clipped or padded."""
    text = clip(clean(text).replace("\n", " "), limit)  # leading spaces are kept
    return text + " " * max(0, limit - width(text))


def wrap(text, limit):
    limit = max(2, limit)
    out = []
    for line in clean(text).split("\n"):
        at = 0
        while True:
            # look at a window only: log lines can be very long
            window = line[at:at + limit * 2 + 1]
            head = cut(window, limit)
            if head == window and at + len(window) >= len(line):
                out.append(window)
                break
            space = head.rfind(" ")
            if space > limit // 2:
                head = head[:space]
            head = head or window[:1]
            out.append(head)
            at += len(head)
            while line.startswith(" ", at):
                at += 1
            if at >= len(line):
                break
    return out


class Theme:
    """Named styles. Built without colours it returns plain attributes, which tests use."""

    def __init__(self, colors=False):
        self.styles = {}
        if not colors:
            return
        curses.start_color()
        curses.use_default_colors()
        grey = 8 if curses.COLORS > 8 else curses.COLOR_WHITE
        orange = 208 if curses.COLORS >= 256 else curses.COLOR_YELLOW
        palette = [("cyan", curses.COLOR_CYAN, -1), ("green", curses.COLOR_GREEN, -1),
                   ("blue", curses.COLOR_BLUE, -1), ("yellow", curses.COLOR_YELLOW, -1),
                   ("red", curses.COLOR_RED, -1), ("magenta", curses.COLOR_MAGENTA, -1),
                   ("white", curses.COLOR_WHITE, -1), ("grey", grey, -1), ("orange", orange, -1),
                   ("onc", curses.COLOR_BLACK, curses.COLOR_CYAN)]
        palette += [("agent%d" % i, rich if curses.COLORS >= 256 else basic, -1)
                    for i, (rich, basic) in enumerate(AGENT_PALETTE)]
        pair = {}
        for number, (name, fg, bg) in enumerate(palette, 1):
            curses.init_pair(number, fg, bg)
            pair[name] = curses.color_pair(number)
        bold = curses.A_BOLD
        self.styles = {
            "architect": pair["magenta"] | bold, "codex": pair["green"] | bold,
            "gemini": pair["blue"] | bold, "sonnet": pair["orange"] | bold,
            "user": pair["yellow"] | bold, "dim": pair["grey"], "title": pair["cyan"] | bold,
            "border": pair["cyan"], "ok": pair["green"], "warn": pair["yellow"], "err": pair["red"],
            "sel": pair["onc"] | bold, "glint": pair["white"] | bold,
        }
        self.styles.update({"agent%d" % i: pair["agent%d" % i] | bold for i in range(len(AGENT_PALETTE))})

    def attr(self, style):
        if not isinstance(style, str):
            return style
        if style == "bold":
            return curses.A_BOLD
        if style == "cursor":
            return curses.A_REVERSE
        if style in ("sel",) and not self.styles:
            return curses.A_REVERSE
        return self.styles.get(style, 0)


class Canvas:
    """Clipped drawing on a curses window. All text passes through clean()."""

    def __init__(self, scr, theme):
        self.scr = scr
        self.theme = theme

    def size(self):
        return self.scr.getmaxyx()

    def put(self, y, x, text, style=0, limit=None):
        h, w = self.size()
        if y < 0 or y >= h or x < 0 or x >= w:
            return
        room = w - x - (1 if y == h - 1 else 0)  # the last cell would scroll
        if limit is not None:
            room = min(room, limit)
        text = cut(clean(text).replace("\n", " "), room)
        if not text:
            return
        try:
            self.scr.addstr(y, x, text, self.theme.attr(style))
        except curses.error:
            pass

    def fill(self, y, x, h, w):
        for row in range(y, y + h):
            self.put(row, x, " " * w)

    def box(self, y, x, h, w, title="", style="border", title_style="title"):
        if h < 2 or w < 4:
            return
        self.put(y, x, "╭" + "─" * (w - 2) + "╮", style)
        for i in range(1, h - 1):
            self.put(y + i, x, "│", style)
            self.put(y + i, x + w - 1, "│", style)
        self.put(y + h - 1, x, "╰" + "─" * (w - 2) + "╯", style)
        if title:
            self.put(y, x + 2, " %s " % title, title_style, w - 4)

    def rule(self, y, label, tail=""):
        _, w = self.size()
        self.put(y, 0, "─" * w, "dim")
        self.put(y, 1, " %s " % label, "title", w - 2)
        if tail and width(tail) + width(label) + 7 < w:
            self.put(y, w - width(tail) - 3, " %s " % tail, "dim")

    def bar(self, y, x, w, fraction, style="ok"):
        full = int(max(0.0, min(1.0, fraction)) * max(0, w))
        self.put(y, x, "█" * full, style)
        self.put(y, x + full, "░" * (w - full), "dim")
