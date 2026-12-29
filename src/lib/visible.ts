/** A page in a background tab does not need live data. A short look elsewhere does not count. */
const HIDDEN_AFTER_MS = 30_000;

type Page = { hidden: boolean; addEventListener: (type: "visibilitychange", f: () => void) => void; removeEventListener: (type: "visibilitychange", f: () => void) => void };

/** Runs `start` while the page can be seen, and what it returned once it has been hidden for a while. Returns how to end it. */
export function whileVisible(start: () => () => void, page: Page = document, after = HIDDEN_AFTER_MS): () => void {
  let stop: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const change = () => {
    clearTimeout(timer);
    if (!page.hidden) stop ??= start();
    else if (stop)
      timer = setTimeout(() => {
        stop?.();
        stop = null;
      }, after);
  };
  page.addEventListener("visibilitychange", change);
  if (!page.hidden) stop = start();
  return () => {
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", change);
    stop?.();
    stop = null;
  };
}
