import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Printer,
  RefreshCw,
  Trash2,
  Wallet,
} from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { formatNairaFromKobo, formatWatTime } from '../../lib/format';
import { notify } from '../../lib/notify';
import { useWalletRealtime } from '../../hooks/useWalletRealtime';
import type {
  BankDirectoryItem,
  MerchantBankAccountRecord,
  MerchantWalletOverview,
  MerchantWithdrawalRecord,
} from '../../../shared/types';

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `wd-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function MerchantWalletPanel({ organisationId }: { organisationId: string | null }) {
  const queryClient = useQueryClient();

  useWalletRealtime({
    enabled: Boolean(organisationId),
    mode: 'MERCHANT',
  });

  const [selectedBankCode, setSelectedBankCode] = useState('');
  const [accountNumberInput, setAccountNumberInput] = useState('');
  const [verifiedAccountName, setVerifiedAccountName] = useState<string | null>(null);
  const [verifiedBankName, setVerifiedBankName] = useState<string | null>(null);

  const [withdrawBankId, setWithdrawBankId] = useState('');
  const [withdrawAmountNaira, setWithdrawAmountNaira] = useState('');
  const [withdrawNarration, setWithdrawNarration] = useState('Merchant settlement payout');
  const [withdrawPassword, setWithdrawPassword] = useState('');
  const [withdrawIdempKey, setWithdrawIdempKey] = useState(() => makeIdempotencyKey());
  const [receiptModal, setReceiptModal] = useState<MerchantWithdrawalRecord | null>(null);

  const {
    data: overview,
    isLoading,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['merchant-wallet', organisationId],
    enabled: Boolean(organisationId),
    queryFn: () => apiFetch<MerchantWalletOverview>('/api/merchant/wallet'),
  });

  const { data: banksData } = useQuery({
    queryKey: ['merchant-bank-directory'],
    enabled: Boolean(organisationId && overview?.payvesselConfigured),
    queryFn: () => apiFetch<{ banks: BankDirectoryItem[] }>('/api/merchant/banks'),
  });

  const validateBankMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ validated: { bankCode: string; accountNumber: string; accountName: string } }>(
        '/api/merchant/bank-accounts/validate',
        {
          method: 'POST',
          body: JSON.stringify({
            bankCode: selectedBankCode,
            accountNumber: accountNumberInput.trim(),
          }),
        },
      ),
    onSuccess: (res) => {
      setVerifiedAccountName(res.validated.accountName);
      const bank = banksData?.banks.find((b) => b.bankCode === selectedBankCode);
      setVerifiedBankName(bank?.bankName || selectedBankCode);
      notify.success('Account verified', res.validated.accountName);
    },
    onError: (err) => {
      setVerifiedAccountName(null);
      notify.error(
        'Bank account validation failed',
        err instanceof ApiClientError ? err.message : 'Check bank code and 10-digit account number.',
      );
    },
  });

  const saveBankMutation = useMutation({
    mutationFn: () => {
      const bank = banksData?.banks.find((b) => b.bankCode === selectedBankCode);
      return apiFetch<{ bankAccount: MerchantBankAccountRecord }>('/api/merchant/bank-accounts', {
        method: 'POST',
        body: JSON.stringify({
          bankCode: selectedBankCode,
          bankName: verifiedBankName || bank?.bankName || selectedBankCode,
          accountNumber: accountNumberInput.trim(),
          setAsDefault: true,
        }),
      });
    },
    onSuccess: (res) => {
      setAccountNumberInput('');
      setVerifiedAccountName(null);
      setWithdrawBankId(res.bankAccount.id);
      void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
      notify.success('Verified payout bank account saved');
    },
    onError: (err) => {
      notify.error(
        'Could not save bank account',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    },
  });

  const setDefaultBankMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/merchant/bank-accounts/${encodeURIComponent(id)}/default`, {
        method: 'PATCH',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
      notify.success('Default payout bank account updated');
    },
  });

  const removeBankMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/merchant/bank-accounts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
      notify.info('Bank account removed');
    },
  });

  const withdrawalMutation = useMutation({
    mutationFn: (vars: {
      bankAccountId: string;
      amountNaira: number;
      narration: string;
      password: string;
      idempotencyKey: string;
    }) =>
      apiFetch<{ withdrawal: MerchantWithdrawalRecord }>('/api/merchant/withdrawals', {
        method: 'POST',
        body: JSON.stringify(vars),
      }),
    onSuccess: (res) => {
      setWithdrawAmountNaira('');
      setWithdrawPassword('');
      setWithdrawIdempKey(makeIdempotencyKey());
      void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
      notify.success(
        'Payout transfer initiated',
        `${formatNairaFromKobo(res.withdrawal.amountKobo)} · Status: ${res.withdrawal.status}`,
      );
    },
    onError: (err) => {
      setWithdrawIdempKey(makeIdempotencyKey());
      notify.error(
        'Withdrawal could not be processed',
        err instanceof ApiClientError ? err.message : 'Please review your balance and credentials.',
      );
    },
  });

  const refreshWithdrawalMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ withdrawal: MerchantWithdrawalRecord }>(
        `/api/merchant/withdrawals/${encodeURIComponent(id)}/status`,
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['merchant-wallet'] });
      notify.info('Withdrawal status synced', `Current status: ${res.withdrawal.status}`);
    },
  });

  if (isLoading || !overview) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-32 bg-[#E4DFD3] animate-pulse" />
        <div className="h-64 bg-[#E4DFD3] animate-pulse" />
      </div>
    );
  }

  const { wallet, settlementPolicy, bankAccounts, earnings, withdrawals, payvesselConfigured } =
    overview;
  const banks = banksData?.banks ?? [];
  const defaultBank = bankAccounts.find((b) => b.isDefault) || bankAccounts[0] || null;
  const activeBankId = withdrawBankId || defaultBank?.id || '';
  const requestedAmountKobo = Math.round(
    (Number(withdrawAmountNaira.replace(/,/g, '').trim()) || 0) * 100,
  );
  const feeKobo = requestedAmountKobo > 0 ? settlementPolicy.withdrawalFeeKobo : 0;
  const totalDeductedKobo = requestedAmountKobo + feeKobo;

  const handleWithdrawSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBankId) {
      notify.error('Select a destination bank account first');
      return;
    }
    if (requestedAmountKobo < 50_000) {
      notify.error('Minimum withdrawal is ₦500');
      return;
    }
    if (totalDeductedKobo > wallet.availableBalanceKobo) {
      notify.error(
        'Insufficient available balance',
        `Available: ${formatNairaFromKobo(wallet.availableBalanceKobo)}, Needed incl. fee: ${formatNairaFromKobo(totalDeductedKobo)}.`,
      );
      return;
    }
    withdrawalMutation.mutate({
      bankAccountId: activeBankId,
      amountNaira: Math.round(requestedAmountKobo / 100),
      narration: withdrawNarration.trim() || 'Merchant settlement payout',
      password: withdrawPassword,
      idempotencyKey: withdrawIdempKey,
    });
  };

  return (
    <div className="space-y-8">
      {/* Header & Balances */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-editorial text-2xl text-[#22221F]">
            Business Settlement Wallet &amp; Payouts
          </h2>
          <p className="text-xs text-[#45443F]">
            Platform commission: {(settlementPolicy.commissionBps / 100).toFixed(1)}% on item
            subtotal · Transfer fee: {formatNairaFromKobo(settlementPolicy.withdrawalFeeKobo)} ·
            Settlement release trigger: {settlementPolicy.releaseTrigger}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2 text-xs font-medium text-[#22221F] cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          <span>Refresh Wallet</span>
        </button>
      </div>

      {!payvesselConfigured && (
        <div className="border border-[#8C4D30]/40 bg-[#F5F2EA] p-4 text-xs text-[#45443F] flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-[#8C4D30]" aria-hidden="true" />
          <div>
            <div className="font-semibold text-[#22221F]">
              Live Bank Payouts Awaiting PayVessel Credentials
            </div>
            <p className="mt-0.5">
              Order earnings still accumulate accurately in Pending and Available balances as orders
              reach DELIVERED. Bank account NUBAN lookup and instant Nigerian bank transfers activate
              once PayVessel keys are configured on the server.
            </p>
          </div>
        </div>
      )}

      {/* 3 Balance Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="border border-[#22221F] bg-[#22221F] text-[#EDE9DF] p-5 space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-[#EDE9DF]/75">
            <Wallet className="h-4 w-4 text-[#B86B49]" />
            <span>Available for Payout</span>
          </div>
          <div className="font-mono text-3xl font-semibold tabular-nums">
            {formatNairaFromKobo(wallet.availableBalanceKobo)}
          </div>
          <div className="text-[11px] text-[#EDE9DF]/70">
            Cleared from delivered orders and ready to withdraw.
          </div>
        </div>

        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-1.5">
          <div className="text-xs text-[#45443F]">Pending Delivery Settlement</div>
          <div className="font-mono text-3xl font-semibold tabular-nums text-[#8C4D30]">
            {formatNairaFromKobo(wallet.pendingBalanceKobo)}
          </div>
          <div className="text-[11px] text-[#45443F]">
            Automatically released to Available once each paid order reaches DELIVERED.
          </div>
        </div>

        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-1.5">
          <div className="text-xs text-[#45443F]">Reserved in Active Payouts</div>
          <div className="font-mono text-3xl font-semibold tabular-nums text-[#22221F]">
            {formatNairaFromKobo(wallet.reservedBalanceKobo)}
          </div>
          <div className="text-[11px] text-[#45443F]">
            Held while pending Nigerian bank transfers settle.
          </div>
        </div>
      </div>

      {/* Bank Account Manager + Withdrawal Form */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Saved Verified Bank Accounts & Add Bank */}
        <div className="lg:col-span-6 border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#22221F]">
            <Building2 className="h-4 w-4 text-[#B86B49]" />
            <span>Verified Payout Bank Accounts</span>
          </div>

          {bankAccounts.length === 0 ? (
            <p className="text-xs text-[#45443F]">
              No payout bank account saved yet. Verify and link your business bank account below.
            </p>
          ) : (
            <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/12 bg-[#EDE9DF] text-xs">
              {bankAccounts.map((acct) => (
                <div key={acct.id} className="p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[#22221F]">
                      {acct.bankName} · {acct.maskedAccountNumber}
                    </div>
                    <div className="text-[#45443F]">
                      {acct.accountName}
                      {acct.isDefault ? ' · Default Payout Account' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!acct.isDefault && (
                      <button
                        type="button"
                        onClick={() => setDefaultBankMutation.mutate(acct.id)}
                        className="border border-[#22221F]/25 px-2.5 py-1 text-[11px] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => removeBankMutation.mutate(acct.id)}
                      aria-label={`Remove ${acct.maskedAccountNumber}`}
                      className="p-1.5 text-[#7A2E2E] hover:bg-[#7A2E2E]/10 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add & Verify Nigerian Bank Account */}
          <div className="border-t border-[#22221F]/12 pt-4 space-y-3 text-xs">
            <div className="font-semibold text-[#22221F]">Link New Nigerian Bank Account</div>
            <div>
              <label className="block mb-1 text-[#45443F]">Select Bank</label>
              <select
                value={selectedBankCode}
                onChange={(e) => {
                  setSelectedBankCode(e.target.value);
                  setVerifiedAccountName(null);
                }}
                disabled={!payvesselConfigured || banks.length === 0}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
              >
                <option value="">
                  {payvesselConfigured
                    ? 'Choose Nigerian bank...'
                    : 'Bank directory available once PayVessel is configured'}
                </option>
                {banks.map((b) => (
                  <option key={b.bankCode} value={b.bankCode}>
                    {b.bankName}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={10}
                value={accountNumberInput}
                onChange={(e) => {
                  setAccountNumberInput(e.target.value.replace(/\D/g, '').slice(0, 10));
                  setVerifiedAccountName(null);
                }}
                placeholder="10-digit NUBAN account number"
                className="flex-1 min-w-[180px] border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 font-mono"
              />
              <button
                type="button"
                disabled={
                  !payvesselConfigured ||
                  !selectedBankCode ||
                  accountNumberInput.length !== 10 ||
                  validateBankMutation.isPending
                }
                onClick={() => validateBankMutation.mutate()}
                className="border border-[#22221F] bg-[#EDE9DF] px-4 py-2 font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] disabled:opacity-45 cursor-pointer"
              >
                {validateBankMutation.isPending ? 'Checking...' : 'Verify Account Name'}
              </button>
            </div>

            {verifiedAccountName && (
              <div className="border border-[#2C4A2B]/30 bg-[#2C4A2B]/8 p-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[#2C4A2B] font-semibold">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>{verifiedAccountName}</span>
                </div>
                <button
                  type="button"
                  disabled={saveBankMutation.isPending}
                  onClick={() => saveBankMutation.mutate()}
                  className="bg-[#22221F] px-4 py-1.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                >
                  {saveBankMutation.isPending ? 'Saving...' : 'Save Account'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Request Payout Form */}
        <form
          onSubmit={handleWithdrawSubmit}
          className="lg:col-span-6 border border-[#22221F]/15 bg-[#F5F2EA] p-6 space-y-4 text-xs"
        >
          <div className="font-semibold text-sm text-[#22221F]">Request Bank Payout</div>

          <div>
            <label className="block mb-1 text-[#45443F]">Destination Bank Account</label>
            <select
              value={activeBankId}
              onChange={(e) => setWithdrawBankId(e.target.value)}
              disabled={bankAccounts.length === 0}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
            >
              {bankAccounts.length === 0 ? (
                <option value="">Link and verify a bank account first</option>
              ) : (
                bankAccounts.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bankName} · {b.maskedAccountNumber} ({b.accountName})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label htmlFor="merchant-withdraw-amount" className="block mb-1 text-[#45443F]">
              Withdrawal Amount (₦ · Min ₦500)
            </label>
            <input
              id="merchant-withdraw-amount"
              type="number"
              min={500}
              step={100}
              required
              value={withdrawAmountNaira}
              onChange={(e) => setWithdrawAmountNaira(e.target.value)}
              placeholder="e.g. 15000"
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 font-mono text-sm"
            />
          </div>

          <div className="border border-[#22221F]/12 bg-[#EDE9DF] p-3 space-y-1 font-mono">
            <div className="flex justify-between">
              <span className="text-[#45443F]">Transfer Amount</span>
              <span>{formatNairaFromKobo(requestedAmountKobo)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#45443F]">Transfer Fee</span>
              <span>{formatNairaFromKobo(feeKobo)}</span>
            </div>
            <div className="flex justify-between border-t border-[#22221F]/10 pt-1 font-semibold">
              <span>Total Deducted</span>
              <span>{formatNairaFromKobo(totalDeductedKobo)}</span>
            </div>
          </div>

          <div>
            <label className="block mb-1 text-[#45443F]">Narration</label>
            <input
              type="text"
              maxLength={140}
              value={withdrawNarration}
              onChange={(e) => setWithdrawNarration(e.target.value)}
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
            />
          </div>

          <div>
            <label htmlFor="merchant-withdraw-password" className="block mb-1 text-[#45443F]">
              Confirm Account Password
            </label>
            <input
              id="merchant-withdraw-password"
              type="password"
              required
              value={withdrawPassword}
              onChange={(e) => setWithdrawPassword(e.target.value)}
              placeholder="Re-enter your password to authorize payout"
              className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5"
            />
          </div>

          <button
            type="submit"
            disabled={
              withdrawalMutation.isPending ||
              !payvesselConfigured ||
              bankAccounts.length === 0 ||
              wallet.status !== 'ACTIVE'
            }
            className="w-full min-h-[44px] bg-[#22221F] py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-45 cursor-pointer"
          >
            {withdrawalMutation.isPending ? 'Initiating Transfer...' : 'Withdraw to Bank Account'}
          </button>
        </form>
      </div>

      {/* Payout History */}
      <div className="space-y-3">
        <h3 className="font-editorial text-xl text-[#22221F]">Payout Transfer History</h3>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] divide-y divide-[#22221F]/10 text-xs">
          {withdrawals.length === 0 ? (
            <div className="p-6 text-[#45443F]">No bank withdrawals requested yet.</div>
          ) : (
            withdrawals.map((wd) => (
              <div
                key={wd.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="font-mono font-semibold text-[#22221F]">
                    {wd.reference} · {wd.status}
                  </div>
                  <div className="text-[#45443F]">
                    {wd.bankName} ({wd.maskedAccountNumber}) · {wd.accountName}
                  </div>
                  <div className="font-mono text-[11px] text-[#45443F]">
                    Requested: {formatWatTime(wd.requestedAt)}
                    {wd.failureReason ? ` · ${wd.failureReason}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <div className="text-right font-mono">
                    <div className="font-semibold text-[#22221F]">
                      {formatNairaFromKobo(wd.amountKobo)}
                    </div>
                    <div className="text-[11px] text-[#45443F]">
                      Fee {formatNairaFromKobo(wd.feeKobo)}
                    </div>
                  </div>
                  {(wd.status === 'PENDING' || wd.status === 'PROCESSING') && (
                    <button
                      type="button"
                      onClick={() => refreshWithdrawalMutation.mutate(wd.id)}
                      className="border border-[#22221F]/25 px-3 py-1.5 text-[11px] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                    >
                      Check Status
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setReceiptModal(wd)}
                    className="inline-flex items-center gap-1 border border-[#22221F]/25 px-3 py-1.5 text-[11px] hover:border-[#B86B49] cursor-pointer"
                  >
                    <Printer className="h-3 w-3" />
                    <span>Receipt</span>
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Itemized Order Earnings Breakdown */}
      <div className="space-y-3">
        <h3 className="font-editorial text-xl text-[#22221F]">Order Earnings &amp; Settlement Breakdown</h3>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] overflow-x-auto text-xs">
          <table className="w-full text-left">
            <thead className="border-b border-[#22221F]/12 text-[#45443F]">
              <tr>
                <th className="p-3">Order</th>
                <th className="p-3">Gross Subtotal</th>
                <th className="p-3">Platform Fee</th>
                <th className="p-3">Net Merchant</th>
                <th className="p-3">Status</th>
                <th className="p-3">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#22221F]/10 font-mono">
              {earnings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-5 text-[#45443F] font-sans">
                    Paid customer orders will appear here with itemized fee breakdowns.
                  </td>
                </tr>
              ) : (
                earnings.map((e) => (
                  <tr key={e.id}>
                    <td className="p-3 font-semibold">{e.orderNumber}</td>
                    <td className="p-3 tabular-nums">{formatNairaFromKobo(e.grossSubtotalKobo)}</td>
                    <td className="p-3 tabular-nums text-[#8C4D30]">
                      −{formatNairaFromKobo(e.platformCommissionKobo - e.refundedCommissionKobo)}
                    </td>
                    <td className="p-3 tabular-nums font-semibold text-[#2C4A2B]">
                      {formatNairaFromKobo(e.netMerchantKobo - e.refundedMerchantKobo)}
                    </td>
                    <td className="p-3">{e.settlementStatus}</td>
                    <td className="p-3 text-[#45443F]">{formatWatTime(e.updatedAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Printable Payout Receipt Modal */}
      {receiptModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#22221F]/70 p-4"
          onClick={() => setReceiptModal(null)}
        >
          <div
            className="max-w-md w-full border border-[#22221F] bg-[#F5F2EA] p-6 space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#22221F]/15 pb-3">
              <div>
                <div className="text-[11px] font-medium text-[#B86B49]">Nítòsí Settlement Receipt</div>
                <div className="font-mono font-semibold text-sm">{receiptModal.reference}</div>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModal(null)}
                className="underline cursor-pointer"
              >
                Close
              </button>
            </div>
            <dl className="space-y-2">
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Status</dt>
                <dd className="font-mono font-semibold">{receiptModal.status}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Destination Bank</dt>
                <dd>{receiptModal.bankName}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Account</dt>
                <dd className="font-mono">{receiptModal.maskedAccountNumber}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Beneficiary</dt>
                <dd>{receiptModal.accountName}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Payout Amount</dt>
                <dd className="font-mono">{formatNairaFromKobo(receiptModal.amountKobo)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Transfer Fee</dt>
                <dd className="font-mono">{formatNairaFromKobo(receiptModal.feeKobo)}</dd>
              </div>
              <div className="flex justify-between border-t border-[#22221F]/12 pt-2 font-semibold">
                <dt>Total Wallet Debit</dt>
                <dd className="font-mono">{formatNairaFromKobo(receiptModal.totalDebitedKobo)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[#45443F]">Requested At</dt>
                <dd className="font-mono">{formatWatTime(receiptModal.requestedAt)}</dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => window.print()}
              className="w-full bg-[#22221F] py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
            >
              Print / Save PDF Receipt
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
