import type { MemberRole } from "../../lib/api";

/** [line, avatar tint, avatar ink] per role: black, greys and orange only (v1.3.2); the role name carries it.
 *  The FR-44 faces keep their own colours. The Team card's top line now comes from roleColour (one hue per role). */
export const ROLE_COLORS: Record<MemberRole, readonly [string, string, string]> = {
  developer: ["#404040", "#F5F5F5", "#404040"],
  designer: ["#6B6B6B", "#F5F5F5", "#404040"],
  sales: ["#F26A0A", "#FDEBDC", "#8A3A04"],
  support: ["#6B6B6B", "#F5F5F5", "#404040"],
  accounts: ["#F26A0A", "#FDEBDC", "#8A3A04"],
  operations: ["#6B6B6B", "#F5F5F5", "#404040"],
  management: ["#141210", "#F5F5F5", "#404040"],
  other: ["#D4D4D4", "#F5F5F5", "#6B6B6B"],
};

/** A role the server knows but this build does not (or bad data) reads as "other" instead of breaking the page (L86). */
export function roleColors(role: MemberRole | "" | undefined): readonly [string, string, string] {
  return (role ? ROLE_COLORS[role] : undefined) ?? ROLE_COLORS.other;
}
