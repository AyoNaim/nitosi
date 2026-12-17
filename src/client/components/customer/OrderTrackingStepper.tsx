import { Check, AlertTriangle, Clock, ShieldCheck } from 'lucide-react';
import type { OrderRecord, OrderStatus } from '../../../shared/types';
import { describeOrderStatus, formatWatTime } from '../../lib/format';

export interface TrackingStage {
  id: string;
  label: string;
  matches: OrderStatus[];
}

export const TERMINAL_ORDER_STATUSES: OrderStatus[] = [
  'DELIVERED',
  'REJECTED',
  'CANCELLED',
  'PAYMENT_FAILED',
  'REFUND_PENDING',
  'REFUNDED',
];

const NON_PROGRESS_TERMINAL_STATUSES: OrderStatus[] = [
  'REJECTED',
  'CANCELLED',
  'PAYMENT_FAILED',
  'REFUND_PENDING',
  'REFUNDED',
];

export function isOrderTerminalForPolling(status: OrderStatus): boolean {
  return TERMINAL_ORDER_STATUSES.includes(status);
}

export function getOrderTrackingStages(
  order: Pick<
    OrderRecord,
    'orderCategory' | 'fulfilmentMethod' | 'requiresPharmacistConfirmation' | 'requiresPrescriptionValidation' | 'status'
  >,
): TrackingStage[] {
  const isPharmacyReview =
    order.orderCategory === 'PHARMACY' ||
    order.requiresPharmacistConfirmation ||
    order.requiresPrescriptionValidation ||
    order.status === 'AWAITING_PHARMACY_CONFIRMATION' ||
    order.status === 'AWAITING_PRESCRIPTION_VERIFICATION';

  const stages: TrackingStage[] = [
    {
      id: 'processing',
      label: 'Processing',
      matches: isPharmacyReview ? ['PENDING'] : ['PENDING', 'ACCEPTED'],
    },
  ];

  if (isPharmacyReview) {
    stages.push({
      id: 'pharmacist-review',
      label: 'Pharmacist Review',
      matches: ['AWAITING_PHARMACY_CONFIRMATION', 'AWAITING_PRESCRIPTION_VERIFICATION', 'ACCEPTED'],
    });
  }

  stages.push({
    id: 'preparing',
    label: 'Preparing',
    matches: ['PREPARING'],
  });

  if (order.fulfilmentMethod === 'COLLECTION') {
    stages.push({
      id: 'ready-collection',
      label: 'Ready for Collection',
      matches: ['READY', 'READY_FOR_COLLECTION', 'READY_FOR_DISPATCH'],
    });
  } else {
    stages.push(
      {
        id: 'ready-dispatch',
        label: 'Ready for Dispatch',
        matches: ['READY', 'READY_FOR_DISPATCH', 'READY_FOR_COLLECTION'],
      },
      {
        id: 'out-for-delivery',
        label: 'Out for Delivery',
        matches: ['OUT_FOR_DELIVERY'],
      },
    );
  }

  stages.push({
    id: 'completed',
    label: 'Completed',
    matches: ['DELIVERED'],
  });

  return stages;
}

export function getActiveTrackingStepIndex(
  order: Pick<
    OrderRecord,
    'orderCategory' | 'fulfilmentMethod' | 'requiresPharmacistConfirmation' | 'requiresPrescriptionValidation' | 'status'
  >,
): number {
  if (NON_PROGRESS_TERMINAL_STATUSES.includes(order.status)) {
    return -1;
  }
  const stages = getOrderTrackingStages(order);
  const idx = stages.findIndex((s) => s.matches.includes(order.status));
  return idx >= 0 ? idx : 0;
}

interface OrderTrackingStepperProps {
  order: OrderRecord;
}

