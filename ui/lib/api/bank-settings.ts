/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';
import type { BankSettings } from '../types';


// Bank Settings API — Architxt master defaults
export const bankSettingsApi = {
  get: () => fetchApi<{ settings: BankSettings; defaults: BankSettings }>('/bank-settings'),

  update: (settings: BankSettings) =>
    fetchApi<{ success: boolean; settings: BankSettings }>('/bank-settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  reset: () =>
    fetchApi<{ success: boolean; settings: BankSettings; defaults: BankSettings }>('/bank-settings', { method: 'DELETE' }),
};

/**
 * Canonical graph node shape. This is the single source of truth for every
 * node that crosses an API boundary or is rendered on a graph canvas.
 * Render-only state (positions, computed color) is stored here too so layout
 * and persistence stay portable across pages.
 */
