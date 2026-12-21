'use client';
import * as React from 'react';

import { ArrowUpRight, CreditCard, LogOut, Settings, UserRound } from 'lucide-react';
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
import { useVisibleNavItems } from '@/hooks/use-visible-nav-items';

import styles from './header-tools.module.css';
import { useHeaderAccount } from './use-header-account';

export interface UserMenuLabels {
  account?: string;
  avatarAlt?: string;
  billing?: string;
  creditsHelper?: string;
  creditsRemaining?: string;
  creditsTitle?: string;
  logOut?: string;
  notifications?: string;
  triggerAriaLabel?: string;
  upgradeToPro?: string;
}

/**
 * UserMenu component props
 *
 * @description Props for the user account dropdown menu.
 */
export interface UserMenuProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Customizable labels for internationalization */
  labels?: UserMenuLabels;
  /** Ends the active application session when the user chooses Log out. */
  onLogout?: () => void;
  /**
   * Custom test ID for testing
   * @default 'header-user-menu'
   */
  testId?: string;
}

const UserMenu = React.forwardRef<HTMLDivElement, UserMenuProps>(
  ({ labels, onLogout, testId = 'header-user-menu', ...props }, ref) => {
    const { userId, user, name, failed } = useHeaderAccount();
    const items = useVisibleNavItems().flatMap((group) => group.items);
    const teams = items.find((item) => item.href === '/dashboard/wakaclock/teams');
    const [org, setOrg] = React.useState<null | string>(null);
    const settings = items.find((item) => item.href === '/dashboard/wakaclock/settings');
    const initials = [...name.trim()].slice(0, 2).join('').toUpperCase();
    const avatar = (
      <span aria-hidden className={styles.avatar}>
        {initials || <UserRound />}
      </span>
    );
    return (
      <div data-slot="user-menu" data-testid={testId} ref={ref} {...props}>
        <DropdownMenu
          key={userId}
          onOpenChange={(open) => {
            const { pathname, search } = window.location;
            setOrg(
              open && teams?.href === pathname ? new URLSearchParams(search).get('org') : null
            );
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={
                labels?.triggerAriaLabel ?? (name ? `Account menu for ${name}` : 'Account menu')
              }
              className={styles.profile}
              data-testid={`${testId}-trigger`}
              variant="ghost"
            >
              {avatar}
              <span className={styles.username}>{name}</span>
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
              {avatar}
              <span className={styles.identity}>
                <strong>{name || 'Account'}</strong>
                {user?.email && <small>{user.email}</small>}
                {user?.subscription_status && (
                  <span className={styles.tag}>
                    Plan · {user.subscription_status.replaceAll('_', ' ')}
                  </span>
                )}
                {failed && <small>Account details unavailable</small>}
              </span>
            </DropdownMenuLabel>
            {settings && (
              <DropdownMenuItem asChild data-testid={`${testId}-account`}>
                <Link href={settings.href} prefetch={false}>
                  <Settings />
                  {labels?.account ?? 'Settings'}
                  <ArrowUpRight className={styles.end} />
                </Link>
              </DropdownMenuItem>
            )}
            {teams && (
              <DropdownMenuItem asChild data-testid={`${testId}-billing`}>
                <Link
                  href={{
                    pathname: teams.href,
                    query: org ? { section: 'billing', org } : { section: 'billing' },
                  }}
                  prefetch={false}
                >
                  <CreditCard />
                  {labels?.billing ?? 'Team billing'}
                  <ArrowUpRight className={styles.end} />
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid={`${testId}-logout`}
              disabled={!onLogout}
              onSelect={onLogout}
            >
              <LogOut />
              {labels?.logOut ?? 'Log out'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }
);
UserMenu.displayName = 'UserMenu';
export { UserMenu };
export default UserMenu;
