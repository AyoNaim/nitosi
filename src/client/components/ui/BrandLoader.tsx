import { motion } from 'motion/react';
import { NitosiMark } from '../brand/NitosiLogo';

interface BrandLoaderProps {
  label?: string;
  compact?: boolean;
}

export function BrandLoader({ label = 'Loading Nítòsí...', compact = false }: BrandLoaderProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-col items-center justify-center gap-3 ${compact ? 'py-10' : 'py-20'}`}
    >
      <motion.div
        animate={{ scale: [1, 1.05, 1] }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
      >
        <NitosiMark size={40} title="Loading Nítòsí" />
      </motion.div>
      <p className="text-xs font-medium text-[#45443F]">{label}</p>
    </div>
  );
}
