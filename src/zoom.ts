// Zoom gestures: trackpad pinch, Ctrl/Cmd + mouse wheel, and two-finger pinch on touch screens.

interface GestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/** Calls onZoom(factor, clientX, clientY) while the user zooms over `el`. */
export function bindZoom(el: HTMLElement, onZoom: (factor: number, x: number, y: number) => void, { touch = true } = {}): void {
  // Chrome, Edge and Firefox report a trackpad pinch as a wheel event with ctrlKey.
  el.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 16 : e.deltaY;
      onZoom(Math.exp(-Math.max(-25, Math.min(25, delta)) / 100), e.clientX, e.clientY);
    },
    { passive: false },
  );

  // Safari has its own events, for the trackpad on Mac and for touch on iPad and iPhone.
  if ("GestureEvent" in window) {
    if (!touch && navigator.maxTouchPoints > 0) return;
    let last = 1;
    el.addEventListener("gesturestart", (e) => {
      e.preventDefault();
      last = 1;
    });
    el.addEventListener("gesturechange", (ev) => {
      const e = ev as GestureEvent;
      e.preventDefault();
      onZoom(e.scale / last, e.clientX, e.clientY);
      last = e.scale;
    });
    return;
  }

  if (!touch) return;
  let distance = 0;
  const measure = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  el.addEventListener("touchstart", (e) => {
    distance = e.touches.length === 2 ? measure(e.touches) : 0;
  });
  el.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length !== 2 || !distance) return;
      e.preventDefault();
      const now = measure(e.touches);
      onZoom(now / distance, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
      distance = now;
    },
    { passive: false },
  );
}
