import type { Me, Role } from '@adspherio/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  BookOpen,
  Globe,
  Tags,
  ChevronRight,
  FileClock,
  Goal,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Ban,
  BarChart3,
  Inbox,
  Landmark,
  Megaphone,
  ReceiptText,
  Rocket,
  SlidersHorizontal,
  Wallet as WalletIcon,
  Menu,
  MonitorSmartphone,
  Settings,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Target,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';

import { useCurrentUser } from '@/app/guards';
import { useBreadcrumbs, useDocumentTitle } from '@/app/meta';
import { Button } from '@/components/ui/button';
import {
  Avatar,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/menu';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/dialog';
import { Money } from '@/components/ui/money';
import { apiRequest, logoutRequest } from '@/lib/api/client';
import { useAppsVisible } from '@/lib/apps';
import { cn } from '@/lib/utils';

import { Footer } from './Footer';
import { HouseAccountBanner } from './HouseAccountBanner';
import { NotificationBell } from './NotificationBell';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Exact match only (home pages). */
  end?: boolean;
  /** Publisher apps (plan 15 P15): shown only while apps are on, or the publisher has apps. */
  apps?: boolean;
  /** Only for the super admin. */
  superAdmin?: boolean;
}

/** Sidebar menu by role (UI-03). Later milestones add campaigns, wallet, sites and so on. */
export const NAV: Record<Role, NavItem[]> = {
  advertiser: [
    { to: '/advertiser', label: 'Home', icon: LayoutDashboard, end: true },
    { to: '/advertiser/campaigns', label: 'Campaigns', icon: Megaphone },
    { to: '/advertiser/reports', label: 'Reports', icon: BarChart3 },
    { to: '/advertiser/conversions', label: 'Conversions', icon: Goal },
    { to: '/advertiser/wallet', label: 'Wallet', icon: WalletIcon },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/settings', label: 'Settings', icon: Settings },
  ],
  publisher: [
    { to: '/publisher', label: 'Home', icon: LayoutDashboard, end: true },
    { to: '/publisher/sites', label: 'Websites', icon: Globe },
    { to: '/publisher/apps', label: 'Apps', icon: Smartphone, apps: true },
    { to: '/publisher/reports', label: 'Reports', icon: BarChart3 },
    { to: '/publisher/payouts', label: 'Payouts', icon: Landmark },
    { to: '/publisher/install-guide', label: 'Install guide', icon: BookOpen },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/settings', label: 'Settings', icon: Settings },
  ],
  admin: [
    { to: '/admin', label: 'Dashboard', icon: LayoutDashboard, end: true },
    { to: '/admin/reports', label: 'Reports', icon: BarChart3 },
    { to: '/admin/advertisers', label: 'Advertisers', icon: Megaphone },
    { to: '/admin/publishers', label: 'Publishers', icon: MonitorSmartphone },
    { to: '/admin/sites', label: 'Websites and apps', icon: Globe },
    { to: '/admin/ads', label: 'Ad review', icon: ShieldCheck },
    { to: '/admin/campaigns', label: 'Campaigns', icon: Target },
    { to: '/admin/placements', label: 'Placement rules', icon: LayoutGrid },
    { to: '/admin/house-ads', label: 'House ads', icon: Rocket, superAdmin: true },
    { to: '/admin/categories', label: 'Categories', icon: Tags },
    { to: '/admin/fraud', label: 'Fraud', icon: ShieldAlert },
    { to: '/admin/ai', label: 'AI assistant', icon: Sparkles },
    { to: '/admin/social', label: 'Social channels', icon: Share2 },
    { to: '/admin/blocklist', label: 'Blocklist', icon: Ban },
    { to: '/admin/messages', label: 'Messages', icon: Inbox },
    { to: '/admin/finance', label: 'Finance', icon: Landmark },
    { to: '/admin/invoices', label: 'Invoices', icon: ReceiptText },
    { to: '/admin/team', label: 'Admin team', icon: UserCog },
    { to: '/admin/audit-log', label: 'Audit log', icon: FileClock },
    { to: '/admin/settings', label: 'Platform settings', icon: SlidersHorizontal },
    { to: '/notifications', label: 'Notifications', icon: Bell },
    { to: '/settings', label: 'Settings', icon: Settings },
  ],
};

