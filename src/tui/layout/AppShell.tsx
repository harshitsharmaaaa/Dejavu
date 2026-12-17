import React from 'react';
import { Box } from 'ink';
import { palette } from '../theme.js';
import type { Layout } from '../lib/layout.js';
import type { DashboardSnapshot, DetailData, ViewId } from '../types.js';
import type { Overlay } from '../lib/navigation.js';
import { Header } from './Header.js';
import { MiniNav, Sidebar } from './Sidebar.js';
import { StatusBar } from './StatusBar.js';
import { ConfirmOverlay, DetailOverlay, HelpOverlay } from '../components/Overlays.js';
import { LoadingState } from '../components/Indicators.js';

export interface AppShellProps {
  layout: Layout;
  data: DashboardSnapshot;
  view: ViewId;
  now: Date;
  overlay: Overlay;
  detail: DetailData | null;
  detailScroll: number;
  loading?: boolean;
  children: React.ReactNode;
}

/** Persistent three-region shell. All dimensions are explicit so Ink never
 * has to guess how to distribute the fixed viewport height. */
export function AppShell({
  layout,
  data,
  view,
  now,
  overlay,
  detail,
  detailScroll,
  loading = false,
  children,
}: AppShellProps): React.JSX.Element {
  const withSidebar = layout.sidebarMode !== 'hidden';
  const navHeight = withSidebar ? 0 : 1;
  const contentHeight = layout.contentHeight - navHeight;
  const contentWidth = withSidebar ? layout.contentWidth : layout.columns;

  let overlayNode: React.ReactNode = null;
  if (loading) {
    overlayNode = <LoadingState label="Loading workspace" width={contentWidth} />;
  } else if (overlay === 'help') {
    overlayNode = <HelpOverlay width={contentWidth} height={contentHeight} />;
  } else if (overlay === 'detail' && detail) {
    overlayNode = <DetailOverlay detail={detail} scroll={detailScroll} width={contentWidth} height={contentHeight} />;
  } else if (overlay === 'confirm-pause') {
    const action = data.tracking.isPaused ? 'resume continuous tracking?' : 'pause continuous tracking?';
    overlayNode = (
      <ConfirmOverlay
        message={'Confirm: ' + action}
        detail={`This writes the local pause state used by the ${data.diagnostics.shellLabel} integration. No data is deleted.`}
        width={contentWidth}
        height={contentHeight}
      />
    );
  }

  return (
    <Box
      width={layout.columns}
      height={layout.rows}
      flexDirection="column"
      backgroundColor={palette.background}
      overflowX="hidden"
      overflowY="hidden"
    >
      <Header width={layout.columns} layout={layout} view={view} data={data} now={now} />
      {!withSidebar && <MiniNav width={contentWidth} view={view} />}
      <Box width={layout.columns} height={contentHeight} flexDirection="row">
        {withSidebar && (
          <Sidebar
            width={layout.sidebarWidth}
            height={contentHeight}
            mode={layout.sidebarMode}
            view={view}
            data={data}
          />
        )}
        <Box width={contentWidth} height={contentHeight} flexDirection="column" overflowX="hidden">
          {overlayNode ?? children}
        </Box>
      </Box>
      <StatusBar width={layout.columns} layout={layout} view={view} data={data} />
    </Box>
  );
}
