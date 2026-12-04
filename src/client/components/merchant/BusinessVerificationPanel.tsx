import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ShieldCheck,
  Clock,
  AlertCircle,
  Upload,
  Trash2,
  RefreshCw,
  CheckCircle2,
  Camera,
} from 'lucide-react';
import { apiFetch, ApiClientError, uploadBinaryWithProgress } from '../../lib/api';
import { formatWatTime } from '../../lib/format';
import { OSOGBO_AREAS } from '../../../shared/validation';
import type {
  BusinessCategoryChoice,
  BusinessSummary,
  BusinessVerificationRecord,
  VerificationPhotoRecord,
  VerificationStatus,
} from '../../../shared/types';
import { useToastStore } from '../../stores/toastStore';
import { PrivateVerificationImage } from '../ui/PrivateVerificationImage';

const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

interface PendingUploadItem {
  localId: string;
  filename: string;
  previewUrl: string;
  progress: number;
  error: string | null;
  file: File;
}

interface BusinessVerificationPanelProps {
  business: BusinessSummary;
  verification: {
    verificationStatus: VerificationStatus;
    latestVerification: BusinessVerificationRecord | null;
    draftPhotos: VerificationPhotoRecord[];
  };
  defaultOpen?: boolean;
  onSubmitted?: () => void;
}

