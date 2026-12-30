// The saved chats with the architect, on the History screen.
import type { ArchitectChat } from "../../shared/types.ts";
import { focusKey } from "../components/focus.ts";
import { useNow } from "../components/hooks.ts";
import { CliLogo, Icon } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { useCalls, useShell } from "../context.ts";
import { chatTitle } from "../lib/chats.ts";
import { plainError } from "../lib/errors.ts";
import { ago } from "../lib/format.ts";

export function ChatList({ chats }: { chats: ArchitectChat[] }) {
  const { bridge, architect: state, team, canWrite, continueChat, go } = useShell();
  const { confirm, toast } = useOverlays();
  const call = useCalls();
  const now = useNow();
  const running = state?.status === "running";
  const elsewhere = !running && team.status === "busy" && team.owner === "tmux";

  function resume(chat: ArchitectChat) {
    if (state?.status !== "running" || state.chat === chat.id) {
      continueChat(chat.id);
      return;
    }
    confirm({
      title: "Stop the architect?",
      text: `Its command line closes and the conversation in it ends. Then "${chatTitle(chat)}" opens. Tasks on the board stay.`,
      actions: [
        { label: "Keep it" },
        { label: "Stop and continue", cls: "danger solid", run: () => continueChat(chat.id) },
      ],
    });
  }

  async function forget(chat: ArchitectChat, at: number) {
    const result = await call(chat.id, () => bridge.architect.forgetChat(chat.id));
    if (!result) return;
    if (!result.ok) {
      toast(plainError(result), { bad: true });
      return;
    }
    // Its row goes with the next snapshot: focus moves to a neighbour first.
    const near = chats[at + 1] ?? chats[at - 1];
    if (!near || !focusKey(`chat-continue-${near.id}`)) focusKey("history-show-chats");
    toast("Removed from the list.");
  }

  if (!chats.length) {
    return (
      <div className="blank">
        <span className="empty-emblem"><Icon name="chat" size={26} /></span>
        <h2>No saved chats yet</h2>
        <p className="muted">Chats with the architect appear here. One started without a goal is saved once the architect first reads the board.</p>
        <button type="button" className="btn primary" data-key="history-go-team" onClick={() => go("team")}>
          <Icon name="team" size={14} />Open Team
        </button>
      </div>
    );
  }

  return (
    <div className="history-page">
      <section className="history-day" aria-label="Architect chats">
        <p className="note-line with-icon" id="chats-hint">
          <Icon name="info" size={13} />Removing a chat only takes it off this list. It stays in the command line&rsquo;s own history.
        </p>
        {elsewhere && <p className="note-line with-icon"><Icon name="terminal" size={13} />The architect is open in your terminal. Close it there to continue a chat here.</p>}
        <ul className="history-list">
          {chats.map((chat, at) => {
            const title = chatTitle(chat);
            const open = state?.status === "running" && state.chat === chat.id;
            const about = `chat-about-${chat.id}`;
            return (
              <li key={chat.id} className="history-row chat-row">
                <div className="chat-info">
                  <span className="history-top">
                    <Icon name="chat" size={14} />
                    <span className="history-title clip" title={title}>{title}</span>
                    {open && <span className="tag run-tone">Open now</span>}
                  </span>
                  <span className="chat-meta" id={about}>
                    <span className="cli-tag"><CliLogo cli={chat.provider} />{chat.provider}</span>
                    <span className="time">used {ago(chat.last, now)}</span>
                  </span>
                </div>
                <button type="button" className="btn small history-continue" data-key={`chat-continue-${chat.id}`}
                  aria-label={`${open ? "Open" : "Continue"} ${title}`} aria-describedby={about}
                  disabled={!state || elsewhere} onClick={() => resume(chat)}>
                  <Icon name={open ? "open" : "continue"} size={13} />{open ? "Open" : "Continue"}
                </button>
                <button type="button" className="btn small quiet chat-remove" data-key={`chat-remove-${chat.id}`}
                  aria-label={`Remove from list: ${title}`} aria-describedby={`${about} chats-hint`}
                  disabled={!canWrite} onClick={() => void forget(chat, at)}>
                  <Icon name="close" size={13} />Remove from list
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
