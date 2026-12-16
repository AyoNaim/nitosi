import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert, LogOut, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { apiFetch, ApiClientError } from '../../lib/api';
import {
  describeRegulatoryClassification,
  describeVerification,
  formatNairaFromKobo,
  formatWatTime,
} from '../../lib/format';
import type {
  AuditLogRecord,
  AuthUser,
  BusinessSummary,
  BusinessVerificationRecord,
  EditorialArticle,
  EditorialArticleStatus,
  OrderRecord,
  PharmacyProductItem,
  ProductListingStatus,
  ProductRegulatoryClassification,
  SupportTicketRecord,
  VerificationStatus,
} from '../../../shared/types';
import { useAuthStore } from '../../stores/authStore';
import { notify } from '../../lib/notify';
import { NitosiLogo } from '../brand/NitosiLogo';
import { PrivateVerificationImage } from '../ui/PrivateVerificationImage';
import { PasswordResetFlow } from '../auth/PasswordResetFlow';
import { AdminFinancialOpsPanel } from './AdminFinancialOpsPanel';

interface AdminOverviewPayload {
  users: {
    id: string;
    email: string;
    full_name: string;
    phone: string;
    role: string;
    default_area: string;
    is_suspended: number;
    created_at: string;
  }[];
  businesses: BusinessSummary[];
  verificationsByBusinessId?: Record<string, BusinessVerificationRecord | null>;
  pharmacyProducts: PharmacyProductItem[];
  enquiries: {
    id: string;
    reference_code: string;
    requested_query: string;
    status: string;
    business_name: string;
    customer_name: string;
    created_at: string;
    expires_at: string;
  }[];
  orders: OrderRecord[];
  tickets: SupportTicketRecord[];
  auditLogs: AuditLogRecord[];
  configurations: { key: string; value: string; description: string; updated_at: string }[];
  analytics: {
    totalSearches: number;
    enquiriesSubmitted: number;
    enquiriesConfirmed: number;
    ordersPlaced: number;
    ordersPaid: number;
  };
}

