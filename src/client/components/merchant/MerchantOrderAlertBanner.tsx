import { BellRing, Check, ExternalLink } from 'lucide-react';
import { formatNairaFromKobo, formatWatTime } from '../../lib/format';
import type { BusinessOrderAlertRecord } from '../../../shared/types';

interface MerchantOrderAlertBannerProps {
  alerts: BusinessOrderAlertRecord[];
  onOpenOrder: (orderId: string, alertId: string) => void;
  onAcknowledge: (alertId: string) => void;
}

export function MerchantOrderAlertBanner({
  alerts,
  onOpenOrder,
  onAcknowledge,
}: MerchantOrderAlertBannerProps) {
  if (alerts.length === 0) return null;

  return (
    <section
      aria-label="Incoming order alerts"
      className="border-b-2 border-[#B86B49] bg-[#22221F] text-[#EDE9DF]"
    >
      <div className="mx-auto max-w-[1280px] px-4 py-3 sm:px-8 space-y-2">
        <div className="flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 font-semibold text-[#B86B49]">
            <BellRing className="h-4 w-4 animate-pulse shrink-0" aria-hidden="true" />
            <span>
              {alerts.length === 1
                ? '1 new confirmed customer order waiting'
                : `${alerts.length} new confirmed customer orders waiting`}
            </span>
          </div>
          <span className="font-mono text-[10px] text-[#EDE9DF]/70">Live Merchant Alert</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {alerts.slice(0, 4).map((alert) => (
            <div
              key={alert.id}
              className="border border-[#EDE9DF]/15 bg-[#2E2E2A] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-semibold">
                  <span className="font-mono text-[#B86B49]">{alert.orderNumber}</span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">{formatNairaFromKobo(alert.totalKobo)}</span>
                  <span className="text-[10px] text-[#EDE9DF]/65 font-normal">
                    {formatWatTime(alert.createdAt)}
                  </span>
                </div>
                <p className="text-[11px] text-[#EDE9DF]/85 truncate mt-0.5">{alert.summaryText}</p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenOrder(alert.orderId, alert.id)}
                  className="inline-flex items-center gap-1 bg-[#B86B49] px-2.5 py-1.5 text-[11px] font-semibold text-[#EDE9DF] hover:bg-[#c97955] cursor-pointer"
                >
                  <span>View Order</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onAcknowledge(alert.id)}
                  title="Mark alert seen"
                  aria-label={`Acknowledge alert for ${alert.orderNumber}`}
                  className="border border-[#EDE9DF]/25 p-1.5 text-[#EDE9DF]/80 hover:text-[#EDE9DF] hover:border-[#EDE9DF] cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
