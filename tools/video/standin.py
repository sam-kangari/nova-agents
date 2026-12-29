#!/usr/bin/env python3
"""Scripted stand-in for the claude, codex and agy commands. It calls no model.

The recorder installs it under those three names and opens "gates" (files) to say
when a run may move on.
"""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

NAME = Path(sys.argv[0]).name
GATES = Path(__file__).resolve().parent.parent / ".gates"

# (agent, title, file, index of the task it waits for)
TASKS = [
    ("codex", "Gift card model and balance", "shop/giftcards.py", None),
    ("sonnet", "Redeem a gift card at checkout", "shop/checkout.py", None),
    ("gemini", "Gift card page with buy button", "templates/giftcard.html", None),
    ("codex", "Tests for the gift card balance", "tests/test_giftcards.py", 0),
]

# the app has no background Claude worker, and a board worth looking at
APP_TASKS = [
    ("codex", "Redeem a gift card at checkout", "shop/checkout.py", None),
    ("gemini", "Gift card page with buy button", "templates/giftcard.html", None),
    ("codex", "Gift card model and balance", "shop/giftcards.py", None),
    ("gemini", "Help page for gift cards", "templates/help.html", None),
    ("codex", "Tests for the gift card balance", "tests/test_giftcards.py", 2),
]

# what a worker reads, writes and reports, by task title
WORK = {
    "Gift card model and balance": (
        "shop/models.py", "shop/giftcards.py",
        'class GiftCard:\n    def __init__(self, code, cents):\n        self.code, self.cents = code, cents\n',
        "Added a gift card with a code and a balance."),
    "Redeem a gift card at checkout": (
        "shop/checkout.py", "shop/checkout.py",
        'def total(cart, card=None):\n    due = sum(cart)\n    return max(0, due - card.cents) if card else due\n',
        "Checkout takes a gift card off the total. It never goes below zero."),
    "Gift card page with buy button": (
        "templates/base.html", "templates/giftcard.html",
        '<h1>Gift cards</h1>\n<button>Buy a gift card</button>\n',
        "New gift card page with a buy button."),
    "Tests for the gift card balance": (
        "shop/giftcards.py", "tests/test_giftcards.py",
        'from shop.giftcards import GiftCard\n\n\ndef test_balance():\n    assert GiftCard("A1", 500).cents == 500\n',
        "Added tests for the balance."),
    "Help page for gift cards": (
        "templates/base.html", "templates/help.html",
        '<h1>Gift card help</h1>\n<p>Type your code at checkout.</p>\n',
        "New help page that says how to use a code."),
}

REWORK = ("templates/giftcard.html", "templates/giftcard.html",
          '<h1>Gift cards</h1>\n<p>Balance: {{ balance }}</p>\n<button>Buy a gift card</button>\n',
          "The page now shows the balance too, as your note asked.")


def say(text="", pause=0.0):
    print(text, flush=True)
    time.sleep(pause)


def orch(*args):
    done = subprocess.run(["orch"] + list(args), capture_output=True, text=True)
    return done.stdout.strip()


def wait_for(gate, idle=None):
    path, beat, at = GATES / gate, time.time(), 0
    while not path.exists():
        time.sleep(0.2)
        if idle and time.time() - beat > 2.5:
            idle(at)
            beat, at = time.time(), at + 1


def architect():
    goal = next((a.split("Goal:", 1)[1].strip() for a in sys.argv[1:] if a.startswith("Use the orchestrator")), "")
    say("\033[1;35mArchitect\033[0m  (stand-in)\n")
    say("Goal: \033[1m%s\033[0m\n" % goal)
    say("Waiting to plan...")
    orch("hb", "architect", "--status", "planning", "--model", "stand-in", "--note", "planning")
    wait_for("plan")
    say("I read the shop. I will split the goal")
    say("into small tasks, one owner per file.\n", 0.6)
    tasks, pause = (APP_TASKS, 0.45) if os.environ.get("DEMO_STORY") == "app" else (TASKS, 0.9)
    ids, waits = [], ""
    for lane, title, files, after in tasks:
        extra = [] if after is None else ["--deps", ids[after]]
        say("\033[2m$ orch add --to %s\033[0m" % lane)
        tid = orch("add", "--to", lane, "--title", title, "--files", files,
                   "--body", "Part of: %s." % goal, "--accept", "python3 -m unittest", *extra)
        say("  \033[1;32m%s\033[0m %s" % (tid, title), pause)
        if extra:
            waits = "%s waits until %s is approved." % (tid, extra[1])
        ids.append(tid)
    say("\n%s tasks are on the board." % {4: "Four", 5: "Five"}[len(ids)])
    say(waits + "\n")
    orch("hb", "architect", "--status", "working", "--model", "stand-in", "--note", "watching the board")
    state = Path(os.environ["ORCH_HOME"]) / "state" / "tasks"
    seen, beat = {}, time.time()
    while True:
        for path in sorted(state.glob("T-*.json")):
            try:
                task = json.loads(path.read_text())
            except (OSError, ValueError):
                continue
            tid, status = task["id"], task["status"]
            if seen.get(tid) != status:
                if status == "review":
                    say("\033[33m%s is ready for review.\033[0m" % tid)
                elif status == "done":
                    say("\033[32m%s is approved.\033[0m" % tid)
                seen[tid] = status
        if time.time() - beat > 10:
            orch("hb", "architect", "--status", "working", "--model", "stand-in", "--note", "watching the board")
            beat = time.time()
        time.sleep(0.5)


def worker():
    prompt = sys.argv[-1]
    tid = re.search(r"# YOUR TASK \((T-\d+)\)", prompt).group(1)
    again = "CHANGES REQUESTED" in prompt
    title = re.search(r"^Title *: *(.+?) *$", prompt.split("# YOUR TASK", 1)[1], re.M).group(1)
    other = ("shop/models.py", "docs/%s.md" % tid, "# %s\n" % title, "Done.")
    read, write, content, summary = REWORK if again else WORK.get(title, other)
    stream = NAME == "claude"

    def emit(block):
        say(json.dumps({"type": "assistant", "message": {"content": [block]}}))

    def text(line):
        if stream:
            emit({"type": "text", "text": line})
        else:
            say(line)

    def tool(kind, target):
        if stream:
            emit({"type": "tool_use", "name": kind, "input": {"file_path": target}})
        else:
            say("\033[2m%s\033[0m %s" % (kind.lower(), target))
        time.sleep(1.1)

    text("Reading your note." if again else "Starting the task.")
    time.sleep(0.8)
    tool("Read", read)
    Path(write).parent.mkdir(parents=True, exist_ok=True)
    Path(write).write_text(content)
    tool("Edit", write)
    steps = (("Bash", "unittest"), ("Read", read), ("Edit", write), ("Bash", "git diff"))
    wait_for(tid + (".2" if again else ""), lambda i: tool(*steps[i % len(steps)]))
    text("## RESULT\nStatus: done\nSummary: %s\nFiles changed:\n- %s\nVerify:\n- python3 -m unittest -> OK" %
         (summary, write))


if __name__ == "__main__":
    try:
        architect() if NAME == "claude" and "-p" not in sys.argv else worker()
    except KeyboardInterrupt:
        pass
