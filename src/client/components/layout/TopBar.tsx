import { ShoppingBag, Menu, X } from 'lucide-react';
import { useState } from 'react';
import { useAuthStore } from '../../stores/authStore';
import { useCartStore } from '../../stores/cartStore';
import { NitosiLogo } from '../brand/NitosiLogo';
import { AppLink } from '../ui/AppLink';

export type AppRoute =
  | 'home'
  | 'search'
  | 'businesses'
  | 'pharmacies'
  | 'restaurants'
  | 'business-detail'
  | 'osogbo-food'
  | 'osogbo-pharmacy'
  | 'osogbo-area'
  | 'guides'
  | 'guide-detail'
  | 'about'
  | 'contact'
  | 'help'
  | 'privacy'
  | 'terms'
  | 'account'
  | 'wallet'
  | 'track-order'
  | 'merchant'
  | 'merchant-verify'
  | 'admin'
  | 'architecture'
  | 'login'
  | 'register'
  | 'register-merchant'
  | 'not-found';

interface TopBarProps {
  currentRoute: AppRoute;
  onNavigate: (route: AppRoute, options?: { slug?: string | null }) => void;
  onOpenAuth: (initialTab?: 'login' | 'register' | 'merchant') => void;
}

export function TopBar({ currentRoute, onNavigate, onOpenAuth }: TopBarProps) {
  const user = useAuthStore((s) => s.user);
  const cartItems = useCartStore((s) => s.items);
  const openCart = useCartStore((s) => s.openDrawer);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const cartCount = cartItems.reduce((sum, i) => sum + i.quantity, 0);

  const navItems: { id: AppRoute; href: string; label: string }[] = [
    { id: 'search', href: '/search', label: 'Search' },
    { id: 'pharmacies', href: '/pharmacies', label: 'Pharmacies' },
    { id: 'restaurants', href: '/restaurants', label: 'Restaurants' },
    { id: 'guides', href: '/guides', label: 'Guides' },
    { id: 'account', href: '/account', label: user?.role === 'CUSTOMER' ? 'Account & Wallet' : 'My Orders' },
    {
      id: user?.role === 'ADMIN' ? 'admin' : 'merchant',
      href: user?.role === 'ADMIN' ? '/admin' : '/merchant',
      label: user?.role === 'ADMIN' ? 'Operations' : 'For Business',
    },
  ];

  const handleNav = (id: AppRoute) => {
    setMobileMenuOpen(false);
    onNavigate(id);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-[#22221F]/12 bg-[#EDE9DF]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-2 px-4 py-2 sm:px-8 sm:py-3">
        {/* Zone 1: Custom SVG Brand Mark + Nítòsí Wordmark */}
        <AppLink
          href="/"
          onNavigate={() => handleNav('home')}
          aria-label="Nítòsí Home"
          className="shrink-0 hover:opacity-85 transition-opacity cursor-pointer"
        >
          <NitosiLogo size="sm" />
        </AppLink>

        {/* Zone 2: Concise Desktop Links */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-5 lg:gap-7 text-sm font-medium text-[#45443F]">
          {navItems.map((item) => {
            const active =
              currentRoute === item.id ||
              (item.id === 'account' && (currentRoute === 'wallet' || currentRoute === 'track-order')) ||
              (item.id === 'merchant' && currentRoute === 'merchant-verify') ||
              (item.id === 'pharmacies' && currentRoute === 'osogbo-pharmacy') ||
              (item.id === 'restaurants' && currentRoute === 'osogbo-food') ||
              (item.id === 'guides' && currentRoute === 'guide-detail');
            return (
              <AppLink
                key={item.id}
                href={item.href}
                onNavigate={() => handleNav(item.id)}
                className={`relative py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${active
                    ? 'text-[#22221F] font-semibold underline decoration-[#B86B49] decoration-2 underline-offset-8'
                    : 'hover:text-[#22221F]'
                  }`}
              >
                {item.label}
              </AppLink>
            );
          })}
        </nav>

        {/* Zone 3: Bag + Primary Account Action */}
        <div className="flex items-center gap-2 sm:gap-4 shrink-0">
          {cartCount > 0 && (
            <button
              type="button"
              onClick={() => openCart('basket')}
              aria-label={`Open order basket (${cartCount} items)`}
              className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-[#22221F] hover:text-[#B86B49] whitespace-nowrap shrink-0 min-h-[44px] px-1 cursor-pointer"
            >
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              <span className="font-mono tabular-nums">({cartCount})</span>
            </button>
          )}

          {user ? (
            <button
              type="button"
              onClick={() =>
                handleNav(
                  user.role === 'ADMIN'
                    ? 'admin'
                    : user.role === 'MERCHANT_OWNER' || user.role === 'MERCHANT_STAFF'
                      ? 'merchant'
                      : 'account',
                )
              }
              className="min-h-[40px] border border-[#22221F] bg-[#22221F] px-3 sm:px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#45443F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {user.fullName.split(' ')[0]}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="min-h-[40px] border border-[#22221F] bg-[#22221F] px-3 sm:px-4 py-2 text-xs font-medium text-[#EDE9DF] hover:bg-[#45443F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          )}

          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            className="md:hidden p-2 text-[#22221F] min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Clean mobile dropdown menu */}
      {mobileMenuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden border-t border-[#22221F]/10 bg-[#EDE9DF] px-5 py-3 flex flex-col gap-1"
        >
          <AppLink
            href="/businesses"
            onNavigate={() => handleNav('businesses')}
            className="text-left py-2.5 text-sm font-medium text-[#22221F] border-b border-[#22221F]/8 min-h-[44px] flex items-center"
          >
            All Verified Businesses
          </AppLink>
          {navItems.map((item) => (
            <AppLink
              key={item.id}
              href={item.href}
              onNavigate={() => handleNav(item.id)}
              className="text-left py-2.5 text-sm font-medium text-[#22221F] border-b border-[#22221F]/8 last:border-b-0 min-h-[44px] flex items-center"
            >
              {item.label}
            </AppLink>
          ))}
        </nav>
      )}
    </header>
  );
}
