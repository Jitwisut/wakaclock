'use client';

import Link from 'next/link';

import { workSessionHref } from '@/lib/wakaclock/work-sessions';

/**
 * A session seen on Time Machine or Agent Universe. An exact receipt opens its replay; any
 * other session opens the filtered session list, never a guessed receipt.
 */
export function WorkSessionLink({
  agent,
  at,
  className,
  receiptId,
  timezone,
}: {
  agent: string;
  at: number;
  className?: string;
  receiptId?: null | string;
  timezone: string;
}) {
  return (
    <Link
      className={className}
      href={workSessionHref({ agent, at, receiptId, timezone })}
      title={
        receiptId
          ? `Open the ${agent} session receipt and replay`
          : `Find ${agent} sessions on this day`
      }
    >
      {receiptId ? agent : `${agent} (find session)`}
    </Link>
  );
}
