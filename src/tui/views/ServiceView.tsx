/** Generic service-backed view: loads bounded data off the render path. */

import React, { useEffect, useState } from 'react';
import { Text } from 'ink';
import { withServices, type ServiceContext } from '../../services/context.js';
import { Panel } from '../components/Panel.js';
import type { Layout } from '../lib/layout.js';
import { truncate } from '../lib/search.js';

export interface ServiceViewProps {
  title: string;
  subtitle?: string;
  layout: Layout;
  load: (context: ServiceContext) => Promise<string[]> | string[];
  refreshToken?: number;
}

export function ServiceView({ title, subtitle, layout, load, refreshToken = 0 }: ServiceViewProps): React.JSX.Element {
  const [lines, setLines] = useState<string[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    const timer = setTimeout(() => {
      withServices(async (context) => {
        try {
          const next = await load(context);
          if (!cancelled) {
            setLines(Array.isArray(next) ? next : []);
            setStatus('ready');
          }
        } catch (cause) {
          if (!cancelled) {
            setError(String(cause));
            setStatus('error');
          }
        }
      }).catch((cause) => {
        if (!cancelled) {
          setError(String(cause));
          setStatus('error');
        }
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load, refreshToken]);

  const visible = status === 'loading'
    ? ['Loading service data…']
    : status === 'error'
      ? [`Unable to load: ${error}`, 'Run `dejavu doctor` for diagnostics.']
      : lines.length === 0
        ? ['No data available in this view.', 'Run `dejavu init` and `dejavu sync` to collect activity, or `dejavu briefing` from the CLI.']
        : lines;

  return (
    <Panel title={title} subtitle={subtitle} width={layout.contentWidth} height={layout.contentHeight}>
      {visible.slice(0, Math.max(1, layout.contentHeight - 2)).map((line, index) => (
        <Text key={index} color={status === 'error' ? 'red' : undefined} wrap="truncate-end">
          {truncate(line, Math.max(10, layout.contentWidth - 3))}
        </Text>
      ))}
    </Panel>
  );
}
