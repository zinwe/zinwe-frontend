import type { DockTarget } from "./dockModel";

/** The name a chip or a window header shows. */
export function dockLabel(target: DockTarget): string {
  return target.kind === "person" ? target.request.person.name : target.group.name;
}
