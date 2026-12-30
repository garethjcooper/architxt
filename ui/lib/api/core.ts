/**
 * HTTP API Client for architxt Backend
 * 
 * 100% decoupled - only HTTP calls to Express backend
 */


export const API_URL = '/api/v1';  // Relative - uses Next.js rewrite to backend

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function fetchApi<T>(
  endpoint: string,
  options: RequestInit = {},
  fetchOptions?: { timeoutMs?: number }
): Promise<T> {
  const url = `${API_URL}${endpoint}`;
  
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  if (fetchOptions?.timeoutMs && fetchOptions.timeoutMs > 0) {
    timeoutId = setTimeout(() => controller.abort(), fetchOptions.timeoutMs);
  }

  const response = await fetch(url, {
    ...options,
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
    },
  }).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const data = await response.text().then((text) => {
    try {
      return text ? JSON.parse(text) : null;
    } catch (err) {
      throw new ApiError(
        `Invalid JSON response from ${endpoint}: ${(err as Error).message}. Body: ${text.slice(0, 200)}`,
        response.status,
        'INVALID_JSON'
      );
    }
  });

  if (!response.ok) {
    throw new ApiError(
      data?.error || `Request failed: ${response.statusText}`,
      response.status,
      data?.code || 'UNKNOWN_ERROR'
    );
  }

  if (data === null || data === undefined) {
    throw new ApiError(
      `Empty response from ${endpoint}`,
      response.status,
      'EMPTY_RESPONSE'
    );
  }

  return data as T;
}

// Documents API
