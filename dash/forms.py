"""Modal forms and confirmations. They take keys one at a time and never block,
so the board keeps refreshing behind them."""
import curses

from . import ui

ENTER = ("\n", "\r", curses.KEY_ENTER)
ESC = "\x1b"
BACKSPACE = ("\x7f", "\x08", curses.KEY_BACKSPACE)
SAVE = "\x13"  # Ctrl-S
EDITOR = "\x05"  # Ctrl-E


class Field:
    """kind is 'text', 'choice', 'body' (long text edited in $EDITOR) or 'message'
    (typed in place, Enter starts a new line, Ctrl-E opens $EDITOR)."""

    def __init__(self, key, label, value="", kind="text", choices=(), hint=""):
        self.key, self.label, self.kind, self.hint = key, label, kind, hint
        self.choices = list(choices)
        if kind == "choice" and value not in self.choices:
            self.choices.insert(0, value)
        if kind == "text":
            value = ui.one_line(value) if value else ""
        self.value = self.initial = value
        self.cursor = len(value)

    @property
    def changed(self):
        if self.kind in ("body", "message"):
            return self.value.rstrip("\n") != self.initial.rstrip("\n")
        if self.kind == "text":
            return self.value.strip() != self.initial.strip()
        return self.value != self.initial

    def set(self, value):
        self.value = value
        self.cursor = len(value)

    def key_press(self, key):
        if self.kind == "choice":
            if key in (curses.KEY_LEFT, curses.KEY_RIGHT, " "):
                step = -1 if key == curses.KEY_LEFT else 1
                self.value = self.choices[(self.choices.index(self.value) + step) % len(self.choices)]
            return
        if self.kind not in ("text", "message"):
            return
        v, c = self.value, self.cursor
        if key == curses.KEY_LEFT:
            self.cursor = max(0, c - 1)
        elif key == curses.KEY_RIGHT:
            self.cursor = min(len(v), c + 1)
        elif key in (curses.KEY_HOME, "\x01"):
            self.cursor = 0
        elif key in (curses.KEY_END, "\x05"):
            self.cursor = len(v)
        elif key in BACKSPACE:
            if c:
                self.value, self.cursor = v[:c - 1] + v[c:], c - 1
        elif key == curses.KEY_DC:
            self.value = v[:c] + v[c + 1:]
        elif key == "\x15":  # Ctrl-U
            self.value, self.cursor = "", 0
        elif self.kind == "message" and key in ENTER:
            self.value, self.cursor = v[:c] + "\n" + v[c:], c + 1
        elif isinstance(key, str) and key.isprintable():
            self.value, self.cursor = v[:c] + key + v[c:], c + len(key)


