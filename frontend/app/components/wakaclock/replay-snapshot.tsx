import type { ReplaySnapshot } from '@/lib/wakaclock/project-intelligence';

const categoryLabels = {
  other: 'Other recorded operation',
  unattributed_agent: 'Unattributed AI operation',
  verified_agent: 'Verified AI operation',
};

export function ReplaySnapshotList({ snapshot }: { snapshot: ReplaySnapshot }) {
  if (!snapshot.events.length) return <p>No recorded operations.</p>;
  return (
    <ol aria-label="Recorded operations" className="divide-y">
      {snapshot.events.map(({ category, day_offset }, index) => (
        <li className="flex justify-between gap-3 py-2 text-sm" key={index}>
          <span>{categoryLabels[category]}</span>
          <span>Day {day_offset + 1}</span>
        </li>
      ))}
    </ol>
  );
}
