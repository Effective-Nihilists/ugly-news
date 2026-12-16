// What happens to the reader between load and the reader's first input.
// Owner, 2026-12-15: in Studio's iPhone app the reader scrolled past the
// landing page by itself on load, and the cause is unknown. Until the first
// touch, key, wheel or click, this keeps a short timeline of scrolls, size
// changes, focus and visibility, printed as ONE console line when the pager
// refuses a page turn (feedback reports carry only the last ~20 lines).
import { useCallback, useEffect, useRef, type RefObject } from 'react';

/** Entries kept; the first moments after load matter most. */
const KEEP = 40;
/** Scrolls closer than this to the last one logged are folded into it. */
const SCROLL_STEP = 8;

export class LoadTimeline {
  private entries: string[] = [];
  private dropped = 0;
  private lastTop: number | null = null;

  constructor(private readonly start: number) {}

  add(now: number, entry: string): void {
    if (this.entries.length >= KEEP) {
      this.dropped++;
      return;
    }
    this.entries.push(`${Math.round(now - this.start)}:${entry}`);
  }

  /** A scroll position; small moves since the last one are skipped. */
  scroll(now: number, top: number): void {
    if (this.lastTop !== null && Math.abs(top - this.lastTop) < SCROLL_STEP)
      return;
    this.lastTop = top;
    this.add(now, `scroll=${Math.round(top)}`);
  }

  text(): string {
    if (this.entries.length === 0) return 'nothing';
    const more = this.dropped > 0 ? ` +${this.dropped} more` : '';
    return this.entries.join(' ') + more;
  }
}

function describe(el: Element | null): string {
  if (!el) return 'none';
  const id = el.getAttribute('data-id');
  if (id) return id;
  const role =
    el.getAttribute('aria-roledescription') ?? el.getAttribute('role');
  return el.tagName.toLowerCase() + (role ? `[${role}]` : '');
}

/**
 * Records the reader's load timeline until `touched` turns true. Returns the
 * timeline so far as text.
 */
export function useLoadTrace(
  rootRef: RefObject<HTMLElement | null>,
  touched: RefObject<boolean>,
): () => string {
  const timeline = useRef(new LoadTimeline(performance.now()));
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const line = timeline.current;
    const live = () => !touched.current;
    const scroller = () =>
      root.querySelector<HTMLElement>('[data-pager-scroller]');

    const sc0 = scroller();
    line.add(
      performance.now(),
      `start h=${sc0?.clientHeight ?? '?'} vh=${window.innerHeight} vis=${document.visibilityState} focus=${describe(document.activeElement)}`,
    );

    const onScroll = (e: Event) => {
      if (!live()) return;
      const t = e.target;
      if (!(t instanceof HTMLElement) || !t.hasAttribute('data-pager-scroller'))
        return;
      line.scroll(performance.now(), t.scrollTop);
    };
    const onFocus = () => {
      if (live())
        line.add(
          performance.now(),
          `focus=${describe(document.activeElement)}`,
        );
    };
    const onVisible = () => {
      if (live())
        line.add(performance.now(), `vis=${document.visibilityState}`);
    };
    const onWindow = (e: Event) => {
      if (live())
        line.add(performance.now(), `${e.type} vh=${window.innerHeight}`);
    };
    root.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('focusin', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('resize', onWindow);
    window.addEventListener('pageshow', onWindow);
    window.addEventListener('blur', onWindow);
    window.addEventListener('focus', onWindow);
    const resize = new ResizeObserver(() => {
      const sc = scroller();
      if (live())
        line.add(
          performance.now(),
          `size h=${sc?.clientHeight ?? '?'} sh=${sc?.scrollHeight ?? '?'} top=${sc?.scrollTop ?? '?'}`,
        );
    });
    resize.observe(root);
    const sc = scroller();
    if (sc) resize.observe(sc);
    return () => {
      root.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('resize', onWindow);
      window.removeEventListener('pageshow', onWindow);
      window.removeEventListener('blur', onWindow);
      window.removeEventListener('focus', onWindow);
      resize.disconnect();
    };
  }, [rootRef, touched]);
  return useCallback(() => timeline.current.text(), []);
}
