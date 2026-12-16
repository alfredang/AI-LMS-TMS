import { useLayoutEffect, useRef } from 'react';

/**
 * How far a flow chart's line runs beyond its connector (user request, 2026-12-16: the moving dot travels
 * the whole dotted line, from one box to the next).
 *
 * A decision row is as tall as its side card, and its diamond sits in the middle, so the line between two
 * nodes is the connector plus the part of the row's spine above or below the diamond. This measures those
 * two parts and puts them on the connector as `--flow-before` / `--flow-after` (px), which the chart's
 * packet animation adds to its travel. `prefix` is the chart's class prefix (`da`, `oe`): the spine is
 * `.<prefix>-flow-spine`, the diamond `.<prefix>-flow-diamond`.
 *
 * Only a connector that is alone in its wrapper is measured: its wrapper's neighbours are then the rows
 * it joins. Any other connector keeps 0, and the dot travels the connector itself.
 */
export function useConnectorReach(prefix: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const wrapper = el?.parentElement;
    if (!el || !wrapper || wrapper.childElementCount !== 1) return;
    const rows = [wrapper.previousElementSibling, wrapper.nextElementSibling];
    const reach = (row: Element | null): number => {
      const spine = row?.querySelector<HTMLElement>(`.${prefix}-flow-spine`);
      const host = spine?.parentElement;
      const diamond = host?.querySelector<HTMLElement>(`.${prefix}-flow-diamond`);
      if (!host || !diamond) return 0;
      // offsetHeight ignores the active diamond's scale transform.
      return Math.max(0, (host.offsetHeight - diamond.offsetHeight) / 2);
    };
    const measure = () => {
      el.style.setProperty('--flow-before', `${reach(rows[0])}px`);
      el.style.setProperty('--flow-after', `${reach(rows[1])}px`);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    rows.forEach((row) => row && observer.observe(row));
    return () => observer.disconnect();
  });
  return ref;
}
