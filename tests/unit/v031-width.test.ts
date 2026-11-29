import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToString } from 'ink';
import { emptySnapshot } from '../../src/tui/data/queries.js';
import { computeLayout } from '../../src/tui/lib/layout.js';
import { Timeline } from '../../src/tui/views/Timeline.js';
import { Search } from '../../src/tui/views/Search.js';
import { Overview } from '../../src/tui/views/Overview.js';
import { Projects } from '../../src/tui/views/Projects.js';

const WIDTHS = [180, 150, 120, 96, 90, 70];

function assertFits(output: string, width: number): void {
  for (const line of output.split('\n')) {
    expect(line.length).toBeLessThanOrEqual(width);
  }
}

function snapshotWithEvents() {
  const snapshot = emptySnapshot();
  snapshot.events = [
    {
      id: 'evt:rev:9001', type: 'pr_review', occurredAt: '2026-11-29T10:00:00.000Z',
      projectId: null, projectName: null, repositoryId: null,
      repositoryName: 'traceroot-ai/traceroot', branch: 'docs/3312-mermaid-flagship-examples',
      commitId: null, prId: '3411', sessionId: null, source: 'github',
      association: 'verified', confidence: 1, syncStatus: 'fresh',
      reviewState: 'COMMENTED', prNumber: '3411',
    },
  ];
  return snapshot;
}

describe('v0.3.1 terminal width stability', () => {
  for (const width of WIDTHS) {
    it(`renders core views without overflow at ${width} columns`, () => {
      const layout = computeLayout(width, 30);
      const snapshot = snapshotWithEvents();
      const timeline = renderToString(
        React.createElement(Timeline, {
          data: snapshot, layout, cursor: 0, timelineFilter: 0, query: '', searchFocused: false,
        }),
        { columns: width },
      );
      assertFits(timeline, width);
      expect(timeline).toContain('COMMENTED');

      const search = renderToString(
        React.createElement(Search, {
          layout, cursor: 0, query: 'auth', results: [], searchFocused: false, status: 'ready',
        }),
        { columns: width },
      );
      assertFits(search, width);

      const overview = renderToString(
        React.createElement(Overview, { data: snapshot, layout }),
        { columns: width },
      );
      assertFits(overview, width);

      const projects = renderToString(
        React.createElement(Projects, {
          data: snapshot, layout, cursor: 0, filterIndex: 0, query: '', searchFocused: false,
        }),
        { columns: width },
      );
      assertFits(projects, width);
    });
  }
});
