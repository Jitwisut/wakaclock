import type { DeliveryStatusResponse } from '@/lib/wakaclock/measurement-types';

type Device = DeliveryStatusResponse['devices'][number];
const reasons: Record<string, string> = {
  network: 'Cannot reach the server',
  server_error: 'Server error',
  auth_401: 'Sign in again to resume delivery',
  payment_402: 'Account access required',
  validation: 'Server could not validate a heartbeat',
  other: 'Delivery interrupted',
};

function waitingSince(start: null | string, end: string) {
  if (!start) return null;
  const elapsed = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  return elapsed < 60_000 ? '<1 min' : `${Math.floor(elapsed / 60_000)} min`;
}

export function CaptureHealth({ device }: { device: Device }) {
  const { capture, details, pending } = device;
  const verification = capture?.pipeline?.find((s) => s.stage === 'server_delivery');
  const wait = waitingSince(device.oldest_pending_at, device.captured_at);
  const kind = details?.backlog_error?.kind;
  const retry = details?.next_retry_at;
  let reason = kind ? (reasons[kind] ?? 'Delivery interrupted') : 'Waiting for delivery';
  if (details?.backlog_error?.http_status === 429) reason = 'Server requested a delay';
  if (details?.backlog_error?.http_status === 403) reason = 'Permission required to send activity';
  const stale = device.status !== 'fresh' || device.age_seconds > 300;
  return (
    <section aria-label="Capture health" className="my-3 space-y-2 rounded-lg border p-3 text-sm">
      <h4 className="font-medium">Capture health</h4>
      {stale && <p role="status">Last known values only. Current status unavailable.</p>}
      {stale && capture?.status !== 'paused_by_user' && capture?.enabled !== false && (
        <p>
          For editor-only capture, open VS Code to check for unread files. An empty queue only
          covers activity already scanned.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {(
          [
            ['Hook files waiting', capture?.producer_spool?.pending],
            ['Events in capture', capture?.pending],
            ['Queued heartbeats', pending],
            ['Awaiting server verification', verification?.pending],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground text-xs">{label}</dt>
            <dd className="font-medium tabular-nums">{value ?? 'Unknown'}</dd>
          </div>
        ))}
      </dl>
      {capture?.status === 'paused_by_user' && <p>Capture paused</p>}
      {capture && !capture.enabled && <p>Capture disabled</p>}
      {capture && capture.parser_errors > 0 && (
        <p role="status">Parser errors · {capture.parser_errors}</p>
      )}
      {capture?.producer_spool?.failure_count ? (
        <p role="status">Hook file errors · {capture.producer_spool.failure_count}</p>
      ) : null}
      {(pending ?? 0) > 0 && (
        <div className="space-y-1">
          <p>
            {reason}
            {wait && ` · oldest at last report ${wait}`}
          </p>
          {retry && <p>Next retry eligible {new Date(retry).toLocaleString()}</p>}
        </div>
      )}
      {verification?.failure_count ? (
        <p role="status">Conflicting server identities · {verification.failure_count}</p>
      ) : null}
      {verification?.status === 'unavailable' && <p>Server verification unavailable</p>}
      {(verification?.pending ?? 0) > 0 && (
        <p>Accepted by the server. Waiting to confirm event IDs and revisions.</p>
      )}
    </section>
  );
}
