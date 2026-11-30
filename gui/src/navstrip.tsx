import { useEffect, useRef, useState, type ReactNode } from "react";
import { edgesOf, scrollFor } from "./scroll.ts";

/**
 * The navigation. Beside the sidebar it is a column; on a phone it is a strip that scrolls sideways, and the edges
 * say so: a fade on each side that has more to reach. The current screen's tab is brought into view when it changes.
 */
export function NavStrip({ current, smooth, children }: { current: string; /** False with motion Off: the strip jumps instead of gliding. */ smooth: boolean; children: ReactNode }) {
  const strip = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measure = () => {
    const element = strip.current;
    if (!element) return;
    const next = edgesOf(element);
    setEdges((now) => (now.start === next.start && now.end === next.end ? now : next));
  };

  // Braces matter: a returned value would be taken as the cleanup.
  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    const element = strip.current;
    const tab = element?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!element || !tab) return;
    const left = tab.getBoundingClientRect().left - element.getBoundingClientRect().left + element.scrollLeft;
    const to = scrollFor({ left, width: tab.offsetWidth }, element);
    if (Math.abs(to - element.scrollLeft) >= 1) element.scrollTo({ left: to, behavior: smooth ? "smooth" : "auto" });
  }, [current]);

  return (
    <div className="nav-wrap" data-more-start={edges.start ? "" : undefined} data-more-end={edges.end ? "" : undefined}>
      <nav aria-label="Views" ref={strip}>
        {children}
      </nav>
    </div>
  );
}
