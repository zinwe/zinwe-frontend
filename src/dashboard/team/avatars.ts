/**
 * DashTeam: role colours (FR-19) and the drawn avatar library (FR-44).
 *
 * The library is `avatars.json` — 16 calm, flat head-and-shoulders people on a 48 × 48 box. It is THE source of
 * truth: the Windows app embeds a byte-identical copy and the backend knows the keys (z_devices/pictures.py
 * AVATAR_KEYS). Keys never change; art and labels may. Paths use only M L H V C Q A Z and never overlap
 * themselves, so SVG (nonzero) and WPF (EvenOdd) draw them the same. `bg` fills the whole box: clip it to a circle.
 * Initials on the role tint stay the fallback when a person has no picture.
 */
import library from "./avatars.json";

export interface AvatarArt {
  key: string;
  label: string;
  bg: string;
  /** [path, fill] pairs on the library's 48 × 48 box. */
  paths: ReadonlyArray<readonly [string, string]>;
}

export const AVATAR_VIEWBOX: string = library.viewBox;

export const AVATARS: readonly AvatarArt[] = library.avatars.map((a) => ({
  key: a.key,
  label: a.label,
  bg: a.bg,
  paths: a.paths.map(([d, fill]) => [d, fill] as const),
}));

const BY_KEY = new Map(AVATARS.map((a) => [a.key, a]));

/** The library avatar for a key, or undefined (an unknown key reads as initials). */
export function avatarArt(key: string): AvatarArt | undefined {
  return BY_KEY.get(key);
}

// The role colours live in roleColors.ts (no JSON import, so the node tests can load them).
export { ROLE_COLORS, roleColors } from "./roleColors";
