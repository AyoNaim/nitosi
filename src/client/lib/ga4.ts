type GaEventParams = Record<string, string | number | boolean | undefined>;

const BLOCKED_PRIVACY_KEYS = new Set([
  'email',
  'phone',
  'address',
  'fullName',
  'customerName',
  'customerPhone',
  'deliveryAddress',
  'requestedQuery',
  'medicineName',
  'prescriptionReference',
  'customerNote',
  'pharmacistNote',
  'query',
  'q',
]);

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

let initializedGaId: string | null = null;
let lastTrackedPath: string | null = null;

function getGaMeasurementId(): string | null {
  const raw = (import.meta.env.VITE_GA4_MEASUREMENT_ID as string | undefined)?.trim();
  if (!raw || !/^G-[A-Z0-9]+$/i.test(raw)) return null;
  return raw;
}

export function initGa4IfConfigured(): string | null {
  if (typeof window === 'undefined') return null;
  const gaId = getGaMeasurementId();
  if (!gaId) return null;

  if (initializedGaId === gaId) return gaId;
  initializedGaId = gaId;

  window.dataLayer = window.dataLayer || [];
  if (!window.gtag) {
    window.gtag = function gtag(...args: unknown[]) {
      window.dataLayer?.push(args);
    };
  }

  // Only inject script tag if not already injected by SSR HTML
  const existingScript = document.querySelector(
    `script[src*="googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}"]`,
  );
  if (!existingScript) {
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
    document.head.appendChild(script);
    window.gtag('js', new Date());
    window.gtag('config', gaId, { send_page_view: false });
  }

  return gaId;
}

function sanitizeEventParams(params: GaEventParams): Record<string, string | number | boolean> {
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || BLOCKED_PRIVACY_KEYS.has(key)) continue;
    clean[key] = val;
  }
  return clean;
}

export function trackGaPageView(pathname: string, title: string): void {
  const gaId = initGa4IfConfigured();
  if (!gaId || typeof window.gtag !== 'function') return;

  const cleanPath = pathname.split('?')[0] || '/';
  if (lastTrackedPath === cleanPath) return;
  lastTrackedPath = cleanPath;

  window.gtag('event', 'page_view', {
    page_path: cleanPath,
    page_title: title,
  });
}

export function trackGaEvent(eventName: string, params: GaEventParams = {}): void {
  const gaId = initGa4IfConfigured();
  if (!gaId || typeof window.gtag !== 'function') return;
  window.gtag('event', eventName, sanitizeEventParams(params));
}