export function OrderTrackingStepper({ order }: OrderTrackingStepperProps) {
  const stages = getOrderTrackingStages(order);
  const activeIdx = getActiveTrackingStepIndex(order);
  const latestEvent = order.history[order.history.length - 1];

  if (activeIdx === -1) {
    return (
      <div className="border border-[#7A2E2E]/30 bg-[#7A2E2E]/8 px-4 py-3 space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-[#7A2E2E]">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{describeOrderStatus(order.status)}</span>
          </div>
          {latestEvent && (
            <span className="font-mono text-[11px] text-[#45443F] tabular-nums">
              {formatWatTime(latestEvent.createdAt)}
            </span>
          )}
        </div>
        {latestEvent?.note && <p className="text-[#45443F] leading-relaxed">{latestEvent.note}</p>}
      </div>
    );
  }

  const allCompleted = order.status === 'DELIVERED';
  const colClass =
    stages.length === 4
      ? 'sm:grid-cols-4'
      : stages.length === 5
        ? 'sm:grid-cols-5'
        : 'sm:grid-cols-6';

  return (
    <div className="space-y-3" aria-label={`Order tracking progress for ${order.orderNumber}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#45443F]">
        <span className="inline-flex items-center gap-1.5 font-medium text-[#22221F]">
          {allCompleted ? (
            <ShieldCheck className="h-3.5 w-3.5 text-[#2C4A2B]" aria-hidden="true" />
          ) : (
            <Clock className="h-3.5 w-3.5 text-[#B86B49]" aria-hidden="true" />
          )}
          <span>
            Stage {Math.min(activeIdx + 1, stages.length)} of {stages.length}:{' '}
            <strong className="font-semibold">{stages[activeIdx]?.label}</strong>
          </span>
        </span>
        {!allCompleted && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#8C4D30]">
            {(order.delivery?.riderId || order.delivery?.status === 'ASSIGNED') &&
            (order.status === 'READY' || order.status === 'READY_FOR_DISPATCH') ? (
              <span>Rider assigned · Heading to pickup</span>
            ) : (
              <span>Auto-sync active</span>
            )}
          </span>
        )}
      </div>

      {/* Responsive Stepper Grid: clean vertical stack on small screens, horizontal progression on sm+ */}
      <ol className={`grid grid-cols-1 ${colClass} gap-2.5 sm:gap-2`}>
        {stages.map((stage, idx) => {
          const completed = allCompleted ? idx <= activeIdx : idx < activeIdx;
          const active = !allCompleted && idx === activeIdx;
          const matchedHistory = [...order.history]
            .reverse()
            .find((h) => stage.matches.includes(h.status));

          return (
            <li
              key={stage.id}
              aria-current={active ? 'step' : undefined}
              className={`border p-2.5 sm:p-2.5 space-y-1.5 transition-colors ${
                active
                  ? 'border-[#B86B49] bg-[#E8DFCE]/70'
                  : completed
                    ? 'border-[#2C4A2B]/30 bg-[#EDE9DF]'
                    : 'border-[#22221F]/12 bg-[#EDE9DF]/45'
              }`}
            >
              <div
                className={`h-1.5 w-full ${
                  active
                    ? 'bg-[#B86B49]'
                    : completed
                      ? 'bg-[#2C4A2B]'
                      : 'bg-[#22221F]/15'
                }`}
              />
              <div className="flex items-center gap-1.5 text-[11px]">
                {completed ? (
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#2C4A2B] text-[#EDE9DF] shrink-0">
                    <Check className="h-2.5 w-2.5" aria-hidden="true" />
                  </span>
                ) : active ? (
                  <span
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-[#B86B49] bg-[#B86B49]/15 shrink-0"
                    aria-hidden="true"
                  >
                    <span className="h-2 w-2 rounded-full bg-[#B86B49]" />
                  </span>
                ) : (
                  <span
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-[#22221F]/25 text-[9px] font-mono text-[#45443F] shrink-0"
                    aria-hidden="true"
                  >
                    {idx + 1}
                  </span>
                )}
                <span
                  className={
                    active
                      ? 'font-semibold text-[#22221F] leading-tight'
                      : completed
                        ? 'font-medium text-[#2C4A2B] leading-tight'
                        : 'text-[#45443F]/80 leading-tight'
                  }
                >
                  {stage.label}
                </span>
              </div>
              {matchedHistory && (
                <div className="font-mono text-[10px] text-[#45443F] tabular-nums pl-5 sm:pl-0">
                  {formatWatTime(matchedHistory.createdAt)}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {latestEvent?.note && (
        <div className="border-t border-[#22221F]/10 pt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#45443F]">
          <span>
            <strong className="font-medium text-[#22221F]">{latestEvent.actorName}:</strong>{' '}
            {latestEvent.note}
          </span>
          <span className="font-mono text-[10px] tabular-nums shrink-0">
            {formatWatTime(latestEvent.createdAt)}
          </span>
        </div>
      )}
    </div>
  );
}
