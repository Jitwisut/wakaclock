'use client';

import * as React from 'react';

import { Search, Trophy, Users } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { LeaderboardMember } from '@/lib/wakaclock/types';

import styles from './leaderboard-visuals.module.css';

// The current members endpoint only supplies identity and join date.
// Never infer a rank from array order, membership age, or a missing score.
type Member = { rank?: null | number; score?: null | number } & LeaderboardMember;
type Standing = { rank: number; score: number } & Member;

function hasStanding(member: Member): member is Standing {
  return (
    typeof member.rank === 'number' &&
    Number.isSafeInteger(member.rank) &&
    member.rank > 0 &&
    typeof member.score === 'number' &&
    Number.isFinite(member.score) &&
    member.score >= 0
  );
}

const monthLabel = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const dateLabel = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const pageSize = 8;

function prepareBoard(members: Member[]) {
  const ranked = members.filter(hasStanding).sort((a, b) => a.rank - b.rank);
  const max = ranked.reduce((peak, m) => Math.max(peak, m.score), 0);
  const months = new Map<string, number>();
  const rows = members.map((member) => {
    const date = new Date(member.joined_at);
    const valid = Number.isFinite(date.getTime());
    const month = valid ? date.toISOString().slice(0, 7) : '';
    if (month) months.set(month, (months.get(month) ?? 0) + 1);
    return {
      member,
      month,
      date: valid ? dateLabel.format(date) : 'Date unavailable',
      name: member.username.toLowerCase(),
    };
  });
  const recent = [...months.keys()].sort().slice(-6);
  const peak = Math.max(1, ...recent.map((key) => months.get(key) ?? 0));
  return {
    rows,
    ranked,
    max,
    months: recent.map((key) => ({
      key,
      label: monthLabel.format(new Date(`${key}-01T00:00:00Z`)),
      count: months.get(key) ?? 0,
    })),
    peak,
  };
}

const Standings = React.memo(function RankingChart({
  ranked,
  max,
}: {
  max: number;
  ranked: Standing[];
}) {
  const [limit, setLimit] = React.useState(3);
  if (ranked.length === 0) {
    return (
      <p className={styles.notice}>
        <Trophy aria-hidden size={17} />
        Rankings unavailable. No scores to display.
      </p>
    );
  }
  return (
    <section aria-label="Rankings" className={styles.standings}>
      <h3>
        <Trophy aria-hidden size={17} />
        Rankings
      </h3>
      <p>Reported scores · bars relative to the highest score</p>
      <ol>
        {ranked.slice(0, limit).map((m) => (
          <li data-rank={m.rank} key={m.user_id}>
            <strong>#{m.rank}</strong>
            <span>{m.username}</span>
            <b>{m.score}</b>
            <div aria-hidden className={styles.track}>
              <i style={{ width: `${max ? (m.score / max) * 100 : 0}%` }} />
            </div>
          </li>
        ))}
      </ol>
      {ranked.length > 3 && (
        <Button
          aria-expanded={limit > 3}
          onClick={() => setLimit(limit >= ranked.length ? 3 : limit + 20)}
          type="button"
          variant="outline"
        >
          {limit >= ranked.length ? 'Show top three entries' : 'Show more scores'}
        </Button>
      )}
    </section>
  );
});

export function BoardMembers({
  members,
  ownerId,
  viewerId,
  onRemove,
  removing,
}: {
  members: Member[];
  onRemove: (id: string) => void;
  ownerId: null | string;
  removing: boolean;
  viewerId: string;
}) {
  const { rows, ranked, max, months, peak } = React.useMemo(() => prepareBoard(members), [members]);
  const [search, setSearch] = React.useState('');
  const [month, setMonth] = React.useState('');
  const [page, setPage] = React.useState(0);
  const selected = months.find((m) => m.key === month);
  const term = search.trim().toLowerCase();
  const filtered = React.useMemo(
    () =>
      rows.filter((row) => (!selected || row.month === selected.key) && row.name.includes(term)),
    [rows, selected, term]
  );
  const pages = Math.ceil(filtered.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const clear = () => {
    setMonth('');
    setSearch('');
    setPage(0);
  };
  return (
    <div className={styles.body}>
      <Standings max={max} ranked={ranked} />
      <section aria-label="Membership" className={styles.chart}>
        <h3>
          <Users aria-hidden size={17} />
          {members.length.toLocaleString('en-US')} {members.length === 1 ? 'member' : 'members'}
        </h3>
        {months.length > 0 && (
          <>
            <p>Current members by join month · UTC</p>
            <div className={styles.months}>
              {months.map((m) => (
                <button
                  aria-pressed={selected?.key === m.key}
                  key={m.key}
                  onClick={() => {
                    setMonth(selected === m ? '' : m.key);
                    setPage(0);
                  }}
                  type="button"
                >
                  <span>{m.label}</span>
                  <span aria-hidden className={styles.track}>
                    <i style={{ width: `${(m.count / peak) * 100}%` }} />
                  </span>
                  <b>{m.count}</b>
                </button>
              ))}
            </div>
            <p>
              Select a month to filter members.
              {months.length === 6 ? ' Latest six months with joins shown.' : ''}
            </p>
          </>
        )}
      </section>
      <div className={styles.tools}>
        <div>
          <Search aria-hidden size={16} />
          <Input
            aria-label="Search members"
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
            placeholder="Search members"
            type="search"
            value={search}
          />
        </div>
        {(search || selected) && (
          <Button onClick={clear} type="button" variant="outline">
            Clear
          </Button>
        )}
      </div>
      <p className={styles.caption} role="status">
        {filtered.length > 0
          ? `${filtered.length} matching · Earliest joined first`
          : 'No matching members'}
        {selected && ` · ${selected.label}`}
      </p>
      <ul aria-label="Members" className={styles.members}>
        {filtered.slice(current * pageSize, (current + 1) * pageSize).map(({ member, date }) => (
          <li key={member.user_id}>
            <span aria-hidden className={styles.avatar}>
              {[...member.username][0]?.toUpperCase()}
            </span>
            <div>
              <strong>{member.username}</strong>
              <small>
                {member.user_id === viewerId && 'You · '}
                {member.user_id === ownerId && 'Owner · '}
                {date}
              </small>
            </div>
            {member.user_id !== ownerId && (
              <Button
                aria-description={member.username}
                disabled={removing}
                onClick={() => onRemove(member.user_id)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
      {pages > 1 && (
        <div className={styles.pages}>
          <Button
            disabled={!current}
            onClick={() => setPage(current - 1)}
            type="button"
            variant="outline"
          >
            Previous
          </Button>
          <span>
            {current + 1} / {pages}
          </span>
          <Button
            disabled={current + 1 === pages}
            onClick={() => setPage(current + 1)}
            type="button"
            variant="outline"
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
