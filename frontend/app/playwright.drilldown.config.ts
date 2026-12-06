import { defineConfig } from '@playwright/test';

import receipt from './playwright.receipt.config';

/**
 * The overview drill-down check, kept apart from the receipt release checks because it needs
 * Time Machine and Agent Universe on (`local_lab.py api --overview-links`).
 */
export default defineConfig({ ...receipt, testMatch: 'work-session-drilldown-live.spec.ts' });
