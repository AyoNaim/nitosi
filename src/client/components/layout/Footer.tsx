import type { AppRoute } from './TopBar';
import { NitosiLogo } from '../brand/NitosiLogo';

export type CustomerInfoTopic = 'about' | 'contact' | 'help' | 'privacy' | 'terms';

interface FooterProps {
  onNavigate: (route: AppRoute) => void;
  onOpenInfo: (topic: CustomerInfoTopic) => void;
}

export function Footer({ onNavigate, onOpenInfo }: FooterProps) {
  return (
    <footer className="border-t border-[#22221F]/15 bg-[#E6E1D5] text-[#22221F]">
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
          <div className="md:col-span-5 space-y-4">
            <NitosiLogo size="md" showTagline />
            <p className="text-sm leading-relaxed text-[#45443F] max-w-[42ch]">
              Find what you need nearby across Osogbo. Verified pharmacies, eligible OTC &amp; wellness
              essentials, live pharmacist enquiries, and neighbourhood kitchens.
            </p>
            <p className="text-xs leading-relaxed text-[#45443F] max-w-[48ch]">
              Regulatory notice: Nítòsí coordinates pharmacy discovery, approved ordering, and availability
              verification with licensed premises. It is not a medical practitioner or emergency medical
              service; prescription medicines require valid prescriptions verified by licensed pharmacists.
            </p>
          </div>

          <div className="md:col-span-2 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Explore</div>
            <ul className="space-y-2 text-[#22221F]">
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('search')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Discover
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('pharmacies')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Pharmacies
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('restaurants')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Restaurants
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('account')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Track Orders
                </button>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Nítòsí</div>
            <ul className="space-y-2 text-[#22221F]">
              <li>
                <button
                  type="button"
                  onClick={() => onOpenInfo('about')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  About
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenInfo('contact')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Contact
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenInfo('help')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Help
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenInfo('privacy')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Privacy
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onOpenInfo('terms')}
                  className="hover:text-[#B86B49] cursor-pointer"
                >
                  Terms
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('admin')}
                  className="hover:text-[#B86B49] cursor-pointer font-medium"
                >
                  Admin
                </button>
              </li>
            </ul>
          </div>

          <div className="md:col-span-3 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Osogbo Support Desk</div>
            <p className="text-[#45443F]">Oke-Fia Operations Hub, Osogbo, Osun State</p>
            <p className="font-mono text-xs text-[#22221F]">support@nitosi.ng</p>
            <p className="font-mono text-xs text-[#45443F]">+234 800 648 6740</p>
          </div>
        </div>

        <div className="mt-10 border-t border-[#22221F]/10 pt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#45443F]">
          <span>&copy; {new Date().getFullYear()} Nítòsí Commerce Platform · Osogbo, Osun State, Nigeria</span>
          <span>Pharmacy discovery, approved ordering &amp; neighbourhood delivery</span>
        </div>
      </div>
    </footer>
  );
}
