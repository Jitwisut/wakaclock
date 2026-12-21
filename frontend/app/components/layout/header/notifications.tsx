'use client';
import * as React from 'react';

import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Bell, CircleCheck, Clock, Mail, RefreshCw } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCapabilities } from '@/hooks/use-capabilities';
import { listMyOrganizationInvites } from '@/lib/wakaclock/endpoints-v2';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';

import styles from './header-tools.module.css';
import { useHeaderAccount } from './use-header-account';

export interface NotificationsLabels {
  accept?: string;
  decline?: string;
  title?: string;
  viewAll?: string;
}

/**
 * Notifications component props
 *
 * @description Props for the notifications dropdown.
 */
export interface NotificationsProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Customizable labels for internationalization */
  labels?: NotificationsLabels;
  /**
   * Custom test ID for testing
   * @default 'header-notifications'
   */
  testId?: string;
}

const Notifications = React.forwardRef<HTMLDivElement, NotificationsProps>(
  ({ labels, testId = 'header-notifications', ...props }, ref) => {
    const { userId, user, failed } = useHeaderAccount();
    const { postgresEnabled, isLoading: checkingCapabilities } = useCapabilities();
    const [openedFor, setOpenedFor] = React.useState<null | string>(null);
    const open = Boolean(userId && openedFor === userId);
    const enabled = Boolean(userId && postgresEnabled);
    const invites = useQuery({
      queryKey: wakaclockKeys.myOrganizationInvites(userId ?? ''),
      queryFn: listMyOrganizationInvites,
      enabled: open && enabled,
      staleTime: 30_000,
      retry: false,
      refetchOnWindowFocus: false,
    });
    const pending = enabled && invites.isSuccess ? invites.data : [];
    const days =
      user?.subscription_status === 'trialing' && user.trial_ends_at > 0
        ? Math.ceil((user.trial_ends_at * 1000 - Date.now()) / 86_400_000)
        : null;
    let trial: null | string = null;
    if (days !== null && days <= 3) {
      const unit = days === 1 ? 'day' : 'days';
      trial = days <= 0 ? 'Trial ended' : `Trial ends in ${days} ${unit}`;
    }
    const count = pending.length + Number(Boolean(trial));
    const title = labels?.title ?? 'Notifications';
    const loading = checkingCapabilities || (enabled && invites.isPending);
    const unavailable =
      (!checkingCapabilities && postgresEnabled === undefined) || (enabled && invites.isError);
    return (
      <div data-slot="notifications" data-testid={testId} ref={ref} {...props}>
        <DropdownMenu onOpenChange={(next) => setOpenedFor(next ? userId : null)} open={open}>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={count ? `${title}, ${count} pending` : title}
              className={styles.bell}
              data-testid={`${testId}-trigger`}
              size="icon"
              variant="ghost"
            >
              <Bell />
              {count > 0 && <span aria-hidden>{count > 9 ? '9+' : count}</span>}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className={styles.panel}
            collisionPadding={10}
            data-testid={`${testId}-content`}
            sideOffset={9}
          >
            <DropdownMenuLabel className={styles.hero}>
              <span className={styles.avatar}>
                <Bell />
              </span>
              <span className={styles.identity}>
                <strong data-testid={`${testId}-title`}>{title}</strong>
                <small>{enabled ? 'Account & team invitations' : 'Account updates'}</small>
              </span>
            </DropdownMenuLabel>
            {trial && (
              <DropdownMenuItem asChild>
                <Link href="/dashboard/wakaclock/settings" prefetch={false}>
                  <Clock />
                  {trial}
                  <ArrowUpRight className={styles.end} />
                </Link>
              </DropdownMenuItem>
            )}
            {pending.slice(0, 5).map((invite) => (
              <DropdownMenuItem asChild key={invite.id}>
                <Link href="/dashboard/wakaclock/teams?section=people" prefetch={false}>
                  <Mail />
                  <span className={styles.identity}>
                    <strong>{invite.organization_name}</strong>
                    <small>Invitation · {invite.role}</small>
                  </span>
                  <ArrowUpRight className={styles.end} />
                </Link>
              </DropdownMenuItem>
            ))}
            {loading && (
              <p className={styles.notice} role="status">
                Checking invitations…
              </p>
            )}
            {failed && (
              <p className={styles.notice} role="status">
                Account updates unavailable
              </p>
            )}
            {unavailable && (
              <p className={styles.notice} role="status">
                Team invitations unavailable
              </p>
            )}
            {enabled && invites.isError && (
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  void invites.refetch();
                }}
              >
                <RefreshCw />
                Retry invitations
              </DropdownMenuItem>
            )}
            {!count && !loading && !failed && !unavailable && user && (
              <p className={styles.notice} role="status">
                <CircleCheck />
                No pending notifications
              </p>
            )}
            {!failed && !user && !count && (
              <p className={styles.notice} role="status">
                Checking account…
              </p>
            )}
            {pending.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild data-testid={`${testId}-view-all`}>
                  <Link href="/dashboard/wakaclock/teams?section=people" prefetch={false}>
                    {labels?.viewAll ?? `Review invitations (${pending.length})`}
                    <ArrowUpRight className={styles.end} />
                  </Link>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }
);
Notifications.displayName = 'Notifications';
export { Notifications };
export default Notifications;
