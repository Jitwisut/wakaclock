'use client';

import Link from 'next/link';

import { AnalyticsFrame } from '@/components/wakaclock/analytics/analytics-frame';
import { TimeBar, TimeView } from '@/components/wakaclock/analytics/analytics-time-visuals';
import visual from '@/components/wakaclock/analytics/analytics-time-visuals.module.css';
import { MetricStrip, Widget } from '@/components/wakaclock/workspace';
import { formatDurationShort } from '@/lib/wakaclock/format';

export default function AnalyticsProjectsPage() {
  return (
    <AnalyticsFrame
      description="Rank projects with the same filters and canonical duration as Timeline and Heatmap, then open one to drill in."
      title="Project Analytics"
    >
      {({ data, href }) => {
        const { projects } = data.breakdowns;
        const total = data.summary.total_seconds;
        const leader = projects[0];
        return (
          <div className="flex flex-col gap-5">
            <MetricStrip
              aria-label="Project summary"
              metrics={[
                { label: 'Projects', value: projects.length.toLocaleString() },
                { label: 'Filtered time', value: formatDurationShort(total) },
                {
                  label: 'Most time',
                  value: <span className="truncate text-base">{leader?.name ?? '—'}</span>,
                  hint: leader ? formatDurationShort(leader.total_seconds) : undefined,
                },
              ]}
            />
            <Widget description="Open a project to explore its activity." title="Projects">
              {projects.length === 0 ? (
                <p className="text-muted-foreground py-8 text-center text-sm">
                  No stable projects match the current filters.
                </p>
              ) : (
                <TimeView label="Share of filtered time">
                  <ol aria-label="Projects by time" className="-mx-2 flex flex-col">
                    {projects.map((project, index) => {
                      const percentage = total > 0 ? (project.total_seconds * 100) / total : 0;
                      return (
                        <li className="border-t first:border-t-0" key={project.key}>
                          <Link
                            className="hover:bg-accent block rounded-md px-2 py-3 text-sm"
                            href={href(`/dashboard/wakaclock/analytics/projects/${project.key}`, {
                              projectId: project.key,
                            })}
                          >
                            <span className="flex flex-wrap items-center gap-3">
                              <span className="text-muted-foreground tabular-nums">
                                {index + 1}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {project.name}
                              </span>
                              <span className={visual.detail}>
                                {formatDurationShort(project.total_seconds)} ·{' '}
                                {percentage.toFixed(1)}%
                              </span>
                            </span>
                            <TimeBar total={total} value={project.total_seconds} />
                          </Link>
                        </li>
                      );
                    })}
                  </ol>
                </TimeView>
              )}
            </Widget>
          </div>
        );
      }}
    </AnalyticsFrame>
  );
}
