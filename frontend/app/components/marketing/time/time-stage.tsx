'use client';

import { type ReactNode, useEffect, useState } from 'react';

import dynamic from 'next/dynamic';

import { ClockReadout } from './clock-readout';
import { HoverTip } from './hover-tip';
import { chooseTimeQuality, readDeviceSignals, type TimeSceneQuality } from './time-quality';
import { setTimeUi, useTimeUi } from './time-store';
import { useTimeScroll } from './use-time-scroll';
import { WorldMode } from './voyage/world-mode';

import type { TimeCopyShape } from './time-copy';

/** Load the scene only once the page is idle and the browser supports it. */
const TimeCanvas = dynamic(() => import('./scene/time-canvas'), { ssr: false });

export function whenIdle(callback: () => void) {
  const run = () => {
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(callback, { timeout: 1600 });
      return () => window.cancelIdleCallback(id);
    }
    const id = globalThis.setTimeout(callback, 500);
    return () => globalThis.clearTimeout(id);
  };
  if (document.readyState === 'complete') return run();
  let cancel: (() => void) | undefined;
  const onLoad = () => {
    cancel = run();
  };
  window.addEventListener('load', onLoad, { once: true });
  return () => {
    window.removeEventListener('load', onLoad);
    cancel?.();
  };
}

/**
 * The fixed backdrop behind the homepage: the still drawing (server-rendered, passed in as
 * children), the WebGL scene once it is ready and the reading veils; plus, sticky over the
 * story only, the chapter rail, the clock and the loader. Everything here is decorative or
 * duplicated in the HTML.
 */
export function TimeStage({
  children,
  copy,
  rootId,
}: {
  children: ReactNode;
  copy: TimeCopyShape;
  rootId: string;
}) {
  const [quality, setQuality] = useState<null | TimeSceneQuality>(null);
  const [visible, setVisible] = useState(true);
  const status = useTimeUi((state) => state.sceneStatus);
  const chapter = useTimeUi((state) => state.chapter);
  const midnight = useTimeUi((state) => state.midnight);

  useTimeScroll(rootId);

  useEffect(() => {
    // Keep the temporary WebGL probe out of the first React commit. Cancelling
    // the idle callback also avoids creating a second context on effect replay.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTimeUi({ sceneStatus: 'fallback' });
      return;
    }
    return whenIdle(() => {
      const chosen = chooseTimeQuality(readDeviceSignals());
      if (!chosen) {
        setTimeUi({ sceneStatus: 'fallback' });
        return;
      }
      setTimeUi({ sceneStatus: 'loading' });
      setQuality(chosen);
    });
  }, []);

  useEffect(() => {
    const root = document.querySelector<HTMLElement>(`#${rootId}`);
    if (!root) return;
    root.dataset.scene = status;
    root.dataset.midnight = String(midnight);
    // Lets the host page (the site nav, its floating index) dress for the dark story.
    root.dataset.onstage = String(visible);
  }, [midnight, rootId, status, visible]);

  // The story leaving the screen turns the site nav light again and drops the canvas to
  // on-demand frames; the scene itself carries on behind the page.
  useEffect(() => {
    const main = document.querySelector('#tx-chapters');
    if (!main) return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(Boolean(entry?.isIntersecting))
    );
    observer.observe(main);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      {/* Fixed behind the whole page: the story above, then the light page below it. */}
      <div aria-hidden="true" className="tx-stage">
        <div className="tx-dayfill" />
        <div className="tx-night">{children}</div>
        {quality ? (
          <div className="tx-canvas">
            {/* Continuous while the story is on screen; below it, frames only on change. */}
            {/* The archipelago is always on screen in world mode: keep it running. */}
            <TimeCanvas mode="always" quality={quality} />
          </div>
        ) : null}
        {/* One reading veil per layout; the active chapter fades the right ones in. The
            'day' veil washes the scene pale under the light page's text. */}
        {['left', 'right', 'center', 'bottom', 'band', 'full', 'day'].map((side) => (
          <div className="tx-veil" data-veil={side} key={side} />
        ))}
        <div className="tx-vignette" />
      </div>
      {/* The city under the ring is drawn from demo data: say so wherever it can be seen. */}
      <p aria-hidden="true" className="tx-daybadge">
        {copy.demoBadge}
      </p>
      <div className="tx-overlay">
        <nav aria-label={copy.railLabel} className="tx-rail">
          <ol>
            {copy.rail.map((label, index) => (
              <li key={label}>
                <a aria-current={chapter === index ? 'step' : undefined} href={`#tx-c${index}`}>
                  <span className="tx-rail-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="tx-rail-label">{label}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="tx-corner">
          <ClockReadout label={copy.clockLabel} newDay={copy.clockNewDay} />
          <p className="tx-badge">{copy.demoBadge}</p>
        </div>
        <HoverTip
          demo={copy.demoBadge}
          labels={{
            human: copy.humanAi.kinds.human.label,
            ai: copy.humanAi.kinds.ai.label,
            unattributed: copy.humanAi.kinds.unattributed.label,
          }}
        />
        <div aria-live="polite" className="tx-loader" data-status={status} role="status">
          {status === 'loading' ? copy.loader.label : null}
          {status === 'ready' ? <span className="tx-sr-only">{copy.loader.ready}</span> : null}
          {status === 'fallback' ? <span className="tx-sr-only">{copy.loader.skipped}</span> : null}
        </div>
      </div>
      {/* Outside the overlay's stacking context, so the panel's controls sit above it. */}
      {quality ? <WorldMode rootId={rootId} /> : null}
    </>
  );
}
