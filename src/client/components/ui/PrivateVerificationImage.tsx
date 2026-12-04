import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';

interface PrivateVerificationImageProps {
  photoId: string;
  alt: string;
  className?: string;
}

/**
 * Loads protected verification photographs from GET /api/verification-photos/:id
 * using the active authenticated session (HttpOnly cookie or Bearer header),
 * avoiding unauthenticated public URL exposure.
 */
export function PrivateVerificationImage({ photoId, alt, className }: PrivateVerificationImageProps) {
  const token = useAuthStore((s) => s.token);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    setSrc(null);

    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    fetch(`/api/verification-photos/${encodeURIComponent(photoId)}`, {
      credentials: 'include',
      headers,
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [photoId, token]);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1 border border-[#22221F]/15 bg-[#EDE9DF] text-[11px] text-[#45443F] ${className || ''}`}
      >
        <ImageOff className="h-4 w-4 text-[#7A2E2E]" aria-hidden="true" />
        <span>Preview unavailable</span>
      </div>
    );
  }

  if (!src) {
    return <div className={`bg-[#E4DFD3] animate-pulse ${className || ''}`} aria-label={`Loading ${alt}`} />;
  }

  return <img src={src} alt={alt} className={className} />;
}
