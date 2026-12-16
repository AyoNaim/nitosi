import { useEffect, useState } from 'react';
import { Toaster as SonnerToaster, type ToasterProps } from 'sonner';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Info,
  Loader2,
} from 'lucide-react';

export function Toaster(props: ToasterProps) {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  return (
    <SonnerToaster
      theme="light"
      position={isMobile ? 'top-center' : 'bottom-right'}
      expand={false}
      visibleToasts={4}
      closeButton
      offset={isMobile ? 'max(12px, env(safe-area-inset-top))' : '20px'}
      mobileOffset={{
        top: 'max(12px, env(safe-area-inset-top))',
        left: '12px',
        right: '12px',
      }}
      icons={{
        success: <CheckCircle2 className="h-4 w-4 text-[#2C4A2B]" aria-hidden="true" />,
        error: <AlertCircle className="h-4 w-4 text-[#8B2E2E]" aria-hidden="true" />,
        warning: <AlertTriangle className="h-4 w-4 text-[#B86B49]" aria-hidden="true" />,
        info: <Info className="h-4 w-4 text-[#22221F]" aria-hidden="true" />,
        loading: <Loader2 className="h-4 w-4 text-[#B86B49] animate-spin" aria-hidden="true" />,
      }}
      toastOptions={{
        duration: 4500,
        classNames: {
          toast:
            'group font-sans bg-[#F5F2EA] text-[#22221F] border border-[#22221F]/20 shadow-[0_12px_32px_rgba(34,34,31,0.14)] rounded-none px-4 py-3 flex items-start gap-3',
          title: 'text-[13px] font-semibold leading-snug text-[#22221F]',
          description: 'text-xs leading-relaxed text-[#45443F] mt-0.5',
          actionButton:
            'bg-[#22221F] text-[#EDE9DF] hover:bg-[#383834] rounded-none text-xs font-medium px-3 py-1.5 transition-colors cursor-pointer shrink-0',
          cancelButton:
            'bg-transparent border border-[#22221F]/25 text-[#22221F] hover:bg-[#22221F]/5 rounded-none text-xs font-medium px-2.5 py-1.5 cursor-pointer shrink-0',
          closeButton:
            'bg-[#EDE9DF] border border-[#22221F]/15 text-[#45443F] hover:text-[#22221F] rounded-none',
          success: '!border-l-4 !border-l-[#2C4A2B]',
          error: '!border-l-4 !border-l-[#8B2E2E]',
          warning: '!border-l-4 !border-l-[#B86B49]',
          info: '!border-l-4 !border-l-[#22221F]',
        },
      }}
      {...props}
    />
  );
}
