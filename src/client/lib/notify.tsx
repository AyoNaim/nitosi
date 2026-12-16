import { toast, type ExternalToast } from 'sonner';

export interface LegacyToastPayload {
  kind: 'success' | 'error' | 'info' | 'warning';
  title: string;
  detail?: string;
}

export function extractSafeErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (typeof err === 'string' && err.trim().length > 0 && !err.includes('at ') && err.length < 220) {
    return err;
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message || '').trim();
    if (msg && msg.length < 240 && !msg.includes('SyntaxError') && !msg.includes('SELECT ')) {
      return msg;
    }
  }
  return fallback;
}

export const notify = {
  success(title: string, description?: string, opts?: ExternalToast) {
    return toast.success(title, { description, ...opts });
  },
  error(title: string, description?: string, opts?: ExternalToast) {
    return toast.error(title, { description, ...opts });
  },
  info(title: string, description?: string, opts?: ExternalToast) {
    return toast.info(title, { description, ...opts });
  },
  warning(title: string, description?: string, opts?: ExternalToast) {
    return toast.warning(title, { description, ...opts });
  },
  loading(title: string, description?: string, opts?: ExternalToast) {
    return toast.loading(title, { description, ...opts });
  },
  dismiss(id?: string | number) {
    toast.dismiss(id);
  },
  promise<T>(
    promise: Promise<T>,
    messages: {
      loading: string;
      success: string | ((data: T) => string);
      error: string | ((err: unknown) => string);
    },
    opts?: ExternalToast,
  ) {
    return toast.promise(promise, {
      loading: messages.loading,
      success: messages.success,
      error: (err) =>
        typeof messages.error === 'function'
          ? messages.error(err)
          : extractSafeErrorMessage(err, messages.error),
      ...opts,
    });
  },
  fromPayload(payload: LegacyToastPayload) {
    if (payload.kind === 'error') {
      return toast.error(payload.title, { description: payload.detail });
    }
    if (payload.kind === 'warning') {
      return toast.warning(payload.title, { description: payload.detail });
    }
    if (payload.kind === 'info') {
      return toast.info(payload.title, { description: payload.detail });
    }
    return toast.success(payload.title, { description: payload.detail });
  },
};
