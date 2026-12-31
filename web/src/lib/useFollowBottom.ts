import { useCallback, useRef } from "react";

/** Within this many px of the bottom the reader counts as being at the bottom. */
const FOLLOW_PX = 80;
/** A resize this soon after a click is the reader opening or closing something. */
const CLICK_RESIZE_MS = 150;

/**
 * Keeps a scroll container at its bottom while its content grows, until the reader
 * scrolls up; reaching the bottom again resumes following.
 *
 * Put `scrollRef` on the scroll container, whose content must be a single child.
 * Sizes are observed, so late growth (tool results, images, highlighting) counts too.
 * Following jumps instead of animating: the scroll events of an animation are far
 * from the bottom and cannot be told apart from the reader leaving it.
 */
export function useFollowBottom(onReachBottom: () => void) {
  const elRef = useRef<HTMLElement | null>(null);
  const followRef = useRef(true);
  const onReachRef = useRef(onReachBottom);
  onReachRef.current = onReachBottom;

  const scrollRef = useCallback((el: HTMLElement | null) => {
    elRef.current = el;
    if (!el) return;
    let lastTop = el.scrollTop;
    let clickedAt = -Infinity;

    const update = () => {
      if (el.clientHeight === 0) return; // hidden
      const near = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_PX;
      if (near) {
        followRef.current = true;
        onReachRef.current();
      } else if (el.scrollTop < lastTop) {
        followRef.current = false;
      }
      lastTop = el.scrollTop;
    };
    const onClick = () => {
      clickedAt = performance.now();
    };
    const onResize = () => {
      if (!followRef.current) return;
      if (performance.now() - clickedAt < CLICK_RESIZE_MS) {
        // Keep what the reader just opened in view instead of jumping past it.
        followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_PX;
        return;
      }
      el.scrollTop = el.scrollHeight;
    };

    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("click", onClick, true);
    const observer = new ResizeObserver(onResize);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      elRef.current = null;
      observer.disconnect();
      el.removeEventListener("scroll", update);
      el.removeEventListener("click", onClick, true);
    };
  }, []);

  const scrollToBottom = useCallback(() => {
    followRef.current = true;
    const el = elRef.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  return { scrollRef, followRef, scrollToBottom };
}