class Form:
    """submit(form) returns None to close, or an error to show and stay open."""

    def __init__(self, title, fields, submit, note="", quick=False, edit_text=None, on_change=None,
                 action="Save"):
        self.title, self.fields, self.submit, self.note = title, fields, submit, note
        self.action = action          # what the button and Ctrl-S do
        self.quick = quick            # one line prompt: Enter submits, no Save row
        self.edit_text = edit_text    # text -> new text or None
        self.on_change = on_change    # (form, field) after a value changes
        self.index = 0
        self.error = ""

    def __getitem__(self, key):
        return next(f for f in self.fields if f.key == key)

    @property
    def rows(self):
        return len(self.fields) + (0 if self.quick else 1)  # plus Save

    def _save(self):
        self.error = self.submit(self) or ""
        return not self.error

    def _edit(self, field):
        if not self.edit_text:
            return
        text = self.edit_text(field.value)
        if text is None:
            self.error = "editor failed; set $EDITOR to a working editor"
        else:
            field.set(text.rstrip("\n") if field.kind == "message" else text)
            self.error = ""

    def key(self, key):
        """True when the form is finished."""
        if key in (ESC, "\x03"):
            return True
        if key == SAVE:
            return self._save()
        field = self.fields[self.index] if self.index < len(self.fields) else None
        if key in ("\t", curses.KEY_DOWN):
            self.index = (self.index + 1) % self.rows
        elif key in (curses.KEY_BTAB, curses.KEY_UP):
            self.index = (self.index - 1) % self.rows
        elif field and field.kind == "message" and key == EDITOR:
            self._edit(field)
        elif key in ENTER and not (field and field.kind == "message"):
            if field is None or self.quick:
                return self._save()
            if field.kind == "body":
                self._edit(field)
            else:
                self.index += 1
        elif field:
            before = field.value
            field.key_press(key)
            if self.on_change and field.value != before:
                self.on_change(self, field)
        return False

    def draw(self, app):
        canvas = app.canvas
        h, w = canvas.size()
        box_w = w if w < 60 else min(w - 4, 84)
        errors = ui.wrap(ui.one_line(self.error), box_w - 4)[:3] if self.error else []
        lines = max(1, len(errors))  # a long refusal from orch is wrapped, not cut
        extra = 2 + lines + bool(self.note)  # borders, message lines, note
        box_h = min(h - 1, self.rows + extra + 1)  # the last line would lose a corner
        x, y = (w - box_w) // 2, max(0, (h - box_h) // 2)
        canvas.fill(y, x, box_h, box_w)
        canvas.box(y, x, box_h, box_w, ui.clip(self.title, box_w - 6))
        row = y + 1
        if self.note and h >= 14:
            canvas.put(row, x + 2, ui.clip(self.note, box_w - 4), "warn")
            row += 1
        room = max(1, y + box_h - 1 - lines - row)
        start = min(max(0, self.index - room + 1), max(0, self.rows - room))
        label_w = max(len(f.label) for f in self.fields) + 2
        value_w = max(4, box_w - label_w - 6)
        for i in range(start, min(self.rows, start + room)):
            focus = i == self.index
            if i == len(self.fields):
                canvas.put(row, x + 2 + label_w + 1, "[ %s ]" % self.action, "sel" if focus else "title")
                row += 1
                continue
            field = self.fields[i]
            canvas.put(row, x + 2, ("› " if focus else "  ") + field.label, "title" if focus else "dim")
            col = x + 3 + label_w
            if field.kind == "choice":
                text = "‹ %s ›" % field.value if focus else field.value
                canvas.put(row, col, ui.clip(ui.one_line(text), value_w), "sel" if focus else 0)
            elif field.kind == "body":
                count = len(field.value.rstrip("\n").split("\n")) if field.value.strip() else 0
                text = "%d lines%s  Enter opens editor" % (count, " (changed)" if field.changed else "")
                canvas.put(row, col, ui.clip(text, value_w), "sel" if focus else 0)
            else:
                self._draw_text(canvas, row, col, value_w, field, focus)
            row += 1
        hint = "Enter send  Esc cancel" if self.quick else \
            "Ctrl-S %s  Esc cancel  Tab next" % self.action.lower()
        if errors:
            for i, line in enumerate(errors):
                canvas.put(y + box_h - 1 - lines + i, x + 2, line, "err", box_w - 4)
            return
        current = self.fields[self.index] if self.index < len(self.fields) else None
        message = current.hint if current and current.hint else hint
        canvas.put(y + box_h - 2, x + 2, ui.clip(ui.one_line(message), box_w - 4), "dim")

    @staticmethod
    def _draw_text(canvas, row, col, size, field, focus):
        # one cell line: a new line or tab shows as a mark or a space, so the cursor stays right
        value = "".join("\u21b5" if ch == "\n" else ch if ch.isprintable() else " " for ch in field.value)
        cursor = field.cursor
        if not focus:
            canvas.put(row, col, ui.clip(value, size), 0)
            return
        start = 0
        while ui.width(value[start:cursor]) > size - 1:
            start += 1
        shown = ui.cut(value[start:], size)
        canvas.put(row, col, shown + " " * (size - ui.width(shown)), "title")
        under = value[cursor] if cursor < len(value) else " "
        canvas.put(row, col + ui.width(value[start:cursor]), under, "cursor")


class Confirm:
    def __init__(self, title, lines, yes):
        self.title, self.lines, self.yes = title, lines, yes

    def key(self, key):
        if key in ("y", "Y"):
            self.yes()
            return True
        return key in ("n", "N", "q", ESC, "\x03")

    def draw(self, app):
        canvas = app.canvas
        h, w = canvas.size()
        box_w = w if w < 60 else min(w - 4, 72)
        body = [part for line in self.lines for part in ui.wrap(line, box_w - 4)]
        body = body[:max(1, h - 4)]
        box_h = len(body) + 4
        x, y = (w - box_w) // 2, max(0, (h - box_h) // 2)
        canvas.fill(y, x, box_h, box_w)
        canvas.box(y, x, box_h, box_w, ui.clip(self.title, box_w - 6), "warn", "warn")
        for row, line in enumerate(body, y + 1):
            canvas.put(row, x + 2, line, 0, box_w - 4)
        canvas.put(y + box_h - 2, x + 2, "y yes    n or Esc no", "title", box_w - 4)
