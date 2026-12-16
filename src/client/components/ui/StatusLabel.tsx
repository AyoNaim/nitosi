import { Check, Clock, HelpCircle, AlertCircle, ShieldCheck, ShieldAlert } from 'lucide-react';
import type { AvailabilityConfidence, VerificationStatus } from '../../../shared/types';
import { describeConfidence, describeVerification } from '../../lib/format';

export function ConfidenceLabel({ confidence }: { confidence: AvailabilityConfidence }) {
  const info = describeConfidence(confidence);
  const Icon =
    confidence === 'PROVIDER_CONFIRMED'
      ? Check
      : confidence === 'AWAITING_CONFIRMATION'
        ? Clock
        : confidence === 'UNAVAILABLE'
          ? AlertCircle
          : HelpCircle;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${info.toneClass}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{info.label}</span>
    </span>
  );
}

export function VerificationLabel({
  status,
  hoursVerified,
  isOpenNow,
}: {
  status: VerificationStatus;
  hoursVerified?: boolean;
  isOpenNow?: boolean;
}) {
  const info = describeVerification(status);
  const Icon =
    status === 'VERIFIED'
      ? ShieldCheck
      : status === 'PENDING' || status === 'PENDING_REVIEW'
        ? Clock
        : status === 'REJECTED' || status === 'RESUBMISSION_REQUIRED' || status === 'SUSPENDED'
          ? ShieldAlert
          : AlertCircle;

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
      <span className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${info.toneClass}`}>
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{info.label}</span>
      </span>
      {hoursVerified && (
        <>
          <span aria-hidden="true" className="text-[#45443F]/40">
            ·
          </span>
          <span className={isOpenNow ? 'text-[#2C4A2B] font-medium' : 'text-[#45443F]'}>
            {isOpenNow ? 'Open now (verified hours)' : 'Closed right now'}
          </span>
        </>
      )}
    </div>
  );
}
