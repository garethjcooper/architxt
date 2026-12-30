/** HTTP API client — domain module. Public surface via ./client.ts (barrel). */

import { fetchApi } from './core';


// Health check
export const healthApi = {
  check: () => 
    fetchApi<{ status: string; timestamp: string }>('/health'),
};

// Monitoring overview
