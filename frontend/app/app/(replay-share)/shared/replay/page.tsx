import { History } from 'lucide-react';

import { SharedReplay } from './shared-replay';
import styles from './shared-replay.module.css';

export default function SharedReplayPage() {
  return (
    <main className={styles.page}>
      <header>
        <span>
          <History aria-hidden />
        </span>
        <div>
          <p>AtoAxis</p>
          <h1>Shared replay</h1>
        </div>
      </header>
      <SharedReplay />
    </main>
  );
}