function inferInitialCategory(
  business: BusinessSummary,
  latest: BusinessVerificationRecord | null,
): BusinessCategoryChoice {
  const prev = latest?.submittedCategory;
  if (
    prev === 'PHARMACY' ||
    prev === 'RESTAURANT' ||
    prev === 'RETAIL' ||
    prev === 'OTHER_LOCAL_BUSINESS'
  ) {
    return prev;
  }
  if (business.type === 'PHARMACY') return 'PHARMACY';
  if (business.type === 'RESTAURANT') return 'RESTAURANT';
  if (business.categoryLabel.toLowerCase().includes('retail')) return 'RETAIL';
  return 'OTHER_LOCAL_BUSINESS';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BusinessVerificationPanel({
  business,
  verification,
  defaultOpen = false,
  onSubmitted,
}: BusinessVerificationPanelProps) {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.pushToast);

  const status = business.verificationStatus;
  const latest = verification.latestVerification;
  const isLocked = status === 'PENDING' || status === 'PENDING_REVIEW' || status === 'VERIFIED' || status === 'SUSPENDED';

  const [formOpen, setFormOpen] = useState(() => {
    if (isLocked) return false;
    return defaultOpen;
  });

  const [businessName, setBusinessName] = useState(latest?.submittedBusinessName || business.name);
  const [businessCategory, setBusinessCategory] = useState<BusinessCategoryChoice>(() =>
    inferInitialCategory(business, latest),
  );
  const [area, setArea] = useState(latest?.submittedArea || business.area || 'Oke-Fia');
  const [address, setAddress] = useState(latest?.submittedAddress || business.address || '');
  const [phone, setPhone] = useState(latest?.submittedPhone || business.phone || '');
  const [pcnLicenseRef, setPcnLicenseRef] = useState(
    latest?.submittedLicenseRef || business.pcnLicenseRef || '',
  );
  const [superintendentPharmacist, setSuperintendentPharmacist] = useState(
    latest?.submittedPharmacistName || business.superintendentPharmacist || '',
  );

  const [selectedPhotos, setSelectedPhotos] = useState<VerificationPhotoRecord[]>(() => {
    const map = new Map<string, VerificationPhotoRecord>();
    if (status === 'REJECTED' || status === 'RESUBMISSION_REQUIRED') {
      for (const p of latest?.photos ?? []) map.set(p.id, p);
    }
    for (const p of verification.draftPhotos) map.set(p.id, p);
    return Array.from(map.values());
  });

  const [uploadingItems, setUploadingItems] = useState<PendingUploadItem[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  const addFileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingPhotoId, setReplacingPhotoId] = useState<string | null>(null);

  useEffect(() => {
    if (defaultOpen && !isLocked) {
      setFormOpen(true);
    }
  }, [defaultOpen, isLocked]);

  useEffect(() => {
    const map = new Map<string, VerificationPhotoRecord>();
    if (status === 'REJECTED' || status === 'RESUBMISSION_REQUIRED') {
      for (const p of latest?.photos ?? []) map.set(p.id, p);
    }
    for (const p of verification.draftPhotos) map.set(p.id, p);
    setSelectedPhotos(Array.from(map.values()));
  }, [status, latest, verification.draftPhotos]);

  const validateClientFile = (file: File): string | null => {
    if (!ALLOWED_IMAGE_MIME.has(file.type)) {
      return `${file.name}: unsupported format. Upload a JPEG, PNG, or WebP photograph.`;
    }
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      return `${file.name}: image must be between 1 KB and 5 MB.`;
    }
    return null;
  };

  const uploadSingleFile = async (file: File, replaceId?: string | null) => {
    const validationErr = validateClientFile(file);
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    if (!replaceId && selectedPhotos.length + uploadingItems.length >= 5) {
      setFormError('Maximum of 5 premises photographs per verification submission.');
      return;
    }

    setFormError(null);
    const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const previewUrl = URL.createObjectURL(file);

    setUploadingItems((prev) => [
      ...prev,
      { localId, filename: file.name, previewUrl, progress: 5, error: null, file },
    ]);

    try {
      const res = await uploadBinaryWithProgress<{ photo: VerificationPhotoRecord }>(
        '/api/merchant/verification/photos',
        file,
        (pct) => {
          setUploadingItems((prev) =>
            prev.map((item) => (item.localId === localId ? { ...item, progress: pct } : item)),
          );
        },
      );

      if (replaceId) {
        const target = selectedPhotos.find((p) => p.id === replaceId);
        if (target && target.verificationId === null) {
          await apiFetch(`/api/merchant/verification/photos/${encodeURIComponent(replaceId)}`, {
            method: 'DELETE',
          }).catch(() => {});
        }
        setSelectedPhotos((prev) =>
          prev.map((p) => (p.id === replaceId ? res.photo : p)),
        );
      } else {
        setSelectedPhotos((prev) => [...prev, res.photo]);
      }

      URL.revokeObjectURL(previewUrl);
      setUploadingItems((prev) => prev.filter((item) => item.localId !== localId));
    } catch (err) {
      const message =
        err instanceof ApiClientError ? err.message : 'Upload failed. Check your connection and retry.';
      setUploadingItems((prev) =>
        prev.map((item) =>
          item.localId === localId ? { ...item, error: message, progress: 0 } : item,
        ),
      );
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) {
      void uploadSingleFile(file);
    }
  };

  const handleReplaceInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = replacingPhotoId;
    e.target.value = '';
    setReplacingPhotoId(null);
    if (file && targetId) {
      void uploadSingleFile(file, targetId);
    }
  };

  const handleRemovePhoto = async (photo: VerificationPhotoRecord) => {
    setFormError(null);
    if (photo.verificationId === null) {
      try {
        await apiFetch(`/api/merchant/verification/photos/${encodeURIComponent(photo.id)}`, {
          method: 'DELETE',
        });
      } catch (err) {
        pushToast({
          title: 'Could not remove photograph',
          detail: err instanceof ApiClientError ? err.message : 'Please try again.',
          tone: 'error',
        });
        return;
      }
    }
    setSelectedPhotos((prev) => prev.filter((p) => p.id !== photo.id));
  };

  const dismissFailedUpload = (item: PendingUploadItem) => {
    URL.revokeObjectURL(item.previewUrl);
    setUploadingItems((prev) => prev.filter((u) => u.localId !== item.localId));
  };

  const retryFailedUpload = (item: PendingUploadItem) => {
    const file = item.file;
    dismissFailedUpload(item);
    void uploadSingleFile(file);
  };

  const submitMutation = useMutation({
    mutationFn: () => {
      if (selectedPhotos.length === 0) {
        throw new Error('Upload at least one photograph of your physical business premises.');
      }
      if (uploadingItems.some((u) => !u.error)) {
        throw new Error('Wait for ongoing photograph uploads to finish before submitting.');
      }
      return apiFetch<{
        verification: BusinessVerificationRecord;
        business: BusinessSummary;
      }>('/api/merchant/verification', {
        method: 'POST',
        body: JSON.stringify({
          businessName: businessName.trim(),
          businessCategory,
          area,
          address: address.trim(),
          phone: phone.trim(),
          photoIds: selectedPhotos.map((p) => p.id),
          pcnLicenseRef: businessCategory === 'PHARMACY' ? pcnLicenseRef.trim() : '',
          superintendentPharmacist:
            businessCategory === 'PHARMACY' ? superintendentPharmacist.trim() : '',
        }),
      });
    },
    onSuccess: () => {
      setFormError(null);
      setFormOpen(false);
      setJustSubmitted(true);
      queryClient.invalidateQueries({ queryKey: ['merchant-workspace'] });
      pushToast({
        title: 'Verification submitted — awaiting review',
        detail: 'Your business will appear in public discovery automatically once approved.',
        tone: 'success',
      });
      onSubmitted?.();
    },
    onError: (err) => {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to submit verification details.';
      setFormError(msg);
    },
  });

  if (status === 'VERIFIED') {
    return (
      <section
        aria-label="Business verification status"
        className="border border-[#2C4A2B]/35 bg-[#F5F2EA] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-[#2C4A2B] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[#2C4A2B]">
              Verified &amp; live in public discovery
            </div>
            <p className="text-xs text-[#45443F]">
              Customers in {business.area} and across Osogbo can automatically discover your storefront, catalogue, and enquiry desk.
            </p>
          </div>
        </div>
        {latest?.reviewedAt && (
          <div className="font-mono text-[11px] text-[#45443F] shrink-0">
            Approved {formatWatTime(latest.reviewedAt)}
          </div>
        )}
      </section>
    );
  }

  if (status === 'SUSPENDED') {
    return (
      <section
        aria-label="Business verification status"
        className="border border-[#7A2E2E]/40 bg-[#7A2E2E]/8 p-5 space-y-2"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-[#7A2E2E]">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Business listing suspended</span>
        </div>
        <p className="text-xs text-[#22221F] leading-relaxed">
          Your storefront is temporarily hidden from public discovery.{' '}
          {latest?.reviewNote ? `Reason: ${latest.reviewNote}` : 'Contact Nítòsí Operations support for review.'}
        </p>
      </section>
    );
  }

  if (status === 'PENDING' || status === 'PENDING_REVIEW') {
    return (
      <section
        aria-label="Business verification status"
        className="border border-[#8C4D30]/35 bg-[#F5F2EA] p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Clock className="h-5 w-5 text-[#8C4D30] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[#8C4D30]">
                {justSubmitted ? 'Verification submitted — awaiting review' : 'Verification under administrative review'}
              </div>
              <p className="text-xs text-[#45443F] leading-relaxed">
                Your submission is locked while Nítòsí Operations checks your details and premises photographs. Once approved, your business goes live automatically.
              </p>
            </div>
          </div>
          {latest?.submittedAt && (
            <div className="font-mono text-[11px] text-[#45443F] shrink-0">
              Submitted {formatWatTime(latest.submittedAt)}
            </div>
          )}
        </div>

        {latest && (
          <div className="border-t border-[#22221F]/10 pt-4 grid grid-cols-1 md:grid-cols-12 gap-4 text-xs">
            <div className="md:col-span-6 space-y-1 text-[#45443F]">
              <div>
                Business: <strong className="text-[#22221F]">{latest.submittedBusinessName || business.name}</strong>
              </div>
              <div>
                Category: <span className="text-[#22221F]">{latest.submittedCategory || business.categoryLabel}</span>
              </div>
              <div>
                Location: <span className="text-[#22221F]">{latest.submittedAddress} ({latest.submittedArea})</span>
              </div>
              <div>
                Phone: <span className="font-mono text-[#22221F]">{latest.submittedPhone}</span>
              </div>
            </div>
            {latest.photos.length > 0 && (
              <div className="md:col-span-6 flex flex-wrap gap-2">
                {latest.photos.map((photo) => (
                  <PrivateVerificationImage
                    key={photo.id}
                    photoId={photo.id}
                    alt={photo.originalFilename}
                    className="h-16 w-24 object-cover border border-[#22221F]/20"
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  const isResubmit = status === 'REJECTED' || status === 'RESUBMISSION_REQUIRED';

  return (
    <section
      aria-label="Business verification onboarding"
      className={`border p-5 sm:p-6 space-y-5 ${
        status === 'REJECTED'
          ? 'border-[#7A2E2E]/40 bg-[#F5F2EA]'
          : 'border-[#B86B49]/50 bg-[#F5F2EA]'
      }`}
    >
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#B86B49]">
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {status === 'REJECTED'
                ? 'Verification Declined — Action Required'
                : status === 'RESUBMISSION_REQUIRED'
                  ? 'Additional Information Requested'
                  : 'Complete Verification to Go Live'}
            </span>
          </div>
          <h2 className="font-editorial text-2xl sm:text-3xl text-[#22221F]">
            {isResubmit
              ? 'Update your details and resubmit verification'
              : 'Your business is not publicly listed yet'}
          </h2>
          <p className="text-xs text-[#45443F] max-w-[66ch] leading-relaxed">
            {isResubmit
              ? 'Your previous details and photographs are preserved below so you do not have to start from scratch.'
              : 'Confirm your basic business details and upload at least one clear photograph of your physical storefront or premises. Once approved by an administrator, customers discover you automatically.'}
          </p>
        </div>

        {!formOpen && (
          <button
            type="button"
            onClick={() => setFormOpen(true)}
            className="min-h-[44px] bg-[#22221F] px-6 py-3 text-xs font-semibold text-[#EDE9DF] hover:bg-[#B86B49] transition-colors shrink-0 cursor-pointer"
          >
            {isResubmit ? 'Update & Resubmit Verification' : 'Verify your business'}
          </button>
        )}
      </div>

      {isResubmit && latest?.reviewNote && (
        <div className="border border-[#7A2E2E]/30 bg-[#7A2E2E]/8 px-4 py-3 text-xs text-[#7A2E2E]">
          <strong>Administrator note:</strong> {latest.reviewNote}
        </div>
      )}

      {formOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitMutation.mutate();
          }}
          className="border-t border-[#22221F]/12 pt-5 space-y-5"
        >
          {formError && (
            <div
              role="alert"
              className="border border-[#7A2E2E]/35 bg-[#7A2E2E]/10 px-4 py-3 text-xs text-[#7A2E2E]"
            >
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="verify-biz-name" className="block text-xs font-medium text-[#22221F] mb-1">
                Business name
              </label>
              <input
                id="verify-biz-name"
                type="text"
                required
                minLength={2}
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
              />
            </div>

            <div>
              <label htmlFor="verify-biz-category" className="block text-xs font-medium text-[#22221F] mb-1">
                Business category
              </label>
              <select
                id="verify-biz-category"
                value={businessCategory}
                onChange={(e) => setBusinessCategory(e.target.value as BusinessCategoryChoice)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
              >
                <option value="PHARMACY">Pharmacy</option>
                <option value="RESTAURANT">Restaurant</option>
                <option value="RETAIL">Retail</option>
                <option value="OTHER_LOCAL_BUSINESS">Other local business</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="verify-biz-area" className="block text-xs font-medium text-[#22221F] mb-1">
                Operating area
              </label>
              <select
                id="verify-biz-area"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
              >
                {OSOGBO_AREAS.filter((a) => a !== 'All Osogbo').map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="verify-biz-address" className="block text-xs font-medium text-[#22221F] mb-1">
                Street address / operating location
              </label>
              <input
                id="verify-biz-address"
                type="text"
                required
                minLength={5}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="e.g. 24 Gbongan-Osogbo Road, beside Oke-Fia junction"
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="verify-biz-phone" className="block text-xs font-medium text-[#22221F] mb-1">
                Business phone number
              </label>
              <input
                id="verify-biz-phone"
                type="tel"
                required
                minLength={7}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+234 803 ..."
                className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
              />
            </div>

            {businessCategory === 'PHARMACY' && (
              <>
                <div>
                  <label htmlFor="verify-pcn" className="block text-xs font-medium text-[#22221F] mb-1">
                    PCN premise ref (optional)
                  </label>
                  <input
                    id="verify-pcn"
                    type="text"
                    value={pcnLicenseRef}
                    onChange={(e) => setPcnLicenseRef(e.target.value)}
                    placeholder="PCN-OS-..."
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
                  />
                </div>
                <div>
                  <label htmlFor="verify-pharmacist" className="block text-xs font-medium text-[#22221F] mb-1">
                    Superintendent pharmacist (optional)
                  </label>
                  <input
                    id="verify-pharmacist"
                    type="text"
                    value={superintendentPharmacist}
                    onChange={(e) => setSuperintendentPharmacist(e.target.value)}
                    placeholder="Pharm. Full Name"
                    className="w-full border border-[#22221F]/25 bg-[#EDE9DF] px-3 py-2.5 text-sm text-[#22221F]"
                  />
                </div>
              </>
            )}
          </div>

          {/* Premises Photograph Upload */}
          <div className="space-y-3 border border-[#22221F]/15 bg-[#EDE9DF] p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#22221F]">
                  Physical premises photograph(s) (minimum 1, up to 5)
                </div>
                <p className="text-[11px] text-[#45443F]">
                  Upload storefront signage, interior counter, dining space, or shopfront (JPEG, PNG, or WebP, max 5 MB each). Stored securely off public paths.
                </p>
              </div>
              <button
                type="button"
                disabled={selectedPhotos.length + uploadingItems.length >= 5}
                onClick={() => addFileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 border border-[#22221F] bg-[#F5F2EA] px-4 py-2 text-xs font-medium text-[#22221F] hover:bg-[#22221F] hover:text-[#EDE9DF] disabled:opacity-45 shrink-0 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add Photograph</span>
              </button>
            </div>

            <input
              ref={addFileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={handleFileInputChange}
              className="hidden"
              aria-label="Upload physical premises photograph"
            />
            <input
              ref={replaceInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleReplaceInputChange}
              className="hidden"
              aria-label="Replace physical premises photograph"
            />

            {(selectedPhotos.length > 0 || uploadingItems.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
                {selectedPhotos.map((photo) => (
                  <div
                    key={photo.id}
                    className="border border-[#22221F]/15 bg-[#F5F2EA] p-2.5 flex flex-col gap-2"
                  >
                    <PrivateVerificationImage
                      photoId={photo.id}
                      alt={photo.originalFilename}
                      className="h-32 w-full object-cover border border-[#22221F]/10"
                    />
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="min-w-0">
                        <div className="font-medium text-[#22221F] truncate">
                          {photo.originalFilename}
                        </div>
                        <div className="font-mono text-[#45443F] flex items-center gap-1">
                          <CheckCircle2 className="h-3 w-3 text-[#2C4A2B]" aria-hidden="true" />
                          <span>{formatBytes(photo.sizeBytes)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setReplacingPhotoId(photo.id);
                            replaceInputRef.current?.click();
                          }}
                          className="border border-[#22221F]/25 px-2 py-1 text-[11px] hover:bg-[#22221F] hover:text-[#EDE9DF] cursor-pointer"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemovePhoto(photo)}
                          aria-label={`Remove ${photo.originalFilename}`}
                          className="border border-[#7A2E2E]/40 p-1 text-[#7A2E2E] hover:bg-[#7A2E2E] hover:text-[#EDE9DF] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {uploadingItems.map((item) => (
                  <div
                    key={item.localId}
                    className="border border-[#22221F]/15 bg-[#F5F2EA] p-2.5 flex flex-col gap-2"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.filename}
                      className="h-32 w-full object-cover border border-[#22221F]/10 opacity-75"
                    />
                    <div className="space-y-1.5 text-[11px]">
                      <div className="font-medium text-[#22221F] truncate">{item.filename}</div>
                      {item.error ? (
                        <div className="space-y-1.5">
                          <div className="text-[#7A2E2E] leading-snug">{item.error}</div>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => retryFailedUpload(item)}
                              className="inline-flex items-center gap-1 bg-[#22221F] px-2 py-1 text-[#EDE9DF] cursor-pointer"
                            >
                              <RefreshCw className="h-3 w-3" aria-hidden="true" />
                              <span>Retry</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => dismissFailedUpload(item)}
                              className="border border-[#22221F]/25 px-2 py-1 cursor-pointer"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="flex justify-between font-mono text-[#45443F] mb-1">
                            <span>Uploading...</span>
                            <span>{item.progress}%</span>
                          </div>
                          <div className="h-1.5 w-full bg-[#E4DFD3] overflow-hidden">
                            <div
                              className="h-full bg-[#B86B49] transition-all"
                              style={{ width: `${item.progress}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
              className="border border-[#22221F]/25 px-4 py-2.5 text-xs font-medium text-[#45443F] hover:text-[#22221F] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitMutation.isPending || uploadingItems.some((u) => !u.error)}
              className="min-h-[44px] bg-[#22221F] px-6 py-2.5 text-xs font-semibold text-[#EDE9DF] hover:bg-[#B86B49] disabled:opacity-50 cursor-pointer"
            >
              {submitMutation.isPending ? 'Submitting...' : 'Submit Business for Verification'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
