'use client';

import * as React from 'react';
import { useEffect, useState } from 'react';

import { ArrowUpRight, CommandIcon, CornerDownLeft, SearchIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { preserveAnalyticsQuery } from '@/components/layout/sidebar/nav-main';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { teamSectionGroups } from '@/components/wakaclock/team-sections';
import { useVisibleNavItems } from '@/hooks/use-visible-nav-items';

import styles from './header-tools.module.css';

/**
 * Labels for the Search component
 */
export interface SearchLabels {
  desktopInputAriaLabel?: string;
  dialogDescription?: string;
  dialogInputPlaceholder?: string;
  dialogTitle?: string;
  emptyState?: string;
  inputPlaceholder?: string;
  mobileButtonAriaLabel?: string;
}

/**
 * Search component props
 *
 * @description Props for the command palette search.
 */
export interface SearchProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Customizable labels for internationalization */
  labels?: SearchLabels;
  /**
   * Custom test ID for testing
   * @default 'header-search'
   */
  testId?: string;
}

function matchPage(value: string, search: string, keywords: string[] = []) {
  const text = [value, ...keywords].join(' ').toLowerCase();
  const query = search.toLowerCase().trim();
  if (value.toLowerCase().startsWith(query)) return 1;
  return query.split(/\s+/).every((word) => text.includes(word)) ? 0.8 : 0;
}

const Search = React.forwardRef<HTMLDivElement, SearchProps>(
  ({ labels, testId = 'header-search', ...props }, ref) => {
    const [open, setOpen] = useState(false);
    const router = useRouter();
    // Same filter the sidebar applies: a deployment that hides Goals from the nav must
    // not offer it here either.
    const visibleNavItems = useVisibleNavItems();
    const inputPlaceholder = labels?.inputPlaceholder ?? 'Search...';
    const desktopInputAriaLabel = labels?.desktopInputAriaLabel ?? inputPlaceholder;
    const mobileButtonAriaLabel = labels?.mobileButtonAriaLabel ?? inputPlaceholder;
    const dialogTitle = labels?.dialogTitle ?? 'Search dashboard';
    const dialogDescription =
      labels?.dialogDescription ??
      'Find pages and sections. Use the arrow keys and Enter to open a result.';
    const dialogInputPlaceholder = labels?.dialogInputPlaceholder ?? 'Search pages and sections…';
    const emptyState = labels?.emptyState ?? 'No results found.';

    useEffect(() => {
      const down = (e: KeyboardEvent) => {
        if (
          !e.repeat &&
          !e.isComposing &&
          e.key.toLowerCase() === 'k' &&
          (e.metaKey || e.ctrlKey)
        ) {
          e.preventDefault();
          setOpen((prev) => !prev);
        }
      };
      document.addEventListener('keydown', down);
      return () => document.removeEventListener('keydown', down);
    }, []);

    return (
      <div
        className="lg:flex-1"
        data-slot="search"
        data-testid={testId}
        ref={ref}
        role="search"
        {...props}
      >
        <button
          aria-haspopup="dialog"
          aria-label={desktopInputAriaLabel}
          className={styles.launch}
          data-testid={`${testId}-desktop-input`}
          onClick={() => setOpen(true)}
          type="button"
        >
          <SearchIcon size={16} />
          <span>{inputPlaceholder}</span>
          <kbd>
            <CommandIcon size={12} /> K
          </kbd>
        </button>
        <div className="block lg:hidden">
          <Button
            aria-label={mobileButtonAriaLabel}
            data-testid={`${testId}-mobile-trigger`}
            onClick={() => setOpen(true)}
            size="icon"
            type="button"
            variant="ghost"
          >
            <SearchIcon />
          </Button>
        </div>
        <Dialog onOpenChange={setOpen} open={open}>
          <DialogContent className={styles.palette}>
            <DialogTitle className="sr-only">{dialogTitle}</DialogTitle>
            <DialogDescription className="sr-only">{dialogDescription}</DialogDescription>
            <Command filter={matchPage} label={dialogTitle} loop>
              <CommandInput
                data-testid={`${testId}-command-input`}
                placeholder={dialogInputPlaceholder}
              />
              <CommandList>
                <CommandEmpty data-testid={`${testId}-empty`}>{emptyState}</CommandEmpty>
                {visibleNavItems.map((route) => (
                  <CommandGroup heading={route.title} key={route.title}>
                    {route.items.flatMap((item) => {
                      const teams = item.href === '/dashboard/wakaclock/teams';
                      const pages = teams
                        ? teamSectionGroups(true).flatMap((group) =>
                            group.items.map((section) => ({
                              title: section.label,
                              href: `${item.href}?section=${section.id}`,
                              keywords: section.keywords,
                            }))
                          )
                        : item.items?.map((child) => ({
                            title: child.title,
                            href: child.href,
                            keywords: [],
                          }));
                      const entries = pages?.length
                        ? pages
                        : [{ title: item.title, href: item.href, keywords: [] }];
                      return entries.map((page) => (
                        <CommandItem
                          key={page.href}
                          keywords={page.keywords}
                          onSelect={() => {
                            const { pathname, search } = window.location;
                            const org =
                              pathname === item.href && teams
                                ? new URLSearchParams(search).get('org')
                                : null;
                            const href = org
                              ? `${page.href}&org=${encodeURIComponent(org)}`
                              : preserveAnalyticsQuery(pathname, search, page.href);
                            setOpen(false);
                            router.push(href);
                          }}
                          value={pages?.length ? `${item.title} ${page.title}` : page.title}
                        >
                          {item.icon && (
                            <span className={styles.icon}>
                              <item.icon />
                            </span>
                          )}
                          <span>
                            {pages?.length && (
                              <span className={styles.parent}>{item.title} / </span>
                            )}
                            {page.title}
                          </span>
                          <ArrowUpRight className={styles.end} />
                        </CommandItem>
                      ));
                    })}
                  </CommandGroup>
                ))}
              </CommandList>
              <footer className={styles.keys}>
                <span>↑ ↓ Navigate</span>
                <span>
                  <CornerDownLeft size={13} /> Open
                </span>
                <span>Esc Close</span>
              </footer>
            </Command>
          </DialogContent>
        </Dialog>
      </div>
    );
  }
);

Search.displayName = 'Search';

export { Search };
export default Search;
