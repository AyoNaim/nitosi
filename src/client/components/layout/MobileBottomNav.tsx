import { Search, Store, UtensilsCrossed, ShoppingBag, User } from 'lucide-react';
import { useCartStore } from '../../stores/cartStore';
import type { AppRoute } from './TopBar';

interface MobileBottomNavProps {
  currentRoute: AppRoute;
  hidden?: boolean;
  onNavigate: (route: AppRoute) => void;
}

export function MobileBottomNav({ currentRoute, hidden, onNavigate }: MobileBottomNavProps) {
  const cartItems = useCartStore((s) => s.items);
  const openCart = useCartStore((s) => s.openDrawer);
  const cartCount = cartItems.reduce((sum, entry) => sum + entry.quantity, 0);

  if (hidden) return null;

  const items: {
    id: string;
    label: string;
    icon: typeof Search;
    active: boolean;
    onClick: () => void;
    badge?: number;
  }[] = [
    {
      id: 'search',
      label: 'Discover',
      icon: Search,
      active: currentRoute === 'search' || currentRoute === 'home',
      onClick: () => onNavigate('search'),
    },
    {
      id: 'pharmacies',
      label: 'Pharmacy',
      icon: Store,
      active: currentRoute === 'pharmacies' || currentRoute === 'business-detail',
      onClick: () => onNavigate('pharmacies'),
    },
    {
      id: 'restaurants',
      label: 'Food',
      icon: UtensilsCrossed,
      active: currentRoute === 'restaurants',
      onClick: () => onNavigate('restaurants'),
    },
    {
      id: 'bag',
      label: 'Basket',
      icon: ShoppingBag,
      active: false,
      badge: cartCount,
      onClick: () => openCart('basket'),
    },
    {
      id: 'account',
      label: 'Account',
      icon: User,
      active: currentRoute === 'account',
      onClick: () => onNavigate('account'),
    },
  ];

  return (
    <nav
      aria-label="Mobile quick navigation"
      className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[#22221F]/15 bg-[#EDE9DF]/98 backdrop-blur-sm pb-[env(safe-area-inset-bottom)]"
    >
      <div className="grid grid-cols-5 h-14">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              aria-current={item.active ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 px-1 min-h-[44px] text-[10px] font-medium transition-colors cursor-pointer ${
                item.active ? 'text-[#B86B49] font-semibold' : 'text-[#45443F] hover:text-[#22221F]'
              }`}
            >
              <div className="relative">
                <Icon className="h-4 w-4" aria-hidden="true" />
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 bg-[#B86B49] px-1 min-w-[16px] h-4 flex items-center justify-center font-mono text-[9px] font-semibold text-[#EDE9DF]">
                    {item.badge}
                  </span>
                )}
              </div>
              <span className="truncate max-w-full">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
