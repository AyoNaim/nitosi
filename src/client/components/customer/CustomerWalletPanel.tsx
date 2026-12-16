import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Check,
  Copy,
  Eye,
  EyeOff,
  Lock,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { formatNairaFromKobo, formatWatTime } from '../../lib/format';
import { notify } from '../../lib/notify';
import { useAuthStore } from '../../stores/authStore';
import { useWalletRealtime } from '../../hooks/useWalletRealtime';
import type {
  CustomerWalletOverview,
  KycTier,
  VirtualAccountRecord,
  WalletFundingIntentRecord,
  WalletTransactionRecord,
} from '../../../shared/types';

function describeKycTier(tier: KycTier): { label: string; detail: string } {
  switch (tier) {
    case 'VERIFIED_BOTH':
      return {
        label: 'Verified (BVN & NIN)',
        detail: 'Higher limits active across 9PSB and PalmPay permanent accounts.',
      };
    case 'VERIFIED_BVN':
      return {
        label: 'BVN Verified',
        detail: 'Full tier limits unlocked across permanent PayVessel accounts.',
      };
    case 'VERIFIED_NIN':
      return {
        label: 'NIN Verified',
        detail: 'Upgraded virtual account tier unlocked.',
      };
    case 'BASIC_9PSB':
      return {
        label: 'Basic 9PSB (Up to ₦30,000)',
        detail: 'Add BVN or NIN anytime to unlock higher transfer limits and PalmPay permanent accounts.',
      };
    default:
      return {
        label: 'Not Yet Verified',
        detail: 'You can create a basic 9PSB account now or verify BVN/NIN for full limits.',
      };
  }
}

function describeWalletTxType(type: WalletTransactionRecord['transactionType']): string {
  switch (type) {
    case 'FUNDING_CREDIT':
      return 'Bank Transfer Top-Up';
    case 'ORDER_DEBIT':
      return 'Order Checkout Payment';
    case 'REFUND_CREDIT':
      return 'Order Refund Credit';
    case 'ADMIN_ADJUSTMENT_CREDIT':
      return 'Operations Credit Adjustment';
    case 'ADMIN_ADJUSTMENT_DEBIT':
      return 'Operations Debit Adjustment';
    default:
      return type.replaceAll('_', ' ');
  }
}

