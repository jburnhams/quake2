// Full screen for one part of a page (a game or a player, without the page's toolbars), and the
// video player's habit of putting the controls away until the mouse moves.
import * as React from 'react';

export function useFullscreen(ref: React.RefObject<HTMLElement | null>): { on: boolean; supported: boolean; toggle: () => void } {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    const changed = () => setOn(ref.current !== null && document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [ref]);
  const toggle = React.useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void ref.current?.requestFullscreen?.();
  }, [ref]);
  return { on, supported: typeof document !== 'undefined' && !!document.fullscreenEnabled, toggle };
}

/** True once nothing has moved or been pressed for a while, when `active`; over a control it stays false. */
export function useIdle(active: boolean, ms = 2500): boolean {
  const [idle, setIdle] = React.useState(false);
  React.useEffect(() => {
    setIdle(false);
    if (!active) return;
    let id = window.setTimeout(() => setIdle(true), ms);
    const wake = (e: Event) => {
      setIdle(false);
      window.clearTimeout(id);
      if (e.target instanceof Element && e.target.closest('[data-controls]')) return;
      id = window.setTimeout(() => setIdle(true), ms);
    };
    const events = ['mousemove', 'mousedown', 'touchstart', 'keydown'] as const;
    for (const name of events) document.addEventListener(name, wake);
    return () => {
      window.clearTimeout(id);
      for (const name of events) document.removeEventListener(name, wake);
    };
  }, [active, ms]);
  return idle;
}
