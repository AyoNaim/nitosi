import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, MailCheck, RefreshCw } from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { notify } from '../../lib/notify';
import type { AuthUser, UserRole } from '../../../shared/types';
import { InputOTP } from '../ui/InputOtp';

interface EmailOtpVerificationCardProps {
  email: string;
  roleLabel?: string;
  initialCooldownSeconds?: number;
  onVerified: (data: { token: string; user: AuthUser }) => void;
  onBack: () => void;
}

export function EmailOtpVerificationCard({
  email,
  roleLabel,
  initialCooldownSeconds = 45,
  onVerified,
  onBack,
}: EmailOtpVerificationCardProps) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(initialCooldownSeconds);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  const submitOtp = async (otpValue: string) => {
    const clean = otpValue.replace(/\D/g, '');
    if (clean.length !== 6) {
      setError('Enter the complete 6-digit verification code sent to your email.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/verify-email-otp', {
        method: 'POST',
        body: JSON.stringify({ email, code: clean }),
      });
      onVerified(res);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Verification failed. Please check the code.';
      setError(msg);
      if (err instanceof ApiClientError && err.meta && typeof err.meta.retryAfterSeconds === 'number') {
        setCooldown(err.meta.retryAfterSeconds);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || resending) return;
    setError(null);
    setResending(true);
    try {
      const res = await apiFetch<{ ok: boolean; resendCooldownSeconds?: number; message?: string }>(
        '/api/auth/resend-verification-otp',
        {
          method: 'POST',
          body: JSON.stringify({ email }),
        },
      );
      setCooldown(res.resendCooldownSeconds ?? 45);
      setCode('');
      notify.info('Verification code resent', res.message || `Check ${email} for your new 6-digit code.`);
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to resend code right now.';
      setError(msg);
      if (err instanceof ApiClientError && err.meta && typeof err.meta.retryAfterSeconds === 'number') {
        setCooldown(err.meta.retryAfterSeconds);
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 space-y-2">
        <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#2C4A2B]">
          <MailCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Verify your email address</span>
        </div>
        <p className="text-xs text-[#45443F] leading-relaxed">
          We sent a 6-digit confirmation code to <strong className="text-[#22221F] font-mono">{email}</strong>
          {roleLabel ? ` for your ${roleLabel}` : ''}. Enter or paste the code below - it expires in 10 minutes.
        </p>
      </div>

      {error && (
        <div role="alert" className="border border-[#8B2E2E]/35 bg-[#8B2E2E]/8 px-3.5 py-2.5 text-xs text-[#8B2E2E]">
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitOtp(code);
        }}
        className="space-y-4"
      >
        <div className="py-2">
          <InputOTP
            value={code}
            onChange={(val) => {
              setCode(val);
              if (error) setError(null);
            }}
            onComplete={(val) => {
              void submitOtp(val);
            }}
            disabled={loading}
            aria-invalid={Boolean(error)}
          />
        </div>

        <button
          type="submit"
          disabled={loading || code.length < 6}
          className="w-full min-h-[44px] bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 transition-colors cursor-pointer"
        >
          {loading ? 'Verifying code...' : 'Verify & Activate Account'}
        </button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#22221F]/12 pt-3 text-xs">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-[#45443F] hover:text-[#22221F] cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back</span>
        </button>

        <button
          type="button"
          disabled={cooldown > 0 || resending}
          onClick={() => void handleResend()}
          className="inline-flex items-center gap-1.5 font-medium text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] disabled:opacity-50 disabled:no-underline cursor-pointer"
        >
          <RefreshCw className={`h-3 w-3 ${resending ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>
            {resending
              ? 'Sending...'
              : cooldown > 0
                ? `Resend code in ${cooldown}s`
                : 'Resend 6-digit code'}
          </span>
        </button>
      </div>
    </div>
  );
}

interface PasswordResetFlowProps {
  initialEmail?: string;
  accountHint?: UserRole | 'ADMIN' | 'GENERAL';
  onBackToLogin: (email?: string) => void;
}

type ResetStep = 'EMAIL' | 'OTP' | 'NEW_PASSWORD' | 'DONE';

export function PasswordResetFlow({
  initialEmail = '',
  accountHint = 'GENERAL',
  onBackToLogin,
}: PasswordResetFlowProps) {
  const [step, setStep] = useState<ResetStep>('EMAIL');
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  const requestResetOtp = async (targetEmail: string) => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        resendCooldownSeconds?: number;
        message: string;
      }>('/api/auth/forgot-password/request', {
        method: 'POST',
        body: JSON.stringify({ email: targetEmail.trim() }),
      });
      setNotice(res.message);
      setCooldown(res.resendCooldownSeconds ?? 45);
      setStep('OTP');
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to send reset code right now.';
      setError(msg);
      if (err instanceof ApiClientError && err.meta && typeof err.meta.retryAfterSeconds === 'number') {
        setCooldown(err.meta.retryAfterSeconds);
      }
    } finally {
      setLoading(false);
    }
  };

  const verifyResetOtp = async (otpValue: string) => {
    const clean = otpValue.replace(/\D/g, '');
    if (clean.length !== 6) {
      setError('Enter the 6-digit reset code from your email.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await apiFetch<{ valid: boolean }>('/api/auth/forgot-password/verify', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), code: clean }),
      });
      setCode(clean);
      setStep('NEW_PASSWORD');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Invalid or expired code.');
    } finally {
      setLoading(false);
    }
  };

  const submitNewPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match. Please re-enter them carefully.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/auth/forgot-password/reset', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim(),
          code,
          newPassword,
        }),
      });
      setNotice(res.message);
      setStep('DONE');
      notify.success('Password updated', 'You can now sign in with your new password.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update password.');
    } finally {
      setLoading(false);
    }
  };

  const passwordStrengthLabel =
    newPassword.length === 0
      ? null
      : newPassword.length < 8
        ? 'Too short (min. 8 characters)'
        : newPassword.length >= 12 && /[0-9]/.test(newPassword)
          ? 'Strong password'
          : 'Acceptable - adding numbers or extra length improves security';

  return (
    <div className="space-y-4">
      <div className="border-b border-[#22221F]/10 pb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />
          <h3 className="font-editorial text-xl text-[#22221F]">
            {step === 'DONE' ? 'Password updated' : 'Reset your password'}
          </h3>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-wider text-[#45443F]">
          {step === 'EMAIL'
            ? 'Step 1 of 3'
            : step === 'OTP'
              ? 'Step 2 of 3'
              : step === 'NEW_PASSWORD'
                ? 'Step 3 of 3'
                : 'Complete'}
        </span>
      </div>

      {error && (
        <div role="alert" className="border border-[#8B2E2E]/35 bg-[#8B2E2E]/8 px-3.5 py-2.5 text-xs text-[#8B2E2E]">
          {error}
        </div>
      )}

      {step === 'EMAIL' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void requestResetOtp(email);
          }}
          className="space-y-4"
        >
          <p className="text-xs text-[#45443F] leading-relaxed">
            {accountHint === 'ADMIN'
              ? 'Enter your Nítòsí Operations email address to receive a 6-digit reset verification code.'
              : 'Enter the email address on your customer or business account. We will send a 6-digit verification code if an account matches.'}
          </p>
          <div>
            <label className="block text-xs font-medium text-[#22221F] mb-1.5">Email address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-sm text-[#22221F]"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[44px] bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 cursor-pointer"
          >
            {loading ? 'Sending reset code...' : 'Send 6-Digit Reset Code'}
          </button>
        </form>
      )}

      {step === 'OTP' && (
        <div className="space-y-4">
          <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-3.5 text-xs text-[#45443F] leading-relaxed">
            {notice || `If an account matches ${email}, we sent a 6-digit code to reset your password.`}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void verifyResetOtp(code);
            }}
            className="space-y-4"
          >
            <InputOTP
              value={code}
              onChange={(val) => {
                setCode(val);
                if (error) setError(null);
              }}
              onComplete={(val) => void verifyResetOtp(val)}
              disabled={loading}
              aria-invalid={Boolean(error)}
            />
            <button
              type="submit"
              disabled={loading || code.length < 6}
              className="w-full min-h-[44px] bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Checking code...' : 'Continue'}
            </button>
          </form>

          <div className="flex items-center justify-between text-xs pt-1">
            <button
              type="button"
              onClick={() => {
                setCode('');
                setError(null);
                setStep('EMAIL');
              }}
              className="text-[#45443F] hover:text-[#22221F] cursor-pointer"
            >
              Change email
            </button>
            <button
              type="button"
              disabled={cooldown > 0 || loading}
              onClick={() => void requestResetOtp(email)}
              className="font-medium text-[#22221F] underline underline-offset-4 hover:text-[#B86B49] disabled:opacity-50 disabled:no-underline cursor-pointer"
            >
              {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
            </button>
          </div>
        </div>
      )}

      {step === 'NEW_PASSWORD' && (
        <form onSubmit={submitNewPassword} className="space-y-4">
          <div className="border border-[#2C4A2B]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-xs text-[#2C4A2B]">
            Code verified for <span className="font-mono font-semibold">{email}</span>. Choose your new password below.
          </div>

          <div>
            <label className="block text-xs font-medium text-[#22221F] mb-1.5">New password (min. 8 characters)</label>
            <div className="relative flex items-center">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter a strong password"
                className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 pr-10 text-sm text-[#22221F]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 p-1.5 text-[#45443F] hover:text-[#22221F] cursor-pointer"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {passwordStrengthLabel && (
              <p className="mt-1 text-[11px] text-[#45443F]">{passwordStrengthLabel}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[#22221F] mb-1.5">Confirm new password</label>
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your new password"
              className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-sm text-[#22221F]"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[44px] bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#2C4A2B] disabled:opacity-50 cursor-pointer"
          >
            {loading ? 'Updating password...' : 'Update Password'}
          </button>
        </form>
      )}

      {step === 'DONE' && (
        <div className="space-y-4">
          <div className="border border-[#2C4A2B]/30 bg-[#F5F2EA] p-4 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-[#2C4A2B]">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Password updated cleanly</span>
            </div>
            <p className="text-[#45443F] leading-relaxed">
              {notice || 'All previous sessions have been signed out for security. Sign in with your new password.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onBackToLogin(email.trim())}
            className="w-full min-h-[44px] bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Sign In with New Password
          </button>
        </div>
      )}

      {step !== 'DONE' && (
        <div className="border-t border-[#22221F]/10 pt-3">
          <button
            type="button"
            onClick={() => onBackToLogin()}
            className="inline-flex items-center gap-1.5 text-xs text-[#45443F] hover:text-[#22221F] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Sign In</span>
          </button>
        </div>
      )}
    </div>
  );
}
