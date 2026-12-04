import { useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/authContext";
import type { ChatGroup, ChatMessage } from "../../lib/api";
import { ChatComposer } from "../chat/ChatComposer";
import { deleteGroupLine, groupChatHref, groupTaskHref, markGroupRead } from "../chat/groupActions";
import { firstOf } from "../chat/groupModel";
import { GroupThread } from "../chat/GroupThread";
import type { ReplyTarget } from "../chat/reply";
import { useShell } from "../shell/shellContext";
import { peopleOf } from "../tasks/model";
import { TaskCard, useTeamTasks } from "../tasks2";

/**
 * The body of a docked GROUP window (v1.6 HOME-03): the group's thread with task cards and the same composer as the
 * Chat page (text, attach, @, reply, edit, /task). The thread only loads, and so only marks the group read, while the
 * window is `active` (open, shown, and not hidden behind the Chat page).
 */
export function GroupWindowBody({ group, active, onGone }: { group: ChatGroup; active: boolean; onGone: () => void }): ReactElement {
  const { members, reloadGroups } = useShell();
  const { account } = useAuth();
  const navigate = useNavigate();
  const ownerFirst = firstOf(account?.user.full_name ?? "") || "you";
  const people = useMemo(() => peopleOf(members).filter((p): p is typeof p & { memberId: number } => p.memberId !== null), [members]);
  const team = useTeamTasks({ enabled: active });

  const [reply, setReply] = useState<ReplyTarget | null>(null);
  const [edit, setEdit] = useState<{ id: number; text: string } | null>(null);
  const [outbox, setOutbox] = useState<ChatMessage[]>([]);
  const [pin, setPin] = useState(0);
  const [flash, setFlash] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [threadKey, setThreadKey] = useState(0);
  const flashTimer = useRef<number | undefined>(undefined);
  // The thread's key only moves while the window is active, so a minimised or hidden window never re-reads the group.
  const frozen = useRef(`${threadKey}:${group.last_message_at ?? ""}`);
  const live = `${threadKey}:${group.last_message_at ?? ""}`;
  if (active) frozen.current = live;

  const jump = (key: string) => {
    setFlash(key);
    window.setTimeout(() => document.getElementById(`msg-${key}`)?.scrollIntoView({ block: "nearest" }), 60);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1800);
  };
  const cardOf = (taskId: number): ReactNode | null => {
    const t = team.byId(taskId);
    return t ? (
      <TaskCard task={t} team={team} thread onOpen={(id) => navigate(`${groupChatHref(group.id)}#task=${id}`)} say={setNote} />
    ) : null;
  };

  return (
    <>
      <div className="zf-log">
        <GroupThread
          group={group}
          people={people}
          ownerFirst={ownerFirst}
          reloadKey={frozen.current}
          pin={pin}
          outbox={outbox}
          flash={flash}
          renderTask={cardOf}
          onReply={(t) => {
            setEdit(null);
            setReply(t);
          }}
          onEdit={(m) => {
            setReply(null);
            setEdit({ id: m.id, text: m.body });
          }}
          onDelete={async (m) => {
            const failed = await deleteGroupLine(group.id, m.id, reloadGroups);
            if (failed) {
              setNote(failed);
              return;
            }
            if (edit?.id === m.id) setEdit(null);
            setThreadKey((k) => k + 1);
          }}
          onJump={jump}
          onGone={onGone}
          onRead={() => {
            if (active) markGroupRead(group.id, reloadGroups);
          }}
        />
      </div>
      <div className="zf-wcomp">
        {note ? (
          <p className="zf-note" role="status" onClick={() => setNote(null)}>
            {note}
          </p>
        ) : null}
        <ChatComposer
          key={`gw-${group.id}`}
          group={{ group, people }}
          edit={edit}
          onCancelEdit={() => setEdit(null)}
          reply={reply}
          onCancelReply={() => setReply(null)}
          onJumpReply={() => reply && jump(reply.key)}
          onTask={() => navigate(groupTaskHref(group.id))}
          onGroupSent={(line, edited) => {
            setReply(null);
            setEdit(null);
            if (!edited) setOutbox((o) => [...o, line]);
            setPin((n) => n + 1);
            setThreadKey((k) => k + 1);
            reloadGroups();
          }}
        />
      </div>
    </>
  );
}
