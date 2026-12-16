import { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { X, ShieldAlert, LogOut } from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { useAuthStore } from '../../stores/authStore';
import { notify } from '../../lib/notify';
import { useIntentStore } from '../../stores/intentStore';
import type { AuthUser, SignupVerificationPendingResponse } from '../../../shared/types';
import { OSOGBO_AREAS } from '../../../shared/validation';
import { NitosiLogo } from '../brand/NitosiLogo';
import { GoogleSignInButton } from '../auth/GoogleSignInButton';
import { EmailOtpVerificationCard, PasswordResetFlow } from '../auth/PasswordResetFlow';
import { trackGaEvent } from '../../lib/ga4';

interface AuthPanelProps {
  initialTab: 'login' | 'register' | 'merchant';
  embedded?: boolean;
  onClose?: () => void;
  onSuccess?: (user: AuthUser) => void;
  onGoToDashboard?: (user: AuthUser) => void;
  onTabChange?: (tab: 'login' | 'register' | 'merchant') => void;
}

export function AuthPanel({
  initialTab,
  embedded = false,
  onClose,
  onSuccess,
  onGoToDashboard,
  onTabChange,
}: AuthPanelProps) {
  const [tab, setTab] = useState<'login' | 'register' | 'merchant'>(initialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [pendingVerification, setPendingVerification] = useState<{
    email: string;
    roleLabel: string;
    resendCooldownSeconds: number;
    successMessage: string;
    eventType: 'login' | 'sign_up';
  } | null>(null);

  useEffect(() => {
    setTab(initialTab);
    setError(null);
    setShowForgotPassword(false);
    setPendingVerification(null);
  }, [initialTab]);

  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);
  const logout = useAuthStore((s) => s.logout);
  const pendingMeta = useIntentStore((s) => s.pendingMeta);
  const queryClient = useQueryClient();

  // Login form state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Customer register state
  const [custName, setCustName] = useState('');
  const [custEmail, setCustEmail] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custArea, setCustArea] = useState('Oke-Fia');
  const [custAddress, setCustAddress] = useState('');
  const [custPassword, setCustPassword] = useState('');

  // Merchant register state
  const [merchName, setMerchName] = useState('');
  const [merchEmail, setMerchEmail] = useState('');
  const [merchPhone, setMerchPhone] = useState('');
  const [merchPassword, setMerchPassword] = useState('');
  const [bizName, setBizName] = useState('');
  const [bizType, setBizType] = useState<'PHARMACY' | 'RESTAURANT' | 'LOCAL_BUSINESS'>('PHARMACY');
  const [bizArea, setBizArea] = useState('Oke-Fia');
  const [bizAddress, setBizAddress] = useState('');
  const [pcnLicense, setPcnLicense] = useState('');
  const [pharmacistName, setPharmacistName] = useState('');

  const switchTab = (next: 'login' | 'register' | 'merchant') => {
    setTab(next);
    setError(null);
    setShowForgotPassword(false);
    setPendingVerification(null);
    onTabChange?.(next);
  };

  const handleSwitchLogout = async () => {
    setLoading(true);
    await logout();
    queryClient.removeQueries({ queryKey: ['merchant-workspace'] });
    queryClient.removeQueries({ queryKey: ['admin-overview'] });
    queryClient.removeQueries({ queryKey: ['my-orders'] });
    queryClient.removeQueries({ queryKey: ['my-enquiries'] });
    queryClient.removeQueries({ queryKey: ['my-notifications'] });
    setLoading(false);
    notify.info('Signed out cleanly', 'You can now sign in or register.');
  };

  const finishAuth = (
    data: { token: string; user: AuthUser },
    message: string,
    eventType: 'login' | 'sign_up' = 'login',
  ) => {
    setPendingVerification(null);
    setShowForgotPassword(false);
    setSession(data.token, data.user);
    trackGaEvent(eventType, {
      method: 'email',
      role: data.user.role,
    });
    notify.success(message);
    onSuccess?.(data.user);
    onClose?.();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      finishAuth(data, `Signed in as ${data.user.fullName}`, 'login');
    } catch (err) {
      if (err instanceof ApiClientError && err.meta?.requiresEmailVerification) {
        setPendingVerification({
          email: typeof err.meta.email === 'string' ? err.meta.email : loginEmail.trim().toLowerCase(),
          roleLabel: 'Nítòsí account',
          resendCooldownSeconds:
            typeof err.meta.resendCooldownSeconds === 'number' ? err.meta.resendCooldownSeconds : 45,
          successMessage: 'Email verified & signed in cleanly.',
          eventType: 'login',
        });
        notify.info('Verify your email first', err.message);
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Unable to sign in.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDemoFill = async (email: string, password: string) => {
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      finishAuth(data, `Signed in as ${data.user.fullName}`, 'login');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  const handleCustomerRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<SignupVerificationPendingResponse | { token: string; user: AuthUser }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: custName,
            email: custEmail,
            phone: custPhone,
            defaultArea: custArea,
            savedAddress: custAddress,
            password: custPassword,
          }),
        },
      );
      if ('requiresEmailVerification' in data && data.requiresEmailVerification) {
        setPendingVerification({
          email: data.email,
          roleLabel: 'customer account',
          resendCooldownSeconds: data.resendCooldownSeconds,
          successMessage: 'Email verified — your customer account is ready.',
          eventType: 'sign_up',
        });
        notify.info('Check your inbox', `We sent a 6-digit verification code to ${data.email}.`);
      } else if ('token' in data) {
        finishAuth(data, 'Customer account created', 'sign_up');
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleMerchantRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch<SignupVerificationPendingResponse | { token: string; user: AuthUser }>(
        '/api/auth/register-merchant',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: merchName,
            email: merchEmail,
            phone: merchPhone,
            password: merchPassword,
            businessName: bizName,
            businessType: bizType,
            area: bizArea,
            address: bizAddress,
            pcnLicenseRef: pcnLicense,
            superintendentPharmacist: pharmacistName,
          }),
        },
      );
      if ('requiresEmailVerification' in data && data.requiresEmailVerification) {
        setPendingVerification({
          email: data.email,
          roleLabel: 'business account',
          resendCooldownSeconds: data.resendCooldownSeconds,
          successMessage: 'Email verified — complete verification on your business dashboard.',
          eventType: 'sign_up',
        });
        notify.info('Check your business email', `We sent a 6-digit verification code to ${data.email}.`);
      } else if ('token' in data) {
        finishAuth(data, 'Business account created — complete verification on your dashboard', 'sign_up');
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Business registration failed.');
    } finally {
      setLoading(false);
    }
  };

  // Single-account exclusivity guard: authenticated users cannot view login or open a second registration
  if (user) {
    const accountLabel =
      user.role === 'ADMIN'
        ? 'Administrator'
        : user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF'
          ? 'Business Account'
          : 'Customer Account';

    return (
      <div className={embedded ? 'border border-[#22221F]/20 bg-[#F5F2EA] p-6 sm:p-8 space-y-5' : 'space-y-5'}>
        <div className="flex items-start justify-between gap-4 border-b border-[#22221F]/10 pb-4">
          <div className="space-y-2">
            <NitosiLogo size="sm" />
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#B86B49]">
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              <span>Active Session Detected · Single-Account Model</span>
            </div>
            <h2 className="font-editorial text-2xl sm:text-3xl text-[#22221F]">
              You are already signed in
            </h2>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="p-2 text-[#45443F] hover:text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="border border-[#22221F]/15 bg-[#EDE9DF] p-4 space-y-1.5 text-xs text-[#45443F]">
          <div>
            Signed in as <strong className="text-[#22221F]">{user.fullName}</strong> ({accountLabel})
          </div>
          <div className="font-mono">{user.email || user.phone}</div>
        </div>

        <p className="text-xs leading-relaxed text-[#45443F]">
          Each user holds one account type at a time (either an Individual Customer or a Business).
          To switch accounts or register a new {tab === 'merchant' ? 'business' : 'customer'} account,
          log out of your current session first.
        </p>

        <div className="flex flex-col sm:flex-row gap-3 pt-1">
          <button
            type="button"
            onClick={() => {
              onGoToDashboard?.(user);
              onClose?.();
            }}
            className="flex-1 bg-[#22221F] px-5 py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#45443F] cursor-pointer"
          >
            Go to My Dashboard
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleSwitchLogout()}
            className="flex-1 inline-flex items-center justify-center gap-2 border border-[#7A2E2E] px-5 py-3 text-xs font-medium text-[#7A2E2E] hover:bg-[#7A2E2E] hover:text-[#EDE9DF] disabled:opacity-50 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{loading ? 'Signing out...' : 'Log Out & Continue'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-start justify-between gap-4 border-b border-[#22221F]/10 pb-4">
        <div className="space-y-2">
          <NitosiLogo size="sm" />
          <h2 id="auth-modal-title" className="font-editorial text-2xl sm:text-3xl text-[#22221F]">
            {tab === 'login'
              ? 'Sign in to Nítòsí'
              : tab === 'register'
                ? 'Create a customer account'
                : 'Register an Osogbo business'}
          </h2>
          <p className="text-xs text-[#45443F]">
            {tab === 'merchant'
              ? 'Create your business account first, then verify your physical location from your dashboard to go live.'
              : 'Discovery is public; an individual account lets you order items and track enquiries live.'}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 text-[#45443F] hover:text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {pendingVerification ? (
        <div className="mt-5">
          <EmailOtpVerificationCard
            email={pendingVerification.email}
            roleLabel={pendingVerification.roleLabel}
            initialCooldownSeconds={pendingVerification.resendCooldownSeconds}
            onVerified={(res) => finishAuth(res, pendingVerification.successMessage, pendingVerification.eventType)}
            onBack={() => setPendingVerification(null)}
          />
        </div>
      ) : showForgotPassword ? (
        <div className="mt-5">
          <PasswordResetFlow
            initialEmail={loginEmail}
            onBackToLogin={(resetEmail) => {
              if (resetEmail) setLoginEmail(resetEmail);
              setLoginPassword('');
              setShowForgotPassword(false);
              setTab('login');
            }}
          />
        </div>
      ) : (
        <>
          <div className="mt-5 grid grid-cols-3 border border-[#22221F]/15 bg-[#E4DFD3] p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => switchTab('login')}
              className={`py-2 transition-colors cursor-pointer ${tab === 'login' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F] hover:text-[#22221F]'
                }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => switchTab('register')}
              className={`py-2 transition-colors cursor-pointer ${tab === 'register' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F] hover:text-[#22221F]'
                }`}
            >
              Customer
            </button>
            <button
              type="button"
              onClick={() => switchTab('merchant')}
              className={`py-2 transition-colors cursor-pointer ${tab === 'merchant' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F] hover:text-[#22221F]'
                }`}
            >
              Business
            </button>
          </div>

          {pendingMeta && tab !== 'merchant' && (
            <div className="mt-4 border border-[#2C4A2B]/30 bg-[#F5F2EA] px-3.5 py-2.5 text-xs text-[#22221F]">
              <span className="font-semibold text-[#2C4A2B]">Selection saved:</span>{' '}
              {pendingMeta.summaryTitle} from <span className="font-medium">{pendingMeta.businessName}</span>.
              Sign in below to go straight back to your{' '}
              {pendingMeta.intentType === 'PHARMACY_ENQUIRY' ? 'pharmacist enquiry' : 'checkout'}.
            </div>
          )}

          {error && (
            <div role="alert" className="mt-4 border border-[#7A2E2E]/30 bg-[#7A2E2E]/8 px-3.5 py-2.5 text-xs text-[#7A2E2E]">
              {error}
            </div>
          )}

          {tab === 'login' && (
            <div className="mt-5 space-y-4">
              <GoogleSignInButton
                returnRoute={pendingMeta?.returnRoute || 'home'}
                onSuccess={(res) => {
                  onSuccess?.(res.user);
                  onClose?.();
                }}
                onError={(msg) => setError(msg)}
              />

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-[#22221F]/12" />
                <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-[#45443F]">
                  or with email
                </span>
                <div className="flex-grow border-t border-[#22221F]/12" />
              </div>

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#22221F] mb-1.5">Email address</label>
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => setLoginEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-sm text-[#22221F]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="block text-xs font-medium text-[#22221F]">Password</label>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setShowForgotPassword(true);
                      }}
                      className="text-xs font-medium text-[#B86B49] hover:text-[#22221F] underline underline-offset-4 cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <input
                    type="password"
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2.5 text-sm text-[#22221F]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#45443F] disabled:opacity-50 cursor-pointer"
                >
                  {loading ? 'Signing in...' : 'Sign In'}
                </button>

                <div className="border-t border-[#22221F]/10 pt-4">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[#45443F] mb-2">
                    Quick Seeded Osogbo Accounts
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleDemoFill('ada.customer@nitosi.ng', 'CustomerDemo2026!')}
                      className="border border-[#22221F]/20 bg-[#F5F2EA] px-2.5 py-2 text-left text-[11px] hover:border-[#B86B49] cursor-pointer"
                    >
                      <div className="font-semibold text-[#22221F]">Customer</div>
                      <div className="text-[#45443F] truncate">Adesewa (Oke-Fia)</div>
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleDemoFill('pharmacist@oluyolecare.ng', 'MerchantDemo2026!')}
                      className="border border-[#22221F]/20 bg-[#F5F2EA] px-2.5 py-2 text-left text-[11px] hover:border-[#B86B49] cursor-pointer"
                    >
                      <div className="font-semibold text-[#22221F]">Pharmacy</div>
                      <div className="text-[#45443F] truncate">Oluyole Care</div>
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => handleDemoFill('kitchen@oriolokun.ng', 'MerchantDemo2026!')}
                      className="border border-[#22221F]/20 bg-[#F5F2EA] px-2.5 py-2 text-left text-[11px] hover:border-[#B86B49] cursor-pointer"
                    >
                      <div className="font-semibold text-[#22221F]">Restaurant</div>
                      <div className="text-[#45443F] truncate">Ori-Olokun Kitchen</div>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}

          {tab === 'register' && (
            <div className="mt-5 space-y-4">
              <GoogleSignInButton
                returnRoute={pendingMeta?.returnRoute || 'home'}
                label="Sign up with Google"
                onSuccess={(res) => {
                  onSuccess?.(res.user);
                  onClose?.();
                }}
                onError={(msg) => setError(msg)}
              />

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-[#22221F]/12" />
                <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-[#45443F]">
                  or register with email
                </span>
                <div className="flex-grow border-t border-[#22221F]/12" />
              </div>

              <form onSubmit={handleCustomerRegister} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">Full name</label>
                    <input
                      type="text"
                      required
                      value={custName}
                      onChange={(e) => setCustName(e.target.value)}
                      className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Phone number</label>
                    <input
                      type="tel"
                      required
                      value={custPhone}
                      onChange={(e) => setCustPhone(e.target.value)}
                      placeholder="+234 803 ..."
                      className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">Email</label>
                    <input
                      type="email"
                      required
                      value={custEmail}
                      onChange={(e) => setCustEmail(e.target.value)}
                      className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Osogbo area</label>
                    <select
                      value={custArea}
                      onChange={(e) => setCustArea(e.target.value)}
                      className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                    >
                      {OSOGBO_AREAS.filter((a) => a !== 'All Osogbo').map((area) => (
                        <option key={area} value={area}>
                          {area}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Delivery street / landmark (optional)</label>
                  <input
                    type="text"
                    value={custAddress}
                    onChange={(e) => setCustAddress(e.target.value)}
                    placeholder="e.g. Off Gbongan Road, Oke-Fia"
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Password (min. 8 characters)</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={custPassword}
                    onChange={(e) => setCustPassword(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#45443F] disabled:opacity-50 cursor-pointer"
                >
                  {loading ? 'Creating account...' : 'Create Customer Account'}
                </button>
              </form>
            </div>
          )}

          {tab === 'merchant' && (
            <form onSubmit={handleMerchantRegister} className="mt-5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Business name</label>
                  <input
                    type="text"
                    required
                    value={bizName}
                    onChange={(e) => setBizName(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Category</label>
                  <select
                    value={bizType}
                    onChange={(e) => setBizType(e.target.value as 'PHARMACY' | 'RESTAURANT' | 'LOCAL_BUSINESS')}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  >
                    <option value="PHARMACY">Licensed Pharmacy</option>
                    <option value="RESTAURANT">Restaurant / Kitchen</option>
                    <option value="LOCAL_BUSINESS">Retail / Local Business</option>
                  </select>
                </div>
              </div>
              {bizType === 'PHARMACY' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium mb-1">PCN premise reference (optional)</label>
                    <input
                      type="text"
                      value={pcnLicense}
                      onChange={(e) => setPcnLicense(e.target.value)}
                      placeholder="e.g. PCN-OS-2025-..."
                      className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1">Superintendent pharmacist (optional)</label>
                    <input
                      type="text"
                      value={pharmacistName}
                      onChange={(e) => setPharmacistName(e.target.value)}
                      placeholder="Pharm. Full Name"
                      className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Osogbo area</label>
                  <select
                    value={bizArea}
                    onChange={(e) => setBizArea(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  >
                    {OSOGBO_AREAS.filter((a) => a !== 'All Osogbo').map((area) => (
                      <option key={area} value={area}>
                        {area}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Contact person</label>
                  <input
                    type="text"
                    required
                    value={merchName}
                    onChange={(e) => setMerchName(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Street address</label>
                <input
                  type="text"
                  required
                  value={bizAddress}
                  onChange={(e) => setBizAddress(e.target.value)}
                  className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">Business email</label>
                  <input
                    type="email"
                    required
                    value={merchEmail}
                    onChange={(e) => setMerchEmail(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Phone</label>
                  <input
                    type="tel"
                    required
                    value={merchPhone}
                    onChange={(e) => setMerchPhone(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Password</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={merchPassword}
                    onChange={(e) => setMerchPassword(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full bg-[#22221F] py-3 text-sm font-medium text-[#EDE9DF] hover:bg-[#45443F] disabled:opacity-50 cursor-pointer"
              >
                {loading ? 'Creating business account...' : 'Create Nítòsí Business Account'}
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

interface AuthModalProps {
  isOpen: boolean;
  initialTab: 'login' | 'register' | 'merchant';
  onClose: () => void;
  onSuccess?: (user: AuthUser) => void;
  onGoToDashboard?: (user: AuthUser) => void;
}

export function AuthModal({
  isOpen,
  initialTab,
  onClose,
  onSuccess,
  onGoToDashboard,
}: AuthModalProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#22221F]/60 p-3 sm:p-4 backdrop-blur-xs overflow-y-auto"
    >
      <div className="relative w-full max-w-lg max-h-[92vh] overflow-y-auto border border-[#22221F]/20 bg-[#EDE9DF] p-5 sm:p-8 shadow-xl my-auto">
        <AuthPanel
          initialTab={initialTab}
          onClose={onClose}
          onSuccess={onSuccess}
          onGoToDashboard={onGoToDashboard}
        />
      </div>
    </div>
  );
}
