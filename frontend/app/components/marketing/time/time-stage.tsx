'use client';

import { type ReactNode, useEffect, useState } from 'react';

import dynamic from 'next/dynamic';

import { ClockReadout } from './clock-readout';
import { HoverTip } from './hover-tip';
import {
  chooseTimeQuality,
  isCompactDevice,
  readDeviceSignals,
  type TimeSceneQuality,
} from './time-quality';
import { getTimeUi, setTimeUi, useTimeUi } from './time-store';
import { useTimeScroll } from './use-time-scroll';
import { WorldMode } from './voyage/world-mode';

import type { TimeCopyShape } from './time-copy';

/** Load the scene only once the page is idle and the browser supports it. */
const TimeCanvas = dynamic(() => import('./scene/time-canvas'), { ssr: false });

/**
 * How far down (px) a visitor may have scrolled and still be on the hero. The 3D world takes
 * the whole page over, so it only opens by itself for someone who has not started reading.
 */
const HERO_SCROLL = 48;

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
 *
 * Nothing covers the page while the scene loads: the heading, the buttons and the still are
 * readable from the first paint. On a desktop the scene downloads once the page is idle; on a
 * phone it is not downloaded at all until the visitor presses play.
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
  /** The world has taken over the page (never while someone is reading further down). */
  const [entered, setEntered] = useState(false);
  const status = useTimeUi((state) => state.sceneStatus);
  const chapter = useTimeUi((state) => state.chapter);
  const midnight = useTimeUi((state) => state.midnight);
  const asked = useTimeUi((state) => state.playRequests > 0);

  useTimeScroll(rootId);

  useEffect(() => {
    // Keep the temporary WebGL probe out of the first React commit. Cancelling
    // the idle callback also avoids creating a second context on effect replay.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setTimeUi({ sceneStatus: 'fallback' });
      return;
    }
    if (getTimeUi().sceneStatus !== 'idle') return;
    const load = () => {
      const chosen = chooseTimeQuality(readDeviceSignals());
      if (!chosen) {
        setTimeUi({ sceneStatus: 'fallback' });
        return;
      }
      setTimeUi({ sceneStatus: 'loading' });
      setQuality(chosen);
    };
    if (asked) {
      load();
      return;
    }
    return isCompactDevice() ? undefined : whenIdle(load);
  }, [asked]);

  // Open the world once its first frame is drawn: at once if it was asked for, otherwise only
  // while the hero is on screen (or when the reader comes back up to it).
  useEffect(() => {
    if (status !== 'ready' || entered) return;
    const enter = () => {
      if (!asked && window.scrollY > HERO_SCROLL) return;
      window.scrollTo(0, 0);
      setEntered(true);
    };
    enter();
    window.addEventListener('scroll', enter, { passive: true });
    return () => window.removeEventListener('scroll', enter);
  }, [asked, entered, status]);

  useEffect(() => {
    const root = document.querySelector<HTMLElement>(`#${rootId}`);
    if (!root) return;
    // The still stays up until the world opens, so the picture never changes mid-read.
    root.dataset.scene = status === 'ready' && !entered ? 'loading' : status;
    root.dataset.midnight = String(midnight);
    // Lets the host page (the site nav, its floating index) dress for the dark story.
    root.dataset.onstage = String(visible);
  }, [entered, midnight, rootId, status, visible]);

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
            {/* Continuous while it loads and while the world is open; loaded but not opened
                (someone is reading below), it draws only on change. */}
            <TimeCanvas
              mode={status === 'ready' && !entered ? 'demand' : 'always'}
              quality={quality}
            />
          </div>
        ) : null}
        {/* One reading veil per layout; the active chapter fades the right ones in. The
            'day' veil washes the scene pale under the light page's text. */}
        {['left', 'right', 'center', 'bottom', 'band', 'full', 'day'].map((side) => (
          <div className="tx-veil" data-veil={side} key={side} />
        ))}
        <div className="tx-vignette" />
      </div>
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
          {/* The scene is drawn from demo data: said while it is on screen, not over the page. */}
          {entered ? <p className="tx-badge">{copy.demoBadge}</p> : null}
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
      {entered ? <WorldMode rootId={rootId} /> : null}
    </>
  );
}
