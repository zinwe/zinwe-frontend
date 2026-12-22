/**
 * F9: the member's tasks (one list, assigned + personal; tasks §6.1) and chat summary, shared by Home, Tasks and Chat.
 * Polls while the tab is visible (the live channel F2 is wired by the live lane, not here).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  addPersonalTask,
  adminChat,
  listConversations,
  listMemberTasks,
  memberTaskAction,
  routeMissing,
} from "../lib/api/member";
import { errorMessage } from "../lib/api/http";
import { mergeTasks, toMemberTask, type AdminMessageJSON, type ConversationJSON, type MemberTask } from "./model";

const POLL_MS = 30_000;

/** Bumps a counter every `ms` while the tab is visible, and when it comes back into view. */
function usePollTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    };
    const id = window.setInterval(bump, ms);
    document.addEventListener("visibilitychange", bump);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", bump);
    };
  }, [ms]);
  return tick;
}

async function fetchTasks(memberId: number): Promise<MemberTask[]> {
  const [open, done] = await Promise.all([listMemberTasks("open", 300), listMemberTasks("done", 20)]);
  const all = [...open.results, ...done.results].filter((t) => !t.deleted && !t.removed).map((t) => toMemberTask(t, memberId));
  return mergeTasks([], all);
}

export interface TasksState {
  tasks: MemberTask[];
  loading: boolean;
  error: string;
  reload: () => void;
  /** Tick: optimistic, then the server's task. Resolves with the undo handle when the server gave one. */
  tick: (t: MemberTask) => Promise<MemberTask | null>;
  undo: (t: MemberTask) => Promise<void>;
  add: (body: Record<string, unknown>) => Promise<MemberTask>;
}

export function useMemberTasks(memberId: number): TasksState {
  const [tasks, setTasks] = useState<MemberTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const gen = useRef(0);
  const poll = usePollTick(POLL_MS);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    const mine = ++gen.current;
    fetchTasks(memberId)
      .then((list) => {
        if (mine !== gen.current) return;
        setTasks(list);
        setError("");
      })
      .catch((e: unknown) => {
        if (mine === gen.current) setError(errorMessage(e));
      })
      .finally(() => {
        if (mine === gen.current) setLoading(false);
      });
  }, [memberId, poll, again]);

  const put = (t: MemberTask) => setTasks((list) => mergeTasks(list, [t]));

  const tick = useCallback(
    async (t: MemberTask) => {
      gen.current += 1; // a poll in flight must not undo the optimistic tick
      setTasks((list) => list.map((x) => (x.id === t.id ? { ...x, done: true, waiting: !x.own, status: x.own ? "done" : x.status } : x)));
      try {
        const out = toMemberTask(await memberTaskAction(t.id, "done"), memberId);
        put(out);
        return out;
      } catch (e) {
        put(t);
        throw e;
      }
    },
    [memberId],
  );

  const undo = useCallback(
    async (t: MemberTask) => {
      gen.current += 1;
      const out = toMemberTask(await memberTaskAction(t.id, "undo", t.undo?.activityId), memberId);
      put(out);
    },
    [memberId],
  );

  const add = useCallback(
    async (body: Record<string, unknown>) => {
      gen.current += 1;
      const out = toMemberTask(await addPersonalTask(body), memberId);
      put(out);
      return out;
    },
    [memberId],
  );

  return { tasks, loading, error, reload: () => setAgain((n) => n + 1), tick, undo, add };
}

export interface ChatsState {
  convs: ConversationJSON[];
  admin: AdminMessageJSON[];
  loading: boolean;
  /** The chat routes aren't on this server yet (404). */
  missing: boolean;
  error: string;
  reload: () => Promise<void>;
}

export function useMemberChats(): ChatsState {
  const [convs, setConvs] = useState<ConversationJSON[]>([]);
  const [admin, setAdmin] = useState<AdminMessageJSON[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");

  const poll = usePollTick(POLL_MS);
  const [again, setAgain] = useState(0);
  const waiters = useRef<Array<() => void>>([]);

  useEffect(() => {
    let live = true;
    void Promise.allSettled([listConversations(), adminChat()]).then(([c, a]) => {
      if (!live) return;
      let gone = 0;
      let err = "";
      if (c.status === "fulfilled") setConvs(c.value);
      else if (routeMissing(c.reason)) gone += 1;
      else err = errorMessage(c.reason);
      if (a.status === "fulfilled") setAdmin(a.value);
      else if (routeMissing(a.reason)) gone += 1;
      else err = errorMessage(a.reason);
      setError(err);
      setMissing(gone === 2);
      setLoading(false);
      const done = waiters.current;
      waiters.current = [];
      done.forEach((fn) => fn());
    });
    return () => {
      live = false;
    };
  }, [poll, again]);

  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiters.current.push(resolve);
        setAgain((n) => n + 1);
      }),
    [],
  );

  return { convs, admin, loading, missing, error, reload };
}
