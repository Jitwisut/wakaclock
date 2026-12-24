'use client';

import { HEARTS } from './editor/play';
import { requestPlay, useTimeUi } from './time-store';

export interface PlayLabels {
  goal: string;
  loading: string;
  start: string;
  unavailable: string;
}

/**
 * The hero's way into the 3D story. On a phone this is also what downloads the scene: until
 * it is pressed the page is plain HTML and a still drawing (see TimeStage).
 */
export function PlayButton({ labels }: { labels: PlayLabels }) {
  const status = useTimeUi((state) => state.sceneStatus);
  const asked = useTimeUi((state) => state.playRequests > 0);
  // Reduced motion, data saver or no WebGL: nothing to start, so no button that does nothing.
  if (status === 'fallback') {
    return asked ? (
      <p className="tx-play-note" role="status">
        {labels.unavailable}
      </p>
    ) : null;
  }
  const waiting = asked && status !== 'ready';
  return (
    <button
      aria-busy={waiting}
      className="tx-btn tx-btn--ghost tx-play"
      disabled={waiting}
      onClick={requestPlay}
      type="button"
    >
      <span aria-hidden="true">▶</span>
      <span>{waiting ? labels.loading : labels.start}</span>
      <span className="tx-play-goal">{labels.goal.replace('{hearts}', String(HEARTS.length))}</span>
    </button>
  );
}
