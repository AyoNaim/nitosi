import { useState } from 'react';
import { Building2 } from 'lucide-react';

interface ProgressiveImageProps {
  src: string;
  alt: string;
  aspectClass?: string;
  className?: string;
  priority?: boolean;
}

export function ProgressiveImage({
  src,
  alt,
  aspectClass = 'aspect-[4/3]',
  className = '',
  priority = false,
}: ProgressiveImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    <div
      className={`relative overflow-hidden bg-[#DFD9CC] ${aspectClass} ${className}`}
    >
      {/* Warm low-bandwidth blurred placeholder surface while image resolves */}
      {!loaded && !failed && (
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-br from-[#E4DFD3] via-[#D8D1C2] to-[#C8C0AE]"
        />
      )}

      {failed ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#E3DDD0] p-4 text-center text-[#45443F]">
          <Building2 className="h-6 w-6 opacity-60" aria-hidden="true" />
          <span className="text-xs font-medium leading-snug max-w-[20ch]">{alt}</span>
        </div>
      ) : (
        <img
          src={src}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding={priority ? 'sync' : 'async'}
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`h-full w-full object-cover transition-opacity duration-300 ease-out ${
            priority || loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
}
