import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { useAuthStore } from '../../stores/authStore';
import { useToastStore } from '../../stores/toastStore';
import { useIntentStore } from '../../stores/intentStore';
import type { AuthUser } from '../../../shared/types';
import { OSOGBO_AREAS } from '../../../shared/validation';
import { NitosiLogo } from '../brand/NitosiLogo';
import { GoogleSignInButton } from '../auth/GoogleSignInButton';

interface AuthModalProps {
  isOpen: boolean;
  initialTab: 'login' | 'register' | 'merchant';
  onClose: () => void;
  onSuccess?: (user: AuthUser) => void;
}

export function AuthModal({ isOpen, initialTab, onClose, onSuccess }: AuthModalProps) {
  const [tab, setTab] = useState<'login' | 'register' | 'merchant'>(initialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const setSession = useAuthStore((s) => s.setSession);
  const pushToast = useToastStore((s) => s.pushToast);
  const pendingMeta = useIntentStore((s) => s.pendingMeta);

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

  if (!isOpen) return null;

  const finishAuth = (data: { token: string; user: AuthUser }, message: string) => {
    setSession(data.token, data.user);
    pushToast({ title: message, tone: 'success' });
    onSuccess?.(data.user);
    onClose();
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
      finishAuth(data, `Signed in as ${data.user.fullName}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sign in.');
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
      finishAuth(data, `Signed in as ${data.user.fullName}`);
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
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName: custName,
          email: custEmail,
          phone: custPhone,
          defaultArea: custArea,
          savedAddress: custAddress,
          password: custPassword,
        }),
      });
      finishAuth(data, 'Account created');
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
      const data = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/register-merchant', {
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
      });
      finishAuth(data, 'Merchant application submitted for verification');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Onboarding failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#22221F]/60 p-3 sm:p-4 backdrop-blur-xs overflow-y-auto"
    >
      <div className="relative w-full max-w-lg max-h-[92vh] overflow-y-auto border border-[#22221F]/20 bg-[#EDE9DF] p-5 sm:p-8 shadow-xl my-auto">
        <div className="flex items-start justify-between gap-4 border-b border-[#22221F]/10 pb-4">
          <div className="space-y-2">
            <NitosiLogo size="sm" />
            <h2 id="auth-modal-title" className="font-editorial text-2xl sm:text-3xl text-[#22221F]">
              {tab === 'login'
                ? 'Sign in to Nítòsí'
                : tab === 'register'
                  ? 'Create a customer account'
                  : 'Onboard an Osogbo business'}
            </h2>
            <p className="text-xs text-[#45443F]">
              {tab === 'merchant'
                ? 'Pharmacies, restaurants, and local providers start in verification review.'
                : 'Discovery is public; an account lets you order items and track enquiries live.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 text-[#45443F] hover:text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-3 border border-[#22221F]/15 bg-[#E4DFD3] p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setTab('login');
              setError(null);
            }}
            className={`py-2 transition-colors cursor-pointer ${
              tab === 'login' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F] hover:text-[#22221F]'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('register');
              setError(null);
            }}
            className={`py-2 transition-colors cursor-pointer ${
              tab === 'register' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F] hover:text-[#22221F]'
            }`}
          >
            Customer
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('merchant');
              setError(null);
            }}
            className={`py-2 transition-colors cursor-pointer ${
              tab === 'merchant' ? 'bg-[#22221F] text-[#EDE9DF]' : 'text-[#45443F] hover:text-[#22221F]'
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
                onClose();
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
              <label className="block text-xs font-medium text-[#22221F] mb-1.5">Password</label>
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
                onClose();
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
                  <option value="LOCAL_BUSINESS">Local Business</option>
                </select>
              </div>
            </div>
            {bizType === 'PHARMACY' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1">PCN premise reference</label>
                  <input
                    type="text"
                    value={pcnLicense}
                    onChange={(e) => setPcnLicense(e.target.value)}
                    placeholder="e.g. PCN-OS-2025-..."
                    className="w-full border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">Superintendent pharmacist</label>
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
              {loading ? 'Submitting application...' : 'Apply for Nítòsí Business'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
