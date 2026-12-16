import { X } from 'lucide-react';
import type { CustomerInfoTopic } from './Footer';
import { NitosiLogo } from '../brand/NitosiLogo';

interface InfoSheetModalProps {
  topic: CustomerInfoTopic | null;
  onClose: () => void;
}

const TOPIC_CONTENT: Record<
  CustomerInfoTopic,
  { title: string; subtitle: string; paragraphs: string[] }
> = {
  about: {
    title: 'About Nítòsí',
    subtitle: 'Right nearby in Osogbo, Osun State',
    paragraphs: [
      'Nítòsí means "nearby" in Yoruba — built to connect residents across Oke-Fia, Olaiya, Dada Estate, Lameco, and Alekuwodo with verified pharmacies and trusted neighbourhood kitchens.',
      'Whether you need an eligible wellness product delivered to your gate, want a pharmacist to confirm medicine availability before making a trip, or want fresh local food brought to your door, Nítòsí keeps every step transparent.',
    ],
  },
  contact: {
    title: 'Contact Nítòsí',
    subtitle: 'Osogbo Neighbourhood Support Desk',
    paragraphs: [
      'Need assistance with an order, pharmacy availability enquiry, or verification concern? Reach our local support hub Monday through Sunday, 7:00 AM – 9:00 PM WAT.',
      'Email: support@nitosi.ng · Phone: +234 800 648 6740 · Hub: Oke-Fia, Osogbo, Osun State.',
    ],
  },
  help: {
    title: 'Help & Ordering Guide',
    subtitle: 'How pharmacy ordering, prescriptions, and tracking work',
    paragraphs: [
      '1. Eligible Pharmacy Items: Items marked OTC Eligible or Pharmacist Confirmation can be added straight to your bag. Prescription items require your clinic Rx reference, which the pharmacy superintendent checks before packing.',
      '2. Live Shelf Enquiries: Not sure about a brand or pack size? Use "Ask the Dispensing Desk" on any pharmacy page to get a direct, time-stamped response.',
      '3. Tracking Your Order: Open My Orders in your account to follow every stage from placement to confirmed nearby arrival ("Your order wà nítòsí!").',
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    subtitle: 'Respectful handling of your Osogbo account & health enquiries',
    paragraphs: [
      'Nítòsí collects only the contact, neighbourhood, and delivery address details needed to fulfil your orders and notify you of pharmacy availability replies.',
      'Prescription references are shared strictly with the specific verified dispensing pharmacy fulfilling your order. Avoid sharing unrelated sensitive clinical notes in general enquiry text boxes.',
    ],
  },
  terms: {
    title: 'Terms & Regulatory Boundaries',
    subtitle: 'Nigerian pharmacy & local commerce standards',
    paragraphs: [
      'Nítòsí is a local commerce and healthcare coordination platform, not a clinical practitioner or emergency service. Controlled and prohibited substances are strictly blocked from online checkout.',
      'All pharmaceutical orders from licensed pharmacies remain subject to pharmacist verification and stock confirmation. Refunds for declined or unavailable paid items are processed via Nítòsí Operations.',
    ],
  },
};

export function InfoSheetModal({ topic, onClose }: InfoSheetModalProps) {
  if (!topic) return null;
  const content = TOPIC_CONTENT[topic];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="info-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#22221F]/60 p-4 backdrop-blur-xs overflow-y-auto"
    >
      <div className="relative w-full max-w-lg border border-[#22221F]/20 bg-[#EDE9DF] p-6 sm:p-8 shadow-xl my-auto space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-[#22221F]/10 pb-4">
          <div className="space-y-1.5">
            <NitosiLogo size="sm" />
            <h2 id="info-modal-title" className="font-editorial text-3xl text-[#22221F]">
              {content.title}
            </h2>
            <p className="text-xs text-[#B86B49] font-medium">{content.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-2 text-[#45443F] hover:text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 text-sm leading-relaxed text-[#45443F]">
          {content.paragraphs.map((p, idx) => (
            <p key={idx}>{p}</p>
          ))}
        </div>

        <div className="pt-2 border-t border-[#22221F]/10 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="bg-[#22221F] px-5 py-2.5 text-xs font-medium text-[#EDE9DF] hover:bg-[#B86B49] cursor-pointer"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
