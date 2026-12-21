'use client';

import { useQuery } from '@tanstack/react-query';

import { getCurrentUser } from '@/lib/wakaclock/endpoints';
import { wakaclockKeys } from '@/lib/wakaclock/query-keys';
import { useWakaclockUserStore } from '@/lib/wakaclock/user-store';

// SubscriptionBadge owns the request. Observe only this session's cache entry.
export function useHeaderAccount() {
  const userId = useWakaclockUserStore((s) => s.userId);
  const username = useWakaclockUserStore((s) => s.username);
  const current = useQuery({
    queryKey: wakaclockKeys.currentUser(userId ?? 'none'),
    queryFn: () => getCurrentUser(userId ?? ''),
    enabled: false,
  });
  const user =
    userId && current.isSuccess && current.data?.data?.id === userId
      ? current.data.data
      : undefined;
  return {
    userId,
    user,
    name: user?.username || username || '',
    failed: current.isError || (current.isSuccess && !user),
  };
}
