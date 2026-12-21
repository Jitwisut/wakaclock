'use client';

import * as React from 'react';

import { Palette, Settings } from 'lucide-react';

import { useThemeConfig } from '@/components/active-theme';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useIsMobile } from '@/hooks/use-mobile';
import { THEMES } from '@/lib/themes';

import { ColorModeSelector, type ColorModeSelectorLabels } from './color-mode-selector';
import { ContentLayoutSelector, type ContentLayoutSelectorLabels } from './content-layout-selector';
import styles from './customizer.module.css';
import { PresetSelector } from './preset-selector';
import { ThemeRadiusSelector } from './radius-selector';
import { ResetThemeButton } from './reset-theme';
import { ThemeScaleSelector } from './scale-selector';
import { SidebarModeSelector } from './sidebar-mode-selector';

/** Labels configuration for ThemeCustomizerPanel component */
export type ThemeCustomizerPanelLabels = {
  /** Labels for color mode selector */
  colorModeSelector?: ColorModeSelectorLabels;
  /** Labels for content layout selector */
  contentLayoutSelector?: ContentLayoutSelectorLabels;
  /** Aria label for trigger button */
  triggerAriaLabel?: string;
};

/**
 * ThemeCustomizerPanel component props
 *
 * @description Props for the theme customizer dropdown panel.
 */
export type ThemeCustomizerPanelProps = {
  /** Whether the panel is open by default */
  defaultOpen?: boolean;
  /** Custom labels for the component */
  labels?: ThemeCustomizerPanelLabels;
  /** Callback when panel open state changes */
  onOpenChange?: (open: boolean) => void;
  /** Controlled open state */
  open?: boolean;
  /**
   * Custom test ID for testing
   * @default 'theme-customizer-panel'
   */
  testId?: string;
};

function ThemePreview() {
  const { theme } = useThemeConfig();
  const preset = THEMES.find((item) => item.value === theme.preset);
  return (
    <div className={styles.preview} data-testid="theme-preview">
      <div>
        <span className={styles.eyebrow}>
          <Palette aria-hidden size={15} />
          Appearance
        </span>
        <strong>{preset?.name ?? theme.preset}</strong>
      </div>
      <div
        aria-hidden
        className={styles.sample}
        data-density={theme.scale}
        data-layout={theme.contentLayout}
      >
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

/**
 * ThemeCustomizerPanel component - Theme customization popover
 *
 * @description
 * A dropdown panel containing all theme customization controls
 * including presets, scale, radius, color mode, layout, and sidebar mode.
 *
 * ## Features
 * - **Theme Presets**: Color scheme selection
 * - **Scale Selector**: UI density control
 * - **Radius Selector**: Border radius options
 * - **Color Mode**: Light/dark toggle
 * - **Content Layout**: Layout variations
 * - **Sidebar Mode**: Sidebar display options
 * - **Reset Button**: Restore defaults
 *
 * ## Use Cases
 * - User preference settings
 * - Dashboard customization
 * - Theme preview interfaces
 *
 * @example
 * ```tsx
 * <ThemeCustomizerPanel
 *   labels={{ triggerAriaLabel: 'Open settings' }}
 * />
 * ```
 */
const ThemeCustomizerPanel = React.forwardRef<HTMLDivElement, ThemeCustomizerPanelProps>(
  ({ labels, defaultOpen, open, onOpenChange, testId = 'theme-customizer-panel' }, ref) => {
    const isMobile = useIsMobile();
    const triggerAriaLabel = labels?.triggerAriaLabel ?? 'Theme customizer';

    return (
      <div data-slot="theme-customizer-panel" data-testid={testId} ref={ref}>
        <Popover defaultOpen={defaultOpen} onOpenChange={onOpenChange} open={open}>
          <PopoverTrigger asChild>
            <Button
              aria-label={triggerAriaLabel}
              data-testid="theme-customizer-panel-trigger"
              size="icon"
              variant="ghost"
            >
              <Settings aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align={isMobile ? 'center' : 'end'}
            aria-label={triggerAriaLabel}
            className={styles.panel}
            collisionPadding={10}
            data-testid="theme-customizer-panel-menu"
            sideOffset={8}
          >
            <ThemePreview />
            <div className={styles.controls} data-testid="theme-customizer-panel-controls">
              <PresetSelector />
              <ColorModeSelector labels={labels?.colorModeSelector} />
              <ThemeScaleSelector />
              <ThemeRadiusSelector />
              <ContentLayoutSelector labels={labels?.contentLayoutSelector} />
              <SidebarModeSelector />
            </div>
            <ResetThemeButton />
          </PopoverContent>
        </Popover>
      </div>
    );
  }
);

ThemeCustomizerPanel.displayName = 'ThemeCustomizerPanel';

export { ThemeCustomizerPanel };
