/**
 * "Make a task" from a chat line (v1.4.1, board DashChat): the line's first line becomes the title (no @tags, cut at
 * a word to fit the task form's 120 characters, no full stop at the end); when anything was cut, the whole message
 * goes into Details so nothing is lost. No imports: the unit tests run it under plain Node.
 */
export const TASK_TITLE_MAX = 120;
/** The task form's Details box. */
export const TASK_DETAILS_MAX = 1000;
/** A title cut shorter than this would say too little: cut mid-word instead. */
const MIN_WORD_CUT = 40;

export function taskFromMessage(text: string): { title: string; details: string } {
  const full = text.replace(/\r\n?/g, "\n").trim();
  const first = full.split("\n").find((l) => l.trim()) ?? "";
  const clean = first
    .replace(/(^|\s)@[A-Za-z][\w-]*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  let title = clean;
  if (title.length > TASK_TITLE_MAX) {
    const room = title.slice(0, TASK_TITLE_MAX - 1);
    const space = room.lastIndexOf(" ");
    title = `${(space >= MIN_WORD_CUT ? room.slice(0, space) : room).replace(/[\s,;:–-]+$/, "")}…`;
  } else {
    title = title.replace(/[.!]+$/, "");
  }
  // Only @tags or nothing: fall back to the raw first line.
  if (!title) title = first.trim().slice(0, TASK_TITLE_MAX);
  const cut = clean.length > TASK_TITLE_MAX || full.includes("\n");
  return { title, details: cut ? full.slice(0, TASK_DETAILS_MAX) : "" };
}

/** What the sheet shows under the title when a task is made from a line, and what is sent as `source` (tasks §6.5). */
export interface MadeFrom {
  kind: "chat_line" | "admin_line";
  id: number;
  head: string;
  text: string;
}

const clock12 = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

/**
 * The source of a Make task: a group line is `chat_line`, a line in the owner's chat with one person is `admin_line`.
 * `by` null = the owner's own line. Head reads "From Emily’s message in Design · 11:02 AM" (board DashTasks, fromchat).
 */
export function madeFrom(input: { kind: MadeFrom["kind"]; id: number; by: string | null; where: string; at: string; text: string }): MadeFrom {
  const who = input.by ? `${input.by}’s message` : "your message";
  const t = clock12(input.at);
  return { kind: input.kind, id: input.id, head: `From ${who} in ${input.where}${t ? ` · ${t}` : ""}`, text: input.text.replace(/\s+/g, " ").trim().slice(0, 240) };
}
