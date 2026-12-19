// Addresses as pages and feeds write them, before they are resolved. Some sites
// ship template output into src/href: a quoted string ("'https://cdn/x.jpg'",
// errors 2026-12-18 from thisiswhyimbroke) or an unrendered "{{...}}". Resolved
// against the page, the first became a page-relative 404.

/**
 * The address with one pair of wrapping quotes taken off, or null when it is
 * empty or still template code.
 */
export function cleanAddress(raw: string): string | null {
  let v = raw.trim();
  const m = /^(['"])(.*)\1$/s.exec(v);
  if (m) v = m[2]!.trim();
  if (!v || v.includes('{{')) return null;
  return v;
}
