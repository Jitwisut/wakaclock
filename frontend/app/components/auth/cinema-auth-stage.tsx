'use client';

import * as React from 'react';

import { useReducedMotion } from 'motion/react';
import dynamic from 'next/dynamic';

import { AUTH_COPY } from '@/components/auth/auth-copy';
import type { AuthMode } from '@/components/auth/auth-form';
import { TimeCoreDial } from '@/components/wakaclock/time-core/time-core-dial';
import { supportsWebGL } from '@/components/wakaclock/time-core/webgl';
import type { SiteLocale } from '@/lib/seo/site';
import { buildTimeCore } from '@/lib/wakaclock/time-core';
import type { DurationBlock } from '@/lib/wakaclock/types';

const TimeCoreScene = dynamic(() => import('@/components/wakaclock/time-core/time-core-scene'), {
  ssr: false,
});

/*
 * The Cinema sign-in stage: the Time Core turning slowly over an illustrative day, so the
 * first thing a visitor sees is the shape of what the dashboard will show them. Every arc
 * here is a fixed sample — it is labelled as such and never reads anyone's data.
 */

const SAMPLE_START = Date.UTC(2026, 0, 5) / 1000;
const SAMPLE_SESSIONS: [project: string, startHour: number, minutes: number][] = [
  ['api', 8.6, 70],
  ['web', 10.2, 95],
  ['api', 13.5, 45],
  ['web', 14.6, 80],
  ['docs', 16.4, 35],
  ['web', 20.2, 50],
];

/** The illustrative day the stage draws; exported so it can be checked for honesty. */
export const SAMPLE_DAY = buildTimeCore({
  data: SAMPLE_SESSIONS.map(([project, hour, minutes]): DurationBlock => {
    const start = SAMPLE_START + Math.round(hour * 3600);
    return {
      category: 'coding',
      duration_seconds: minutes * 60,
      end: start + minutes * 60,
      entity: project,
      heartbeat_count: 1,
      language: null,
      project,
      start,
    };
  }),
  date: '2026-01-05',
  range_end: SAMPLE_START + 86_400,
  range_start: SAMPLE_START,
  total: SAMPLE_SESSIONS.length,
});

const NO_ARC = () => {};

export function CinemaAuthStage({ locale = 'en', mode }: { locale?: SiteLocale; mode: AuthMode }) {
  const copy = AUTH_COPY[locale];
  const [webgl, setWebgl] = React.useState(false);
  const reducedMotion = Boolean(useReducedMotion());
  const overlay = React.useRef<HTMLDivElement>(null);

  // Below lg this panel is not shown, so a phone must not download the scene for it.
  React.useEffect(
    () => setWebgl(window.matchMedia('(min-width: 1024px)').matches && supportsWebGL()),
    []
  );

  return (
    <aside
      aria-labelledby="auth-panel-heading"
      className="relative isolate hidden h-screen min-h-160 flex-col justify-between overflow-hidden bg-(--stage) px-12 py-12 text-(--stage-foreground) lg:flex"
      data-slot="cinema-auth-stage"
    >
      <div className="relative z-10 flex items-baseline justify-between gap-6">
        <div>
          <p
            className="font-display text-xl font-medium tracking-[-0.03em]"
            id="auth-panel-heading"
          >
            AtoAxis
          </p>
          <p className="cinema-label mt-1.5 text-(--stage-muted)!">{copy.tagline}</p>
        </div>
        <p className="cinema-label text-(--stage-muted)!">{copy[mode].scene}</p>
      </div>

      {/*
        The dial takes the room left between the two text blocks. It used to be placed by
        fixed offsets, and on a shorter window its "12" ran into the headline.
      */}
      <div aria-hidden className="relative my-6 min-h-0 flex-1">
        {webgl ? (
          <>
            <TimeCoreScene
              active={!reducedMotion}
              exploded={false}
              focusedRing={null}
              model={SAMPLE_DAY}
              onHover={NO_ARC}
              onSelect={NO_ARC}
              overlay={overlay}
              reducedMotion={reducedMotion}
              selectedArcId={null}
            />
            <div className="pointer-events-none absolute inset-0" ref={overlay} />
          </>
        ) : (
          <TimeCoreDial focusedRing={null} model={SAMPLE_DAY} />
        )}
      </div>

      <div className="relative z-10">
        <p className="font-display max-w-md text-[length:clamp(2rem,3vw,3rem)] leading-[1.02] font-medium tracking-[-0.04em] text-balance">
          {copy.promise[0]}{' '}
          <span className="cinema-serif text-(--primary-400)">{copy.promise[1]}</span>
        </p>
        <p className="cinema-label mt-3 text-(--stage-muted)!">{copy.sample}</p>
        <dl className="mt-8 grid grid-cols-3 gap-6 border-t border-(--stage-line) pt-6 text-sm">
          {copy.facts.map(([term, description]) => (
            <div key={term}>
              <dt className="cinema-label text-(--stage-muted)!">{term}</dt>
              <dd className="mt-2 leading-snug">{description}</dd>
            </div>
          ))}
        </dl>
      </div>
    </aside>
  );
}
