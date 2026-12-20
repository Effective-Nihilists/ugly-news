// The reader view draws the story's lead picture above the text, and the text
// often opens with the same picture (feedback 2026-12-20, "Double image"). The
// lead is usually our stored WebP while the text keeps the publisher's address,
// often through a resizing proxy or as a smaller size, so the addresses never
// match as written. This reduces an address to the file it names.

/** WordPress size suffix: `photo-300x200.jpg` is a size of `photo.jpg`. */
const WP_SIZE = /-\d{2,5}x\d{2,5}(?=\.[a-z0-9]+$)/i;
/** Proxies that put the original host first in the path (Jetpack's i0.wp.com). */
const PATH_PROXY = /^i\d\.wp\.com$/i;

/**
 * A key for the picture an address names, or null when it says too little to
 * compare (no file name). Two sizes of one WordPress upload share a key.
 */
export function pictureKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim().replace(/&#0?38;/g, '&'));
  } catch {
    return null;
  }
  const parts = url.pathname
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
  if (PATH_PROXY.test(url.hostname)) parts.shift();
  const file = parts.pop();
  if (!file || !/\.[a-z0-9]{2,5}$/i.test(file)) return null;
  // The folder keeps "image.jpg" on two different posts apart.
  const folder = parts.pop() ?? '';
  return `${folder}/${file.replace(WP_SIZE, '')}`.toLowerCase();
}

/** Whether `src` names the same picture as any of `leads`. */
export function isLeadPicture(
  src: string | null | undefined,
  leads: readonly (string | null | undefined)[],
): boolean {
  const key = pictureKey(src);
  if (!key) return false;
  return leads.some((l) => pictureKey(l) === key);
}
