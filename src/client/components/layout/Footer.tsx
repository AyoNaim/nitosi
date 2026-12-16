import { OSOGBO_AREA_PAGES } from '../../../shared/seo';
import { NitosiLogo } from '../brand/NitosiLogo';
import { AppLink } from '../ui/AppLink';
import type { AppRoute } from './TopBar';

export type CustomerInfoTopic = 'about' | 'contact' | 'help' | 'privacy' | 'terms';

interface FooterProps {
  onNavigate: (route: AppRoute, options?: { slug?: string | null }) => void;
  onOpenInfo?: (topic: CustomerInfoTopic) => void;
}

export function Footer({ onNavigate }: FooterProps) {
  return (
    <footer className="border-t border-[#22221F]/15 bg-[#E6E1D5] text-[#22221F]">
      <div className="mx-auto max-w-[1280px] px-5 py-12 sm:px-8">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
          <div className="md:col-span-4 space-y-4">
            <AppLink href="/" onNavigate={() => onNavigate('home')}>
              <NitosiLogo size="md" showTagline />
            </AppLink>
            <p className="text-sm leading-relaxed text-[#45443F] max-w-[42ch]">
              Find what you need nearby across Osogbo. Verified pharmacies, eligible OTC &amp; wellness
              essentials, live pharmacist enquiries, and neighbourhood kitchens.
            </p>
            <p className="text-xs leading-relaxed text-[#45443F] max-w-[46ch]">
              Regulatory notice: Nítòsí coordinates pharmacy discovery, approved ordering, and availability
              verification with licensed premises. It is not a medical practitioner or emergency medical
              service; prescription medicines require valid prescriptions verified by licensed pharmacists.
            </p>
          </div>

          <div className="md:col-span-2 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Explore</div>
            <ul className="space-y-2 text-[#22221F]">
              <li>
                <AppLink href="/pharmacies" onNavigate={() => onNavigate('pharmacies')} className="hover:text-[#B86B49]">
                  Pharmacies
                </AppLink>
              </li>
              <li>
                <AppLink href="/restaurants" onNavigate={() => onNavigate('restaurants')} className="hover:text-[#B86B49]">
                  Restaurants
                </AppLink>
              </li>
              <li>
                <AppLink href="/businesses" onNavigate={() => onNavigate('businesses')} className="hover:text-[#B86B49]">
                  All Businesses
                </AppLink>
              </li>
              <li>
                <AppLink
                  href="/osogbo/food-delivery"
                  onNavigate={() => onNavigate('osogbo-food')}
                  className="hover:text-[#B86B49]"
                >
                  Osogbo Food Delivery
                </AppLink>
              </li>
              <li>
                <AppLink
                  href="/osogbo/pharmacy-delivery"
                  onNavigate={() => onNavigate('osogbo-pharmacy')}
                  className="hover:text-[#B86B49]"
                >
                  Osogbo Pharmacy Care
                </AppLink>
              </li>
              <li>
                <AppLink href="/guides" onNavigate={() => onNavigate('guides')} className="hover:text-[#B86B49]">
                  Osogbo Guides
                </AppLink>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Osogbo Areas</div>
            <ul className="space-y-2 text-[#22221F]">
              {OSOGBO_AREA_PAGES.map((area) => (
                <li key={area.slug}>
                  <AppLink
                    href={`/osogbo/area/${area.slug}`}
                    onNavigate={() => onNavigate('osogbo-area', { slug: area.slug })}
                    className="hover:text-[#B86B49]"
                  >
                    {area.areaName}
                  </AppLink>
                </li>
              ))}
            </ul>
          </div>

          <div className="md:col-span-2 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Nítòsí</div>
            <ul className="space-y-2 text-[#22221F]">
              <li>
                <AppLink href="/about" onNavigate={() => onNavigate('about')} className="hover:text-[#B86B49]">
                  About
                </AppLink>
              </li>
              <li>
                <AppLink href="/contact" onNavigate={() => onNavigate('contact')} className="hover:text-[#B86B49]">
                  Contact
                </AppLink>
              </li>
              <li>
                <AppLink href="/help" onNavigate={() => onNavigate('help')} className="hover:text-[#B86B49]">
                  Help &amp; Ordering Guide
                </AppLink>
              </li>
              <li>
                <AppLink href="/privacy" onNavigate={() => onNavigate('privacy')} className="hover:text-[#B86B49]">
                  Privacy
                </AppLink>
              </li>
              <li>
                <AppLink href="/terms" onNavigate={() => onNavigate('terms')} className="hover:text-[#B86B49]">
                  Terms
                </AppLink>
              </li>
              <li>
                <AppLink href="/account" onNavigate={() => onNavigate('account')} className="hover:text-[#B86B49]">
                  Track Orders
                </AppLink>
              </li>
              <li>
                <AppLink href="/admin" onNavigate={() => onNavigate('admin')} className="hover:text-[#B86B49] font-medium">
                  Admin
                </AppLink>
              </li>
            </ul>
          </div>

          <div className="md:col-span-2 space-y-2.5 text-sm">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#45443F]">Osogbo Support Desk</div>
            <p className="text-[#45443F]">Oke-Fia Operations Hub, Osogbo, Osun State</p>
            <p className="font-mono text-xs text-[#22221F]">
              <a href="mailto:support@nitosi.ng" className="hover:text-[#B86B49]">
                support@nitosi.ng
              </a>
            </p>
            <p className="font-mono text-xs text-[#45443F]">
              <a href="tel:+2348006486740" className="hover:text-[#B86B49]">
                +234 800 648 6740
              </a>
            </p>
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
