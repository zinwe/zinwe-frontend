/**
 * What a group chat does when you read, delete or open it, shared by the Chat page and the docked group window
 * (v1.6 HOME-03) so the two never drift apart. No React: callers pass their own reload.
 */
import { errorMessage } from "../../lib/api";
import { readGroup, removeGroupMessage } from "./groupsSource";

/** Mark a group read on the server, then refresh the shell's counts. Never throws (a failed read is retried by the next fetch). */
export function markGroupRead(groupId: number, reload: () => void): void {
  void readGroup(groupId)
    .then(reload)
    .catch(() => {});
}

/** Delete one of your lines for everyone. Returns null when it worked, else the message to show. */
export async function deleteGroupLine(groupId: number, messageId: number, reload: () => void): Promise<string | null> {
  try {
    await removeGroupMessage(groupId, messageId);
    reload();
    return null;
  } catch (e) {
    return errorMessage(e);
  }
}

/** Where "open the full chat" goes for a group. */
export const groupChatHref = (groupId: number): string => `/app/chat/g-${groupId}`;

/** "/task" inside a group window: the Chat page's quick add for that group. */
export const groupTaskHref = (groupId: number): string => `${groupChatHref(groupId)}#new=1`;
