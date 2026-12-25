# Terminal video

Makes `docs/nova-agents-tmux.mp4` and `docs/nova-agents-tmux.png`.

It runs the real `start.sh`, tmux, dashboard and workers in a new project under `/tmp`.
`claude`, `codex` and `agy` are replaced by `standin.py`, which calls no model.

## Run it

Needs macOS, `tmux`, `python3`, `ffmpeg` and Google Chrome.

```bash
(cd desktop && npm ci)
node tools/video/record.mjs
```

It takes a few minutes. Set `CHROME` if Chrome is somewhere else.

To change only the look (captions bar, colours, title and end cards), keep the recording and draw it again:

```bash
node tools/video/record.mjs --cast /tmp/cast.json
node tools/video/render.mjs /tmp/cast.json
```

## Files

- `record.mjs`: the story (keys, captions and timing) and the throwaway project.
- `standin.py`: what the pretend agents print and write.
- `render.mjs`: replays the recording in headless Chrome and encodes it.
- `stage.html`: the 1920x1080 page that is filmed.

## Safety

It is safe to run while your own team is working. It uses its own `HOME`, `PATH` and tmux socket, stops only what it started, and deletes its `/tmp` project at the end. Rendering stops if your user name, home path, host name or git identity shows up in a frame.

One cut is made: after `orch reset` the video skips the wait for the agents to report again.