export function AdminOperationsView() {
  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);
  const logout = useAuthStore((s) => s.logout);
  const queryClient = useQueryClient();

  const isAdmin = user?.role === 'ADMIN';
  const [adminEmail, setAdminEmail] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [showAdminForgot, setShowAdminForgot] = useState(false);

  const [tab, setTab] = useState<'verifications' | 'products' | 'guides' | 'monitoring' | 'financials' | 'users' | 'tickets' | 'audit'>(
    'verifications',
  );
  const [userSearch, setUserSearch] = useState('');
  const [productFilter, setProductFilter] = useState<'ALL' | 'PENDING'>('ALL');
  const [classDraft, setClassDraft] = useState<Record<string, ProductRegulatoryClassification>>({});
  const [statusDraft, setStatusDraft] = useState<Record<string, ProductListingStatus>>({});
  const [reasonDraft, setReasonDraft] = useState<Record<string, string>>({});
  const [verNoteDraft, setVerNoteDraft] = useState<Record<string, string>>({});
  const [inspectPhoto, setInspectPhoto] = useState<{ id: string; alt: string } | null>(null);
  const [refundTarget, setRefundTarget] = useState<OrderRecord | null>(null);
  const [refundAmountNaira, setRefundAmountNaira] = useState('');
  const [refundDestination, setRefundDestination] = useState<'WALLET' | 'ORIGINAL'>('WALLET');
  const [refundReason, setRefundReason] = useState('Operational refund issued by Nítòsí Operations');

  const handleLogout = async () => {
    await logout();
    queryClient.removeQueries({ queryKey: ['admin-overview'] });
    queryClient.removeQueries({ queryKey: ['merchant-workspace'] });
    queryClient.removeQueries({ queryKey: ['my-orders'] });
    queryClient.removeQueries({ queryKey: ['my-enquiries'] });
    queryClient.removeQueries({ queryKey: ['my-notifications'] });
  };

  const { data: adminStatus, refetch: refetchStatus } = useQuery({
    queryKey: ['admin-status'],
    enabled: !user,
    queryFn: () => apiFetch<{ hasClaimedAdmin: boolean; passcodeConfigured: boolean }>('/api/auth/admin/status'),
  });

  const {
    data: overview,
    isLoading,
    isError: isOverviewError,
    error: overviewError,
    refetch: refetchOverview,
  } = useQuery({
    queryKey: ['admin-overview', user?.id],
    enabled: Boolean(isAdmin),
    queryFn: () => apiFetch<AdminOverviewPayload>('/api/admin/overview'),
  });

  const { data: adminGuidesData } = useQuery({
    queryKey: ['admin-guides', user?.id],
    enabled: Boolean(isAdmin),
    queryFn: () => apiFetch<{ articles: EditorialArticle[] }>('/api/admin/guides'),
  });

  const claimOrLoginMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ token: string; user: AuthUser }>('/api/auth/admin/claim', {
        method: 'POST',
        body: JSON.stringify({
          email: adminEmail,
          fullName: adminName || undefined,
          password: adminPassword,
        }),
      }),
    onSuccess: (res) => {
      setAuthError(null);
      setSession(res.token, res.user);
      refetchStatus();
      notify.success('Operations console unlocked');
    },
    onError: (err) => {
      setAuthError(err instanceof ApiClientError ? err.message : 'Unable to authenticate.');
    },
  });

  const verifyBizMutation = useMutation({
    mutationFn: (vars: {
      id: string;
      verificationStatus: VerificationStatus;
      hoursVerified: boolean;
      reviewNote: string;
    }) =>
      apiFetch(`/api/admin/businesses/${vars.id}/verify`, {
        method: 'POST',
        body: JSON.stringify({
          verificationStatus: vars.verificationStatus,
          hoursVerified: vars.hoursVerified,
          reviewNote: vars.reviewNote,
        }),
      }),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['businesses-discovery'] });
      queryClient.invalidateQueries({ queryKey: ['business-detail'] });
      queryClient.invalidateQueries({ queryKey: ['home-featured-items'] });
      queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
      notify.success(
        vars.verificationStatus === 'VERIFIED'
          ? 'Business approved & live in discovery'
          : `Business status updated to ${vars.verificationStatus}`,
      );
    },
    onError: (err) => {
      notify.error(
        'Verification decision failed',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    },
  });

  const classifyProductMutation = useMutation({
    mutationFn: (vars: {
      id: string;
      regulatoryClassification: ProductRegulatoryClassification;
      listingStatus: ProductListingStatus;
      reason: string;
    }) =>
      apiFetch(`/api/admin/pharmacy-products/${vars.id}/classify`, {
        method: 'POST',
        body: JSON.stringify({
          regulatoryClassification: vars.regulatoryClassification,
          listingStatus: vars.listingStatus,
          reason: vars.reason,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      queryClient.invalidateQueries({ queryKey: ['universal-search'] });
      notify.success('Product safety classification saved & audited');
    },
    onError: (err) => {
      notify.error(
        'Classification failed',
        err instanceof ApiClientError ? err.message : 'Check audit reason and inputs.',
      );
    },
  });

  const suspendUserMutation = useMutation({
    mutationFn: (vars: { id: string; suspended: boolean }) =>
      apiFetch(`/api/admin/users/${vars.id}/suspend`, {
        method: 'POST',
        body: JSON.stringify({ suspended: vars.suspended }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      notify.info('User status updated');
    },
  });

  const resolveTicketMutation = useMutation({
    mutationFn: (vars: { id: string; resolutionNote: string }) =>
      apiFetch(`/api/admin/tickets/${vars.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ status: 'RESOLVED', resolutionNote: vars.resolutionNote }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      notify.success('Support ticket resolved');
    },
  });

  const refundOrderMutation = useMutation({
    mutationFn: (vars: {
      orderId: string;
      amountNaira?: number;
      refundDestination: 'WALLET' | 'ORIGINAL';
      reason: string;
    }) =>
      apiFetch(`/api/admin/orders/${vars.orderId}/refund`, {
        method: 'POST',
        body: JSON.stringify({
          amountNaira: vars.amountNaira,
          refundDestination: vars.refundDestination,
          reason: vars.reason,
        }),
      }),
    onSuccess: () => {
      setRefundTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-wallets-overview'] });
      notify.success('Refund recorded in ledger & audit log');
    },
    onError: (err) => {
      notify.error(
        'Refund could not be issued',
        err instanceof ApiClientError ? err.message : 'Check remaining refundable amount.',
      );
    },
  });

  const runExpiryMutation = useMutation({
    mutationFn: () => apiFetch<{ processed: number; expiredCount: number }>('/api/admin/jobs/run-expiry', { method: 'POST' }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      notify.info(
        'Background sweep complete',
        `${res.expiredCount} overdue enquiries expired, ${res.processed} jobs processed.`,
      );
    },
  });

  const updateConfigMutation = useMutation({
    mutationFn: (vars: { key: string; value: string }) =>
      apiFetch(`/api/admin/config/${vars.key}`, {
        method: 'PATCH',
        body: JSON.stringify({ value: vars.value }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      notify.success('Configuration saved');
    },
  });

  const toggleGuideStatusMutation = useMutation({
    mutationFn: (vars: { id: string; status: EditorialArticleStatus }) =>
      apiFetch<{ article: EditorialArticle }>(`/api/admin/guides/${vars.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: vars.status }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['admin-guides'] });
      queryClient.invalidateQueries({ queryKey: ['editorial-guides'] });
      notify.success(`Guide "${res.article.slug}" is now ${res.article.status}`);
    },
    onError: (err) => {
      notify.error(
        'Could not update guide status',
        err instanceof ApiClientError ? err.message : 'Please try again.',
      );
    },
  });

  if (user && !isAdmin) {
    return (
      <div className="mx-auto max-w-md px-5 py-16 sm:px-8">
        <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 sm:p-8 space-y-4">
          <div className="flex items-center gap-2 text-xs font-medium text-[#7A2E2E]">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            <span>Administrator Access Restricted</span>
          </div>
          <h1 className="font-editorial text-3xl text-[#22221F]">Operations Console</h1>
          <p className="text-xs text-[#45443F] leading-relaxed">
            You are currently signed in as <strong className="text-[#22221F]">{user.email || user.fullName}</strong> ({user.role}). Log out before signing into an administrator account.
          </p>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full bg-[#22221F] py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    const needsFirstRunClaim = adminStatus && !adminStatus.hasClaimedAdmin && !adminStatus.passcodeConfigured;

    return (
      <div className="mx-auto max-w-md px-5 py-16 sm:px-8">
        <div className="border border-[#22221F]/20 bg-[#F5F2EA] p-6 sm:p-8 space-y-5">
          <div className="flex items-center justify-between">
            <NitosiLogo size="sm" />
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#B86B49]">
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              <span>Operations</span>
            </div>
          </div>
          <h1 className="font-editorial text-3xl text-[#22221F]">
            {needsFirstRunClaim ? 'Claim First-Run Operations Admin' : 'Administrator Sign In'}
          </h1>
          {showAdminForgot ? (
            <PasswordResetFlow
              initialEmail={adminEmail}
              accountHint="ADMIN"
              onBackToLogin={(resetEmail) => {
                if (resetEmail) setAdminEmail(resetEmail);
                setAdminPassword('');
                setShowAdminForgot(false);
              }}
            />
          ) : (
            <>
              <p className="text-xs leading-relaxed text-[#45443F]">
                {needsFirstRunClaim
                  ? 'No operations administrator has been claimed yet. Set up the primary operations account below; once claimed, public admin registration locks permanently.'
                  : adminStatus?.passcodeConfigured
                    ? 'NITOSI_ADMIN_PASSCODE is configured on the server. Enter a dedicated operations email (not registered as a customer or business) and the configured passcode.'
                    : 'Sign in with the claimed Nítòsí Operations administrator credentials.'}
              </p>

              {authError && (
                <div role="alert" className="border border-[#7A2E2E]/30 bg-[#7A2E2E]/10 p-3 text-xs text-[#7A2E2E]">
                  {authError}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  claimOrLoginMutation.mutate();
                }}
                className="space-y-3.5"
              >
                {needsFirstRunClaim && (
                  <div>
                    <label className="block text-xs font-medium mb-1">Administrator full name</label>
                    <input
                      type="text"
                      required
                      value={adminName}
                      onChange={(e) => setAdminName(e.target.value)}
                      placeholder="Operations Lead"
                      className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium mb-1">Operations email</label>
                  <input
                    type="email"
                    required
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="ops@nitosi.ng"
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-medium">
                      {adminStatus?.passcodeConfigured ? 'Server Passcode' : 'Password (min. 8 characters)'}
                    </label>
                    {!needsFirstRunClaim && !adminStatus?.passcodeConfigured && (
                      <button
                        type="button"
                        onClick={() => {
                          setAuthError(null);
                          setShowAdminForgot(true);
                        }}
                        className="text-xs font-medium text-[#B86B49] hover:text-[#22221F] underline underline-offset-4 cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    required
                    minLength={adminStatus?.passcodeConfigured ? 1 : 8}
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={claimOrLoginMutation.isPending}
                  className="w-full bg-[#22221F] py-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                >
                  {needsFirstRunClaim ? 'Claim & Open Operations Console' : 'Sign In to Operations'}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    );
  }

  if (isOverviewError) {
    return (
      <div className="mx-auto max-w-md px-5 py-16 sm:px-8">
        <div className="border border-[#7A2E2E]/30 bg-[#F5F2EA] p-6 space-y-4">
          <h2 className="font-editorial text-2xl text-[#22221F]">Unable to load Operations Console</h2>
          <p className="text-xs text-[#7A2E2E]">
            {overviewError instanceof ApiClientError ? overviewError.message : 'Please try loading the dashboard again.'}
          </p>
          <button
            type="button"
            onClick={() => void refetchOverview()}
            className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (isLoading || !overview) {
    return (
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8 space-y-6">
        <div className="h-24 bg-[#E4DFD3] animate-pulse" />
        <div className="h-72 bg-[#E4DFD3] animate-pulse" />
      </div>
    );
  }

  const checkoutGateConfig = overview.configurations.find((c) => c.key === 'pharmacy_online_checkout_enabled');
  const checkoutEnabled = checkoutGateConfig?.value === 'true';

  const pendingProductsCount = overview.pharmacyProducts.filter(
    (p) => p.listingStatus === 'PENDING_ADMIN_APPROVAL' || p.regulatoryClassification === 'NOT_APPROVED',
  ).length;

  const visibleProducts = overview.pharmacyProducts.filter((p) =>
    productFilter === 'PENDING'
      ? p.listingStatus === 'PENDING_ADMIN_APPROVAL' || p.regulatoryClassification === 'NOT_APPROVED'
      : true,
  );

  const filteredUsers = overview.users.filter(
    (u) =>
      u.full_name.toLowerCase().includes(userSearch.toLowerCase()) ||
      (u.email || '').toLowerCase().includes(userSearch.toLowerCase()) ||
      (u.phone || '').toLowerCase().includes(userSearch.toLowerCase()),
  );

  return (
    <div className="mx-auto max-w-[1280px] px-5 py-10 sm:px-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#22221F]/12 pb-6">
        <div className="space-y-1.5">
          <NitosiLogo size="sm" />
          <div className="text-xs font-medium text-[#B86B49]">Nítòsí Operations · Administration</div>
          <h1 className="font-editorial text-4xl text-[#22221F]">Verification, Pharmacy Safety &amp; Audit</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => runExpiryMutation.mutate()}
            className="inline-flex items-center gap-1.5 border border-[#22221F] px-3.5 py-2 text-xs font-medium hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Run Expiry Sweep</span>
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1.5 border border-[#22221F]/25 px-3.5 py-2 text-xs font-medium cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* Central Pharmaceutical Checkout Feature Gate Banner */}
      <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#22221F]">
            <ShieldCheck className="h-4 w-4 text-[#2C4A2B]" aria-hidden="true" />
            <span>
              Central Gate (<code className="font-mono">pharmacy_online_checkout_enabled</code>):{' '}
              <span className={checkoutEnabled ? 'text-[#2C4A2B]' : 'text-[#8C4D30]'}>
                {checkoutEnabled ? 'ENABLED' : 'DISABLED (Enquiry-only)'}
              </span>
            </span>
          </div>
          <p className="text-xs text-[#45443F]">
            Governs whether verified pharmacies can accept online orders for Admin-approved OTC, pharmacist-review, and prescription products (controlled drugs always remain blocked).
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            updateConfigMutation.mutate({
              key: 'pharmacy_online_checkout_enabled',
              value: checkoutEnabled ? 'false' : 'true',
            })
          }
          className={`px-4 py-2 text-xs font-medium shrink-0 cursor-pointer ${
            checkoutEnabled
              ? 'border border-[#7A2E2E] text-[#7A2E2E] hover:bg-[#7A2E2E] hover:text-[#EDE9DF]'
              : 'bg-[#2C4A2B] text-[#EDE9DF]'
          }`}
        >
          {checkoutEnabled ? 'Disable Online Checkout' : 'Enable Pharmacy Checkout'}
        </button>
      </div>

      {/* Platform Analytics Summary */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Searches Logged</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{overview.analytics.totalSearches}</div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Total Enquiries</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{overview.analytics.enquiriesSubmitted}</div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Confirmed Stock</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#2C4A2B]">
            {overview.analytics.enquiriesConfirmed}
          </div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Orders Placed</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{overview.analytics.ordersPlaced}</div>
        </div>
        <div className="border border-[#22221F]/15 bg-[#F5F2EA] p-4">
          <div className="text-xs text-[#45443F]">Paid Orders</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#2C4A2B]">
            {overview.analytics.ordersPaid}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#22221F]/12 pb-3">
        {(
          [
            { id: 'verifications', label: `Providers (${overview.businesses.length})` },
            {
              id: 'products',
              label: `Pharmacy Safety (${overview.pharmacyProducts.length}${pendingProductsCount > 0 ? ` · ${pendingProductsCount} pending` : ''})`,
            },
            { id: 'guides', label: `Editorial Guides (${adminGuidesData?.articles.length ?? 0})` },
            { id: 'monitoring', label: `Enquiries & Orders` },
            { id: 'financials', label: `Financial Ops & Wallets` },
            { id: 'users', label: `Users (${overview.users.length})` },
            { id: 'tickets', label: `Tickets (${overview.tickets.length})` },
            { id: 'audit', label: `Audit Logs & Config` },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 text-xs font-medium cursor-pointer ${
              tab === t.id
                ? 'bg-[#22221F] text-[#EDE9DF]'
                : 'border border-[#22221F]/15 bg-[#F5F2EA] text-[#45443F]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'verifications' && (
        <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
          {[...overview.businesses]
            .sort((a, b) => {
              const priority = (s: VerificationStatus) =>
                s === 'PENDING' || s === 'PENDING_REVIEW'
                  ? 0
                  : s === 'RESUBMISSION_REQUIRED'
                    ? 1
                    : s === 'UNVERIFIED'
                      ? 2
                      : s === 'REJECTED'
                        ? 3
                        : s === 'VERIFIED'
                          ? 4
                          : 5;
              return priority(a.verificationStatus) - priority(b.verificationStatus);
            })
            .map((biz) => {
              const ver = overview.verificationsByBusinessId?.[biz.id] ?? null;
              const statusInfo = describeVerification(biz.verificationStatus);
              const noteDraft = verNoteDraft[biz.id] ?? '';

              return (
                <div key={biz.id} className="p-5 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#45443F]">
                        <span className="font-semibold text-[#22221F]">
                          {ver?.submittedCategory || biz.type}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{ver?.submittedArea || biz.area}</span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-semibold ${statusInfo.toneClass}`}>
                          {biz.verificationStatus} ({statusInfo.label})
                        </span>
                        {biz.isDemo && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[11px] text-[#45443F]">Demo fixture</span>
                          </>
                        )}
                      </div>
                      <div className="text-base font-semibold text-[#22221F]">
                        {ver?.submittedBusinessName || biz.name}
                      </div>
                      <div className="text-xs text-[#45443F]">
                        {ver?.submittedAddress || biz.address} · {ver?.submittedPhone || biz.phone}
                      </div>
                      {(ver?.submittedLicenseRef || biz.pcnLicenseRef) && (
                        <div className="text-xs font-mono text-[#22221F]">
                          PCN Ref: {ver?.submittedLicenseRef || biz.pcnLicenseRef} ·{' '}
                          {ver?.submittedPharmacistName || biz.superintendentPharmacist}
                        </div>
                      )}
                      {ver && (
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[#45443F]">
                          {ver.submittedAt && <span>Submitted: {formatWatTime(ver.submittedAt)}</span>}
                          {ver.reviewedAt && <span>Reviewed: {formatWatTime(ver.reviewedAt)}</span>}
                          {ver.reviewerEmail && <span>By: {ver.reviewerEmail}</span>}
                        </div>
                      )}
                      {ver?.reviewNote && (
                        <div className="text-xs text-[#45443F] bg-[#EDE9DF] border border-[#22221F]/10 px-3 py-1.5">
                          Last note: {ver.reviewNote}
                        </div>
                      )}
                    </div>

                    {ver && ver.photos.length > 0 && (
                      <div className="flex flex-wrap gap-2 shrink-0">
                        {ver.photos.map((photo) => (
                          <button
                            key={photo.id}
                            type="button"
                            onClick={() =>
                              setInspectPhoto({
                                id: photo.id,
                                alt: `${biz.name} — ${photo.originalFilename}`,
                              })
                            }
                            className="group relative border border-[#22221F]/20 hover:border-[#B86B49] cursor-pointer"
                            title={`Inspect ${photo.originalFilename}`}
                          >
                            <PrivateVerificationImage
                              photoId={photo.id}
                              alt={`${biz.name} premises`}
                              className="h-20 w-28 object-cover"
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="border-t border-[#22221F]/10 pt-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => setVerNoteDraft({ ...verNoteDraft, [biz.id]: e.target.value })}
                      placeholder="Review note / approval confirmation / rejection reason..."
                      aria-label={`Verification review note for ${biz.name}`}
                      className="flex-1 min-w-0 border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 text-xs text-[#22221F]"
                    />
                    <div className="flex flex-wrap gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={verifyBizMutation.isPending || biz.verificationStatus === 'VERIFIED'}
                        onClick={() =>
                          verifyBizMutation.mutate({
                            id: biz.id,
                            verificationStatus: 'VERIFIED',
                            hoursVerified: true,
                            reviewNote:
                              noteDraft.trim() || 'Verified business credentials and premises details.',
                          })
                        }
                        className="bg-[#2C4A2B] px-3.5 py-2 text-xs font-medium text-[#EDE9DF] disabled:opacity-40 cursor-pointer"
                      >
                        Approve &amp; Verify
                      </button>
                      <button
                        type="button"
                        disabled={
                          verifyBizMutation.isPending ||
                          biz.verificationStatus === 'RESUBMISSION_REQUIRED'
                        }
                        onClick={() =>
                          verifyBizMutation.mutate({
                            id: biz.id,
                            verificationStatus: 'RESUBMISSION_REQUIRED',
                            hoursVerified: false,
                            reviewNote:
                              noteDraft.trim() ||
                              'Please upload clearer premises photographs or update your operating details.',
                          })
                        }
                        className="border border-[#8C4D30] px-3.5 py-2 text-xs font-medium text-[#8C4D30] disabled:opacity-40 cursor-pointer"
                      >
                        Request Resubmission
                      </button>
                      <button
                        type="button"
                        disabled={verifyBizMutation.isPending || biz.verificationStatus === 'REJECTED'}
                        onClick={() =>
                          verifyBizMutation.mutate({
                            id: biz.id,
                            verificationStatus: 'REJECTED',
                            hoursVerified: false,
                            reviewNote:
                              noteDraft.trim() || 'Application declined during Nítòsí verification review.',
                          })
                        }
                        className="border border-[#7A2E2E]/60 px-3.5 py-2 text-xs font-medium text-[#7A2E2E] disabled:opacity-40 cursor-pointer"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={verifyBizMutation.isPending || biz.verificationStatus === 'SUSPENDED'}
                        onClick={() =>
                          verifyBizMutation.mutate({
                            id: biz.id,
                            verificationStatus: 'SUSPENDED',
                            hoursVerified: false,
                            reviewNote:
                              noteDraft.trim() || 'Listing suspended by Nítòsí Operations.',
                          })
                        }
                        className="border border-[#7A2E2E] px-3.5 py-2 text-xs font-medium text-[#7A2E2E] disabled:opacity-40 cursor-pointer"
                      >
                        Suspend
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {tab === 'products' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#45443F]">
              Assign product regulatory classifications. Merchants cannot alter or bypass Admin safety status.
            </p>
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                onClick={() => setProductFilter('ALL')}
                className={`px-3 py-1.5 cursor-pointer ${
                  productFilter === 'ALL'
                    ? 'bg-[#22221F] text-[#EDE9DF]'
                    : 'border border-[#22221F]/20 bg-[#F5F2EA]'
                }`}
              >
                All ({overview.pharmacyProducts.length})
              </button>
              <button
                type="button"
                onClick={() => setProductFilter('PENDING')}
                className={`px-3 py-1.5 cursor-pointer ${
                  productFilter === 'PENDING'
                    ? 'bg-[#B86B49] text-[#EDE9DF]'
                    : 'border border-[#22221F]/20 bg-[#F5F2EA]'
                }`}
              >
                Needs Review ({pendingProductsCount})
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
            {visibleProducts.map((prod) => {
              const selectedClass = classDraft[prod.id] ?? prod.regulatoryClassification;
              const selectedStatus = statusDraft[prod.id] ?? prod.listingStatus;
              const reason = reasonDraft[prod.id] ?? 'Reviewed against Nigerian PCN retail pharmacy safety schedule';
              const reg = describeRegulatoryClassification(prod.regulatoryClassification, prod.listingStatus);

              return (
                <div key={prod.id} className="p-4 sm:p-5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="text-xs text-[#45443F]">
                        {prod.businessName} · {prod.category} ·{' '}
                        <span className={`font-semibold ${reg.toneClass}`}>{reg.label}</span>
                      </div>
                      <div className="text-sm font-semibold text-[#22221F]">
                        {prod.name} ({prod.strengthOrPack})
                      </div>
                      <div className="text-xs text-[#45443F]">
                        {formatNairaFromKobo(prod.indicativePriceKobo)} · Stock: {prod.stockQuantity} · Status:{' '}
                        <span className="font-mono">{prod.listingStatus}</span>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 pt-2 border-t border-[#22221F]/10 text-xs">
                    <div className="sm:col-span-4">
                      <select
                        value={selectedClass}
                        aria-label={`Classification for ${prod.name}`}
                        onChange={(e) =>
                          setClassDraft({
                            ...classDraft,
                            [prod.id]: e.target.value as ProductRegulatoryClassification,
                          })
                        }
                        className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-2 text-xs"
                      >
                        <option value="ELIGIBLE_ORDINARY">ELIGIBLE_ORDINARY (OTC)</option>
                        <option value="REQUIRES_PHARMACIST_REVIEW">REQUIRES_PHARMACIST_REVIEW</option>
                        <option value="REQUIRES_PRESCRIPTION">REQUIRES_PRESCRIPTION</option>
                        <option value="PROHIBITED_CONTROLLED">PROHIBITED_CONTROLLED (Blocked)</option>
                        <option value="NOT_APPROVED">NOT_APPROVED</option>
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <select
                        value={selectedStatus}
                        aria-label={`Listing status for ${prod.name}`}
                        onChange={(e) =>
                          setStatusDraft({
                            ...statusDraft,
                            [prod.id]: e.target.value as ProductListingStatus,
                          })
                        }
                        className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-2 text-xs"
                      >
                        <option value="ACTIVE">ACTIVE</option>
                        <option value="PENDING_ADMIN_APPROVAL">PENDING_ADMIN_APPROVAL</option>
                        <option value="PAUSED">PAUSED</option>
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        value={reason}
                        aria-label={`Audit reason for ${prod.name}`}
                        onChange={(e) => setReasonDraft({ ...reasonDraft, [prod.id]: e.target.value })}
                        placeholder="Compliance reason"
                        className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-2 text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <button
                        type="button"
                        disabled={classifyProductMutation.isPending}
                        onClick={() =>
                          classifyProductMutation.mutate({
                            id: prod.id,
                            regulatoryClassification: selectedClass,
                            listingStatus: selectedStatus,
                            reason,
                          })
                        }
                        className="w-full bg-[#22221F] py-2 px-3 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
                      >
                        Save Class
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'guides' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#45443F]">
              Published Osogbo editorial guides are automatically indexed in <code className="font-mono">/sitemap.xml</code> and served via SSR HTML.
            </p>
            <a
              href="/guides"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-medium text-[#B86B49] hover:text-[#22221F] underline underline-offset-4"
            >
              Open Public Guides Hub
            </a>
          </div>
          <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
            {(adminGuidesData?.articles ?? []).map((art) => (
              <div key={art.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs text-[#45443F]">
                    <span>{art.category}</span>
                    <span aria-hidden="true"> · </span>
                    <span className={art.status === 'PUBLISHED' ? 'font-semibold text-[#2C4A2B]' : 'font-semibold text-[#8C4D30]'}>
                      {art.status}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono">/guides/{art.slug}</span>
                  </div>
                  <div className="text-sm font-semibold text-[#22221F]">{art.title}</div>
                  <p className="text-xs text-[#45443F] line-clamp-2">{art.metaDescription}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={toggleGuideStatusMutation.isPending}
                    onClick={() =>
                      toggleGuideStatusMutation.mutate({
                        id: art.id,
                        status: art.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED',
                      })
                    }
                    className={`px-3.5 py-2 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                      art.status === 'PUBLISHED'
                        ? 'border border-[#8C4D30] text-[#8C4D30] hover:bg-[#8C4D30] hover:text-[#EDE9DF]'
                        : 'bg-[#2C4A2B] text-[#EDE9DF]'
                    }`}
                  >
                    {art.status === 'PUBLISHED' ? 'Move to Draft' : 'Publish Guide'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'monitoring' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="space-y-3">
            <h2 className="font-editorial text-2xl">Recent Pharmacy Enquiries</h2>
            <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA] text-xs">
              {overview.enquiries.map((e) => (
                <div key={e.id} className="p-3.5 flex justify-between gap-3">
                  <div>
                    <div className="font-mono font-semibold">
                      {e.reference_code} · {e.status}
                    </div>
                    <div>
                      {e.requested_query} → {e.business_name}
                    </div>
                    <div className="text-[#45443F]">Customer: {e.customer_name}</div>
                  </div>
                  <div className="font-mono text-[11px] text-[#45443F] tabular-nums text-right">
                    {formatWatTime(e.created_at)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="font-editorial text-2xl">Orders &amp; Payment Status</h2>
            <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA] text-xs">
              {overview.orders.map((o) => (
                <div key={o.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-mono font-semibold">
                      {o.orderNumber} · {formatNairaFromKobo(o.totalKobo)} · {o.orderCategory}
                    </div>
                    <div>
                      {o.businessName} · {o.status}
                    </div>
                    <div className="text-[#45443F]">
                      {o.paymentProvider}: {o.paymentStatus} ({o.paymentReference})
                    </div>
                  </div>
                  {(o.paymentStatus === 'PAID' || o.paymentStatus === 'PARTIALLY_REFUNDED') && (
                    <button
                      type="button"
                      onClick={() => {
                        const remainingKobo = Math.max(0, o.totalKobo - (o.refundedKobo ?? 0));
                        setRefundTarget(o);
                        setRefundAmountNaira((remainingKobo / 100).toFixed(0));
                        setRefundDestination('WALLET');
                        setRefundReason('Operational refund issued by Nítòsí Operations');
                      }}
                      className="border border-[#7A2E2E] px-2.5 py-1.5 text-[11px] text-[#7A2E2E] hover:bg-[#7A2E2E] hover:text-[#EDE9DF] cursor-pointer"
                    >
                      Issue Refund
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'financials' && <AdminFinancialOpsPanel />}

      {tab === 'users' && (
        <div className="space-y-4">
          <input
            type="text"
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Search users by name or email..."
            className="w-full max-w-md border border-[#22221F]/25 bg-[#F5F2EA] px-3.5 py-2 text-xs"
          />

          {/* Mobile Stacked Cards */}
          <div className="md:hidden divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA]">
            {filteredUsers.map((u) => (
              <div key={u.id} className="p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#22221F]">{u.full_name}</span>
                  <span className="font-mono text-[11px] text-[#B86B49]">{u.role}</span>
                </div>
                <div className="font-mono text-[#45443F] break-all">{u.email || `USSD · ${u.phone}`}</div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[#45443F]">{u.default_area}</span>
                  {u.role !== 'ADMIN' && (
                    <button
                      type="button"
                      onClick={() =>
                        suspendUserMutation.mutate({ id: u.id, suspended: u.is_suspended === 0 })
                      }
                      className="underline underline-offset-4 text-[#7A2E2E] cursor-pointer"
                    >
                      {u.is_suspended === 1 ? 'Restore' : 'Suspend'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto border border-[#22221F]/15 bg-[#F5F2EA]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#22221F]/12 text-[#45443F]">
                <tr>
                  <th className="p-3">Name</th>
                  <th className="p-3">Email / Phone</th>
                  <th className="p-3">Role</th>
                  <th className="p-3">Area</th>
                  <th className="p-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#22221F]/10">
                {filteredUsers.map((u) => (
                  <tr key={u.id}>
                    <td className="p-3 font-medium">{u.full_name}</td>
                    <td className="p-3 font-mono">{u.email || `USSD · ${u.phone}`}</td>
                    <td className="p-3">{u.role}</td>
                    <td className="p-3">{u.default_area}</td>
                    <td className="p-3 text-right">
                      {u.role !== 'ADMIN' && (
                        <button
                          type="button"
                          onClick={() =>
                            suspendUserMutation.mutate({ id: u.id, suspended: u.is_suspended === 0 })
                          }
                          className="underline underline-offset-4 text-[#7A2E2E] cursor-pointer"
                        >
                          {u.is_suspended === 1 ? 'Restore' : 'Suspend'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'tickets' && (
        <div className="divide-y divide-[#22221F]/12 border border-[#22221F]/15 bg-[#F5F2EA]">
          {overview.tickets.length === 0 ? (
            <div className="p-6 text-xs text-[#45443F]">No customer or merchant support tickets open.</div>
          ) : (
            overview.tickets.map((t) => (
              <div key={t.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs">
                <div className="space-y-1">
                  <div className="font-mono font-semibold">
                    {t.referenceCode} · {t.status}
                  </div>
                  <div className="text-sm font-semibold">{t.subject}</div>
                  <div className="text-[#45443F]">{t.description}</div>
                  <div className="text-[#45443F]">Reported by {t.userName}</div>
                </div>
                {t.status !== 'RESOLVED' && (
                  <button
                    type="button"
                    onClick={() =>
                      resolveTicketMutation.mutate({
                        id: t.id,
                        resolutionNote: 'Investigated and resolved by Nítòsí Operations.',
                      })
                    }
                    className="bg-[#22221F] px-4 py-2 text-xs font-medium text-[#EDE9DF] shrink-0 cursor-pointer"
                  >
                    Mark Resolved
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 space-y-3">
            <h2 className="font-editorial text-2xl">Immutable Audit Trail</h2>
            <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA] text-xs">
              {overview.auditLogs.length === 0 ? (
                <div className="p-5 text-[#45443F]">No sensitive administrative actions recorded yet.</div>
              ) : (
                overview.auditLogs.map((log) => (
                  <div key={log.id} className="p-3.5 space-y-0.5">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-mono font-semibold">{log.action}</span>
                      <span className="font-mono text-[#45443F] tabular-nums">{formatWatTime(log.createdAt)}</span>
                    </div>
                    <div className="text-[#45443F]">
                      {log.actorEmail} · {log.details}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="lg:col-span-5 space-y-3">
            <h2 className="font-editorial text-2xl">Platform Configuration</h2>
            <div className="divide-y divide-[#22221F]/10 border border-[#22221F]/15 bg-[#F5F2EA] text-xs">
              {overview.configurations.map((cfg) => (
                <div key={cfg.key} className="p-4 space-y-1.5">
                  <div className="font-mono font-semibold text-[#22221F] break-all">{cfg.key}</div>
                  <div className="text-[#45443F]">{cfg.description}</div>
                  <div className="flex gap-2 pt-1">
                    <input
                      type="text"
                      defaultValue={cfg.value}
                      id={`cfg-${cfg.key}`}
                      className="flex-1 min-w-0 border border-[#22221F]/25 bg-[#EDE9DF] px-2.5 py-1.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const el = document.getElementById(`cfg-${cfg.key}`) as HTMLInputElement | null;
                        if (el) updateConfigMutation.mutate({ key: cfg.key, value: el.value });
                      }}
                      className="bg-[#22221F] px-3 py-1.5 text-xs text-[#EDE9DF] shrink-0 cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {refundTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Issue order refund"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#22221F]/75 p-4"
          onClick={() => setRefundTarget(null)}
        >
          <form
            className="max-w-md w-full border border-[#22221F] bg-[#F5F2EA] p-6 space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const naira = Number(refundAmountNaira) || 0;
              refundOrderMutation.mutate({
                orderId: refundTarget.id,
                amountNaira: naira > 0 ? naira : undefined,
                refundDestination,
                reason: refundReason.trim(),
              });
            }}
          >
            <div className="flex items-center justify-between border-b border-[#22221F]/12 pb-3">
              <div>
                <div className="font-mono font-semibold text-sm">{refundTarget.orderNumber}</div>
                <div className="text-[#45443F]">
                  Paid: {formatNairaFromKobo(refundTarget.totalKobo)} · Already refunded:{' '}
                  {formatNairaFromKobo(refundTarget.refundedKobo ?? 0)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="p-1 text-[#45443F] hover:text-[#22221F] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label className="block font-medium mb-1">Refund Amount (₦)</label>
              <input
                type="number"
                min={1}
                step={1}
                required
                value={refundAmountNaira}
                onChange={(e) => setRefundAmountNaira(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium mb-1">Refund Destination</label>
              <select
                value={refundDestination}
                onChange={(e) => setRefundDestination(e.target.value as 'WALLET' | 'ORIGINAL')}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2"
              >
                <option value="WALLET">Credit Customer Nítòsí Wallet (Instant)</option>
                <option value="ORIGINAL">Original Payment Method (Ledger / Gateway)</option>
              </select>
            </div>

            <div>
              <label className="block font-medium mb-1">Audit Reason</label>
              <input
                type="text"
                required
                minLength={4}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2"
              />
            </div>

            <button
              type="submit"
              disabled={refundOrderMutation.isPending}
              className="w-full bg-[#7A2E2E] py-2.5 font-medium text-[#EDE9DF] hover:bg-[#5f2222] cursor-pointer"
            >
              {refundOrderMutation.isPending ? 'Processing Refund...' : 'Confirm & Post Refund'}
            </button>
          </form>
        </div>
      )}

      {inspectPhoto && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Inspect premises photograph"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#22221F]/75 p-4"
          onClick={() => setInspectPhoto(null)}
        >
          <div
            className="relative max-w-2xl w-full border border-[#22221F]/25 bg-[#F5F2EA] p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#22221F] truncate">{inspectPhoto.alt}</span>
              <button
                type="button"
                onClick={() => setInspectPhoto(null)}
                aria-label="Close preview"
                className="p-1.5 text-[#45443F] hover:text-[#22221F] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <PrivateVerificationImage
              photoId={inspectPhoto.id}
              alt={inspectPhoto.alt}
              className="max-h-[75vh] w-full object-contain bg-[#EDE9DF]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
