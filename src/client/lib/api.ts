import { useAuthStore } from '../stores/authStore';

export class ApiClientError extends Error {
  status: number;
  code: string;
  requestId?: string;
  meta?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    meta?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.meta = meta;
  }
}

const PUBLIC_AUTH_SUBMISSION_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/register-merchant',
  '/api/auth/verify-email-otp',
  '/api/auth/resend-verification-otp',
  '/api/auth/forgot-password/request',
  '/api/auth/forgot-password/verify',
  '/api/auth/forgot-password/reset',
  '/api/auth/admin/claim',
  '/api/auth/google/exchange',
]);

function generateClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function shouldExpireSessionOn401(path: string): boolean {
  const cleanPath = path.split('?')[0] || path;
  if (PUBLIC_AUTH_SUBMISSION_PATHS.has(cleanPath)) {
    return false;
  }
  const state = useAuthStore.getState();
  return state.authStatus === 'AUTHENTICATED' && state.user !== null;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = 25_000, ...fetchOptions } = options;
  const token = useAuthStore.getState().token;
  const headers = new Headers(fetchOptions.headers || {});
  const requestId = headers.get('X-Request-Id') || generateClientRequestId();
  headers.set('X-Request-Id', requestId);

  if (!headers.has('Content-Type') && fetchOptions.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'fetch');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  let abortController: AbortController | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let signal = fetchOptions.signal;

  if (!signal && typeof AbortController !== 'undefined' && timeoutMs > 0) {
    abortController = new AbortController();
    signal = abortController.signal;
    timerId = setTimeout(() => abortController?.abort(), timeoutMs);
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...fetchOptions,
      signal,
      credentials: 'include',
      headers,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new ApiClientError(
      0,
      isAbort ? 'TIMEOUT_ERROR' : 'NETWORK_ERROR',
      isAbort
        ? 'Request timed out. Your current session remains intact; please try again.'
        : 'Network connection error. Please check your connection and try again.',
      requestId,
    );
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }

  const responseRequestId = res.headers?.get?.('X-Request-Id') || requestId;
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const errObj = (
      data as { error?: { code?: string; message?: string; requestId?: string } & Record<string, unknown> }
    )?.error;
    const message = errObj?.message || `Request failed with status ${res.status}`;
    const errReqId = errObj?.requestId || responseRequestId;

    // Only transition active sessions to SESSION_EXPIRED when server explicitly rejects
    // an authenticated request with HTTP 401. Never clear session on 5xx, 403, or network failures.
    if (res.status === 401 && shouldExpireSessionOn401(path)) {
      useAuthStore.getState().markSessionExpired(message);
    }

    throw new ApiClientError(res.status, errObj?.code || 'REQUEST_FAILED', message, errReqId, errObj);
  }

  return data as T;
}

export function uploadBinaryWithProgress<T>(
  path: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const requestId = generateClientRequestId();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    xhr.setRequestHeader('X-Request-Id', requestId);

    const token = useAuthStore.getState().token;
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const pct = Math.min(100, Math.max(0, Math.round((event.loaded / event.total) * 100)));
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      let data: unknown = null;
      if (xhr.responseText) {
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = xhr.responseText;
        }
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(data as T);
        return;
      }

      const errObj = (data as { error?: { code?: string; message?: string; requestId?: string } })?.error;
      const message = errObj?.message || `Upload failed with status ${xhr.status}`;
      if (xhr.status === 401 && shouldExpireSessionOn401(path)) {
        useAuthStore.getState().markSessionExpired(message);
      }
      reject(
        new ApiClientError(
          xhr.status || 500,
          errObj?.code || 'UPLOAD_FAILED',
          message,
          errObj?.requestId || requestId,
        ),
      );
    };

    xhr.onerror = () => {
      reject(
        new ApiClientError(
          0,
          'NETWORK_ERROR',
          'Network error while uploading photograph. Please try again.',
          requestId,
        ),
      );
    };

    xhr.send(file);
  });
}