function formatRemainingTime(expiresAtIso: string | null): string | null {
  if (!expiresAtIso) return null;
  const target = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(target)) return null;
  const diffSec = Math.max(0, Math.floor((target - Date.now()) / 1000));
  if (diffSec === 0) return 'Expired';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s remaining`;
}

export function CustomerWalletPanel() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const isCustomer = user?.role === 'CUSTOMER';

  useWalletRealtime({
    enabled: Boolean(isCustomer),
    mode: 'CUSTOMER',
  });

  const [hideBalance, setHideBalance] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showFundForm, setShowFundForm] = useState(false);
  const [showKycForm, setShowKycForm] = useState(false);
  const [topUpAmountNaira, setTopUpAmountNaira] = useState('5000');
  const [activeIntent, setActiveIntent] = useState<WalletFundingIntentRecord | null>(null);
  const [selectedBankCode, setSelectedBankCode] = useState<'120001' | '999991'>('120001');
  const [countdownTick, setCountdownTick] = useState(0);

  // KYC form fields
  const [kycType, setKycType] = useState<'BVN' | 'NIN'>('BVN');
  const [kycNumber, setKycNumber] = useState('');
  const [kycFirstName, setKycFirstName] = useState(user?.fullName.split(' ')[0] || '');
  const [kycMiddleName, setKycMiddleName] = useState('');
  const [kycLastName, setKycLastName] = useState(
    user?.fullName.split(' ').slice(1).join(' ') || '',
  );
  const [kycDob, setKycDob] = useState('');
  const [kycGender, setKycGender] = useState<'MALE' | 'FEMALE'>('FEMALE');
  const [kycPhone, setKycPhone] = useState(user?.phone || '');
  const [kycConsent, setKycConsent] = useState(false);

  const {
    data: overview,
    isLoading,
    refetch: refetchOverview,
    isFetching: isFetchingOverview,
  } = useQuery({
    queryKey: ['customer-wallet', user?.id],
    enabled: Boolean(isCustomer),
    queryFn: () => apiFetch<CustomerWalletOverview>('/api/wallet'),
  });

  const { data: fullTxData } = useQuery({
    queryKey: ['customer-wallet-transactions', user?.id],
    enabled: Boolean(isCustomer),
    queryFn: () =>
      apiFetch<{ transactions: WalletTransactionRecord[] }>('/api/wallet/transactions?limit=50'),
  });

  useEffect(() => {
    if (overview?.activeDynamicIntent) {
      setActiveIntent(overview.activeDynamicIntent);
    }
  }, [overview?.activeDynamicIntent]);

  useEffect(() => {
    if (!activeIntent?.expiresAt || activeIntent.status !== 'PENDING') return;
    const timer = window.setInterval(() => {
      setCountdownTick((v) => v + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeIntent?.expiresAt, activeIntent?.status]);

  // Trigger a gentle refresh while user has a pending disposable transfer open
  const { data: polledIntent } = useQuery({
    queryKey: ['wallet-funding-intent', activeIntent?.id],
    enabled: Boolean(activeIntent?.id && activeIntent.status === 'PENDING'),
    queryFn: () =>
      apiFetch<{ intent: WalletFundingIntentRecord }>(
        `/api/wallet/funding-intents/${encodeURIComponent(activeIntent!.id)}`,
      ),
    refetchInterval: activeIntent?.status === 'PENDING' ? 8000 : false,
  });

  useEffect(() => {
    if (polledIntent?.intent) {
      setActiveIntent(polledIntent.intent);
      if (polledIntent.intent.status === 'SETTLED') {
        void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
        void queryClient.invalidateQueries({ queryKey: ['customer-wallet-transactions'] });
      }
    }
  }, [polledIntent, queryClient]);

  const copyText = async (value: string, key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      notify.success(`${label} copied`, value);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      notify.info(label, value);
    }
  };

  const createPermanentVaMutation = useMutation({
    mutationFn: (bankCode: '120001' | '999991') =>
      apiFetch<{ virtualAccount: VirtualAccountRecord }>('/api/wallet/virtual-accounts/permanent', {
        method: 'POST',
        body: JSON.stringify({ bankCode }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
      notify.success(
        'Permanent bank account ready',
        'Transfers into this account automatically fund your Nítòsí wallet.',
      );
    },
    onError: (err) => {
      notify.error(
        'Could not create virtual account',
        err instanceof ApiClientError ? err.message : 'Check PayVessel configuration or KYC status.',
      );
    },
  });

  const createDisposableIntentMutation = useMutation({
    mutationFn: (amountNaira: number) =>
      apiFetch<{ fundingIntent: WalletFundingIntentRecord }>('/api/wallet/funding-intents', {
        method: 'POST',
        body: JSON.stringify({ amountNaira }),
      }),
    onSuccess: (res) => {
      setActiveIntent(res.fundingIntent);
      void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
      notify.success(
        'Transfer account generated',
        `Transfer exact amount to ${res.fundingIntent.accountNumber || 'your account'} to top up.`,
      );
    },
    onError: (err) => {
      notify.error(
        'Could not generate transfer account',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    },
  });

  const verifyKycMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/wallet/kyc/verify', {
        method: 'POST',
        body: JSON.stringify({
          verificationType: kycType,
          identifier: kycNumber.trim(),
          firstName: kycFirstName.trim(),
          middleName: kycMiddleName.trim(),
          lastName: kycLastName.trim(),
          birthday: kycDob.trim(),
          gender: kycGender,
          phoneNumber: kycPhone.trim(),
          consentAccepted: kycConsent,
        }),
      }),
    onSuccess: () => {
      setKycNumber('');
      setShowKycForm(false);
      void queryClient.invalidateQueries({ queryKey: ['customer-wallet'] });
      notify.success(
        `${kycType} verification complete`,
        'Your permanent account tier has been updated.',
      );
    },
    onError: (err) => {
      notify.error(
        'Identity verification failed',
        err instanceof ApiClientError ? err.message : 'Please verify your details and try again.',
      );
    },
  });

  if (isLoading || !overview) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-36 bg-[#E4DFD3] animate-pulse" />
        <div className="h-52 bg-[#E4DFD3] animate-pulse" />
      </div>
    );
  }

  const { wallet, kyc, permanentAccount, payvesselConfigured } = overview;
  const tierInfo = describeKycTier(kyc.tier);
  const transactions = fullTxData?.transactions ?? overview.recentTransactions;
  const remainingText =
    countdownTick >= 0 ? formatRemainingTime(activeIntent?.expiresAt ?? null) : null;

  const handleGenerateTransfer = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedNaira = Number(topUpAmountNaira.replace(/,/g, '').trim());
    if (!Number.isFinite(parsedNaira) || parsedNaira < 100) {
      notify.error('Invalid top-up amount', 'Enter at least ₦100 to fund your wallet.');
      return;
    }
    createDisposableIntentMutation.mutate(Math.round(parsedNaira));
  };

  return (
    <div className="space-y-6">
      {/* Frozen Account Warning */}
      {wallet.status === 'FROZEN' && (
        <div className="border border-[#7A2E2E] bg-[#7A2E2E]/10 p-4 text-xs text-[#7A2E2E] flex items-start gap-2.5">
          <Lock className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <div className="font-semibold">Wallet Spending Temporarily Frozen</div>
            <p className="mt-0.5">
              {wallet.freezeReason || 'Contact Nítòsí Support for an account security review.'}
            </p>
          </div>
        </div>
      )}

      {/* PayVessel Live Credentials Notice when missing */}
      {!payvesselConfigured && (
        <div className="border border-[#8C4D30]/40 bg-[#F5F2EA] p-4 text-xs text-[#45443F] flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-[#8C4D30]" aria-hidden="true" />
          <div>
            <div className="font-semibold text-[#22221F]">
              PayVessel Virtual Account Gateway Not Configured Yet
            </div>
            <p className="mt-0.5">
              Nítòsí wallet spending &amp; refund credits remain active. Generating new virtual bank
              transfer accounts requires live PayVessel API credentials on the server.
            </p>
          </div>
        </div>
      )}

      {/* Top Grid: Balance Hero + Virtual Account */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Wallet Balance Card */}
        <div className="lg:col-span-6 border border-[#22221F] bg-[#22221F] text-[#EDE9DF] p-6 flex flex-col justify-between gap-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#EDE9DF]/75">
                <Wallet className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />
                <span>Nítòsí Prepaid Wallet Balance</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setHideBalance((v) => !v)}
                  aria-label={hideBalance ? 'Show balance' : 'Hide balance'}
                  className="p-1.5 text-[#EDE9DF]/75 hover:text-[#EDE9DF] cursor-pointer"
                >
                  {hideBalance ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void refetchOverview()}
                  disabled={isFetchingOverview}
                  aria-label="Refresh wallet balance"
                  className="p-1.5 text-[#EDE9DF]/75 hover:text-[#EDE9DF] cursor-pointer"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${isFetchingOverview ? 'animate-spin' : ''}`}
                  />
                </button>
              </div>
            </div>

            <div className="font-mono text-4xl sm:text-5xl font-semibold tabular-nums tracking-tight">
              {hideBalance ? '₦••••••' : formatNairaFromKobo(wallet.availableBalanceKobo)}
            </div>

            <p className="text-[11px] text-[#EDE9DF]/75 leading-relaxed">
              Prepaid credits for instant pharmacy &amp; restaurant checkout across Osogbo. Nítòsí is a
              local commerce platform, not a licensed bank; wallet balances do not earn interest.
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={wallet.status !== 'ACTIVE'}
              onClick={() => {
                setShowFundForm(true);
                setShowKycForm(false);
              }}
              className="min-h-[44px] bg-[#B86B49] px-5 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#a25c3d] disabled:opacity-50 cursor-pointer"
            >
              Add Money via Bank Transfer
            </button>
            <button
              type="button"
              onClick={() => {
                setShowKycForm((v) => !v);
                setShowFundForm(false);
              }}
              className="min-h-[44px] border border-[#EDE9DF]/35 px-4 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#EDE9DF]/10 cursor-pointer"
            >
              {kyc.bvnVerified || kyc.ninVerified ? 'KYC Verification Details' : 'Verify BVN / NIN'}
            </button>
          </div>
        </div>

        {/* Permanent Virtual Bank Account + KYC Tier Card */}
        <div className="lg:col-span-6 border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#22221F]">
                <Building2 className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />
                <span>Dedicated Bank Account for Top-Ups</span>
              </div>
              <div className="mt-1 text-xs text-[#45443F]">{tierInfo.label}</div>
            </div>
            <span className="border border-[#22221F]/20 bg-[#EDE9DF] px-2.5 py-1 text-[11px] font-mono text-[#22221F]">
              PayVessel
            </span>
          </div>

          {permanentAccount ? (
            <div className="border border-[#22221F]/15 bg-[#EDE9DF] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#22221F]">{permanentAccount.bankName}</span>
                <span className="font-mono text-[11px] text-[#2C4A2B]">{permanentAccount.status}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-2xl font-semibold tracking-wider text-[#22221F]">
                  {permanentAccount.accountNumber}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      permanentAccount.accountNumber,
                      'perm-acct',
                      'Account number',
                    )
                  }
                  className="inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-1.5 text-xs font-medium text-[#22221F] hover:border-[#B86B49] cursor-pointer"
                >
                  {copiedKey === 'perm-acct' ? (
                    <Check className="h-3.5 w-3.5 text-[#2C4A2B]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedKey === 'perm-acct' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <div className="text-xs text-[#45443F]">
                Account Name: <strong className="text-[#22221F]">{permanentAccount.accountName}</strong>
              </div>
              {permanentAccount.dailyLimitKobo && (
                <div className="text-[11px] font-mono text-[#8C4D30]">
                  Current daily inflow limit: {formatNairaFromKobo(permanentAccount.dailyLimitKobo)}
                </div>
              )}
            </div>
          ) : (
            <div className="border border-dashed border-[#22221F]/25 bg-[#EDE9DF] p-4 space-y-3 text-xs">
              <p className="text-[#45443F]">
                Generate a permanent Nigerian virtual bank account tied to your Nítòsí wallet so you
                can fund anytime from any banking app.
              </p>
              <div className="flex flex-wrap gap-2">
                <select
                  value={selectedBankCode}
                  onChange={(e) => setSelectedBankCode(e.target.value as '120001' | '999991')}
                  className="border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-2 text-xs"
                >
                  <option value="120001">9PSB (Basic tier available without KYC)</option>
                  <option value="999991">PalmPay (Requires BVN/NIN verification)</option>
                </select>
                <button
                  type="button"
                  disabled={createPermanentVaMutation.isPending || !payvesselConfigured}
                  onClick={() => createPermanentVaMutation.mutate(selectedBankCode)}
                  className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-45 cursor-pointer"
                >
                  {createPermanentVaMutation.isPending
                    ? 'Provisioning...'
                    : 'Generate Permanent Account'}
                </button>
              </div>
            </div>
          )}

          {/* Masked Verification Summary */}
          <div className="text-xs text-[#45443F] space-y-1">
            <p>{tierInfo.detail}</p>
            {kyc.verifications.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {kyc.verifications.map((v) => (
                  <span
                    key={v.id}
                    className="inline-flex items-center gap-1.5 border border-[#2C4A2B]/30 bg-[#2C4A2B]/8 px-2.5 py-1 font-mono text-[11px] text-[#2C4A2B]"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {v.verificationType} · {v.maskedIdentifier} · {v.status}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Instant Disposable Bank Transfer Form & Active Account */}
      {(showFundForm || activeIntent) && (
        <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#22221F]/10 pb-3">
            <div>
              <h2 className="font-editorial text-2xl text-[#22221F]">
                Instant Single-Use Transfer Account
              </h2>
              <p className="text-xs text-[#45443F]">
                Transfer the exact amount from any Nigerian bank app. Credits post automatically upon
                PayVessel confirmation.
              </p>
            </div>
            {showFundForm && (
              <button
                type="button"
                onClick={() => setShowFundForm(false)}
                className="text-xs text-[#45443F] underline cursor-pointer"
              >
                Hide form
              </button>
            )}
          </div>

          {showFundForm && (
            <form onSubmit={handleGenerateTransfer} className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {['2000', '5000', '10000', '20000'].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTopUpAmountNaira(preset)}
                    className={`border px-3 py-1.5 font-mono text-xs cursor-pointer ${
                      topUpAmountNaira === preset
                        ? 'border-[#22221F] bg-[#22221F] text-[#EDE9DF]'
                        : 'border-[#22221F]/20 bg-[#EDE9DF] text-[#22221F]'
                    }`}
                  >
                    ₦{Number(preset).toLocaleString()}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[200px] max-w-xs">
                  <label htmlFor="wallet-topup-naira" className="block text-xs font-medium mb-1">
                    Amount to Add (₦)
                  </label>
                  <input
                    id="wallet-topup-naira"
                    type="number"
                    min={100}
                    step={50}
                    required
                    value={topUpAmountNaira}
                    onChange={(e) => setTopUpAmountNaira(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 font-mono text-sm text-[#22221F]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={createDisposableIntentMutation.isPending || !payvesselConfigured}
                  className="min-h-[44px] bg-[#22221F] px-5 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-45 cursor-pointer"
                >
                  {createDisposableIntentMutation.isPending
                    ? 'Generating Account...'
                    : 'Generate Transfer Details'}
                </button>
              </div>
            </form>
          )}

          {activeIntent && (
            <div className="border border-[#B86B49]/40 bg-[#EDE9DF] p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-[#22221F]">
                  Ref: {activeIntent.reference}
                </span>
                <span
                  className={`font-mono font-semibold ${
                    activeIntent.status === 'SETTLED'
                      ? 'text-[#2C4A2B]'
                      : activeIntent.status === 'PENDING'
                        ? 'text-[#B86B49]'
                        : 'text-[#7A2E2E]'
                  }`}
                >
                  {activeIntent.status}
                  {remainingText && activeIntent.status === 'PENDING' ? ` · ${remainingText}` : ''}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-[#45443F]">Bank Name</div>
                  <div className="font-semibold text-[#22221F] mt-0.5">
                    {activeIntent.bankName || 'PayVessel Virtual Bank'}
                  </div>
                </div>
                <div>
                  <div className="text-[#45443F]">Account Number</div>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="font-mono text-lg font-semibold text-[#22221F]">
                      {activeIntent.accountNumber || 'Unavailable'}
                    </span>
                    {activeIntent.accountNumber && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            activeIntent.accountNumber!,
                            'dyn-acct',
                            'Transfer account number',
                          )
                        }
                        className="border border-[#22221F]/25 bg-[#F5F2EA] p-1 text-[#22221F] cursor-pointer"
                        title="Copy account number"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[#45443F]">Exact Amount Due</div>
                  <div className="font-mono text-lg font-semibold text-[#22221F] mt-0.5">
                    {formatNairaFromKobo(activeIntent.expectedAmountKobo)}
                  </div>
                </div>
              </div>

              {activeIntent.accountName && (
                <div className="text-xs text-[#45443F]">
                  Beneficiary Name: <strong className="text-[#22221F]">{activeIntent.accountName}</strong>
                </div>
              )}

              {activeIntent.status === 'PENDING' && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void queryClient.invalidateQueries({
                        queryKey: ['wallet-funding-intent', activeIntent.id],
                      })
                    }
                    className="inline-flex items-center gap-1.5 border border-[#22221F] bg-[#F5F2EA] px-4 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Verify Transfer Status</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* BVN / NIN KYC Verification Drawer */}
      {showKycForm && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            verifyKycMutation.mutate();
          }}
          className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-editorial text-2xl text-[#22221F]">
                Nigerian Identity Verification (BVN / NIN)
              </h2>
              <p className="text-xs text-[#45443F]">
                Upgrade your permanent virtual account limits and unlock PalmPay dedicated accounts.
                Your full 11-digit number is verified directly via PayVessel and is never displayed or
                stored in plain text.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowKycForm(false)}
              className="text-xs text-[#45443F] underline cursor-pointer"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block font-medium mb-1">ID Type</label>
              <select
                value={kycType}
                onChange={(e) => setKycType(e.target.value as 'BVN' | 'NIN')}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
              >
                <option value="BVN">Bank Verification Number (BVN)</option>
                <option value="NIN">National Identification Number (NIN)</option>
              </select>
            </div>
            <div>
              <label className="block font-medium mb-1">11-Digit {kycType}</label>
              <input
                type="password"
                inputMode="numeric"
                pattern="\d{11}"
                maxLength={11}
                required
                value={kycNumber}
                onChange={(e) => setKycNumber(e.target.value.replace(/\D/g, '').slice(0, 11))}
                placeholder="11 digits"
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Date of Birth</label>
              <input
                type="date"
                required
                value={kycDob}
                onChange={(e) => setKycDob(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">First Name</label>
              <input
                type="text"
                required
                value={kycFirstName}
                onChange={(e) => setKycFirstName(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Middle Name (optional)</label>
              <input
                type="text"
                value={kycMiddleName}
                onChange={(e) => setKycMiddleName(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Last Name</label>
              <input
                type="text"
                required
                value={kycLastName}
                onChange={(e) => setKycLastName(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
              />
            </div>
            <div>
              <label className="block font-medium mb-1">Gender</label>
              <select
                value={kycGender}
                onChange={(e) => setKycGender(e.target.value as 'MALE' | 'FEMALE')}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
              >
                <option value="FEMALE">Female</option>
                <option value="MALE">Male</option>
              </select>
            </div>
            <div>
              <label className="block font-medium mb-1">Registered Phone</label>
              <input
                type="tel"
                required
                value={kycPhone}
                onChange={(e) => setKycPhone(e.target.value)}
                placeholder="+23480..."
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 font-mono"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-xs text-[#45443F] cursor-pointer">
            <input
              type="checkbox"
              required
              checked={kycConsent}
              onChange={(e) => setKycConsent(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I give explicit consent for Nítòsí and PayVessel to verify my {kycType} record with
              Nigerian identity registries in accordance with NDPA/NDPR requirements.
            </span>
          </label>

          <button
            type="submit"
            disabled={verifyKycMutation.isPending || !kycConsent || !payvesselConfigured}
            className="min-h-[44px] bg-[#22221F] px-6 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-45 cursor-pointer"
          >
            {verifyKycMutation.isPending ? 'Verifying Identity...' : `Submit ${kycType} Verification`}
          </button>
        </form>
      )}

      {/* Ledger Transaction History */}
      <div className="space-y-3">
        <h2 className="font-editorial text-2xl text-[#22221F]">Wallet Ledger History</h2>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] divide-y divide-[#22221F]/10 text-xs">
          {transactions.length === 0 ? (
            <div className="p-6 text-[#45443F]">
              No wallet movements yet. Fund your wallet via bank transfer or receive an order refund.
            </div>
          ) : (
            transactions.map((tx) => {
              const isCredit = tx.direction === 'CREDIT';
              return (
                <div
                  key={tx.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`mt-0.5 p-1.5 border ${
                        isCredit
                          ? 'border-[#2C4A2B]/30 text-[#2C4A2B]'
                          : 'border-[#7A2E2E]/30 text-[#7A2E2E]'
                      }`}
                    >
                      {isCredit ? (
                        <ArrowDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </div>
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#22221F]">
                        {describeWalletTxType(tx.transactionType)}
                      </div>
                      <div className="text-[#45443F]">{tx.narration}</div>
                      <div className="font-mono text-[11px] text-[#45443F]">
                        {tx.reference}
                        {tx.orderNumber ? ` · Order ${tx.orderNumber}` : ''}
                        {' · '}
                        {formatWatTime(tx.createdAt)}
                      </div>
                    </div>
                  </div>
                  <div className="text-left sm:text-right shrink-0">
                    <div
                      className={`font-mono text-sm font-semibold tabular-nums ${
                        isCredit ? 'text-[#2C4A2B]' : 'text-[#22221F]'
                      }`}
                    >
                      {isCredit ? '+' : '−'}
                      {formatNairaFromKobo(tx.amountKobo)}
                    </div>
                    <div className="font-mono text-[11px] text-[#45443F] tabular-nums">
                      Balance: {formatNairaFromKobo(tx.balanceAfterAvailableKobo)}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
