/** How a strip that scrolls sideways tells its edges apart, and where it should scroll to, with no DOM. */

export interface Strip {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}

/** Which sides have more to scroll to. A pixel of slack, since scroll positions are fractional on some screens. */
export function edgesOf({ scrollLeft, clientWidth, scrollWidth }: Strip): { start: boolean; end: boolean } {
  return { start: scrollLeft > 1, end: scrollLeft + clientWidth < scrollWidth - 1 };
}

/**
 * Where to scroll the strip so an item is fully in view with `pad` to spare, moving as little as possible.
 * `item` is measured from the strip's left edge when it is scrolled to 0. A strip with no overflow stays at 0.
 */
export function scrollFor(item: { left: number; width: number }, strip: Strip, pad = 28): number {
  const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
  let next = strip.scrollLeft;
  if (item.left - pad < next) next = item.left - pad;
  else if (item.left + item.width + pad > next + strip.clientWidth) next = item.left + item.width + pad - strip.clientWidth;
  return Math.min(max, Math.max(0, next));
}
