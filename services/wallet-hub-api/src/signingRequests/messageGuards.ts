/**
 * Display helpers for `arch.sign_message` payloads.
 */

/**
 * Decode `bytes` as UTF-8 for display, or null when they are not valid UTF-8
 * or contain a C0 control character other than tab, LF or CR. NUL in
 * particular can't be stored in Postgres jsonb, so a message containing it
 * used to fail the insert with a 500.
 */
export function decodeDisplayableUtf8(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) ? null : text;
}
