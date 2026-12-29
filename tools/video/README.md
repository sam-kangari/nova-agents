# Video

Makes two videos with captions and a spoken voice, each with a poster:

| Video | Poster | Shows |
| --- | --- | --- |
| `docs/nova-agents.mp4` | `docs/nova-agents.png` | The terminal version, then the desktop app |
| `docs/nova-agents-app.mp4` | `docs/nova-agents-app.png` | Only the desktop app, for people who will use the app |

Both parts are real. The terminal part runs `start.sh`, tmux, the dashboard and the workers.
The app part clicks, types and drags in a build of the desktop app over its debugging port.
Each runs in a new project under `/tmp`, where `claude`, `codex` and `agy` are replaced by `standin.py`, which calls no model.
The voice is [Kokoro](https://github.com/hexgrad/kokoro), running on your machine. No online speech service is used.

## Run it

Needs macOS, `tmux`, `python3`, `ffmpeg` and Google Chrome.

```bash
(cd desktop && npm ci && node scripts/build.mjs --test && node scripts/package.mjs --test)
(cd tools/video && npm ci)
node tools/video/record.mjs
node tools/video/render.mjs app
```

`record.mjs` records both parts and draws the full video. `render.mjs app` draws the app video from the same app recording. It takes several minutes.

| Command | What it does |
| --- | --- |
| `node tools/video/record.mjs` | Records both parts, then draws the full video |
| `node tools/video/record.mjs terminal` | Records the terminal part again, then draws the full video |
| `node tools/video/record.mjs app` | Records the app part again, then draws the full video |
| `node tools/video/render.mjs` | Draws the full video again from the saved recordings |
| `node tools/video/render.mjs app` | Draws the app video from the saved app recording |

After recording the app part again, draw the app video again too.

The recordings are saved in `/tmp/nova-video-review`. Drawing again is enough for a change to the cards, the caption bar or the colours. It stops if a changed line no longer fits its caption, and then you need to record that part again.

The first run downloads the voice model (about 330 MB) from Hugging Face into `tools/video/node_modules`, so `npm ci` there means downloading it again.

| Variable | Default | Use |
| --- | --- | --- |
| `NOVA_APP` | `desktop/out/test/Nova Agents-darwin-<arch>/Nova Agents.app` | The app to record. It must be a test build, as release builds refuse the debugging port |
| `NOVA_CASTS` | `/tmp/nova-video-review` | Where the recordings are kept |
| `VOICE` | `af_heart` | Another Kokoro voice |
| `CHROME` | the usual macOS path | The Chrome that draws the frames |

## Files

- `record.mjs`: records the parts you name, then draws.
- `terminal.mjs`: the story in the terminal (keys, captions, timing).
- `app.mjs`: the story in the app (clicks, typing, drags, captions, timing).
- `sandbox.mjs`: the throwaway project that both use.
- `voice.mjs`: the spoken lines, one for each caption. Their lengths set the pace of the recording.
- `standin.py`: what the pretend agents print and write.
- `render.mjs`: replays the recordings in headless Chrome, adds the cards, places the voice and encodes. It lists the parts of each video.
- `stage.html`: the 1920x1080 page that is filmed.

## Safety

It is safe to run while your own team is working. It uses its own `HOME`, `PATH`, app data folder and tmux socket, stops only what it started, and deletes its `/tmp` project at the end. Recording stops if your user name, home path, host name or git identity shows up in the terminal or anywhere in the app window.

The desktop screen is never recorded. The app part is made from pictures of the app's own window.

One cut is made: after `orch reset` the video skips the wait for the agents to report again.
