import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { useToastStore } from '../../stores/toastStore';

export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismissToast);

  return (
    <div
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0"
    >
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.18 }}
            className={`pointer-events-auto flex items-start justify-between gap-3 border px-4 py-3 shadow-lg ${
              t.tone === 'error'
                ? 'border-[#7A2E2E] bg-[#22221F] text-[#EDE9DF]'
                : 'border-[#22221F] bg-[#22221F] text-[#EDE9DF]'
            }`}
          >
            <div>
              <div className="text-xs font-semibold">{t.title}</div>
              {t.detail && <div className="mt-0.5 text-[11px] text-[#EDE9DF]/75">{t.detail}</div>}
            </div>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              aria-label="Dismiss notification"
              className="text-[#EDE9DF]/70 hover:text-[#EDE9DF] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
