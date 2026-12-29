import type { CSSProperties } from "react";

/** The golden angle, so ids that hash close together still land on distant hues. */
function hueOf(id: string): number {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return Math.round((hash % 1000) * 137.5) % 360;
}

/** A wallet's initial on its own colour, so several wallets are told apart at a glance. */
export default function AccountAvatar({ id, label }: { id: string; label: string }) {
  return (
    <span className="wallet-avatar" style={{ "--hue": hueOf(id) } as CSSProperties} aria-hidden="true">
      {(Array.from(label.trim())[0] ?? "A").toUpperCase()}
    </span>
  );
}