function Sidebar({ me, onNavigate }: { me: Me; onNavigate?: () => void }) {
  const appsVisible = useAppsVisible(me.role === 'publisher');
  return (
    <div className="flex h-full flex-col bg-brand-navy text-white">
      <Link
        to="/"
        className="flex h-16 items-center px-5"
        onClick={onNavigate}
        aria-label="Adspherio home"
      >
        <img src="/logo-white.svg" alt="Adspherio" width={121} height={28} className="h-7 w-auto" />
      </Link>
      <nav className="flex-1 space-y-1 px-3 py-2" aria-label="Main">
        {NAV[me.role]
          .filter((item) => !item.apps || appsVisible)
          .filter((item) => !item.superAdmin || me.isSuperAdmin)
          .map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 rounded-control px-3 py-2 text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-brand-blue text-white'
                    : 'text-white/75 hover:bg-white/10 hover:text-white',
                )
              }
            >
              <item.icon className="size-4" />
              {item.label}
            </NavLink>
          ))}
      </nav>
      <div className="flex items-center gap-2 border-t border-white/10 px-5 py-4 text-xs text-white/60">
        {me.role === 'admin' ? <ShieldCheck className="size-4" /> : <Users className="size-4" />}
        <span className="capitalize">{me.isSuperAdmin ? 'Super admin' : me.role}</span>
      </div>
    </div>
  );
}

/** Wallet balance (advertiser) or earnings (publisher) in the top bar. */
function TopBarSummary({ role }: { role: Role }) {
  const summary = useQuery({
    queryKey: ['me', 'summary'],
    queryFn: () =>
      apiRequest<{
        wallet?: { availablePaise: number };
        earnings?: { pendingPaise: number; availablePaise: number };
      }>('/me/summary'),
    enabled: role !== 'admin',
    meta: { silent: true },
  });
  if (role === 'admin' || !summary.data) return null;
  if (summary.data.wallet) {
    return (
      <div className="hidden text-right sm:block">
        <p className="text-xs text-muted-foreground">Wallet balance</p>
        <p className="font-heading text-sm font-bold text-brand-navy">
          <Money paise={summary.data.wallet.availablePaise} />
        </p>
      </div>
    );
  }
  if (summary.data.earnings) {
    return (
      <div className="hidden text-right sm:block">
        <p className="text-xs text-muted-foreground">Earnings (pending)</p>
        <p className="font-heading text-sm font-bold text-brand-navy">
          <Money paise={summary.data.earnings.pendingPaise} />
        </p>
      </div>
    );
  }
  return null;
}

function Breadcrumbs() {
  const crumbs = useBreadcrumbs();
  if (crumbs.length < 2) return null;
  return (
    <nav aria-label="Breadcrumb" className="hidden min-w-0 md:block">
      <ol className="flex items-center gap-1 text-sm text-muted-foreground">
        {crumbs.map((crumb, index) => (
          <li key={crumb.path} className="flex min-w-0 items-center gap-1">
            {index > 0 ? <ChevronRight className="size-3.5 shrink-0" /> : null}
            {index === crumbs.length - 1 ? (
              <span aria-current="page" className="truncate font-medium text-brand-navy">
                {crumb.label}
              </span>
            ) : (
              <Link to={crumb.path} className="truncate hover:text-foreground">
                {crumb.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function ProfileMenu({ me }: { me: Me }) {
  const navigate = useNavigate();
  const logoutAll = async () => {
    await apiRequest('/auth/logout-all', { method: 'POST' }).catch(() => undefined);
    await logoutRequest();
    void navigate('/login');
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="gap-2 px-2" aria-label="Account menu">
          <Avatar name={me.name} />
          <span className="hidden max-w-32 truncate text-sm lg:inline">{me.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60">
        <DropdownMenuLabel>
          <p className="font-medium text-brand-navy">{me.name}</p>
          <p className="truncate text-xs font-normal text-muted-foreground">{me.email}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void navigate('/settings')}>
          <Settings /> Settings
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void navigate('/settings/security')}>
          <ShieldCheck /> Security
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void logoutRequest().then(() => navigate('/login'))}>
          <LogOut /> Log out
        </DropdownMenuItem>
        <DropdownMenuItem destructive onSelect={() => void logoutAll()}>
          <LogOut /> Log out of all devices
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Logged-in panel (UI-03): navy sidebar, top bar, breadcrumbs, mobile drawer, footer. */
export function PanelLayout() {
  useDocumentTitle();
  const me = useCurrentUser();
  const [drawer, setDrawer] = useState(false);
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 lg:block">
        <Sidebar me={me} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b bg-card/95 px-4 backdrop-blur sm:px-6">
          <Sheet open={drawer} onOpenChange={setDrawer}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu">
                <Menu />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-64 border-0 p-0 [&>button]:text-white">
              <Sidebar me={me} onNavigate={() => setDrawer(false)} />
            </SheetContent>
          </Sheet>
          <div className="min-w-0 flex-1">
            <Breadcrumbs />
          </div>
          <TopBarSummary role={me.role} />
          <NotificationBell />
          <ProfileMenu me={me} />
        </header>
        {me.houseAccount ? <HouseAccountBanner /> : null}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
          <Outlet />
        </main>
        <Footer className="mx-auto w-full max-w-7xl px-6" />
      </div>
    </div>
  );
}

/** Page heading with an optional description and actions. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1">
        <h1 className="text-2xl">{title}</h1>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </div>
  );
}
