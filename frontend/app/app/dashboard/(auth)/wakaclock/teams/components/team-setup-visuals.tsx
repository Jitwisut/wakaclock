'use client';

import { useActivePreset } from '@/components/active-theme';
import { NATIVE_LAYOUT_PRESET } from '@/components/wakaclock/layout-switch';

import styles from './team-setup.module.css';

import type { LucideIcon } from 'lucide-react';

export function useCinemaSetup() {
  return useActivePreset() === NATIVE_LAYOUT_PRESET;
}

export function SetupTitle({
  icon,
  title,
  count,
}: {
  count?: number;
  icon: LucideIcon;
  title: string;
}) {
  const Icon = icon;
  return (
    <span className={styles.title}>
      <span className={styles.icon}>
        <Icon aria-hidden size={19} />
      </span>
      {title}
      {count != null && <span className={styles.count}>{count}</span>}
    </span>
  );
}
