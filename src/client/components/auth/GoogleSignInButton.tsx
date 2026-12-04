import { useEffect, useState } from 'react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { useAuthStore } from '../../stores/authStore';
import { useIntentStore } from '../../stores/intentStore';
import { useToastStore } from '../../stores/toastStore';
import type { AuthUser, SafeReturnRoute } from '../../../shared/types';

interface GoogleSignInButtonProps {
  returnRoute?: SafeReturnRoute;
  label?: string;
  onSuccess?: (result: {
    user: AuthUser;
    intentId: string | null;
    returnRoute: SafeReturnRoute;
    isNewAccount: boolean;
    linkedExistingAccount: boolean;
  }) => void;
  onError?: (message: string) => void;
}

export function GoogleSignInButton({
  returnRoute = 'home',
  label = 'Continue with Google',
  onSuccess,
  onError,
}: GoogleSignInButtonProps) {
  const [loading, setLoading] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const setSession = useAuthStore((s) => s.setSession);
  const pendingMeta = useIntentStore((s) => s.pendingMeta);
  const pushToast = useToastStore((s) => s.pushToast);

  useEffect(() => {
    let active = true;
    apiFetch<{ configured: boolean; missing?: string[] }>('/api/auth/google/status')
      .then((res) => {
        if (!active) return;
        setConfigured(res.configured);
        if (!res.configured) {
          setStatusNotice(
            'Google Sign-In is disabled until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set on the server.',
          );
        }
      })
      .catch(() => {
        if (active) setConfigured(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      const origin = event.origin;
      if (
        origin !== window.location.origin &&
        !origin.endsWith('.run.app') &&
        !origin.endsWith('.vercel.app') &&
        !origin.includes('localhost') &&
        !origin.includes('127.0.0.1')
      ) {
        return;
      }

      const payload = event.data as
        | {
            type?: string;
            code?: string;
            intentId?: string | null;
            returnRoute?: SafeReturnRoute;
            message?: string;
          }
        | undefined;
      if (!payload?.type?.startsWith('NITOSI_GOOGLE_AUTH_')) return;

      if (payload.type === 'NITOSI_GOOGLE_AUTH_CANCELLED') {
        setLoading(false);
        pushToast({
          title: 'Google sign-in cancelled',
          detail: payload.message || 'Your selection is still right here.',
        });
        return;
      }

      if (payload.type === 'NITOSI_GOOGLE_AUTH_ERROR') {
        setLoading(false);
        const msg = payload.message || 'Google sign-in could not complete.';
        onError?.(msg);
        pushToast({ title: 'Google sign-in unavailable', detail: msg, tone: 'error' });
        return;
      }

      if (payload.type === 'NITOSI_GOOGLE_AUTH_SUCCESS' && payload.code) {
        setLoading(true);
        try {
          const data = await apiFetch<{
            token: string;
            user: AuthUser;
            intentId: string | null;
            returnRoute: SafeReturnRoute;
            isNewAccount: boolean;
            linkedExistingAccount: boolean;
          }>('/api/auth/google/exchange', {
            method: 'POST',
            body: JSON.stringify({ code: payload.code }),
          });
          setSession(data.token, data.user);
          pushToast({
            title: data.linkedExistingAccount
              ? `Signed in & linked Google to ${data.user.fullName}`
              : `Signed in as ${data.user.fullName}`,
            tone: 'success',
          });
          onSuccess?.(data);
        } catch (err) {
          const msg = err instanceof ApiClientError ? err.message : 'Unable to verify Google sign-in.';
          onError?.(msg);
          pushToast({ title: 'Google sign-in failed', detail: msg, tone: 'error' });
        } finally {
          setLoading(false);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onError, onSuccess, pushToast, setSession]);

  const handleClick = async () => {
    if (configured === false) {
      const msg =
        statusNotice ||
        'Google Sign-In needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET configured in server environment settings.';
      onError?.(msg);
      pushToast({ title: 'Google Sign-In not configured yet', detail: msg, tone: 'error' });
      return;
    }

    setLoading(true);
    try {
      const isTopLevelWindow = window.self === window.top;
      const isSmallScreen = typeof window !== 'undefined' && window.innerWidth < 640;
      const preferRedirect = isTopLevelWindow && isSmallScreen;

      const qs = new URLSearchParams({
        returnRoute: pendingMeta?.returnRoute || returnRoute,
        flowMode: preferRedirect ? 'redirect' : 'popup',
      });
      if (pendingMeta?.intentId) {
        qs.set('intentId', pendingMeta.intentId);
      }

      const { url } = await apiFetch<{ url: string; state: string }>(`/api/auth/google/url?${qs.toString()}`);

      if (preferRedirect) {
        window.location.assign(url);
        return;
      }

      const width = 520;
      const height = 640;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

      const popup = window.open(
        url,
        'nitosi_google_oauth',
        `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no`,
      );

      if (!popup) {
        if (isTopLevelWindow) {
          window.location.assign(url);
          return;
        }
        setLoading(false);
        const msg = 'Popup was blocked by your browser. Please allow popups for this site and tap Continue with Google again.';
        onError?.(msg);
        pushToast({ title: 'Allow popup to continue with Google', detail: msg, tone: 'error' });
        return;
      }

      // Reset loading if user closes popup manually without completing flow
      const pollClosed = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(pollClosed);
          setLoading((curr) => (curr ? false : curr));
        }
      }, 600);
    } catch (err) {
      setLoading(false);
      const msg = err instanceof ApiClientError ? err.message : 'Unable to start Google Sign-In.';
      onError?.(msg);
      pushToast({ title: 'Google Sign-In unavailable', detail: msg, tone: 'error' });
    }
  };

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={handleClick}
        disabled={loading}
        aria-label={label}
        className="w-full min-h-[46px] inline-flex items-center justify-center gap-3 border border-[#22221F]/25 bg-white px-4 py-2.5 text-sm font-medium text-[#22221F] shadow-2xs hover:bg-[#F5F2EA] hover:border-[#22221F]/45 disabled:opacity-55 transition-colors cursor-pointer"
      >
        <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="#4285F4"
            d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
          />
          <path
            fill="#34A853"
            d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
          />
          <path
            fill="#FBBC05"
            d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
          />
          <path
            fill="#EA4335"
            d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
          />
        </svg>
        <span>{loading ? 'Connecting to Google...' : label}</span>
      </button>
      {configured === false && statusNotice && (
        <p className="text-[11px] leading-snug text-[#45443F] text-center">{statusNotice}</p>
      )}
    </div>
  );
}
