/**
 * Sender check for the service worker's privileged internal messages
 * (approve / reject / pending-request reads). Only pages our extension
 * serves (popup.html, sidepanel.html, ...) qualify. Fails closed: a
 * sender without a URL is refused -- every legitimate caller is an
 * extension page, which Chrome always gives a URL, and a service
 * worker's own sendMessage never reaches itself.
 */
export interface SenderLike {
  id?: string;
  url?: string;
}

export function isInternalUiSenderFor(
  sender: SenderLike | undefined,
  extension: { id: string; baseUrl: string },
): boolean {
  if (!sender || sender.id !== extension.id) return false;
  const url = sender.url ?? "";
  if (!url) return false;
  return url.startsWith(extension.baseUrl);
}
