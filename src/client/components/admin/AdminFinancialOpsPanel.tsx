import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Lock, RefreshCw, ShieldAlert, Unlock } from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import { formatNairaFromKobo, formatWatTime } from '../../lib/format';
import { notify } from '../../lib/notify';
import { useAuthStore } from '../../stores/authStore';
import type {
  AdminWalletFinancialOverview,
  WalletReconciliationReport,
} from '../../../shared/types';

export function AdminFinancialOpsPanel() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();

  const [includeLiveBalance, setIncludeLiveBalance] = useState(false);
  const [reconciliation, setReconciliation] = useState<WalletReconciliationReport | null>(null);
  const [walletSearch, setWalletSearch] = useState('');
  const [freezeTargetId, setFreezeTargetId] = useState<string | null>(null);
  const [freezeReason, setFreezeReason] = useState('');

  // Dual-approval manual adjustment creation
  const [adjWalletId, setAdjWalletId] = useState('');
  const [adjDirection, setAdjDirection] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [adjAmountNaira, setAdjAmountNaira] = useState('');
  const [adjReason, setAdjReason] = useState('');

  // Unmatched webhook manual resolution
  const [resolveWebhookUserMap, setResolveWebhookUserMap] = useState<Record<string, string>>({});

  const { data: overview, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['admin-wallets-overview', includeLiveBalance],
    enabled: user?.role === 'ADMIN',
    queryFn: () =>
      apiFetch<AdminWalletFinancialOverview>(
        `/api/admin/wallets/overview${includeLiveBalance ? '?liveBalance=true' : ''}`,
      ),
  });

  const reconcileMutation = useMutation({
    mutationFn: () =>
      apiFetch<WalletReconciliationReport>('/api/admin/wallets/reconcile', {
        method: 'POST',
      }),
    onSuccess: (report) => {
      setReconciliation(report);
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      if (report.healthy) {
        notify.success('Reconciliation passed', 'All wallet balances and ledger entries balance cleanly.');
      } else {
        notify.warning('Reconciliation flagged discrepancies', 'Review the findings below.');
      }
    },
    onError: (err) => {
      notify.error(
        'Reconciliation failed',
        err instanceof ApiClientError ? err.message : 'Unable to run reconciliation.',
      );
    },
  });

  const toggleFreezeMutation = useMutation({
    mutationFn: (vars: { walletId: string; frozen: boolean; reason: string }) =>
      apiFetch(`/api/admin/wallets/${encodeURIComponent(vars.walletId)}/freeze`, {
        method: 'POST',
        body: JSON.stringify({ frozen: vars.frozen, reason: vars.reason }),
      }),
    onSuccess: () => {
      setFreezeTargetId(null);
      setFreezeReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      notify.success('Wallet freeze state updated');
    },
    onError: (err) => {
      notify.error(
        'Could not update wallet lock',
        err instanceof ApiClientError ? err.message : 'Please provide a clear operational reason.',
      );
    },
  });

  const createAdjustmentMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/admin/wallets/adjustments', {
        method: 'POST',
        body: JSON.stringify({
          walletId: adjWalletId,
          direction: adjDirection,
          amountNaira: Number(adjAmountNaira) || 0,
          reason: adjReason.trim(),
        }),
      }),
    onSuccess: () => {
      setAdjAmountNaira('');
      setAdjReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      notify.success(
        'Adjustment request queued',
        'A second administrator must approve it before funds move.',
      );
    },
    onError: (err) => {
      notify.error(
        'Adjustment request failed',
        err instanceof ApiClientError ? err.message : 'Verify wallet, amount, and reason.',
      );
    },
  });

  const resolveAdjustmentMutation = useMutation({
    mutationFn: (vars: { id: string; decision: 'APPROVE' | 'REJECT'; note: string }) =>
      apiFetch(`/api/admin/wallets/adjustments/${encodeURIComponent(vars.id)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision: vars.decision, note: vars.note }),
      }),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      notify.success(
        vars.decision === 'APPROVE' ? 'Adjustment approved & posted' : 'Adjustment rejected',
      );
    },
    onError: (err) => {
      notify.error(
        'Could not resolve adjustment',
        err instanceof ApiClientError ? err.message : 'Dual approval rule enforced.',
      );
    },
  });

  const resolveWebhookMutation = useMutation({
    mutationFn: (vars: { webhookId: string; targetUserId: string; note: string }) =>
      apiFetch(`/api/admin/payvessel/webhooks/${encodeURIComponent(vars.webhookId)}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ targetUserId: vars.targetUserId, note: vars.note }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      notify.success('Unmatched transfer credited to customer wallet');
    },
    onError: (err) => {
      notify.error(
        'Resolution failed',
        err instanceof ApiClientError ? err.message : 'Verify Customer User UUID.',
      );
    },
  });

  const refreshWithdrawalMutation = useMutation({
    mutationFn: (withdrawalId: string) =>
      apiFetch(`/api/admin/withdrawals/${encodeURIComponent(withdrawalId)}/refresh`, {
        method: 'POST',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      notify.info('Withdrawal status refreshed from PayVessel');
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

  const filteredWallets = overview.wallets.filter((w) => {
    const q = walletSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      w.ownerName.toLowerCase().includes(q) ||
      (w.ownerEmail || '').toLowerCase().includes(q) ||
      w.ownerType.toLowerCase().includes(q) ||
      w.id.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-8 text-xs">
      {/* PayVessel Connectivity & Reconciliation Actions */}
      <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="font-semibold text-sm text-[#22221F]">
            PayVessel Integration ({overview.payvesselStatus.environment})
          </div>
          <div className="font-mono text-[#45443F]">
            API Key Configured: {overview.payvesselStatus.configured ? 'YES' : 'NO'} · Webhook Secret:{' '}
            {overview.payvesselStatus.webhookConfigured ? 'YES' : 'NO'}
            {overview.payvesselStatus.liveBalance?.availableKobo !== null &&
              overview.payvesselStatus.liveBalance?.availableKobo !== undefined && (
                <>
                  {' '}
                  · Live PayVessel Available:{' '}
                  <strong className="text-[#2C4A2B]">
                    {formatNairaFromKobo(overview.payvesselStatus.liveBalance.availableKobo)}
                  </strong>
                </>
              )}
          </div>
          {overview.payvesselStatus.liveBalance?.error && (
            <div className="text-[#7A2E2E]">{overview.payvesselStatus.liveBalance.error}</div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setIncludeLiveBalance(true);
              void refetch();
            }}
            disabled={isFetching}
            className="border border-[#22221F]/30 px-3.5 py-2 font-medium hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
          >
            Fetch Live PayVessel Balance
          </button>
          <button
            type="button"
            disabled={reconcileMutation.isPending}
            onClick={() => reconcileMutation.mutate()}
            className="inline-flex items-center gap-1.5 bg-[#22221F] px-4 py-2 font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${reconcileMutation.isPending ? 'animate-spin' : ''}`} />
            <span>{reconcileMutation.isPending ? 'Checking...' : 'Run Full Reconciliation'}</span>
          </button>
        </div>
      </div>

      {/* Totals Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-[#45443F]">Customer Wallets</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatNairaFromKobo(overview.totals.customerAvailableKobo)}
          </div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-[#45443F]">Merchant Available</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#2C4A2B]">
            {formatNairaFromKobo(overview.totals.merchantAvailableKobo)}
          </div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-[#45443F]">Merchant Pending</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#8C4D30]">
            {formatNairaFromKobo(overview.totals.merchantPendingKobo)}
          </div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-[#45443F]">Platform Liability</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatNairaFromKobo(overview.totals.platformLiabilityKobo)}
          </div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-[#45443F]">Funding Settled</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatNairaFromKobo(overview.totals.settledFundingVolumeKobo)}
          </div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-[#45443F]">Unbalanced Tx</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              overview.totals.unbalancedTransactionsCount === 0 ? 'text-[#2C4A2B]' : 'text-[#7A2E2E]'
            }`}
          >
            {overview.totals.unbalancedTransactionsCount}
          </div>
        </div>
      </div>

      {/* Reconciliation Report Panel */}
      {reconciliation && (
        <div
          className={`border p-5 space-y-4 ${
            reconciliation.healthy
              ? 'border-[#2C4A2B]/40 bg-[#2C4A2B]/8'
              : 'border-[#7A2E2E] bg-[#7A2E2E]/8'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-sm">
              {reconciliation.healthy ? (
                <CheckCircle2 className="h-4 w-4 text-[#2C4A2B]" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-[#7A2E2E]" />
              )}
              <span>
                Reconciliation Snapshot · {reconciliation.healthy ? 'HEALTHY' : 'ACTION REQUIRED'}
              </span>
            </div>
            <span className="font-mono text-[11px] text-[#45443F]">
              {formatWatTime(reconciliation.checkedAt)}
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono">
            <div>
              Unbalanced Tx: <strong>{reconciliation.unbalancedJournalTransactions.length}</strong>
            </div>
            <div>
              Wallet Drift: <strong>{reconciliation.walletLedgerDrifts.length}</strong>
            </div>
            <div>
              Unmatched Transfers: <strong>{reconciliation.unmatchedFundingEvents.length}</strong>
            </div>
            <div>
              Stuck Withdrawals: <strong>{reconciliation.stuckWithdrawals.length}</strong>
            </div>
          </div>

          {reconciliation.payvesselBalanceComparison.varianceKobo !== null && (
            <div className="font-mono text-[#22221F]">
              PayVessel Live Available:{' '}
              {formatNairaFromKobo(reconciliation.payvesselBalanceComparison.availableKobo || 0)} ·
              Platform Liability:{' '}
              {formatNairaFromKobo(reconciliation.payvesselBalanceComparison.platformTotalLiabilityKobo)}{' '}
              · Variance:{' '}
              <strong>
                {formatNairaFromKobo(reconciliation.payvesselBalanceComparison.varianceKobo)}
              </strong>
            </div>
          )}

          {reconciliation.unmatchedFundingEvents.length > 0 && (
            <div className="border-t border-[#22221F]/15 pt-3 space-y-2">
              <div className="font-semibold">Unmatched PayVessel Webhooks (Manual Resolution)</div>
              {reconciliation.unmatchedFundingEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="bg-[#F5F2EA] border border-[#22221F]/15 p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-mono font-semibold">
                      {ev.reference} · {formatNairaFromKobo(ev.amountKobo)}
                    </div>
                    <div className="text-[#45443F]">{ev.processingNote}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Customer User UUID"
                      value={resolveWebhookUserMap[ev.id] || ''}
                      onChange={(e) =>
                        setResolveWebhookUserMap((prev) => ({ ...prev, [ev.id]: e.target.value }))
                      }
                      className="border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-1.5 font-mono"
                    />
                    <button
                      type="button"
                      disabled={!resolveWebhookUserMap[ev.id] || resolveWebhookMutation.isPending}
                      onClick={() =>
                        resolveWebhookMutation.mutate({
                          webhookId: ev.id,
                          targetUserId: resolveWebhookUserMap[ev.id].trim(),
                          note: 'Manual admin matching verified',
                        })
                      }
                      className="bg-[#22221F] px-3 py-1.5 text-[#EDE9DF] cursor-pointer"
                    >
                      Credit User
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {reconciliation.stuckWithdrawals.length > 0 && (
            <div className="border-t border-[#22221F]/15 pt-3 space-y-2">
              <div className="font-semibold">Pending / Processing Withdrawals</div>
              {reconciliation.stuckWithdrawals.map((wd) => (
                <div
                  key={wd.id}
                  className="bg-[#F5F2EA] border border-[#22221F]/15 p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="font-mono">
                    {wd.reference} · {formatNairaFromKobo(wd.amountKobo)} · {wd.status}
                  </div>
                  <button
                    type="button"
                    onClick={() => refreshWithdrawalMutation.mutate(wd.id)}
                    className="border border-[#22221F]/25 px-3 py-1.5 hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                  >
                    Refresh Transfer Status
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Wallets Directory & Freeze Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-7 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-editorial text-2xl">Wallets &amp; Security Locks</h3>
            <input
              type="text"
              value={walletSearch}
              onChange={(e) => setWalletSearch(e.target.value)}
              placeholder="Search customer or merchant wallet..."
              className="border border-[#22221F]/25 bg-[#F5F2EA] px-3 py-1.5"
            />
          </div>

          <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA]">
            {filteredWallets.map((w) => (
              <div key={w.id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#22221F]">
                      {w.ownerName}{' '}
                      <span className="font-mono text-[11px] text-[#B86B49]">({w.ownerType})</span>
                    </div>
                    <div className="font-mono text-[11px] text-[#45443F]">
                      {w.ownerEmail || w.ownerId} · Status:{' '}
                      <strong className={w.status === 'FROZEN' ? 'text-[#7A2E2E]' : 'text-[#2C4A2B]'}>
                        {w.status}
                      </strong>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAdjWalletId(w.id);
                      }}
                      className="border border-[#22221F]/20 px-2.5 py-1 text-[11px] cursor-pointer"
                    >
                      Adjust
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFreezeTargetId(freezeTargetId === w.id ? null : w.id);
                        setFreezeReason('');
                      }}
                      className={`inline-flex items-center gap-1 border px-2.5 py-1 text-[11px] cursor-pointer ${
                        w.status === 'FROZEN'
                          ? 'border-[#2C4A2B] text-[#2C4A2B]'
                          : 'border-[#7A2E2E] text-[#7A2E2E]'
                      }`}
                    >
                      {w.status === 'FROZEN' ? (
                        <Unlock className="h-3 w-3" />
                      ) : (
                        <Lock className="h-3 w-3" />
                      )}
                      <span>{w.status === 'FROZEN' ? 'Unfreeze' : 'Freeze'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 font-mono text-[11px] text-[#45443F]">
                  <span>Available: {formatNairaFromKobo(w.availableBalanceKobo)}</span>
                  <span>Pending: {formatNairaFromKobo(w.pendingBalanceKobo)}</span>
                  <span>Reserved: {formatNairaFromKobo(w.reservedBalanceKobo)}</span>
                </div>

                {freezeTargetId === w.id && (
                  <div className="flex flex-wrap gap-2 pt-2">
                    <input
                      type="text"
                      value={freezeReason}
                      onChange={(e) => setFreezeReason(e.target.value)}
                      placeholder="Audit reason for freeze/unfreeze (min 4 chars)"
                      className="flex-1 min-w-[200px] border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={toggleFreezeMutation.isPending || freezeReason.trim().length < 4}
                      onClick={() =>
                        toggleFreezeMutation.mutate({
                          walletId: w.id,
                          frozen: w.status !== 'FROZEN',
                          reason: freezeReason.trim(),
                        })
                      }
                      className="bg-[#22221F] px-3 py-1.5 text-[#EDE9DF] cursor-pointer disabled:opacity-45"
                    >
                      Confirm {w.status === 'FROZEN' ? 'Unfreeze' : 'Freeze'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Dual-Approval Adjustment Controls */}
        <div className="lg:col-span-5 space-y-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createAdjustmentMutation.mutate();
            }}
            className="border border-[#22221F]/15 bg-[#F5F2EA] p-5 space-y-3"
          >
            <h3 className="font-editorial text-xl">Dual-Approval Wallet Adjustment</h3>
            <p className="text-[#45443F]">
              Creates a ledger adjustment request that a <strong>second administrator</strong> must
              approve before posting.
            </p>
            <div>
              <label className="block mb-1 text-[#45443F]">Target Wallet</label>
              <select
                value={adjWalletId}
                required
                onChange={(e) => setAdjWalletId(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2"
              >
                <option value="">Choose wallet...</option>
                {overview.wallets.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.ownerName} ({w.ownerType}) · {formatNairaFromKobo(w.availableBalanceKobo)}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block mb-1 text-[#45443F]">Direction</label>
                <select
                  value={adjDirection}
                  onChange={(e) => setAdjDirection(e.target.value as 'CREDIT' | 'DEBIT')}
                  className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2"
                >
                  <option value="CREDIT">Credit (+)</option>
                  <option value="DEBIT">Debit (−)</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 text-[#45443F]">Amount (₦)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={adjAmountNaira}
                  onChange={(e) => setAdjAmountNaira(e.target.value)}
                  className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block mb-1 text-[#45443F]">Audit Reason</label>
              <input
                type="text"
                required
                minLength={6}
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                placeholder="Explain reconciliation or dispute reference..."
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2"
              />
            </div>
            <button
              type="submit"
              disabled={createAdjustmentMutation.isPending}
              className="w-full bg-[#22221F] py-2.5 font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
            >
              Submit Adjustment Request
            </button>
          </form>

          <div className="border border-[#22221F]/15 bg-[#F5F2EA] divide-y divide-[#22221F]/10">
            <div className="p-3.5 font-semibold">Adjustment Approval Queue</div>
            {overview.adjustments.length === 0 ? (
              <div className="p-4 text-[#45443F]">No manual wallet adjustments recorded.</div>
            ) : (
              overview.adjustments.map((adj) => {
                const isSelf = adj.requestedBy === user?.id;
                return (
                  <div key={adj.id} className="p-3.5 space-y-1.5">
                    <div className="flex justify-between font-mono font-semibold">
                      <span>
                        {adj.direction} {formatNairaFromKobo(adj.amountKobo)} · {adj.ownerLabel}
                      </span>
                      <span>{adj.status}</span>
                    </div>
                    <div className="text-[#45443F]">{adj.reason}</div>
                    <div className="text-[11px] text-[#45443F]">
                      Requested by {adj.requestedByEmail} · {formatWatTime(adj.createdAt)}
                    </div>
                    {adj.status === 'PENDING_APPROVAL' && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {isSelf && (
                          <span className="text-[11px] text-[#8C4D30]">
                            Awaiting second administrator approval
                          </span>
                        )}
                        {!isSelf && (
                          <button
                            type="button"
                            onClick={() =>
                              resolveAdjustmentMutation.mutate({
                                id: adj.id,
                                decision: 'APPROVE',
                                note: 'Second admin verified & approved',
                              })
                            }
                            className="bg-[#2C4A2B] px-3 py-1 text-[#EDE9DF] cursor-pointer"
                          >
                            Approve &amp; Post
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            resolveAdjustmentMutation.mutate({
                              id: adj.id,
                              decision: 'REJECT',
                              note: 'Rejected during ops review',
                            })
                          }
                          className="border border-[#7A2E2E] px-3 py-1 text-[#7A2E2E] cursor-pointer"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Recent PayVessel Webhook Events */}
      <div className="space-y-3">
        <h3 className="font-editorial text-xl">Recent PayVessel Webhook Logs</h3>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] divide-y divide-[#22221F]/10">
          {overview.webhookEvents.length === 0 ? (
            <div className="p-4 text-[#45443F]">No PayVessel webhooks received yet.</div>
          ) : (
            overview.webhookEvents.map((ev) => (
              <div key={ev.id} className="p-3.5 flex flex-wrap justify-between gap-2">
                <div>
                  <div className="font-mono font-semibold">
                    {ev.eventType} · {ev.processingStatus} · {formatNairaFromKobo(ev.amountKobo)}
                  </div>
                  <div className="text-[#45443F]">
                    Ref: {ev.reference}
                    {ev.processingNote ? ` · ${ev.processingNote}` : ''}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-[#45443F]">
                  {ev.verified ? 'SIG VERIFIED' : 'UNVERIFIED'} · {formatWatTime(ev.processedAt)}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
