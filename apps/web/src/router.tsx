/**
 * Every route of the web app (UI-02, UI-03). `handle.title` sets the page title and the
 * breadcrumb (UI-06). Guards: GuestOnly (login pages), RequireSession (logged in),
 * RequireStatus (one page per account state), RequireRole (panel pages by role).
 */
import { Navigate, createBrowserRouter, type RouteObject } from 'react-router';

import {
  GuestOnly,
  RequireRole,
  RequireSession,
  RequireStatus,
  RootRedirect,
  SessionBoot,
} from './app/guards';
import type { RouteHandle } from './app/meta';
import { RouteError } from './components/RouteError';
import { AuthLayout } from './layouts/AuthLayout';
import { PanelLayout } from './layouts/PanelLayout';
import { ForbiddenPage, NotFoundPage } from './pages/errors/ErrorPages';

/**
 * Pages are loaded on demand (one chunk per page group), so the first download stays small.
 * Guards and layouts are part of the main bundle.
 */
const page = <M extends Record<string, unknown>>(
  load: () => Promise<M>,
  name: keyof M & string,
) => ({
  lazy: async () => ({ Component: (await load())[name] as React.ComponentType }),
});
const auth = () => import('./pages/auth/EmailLinkPages');
const status = () => import('./pages/account/StatusPages');
const settings = () => import('./pages/settings/SettingsPages');
const homes = () => import('./pages/home/HomePages');
const adminSites = () => import('./pages/admin/AdminSitesPage');
const reports = () => import('./pages/reports/ReportsPage');
const adminAds = () => import('./pages/admin/AdminAdsPage');
const adminCampaigns = () => import('./pages/admin/AdminCampaignsPage');
const adminSocial = () => import('./pages/admin/AdminSocialPage');
const campaignsList = () => import('./pages/campaigns/CampaignsPage');
const campaignWizard = () => import('./pages/campaigns/CampaignWizard');
const campaignDetail = () => import('./pages/campaigns/CampaignPage');

const title = (text: string, crumb?: string): { handle: RouteHandle } => ({
  handle: { title: text, ...(crumb ? { crumb } : {}) },
});

const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      {
        path: 'dev/upload',
        ...title('Upload test'),
        lazy: async () => ({ Component: (await import('./dev/UploadTest')).UploadTest }),
      },
      {
        path: 'dev/theme',
        ...title('Theme'),
        lazy: async () => ({ Component: (await import('./dev/ThemePreview')).ThemePreview }),
      },
      {
        path: 'dev/components',
        ...title('Components'),
        lazy: async () => ({
          Component: (await import('./dev/ComponentsGallery')).ComponentsGallery,
        }),
      },
      {
        path: 'dev/health',
        ...title('Health'),
        lazy: async () => ({ Component: (await import('./App')).App }),
      },
    ]
  : [];

export const routes: RouteObject[] = [
  {
    element: <SessionBoot />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <RootRedirect /> },

      // Public: login and signup (logged-in users are sent home)
      {
        element: <GuestOnly />,
        children: [
          {
            element: <AuthLayout />,
            children: [
              {
                path: 'login',
                ...page(() => import('./pages/auth/LoginPage'), 'LoginPage'),
                ...title('Log in'),
              },
              {
                path: 'signup',
                ...page(() => import('./pages/auth/SignupPage'), 'SignupPage'),
                ...title('Sign up'),
              },
              {
                path: 'check-email',
                ...page(auth, 'CheckEmailPage'),
                ...title('Check your inbox'),
              },
              {
                path: 'forgot-password',
                ...page(auth, 'ForgotPasswordPage'),
                ...title('Forgot password'),
              },
            ],
          },
        ],
      },

      // Public: pages opened from email links, and legal texts
      {
        element: <AuthLayout />,
        children: [
          { path: 'verify-email', ...page(auth, 'VerifyEmailPage'), ...title('Verify email') },
          {
            path: 'reset-password',
            ...page(auth, 'ResetPasswordPage'),
            ...title('Reset password'),
          },
          {
            path: 'accept-invite',
            ...page(auth, 'AcceptInvitePage'),
            ...title('Accept invitation'),
          },
          { path: 'confirm-email', ...page(auth, 'ConfirmEmailPage'), ...title('Confirm email') },
          {
            path: 'report-email',
            ...page(() => import('./pages/reports/ReportEmailLinkPage'), 'ReportEmailLinkPage'),
            ...title('Report emails'),
          },
          {
            path: 'legal/terms',
            lazy: async () => {
              const { LegalPage } = await import('./pages/legal/LegalPage');
              return { element: <LegalPage page="terms" /> };
            },
            ...title('Terms of Service'),
          },
          {
            path: 'legal/ad-policy',
            lazy: async () => {
              const { LegalPage } = await import('./pages/legal/LegalPage');
              return { element: <LegalPage page="ad-policy" /> };
            },
            ...title('Ad content policy'),
          },
          {
            path: 'legal/privacy',
            lazy: async () => {
              const { LegalPage } = await import('./pages/legal/LegalPage');
              return { element: <LegalPage page="privacy" /> };
            },
            ...title('Privacy Policy'),
          },
        ],
      },

      // Logged in
      {
        element: <RequireSession />,
        children: [
          // One page per account state that cannot use the panel yet
          {
            element: <RequireStatus />,
            children: [
              {
                element: <AuthLayout />,
                children: [
                  {
                    path: 'setup-2fa',
                    ...page(status, 'SetupTwoFactorPage'),
                    ...title('Set up two-factor login'),
                  },
                  {
                    path: 'verify-email-pending',
                    ...page(auth, 'VerifyEmailPendingPage'),
                    ...title('Verify your email'),
                  },
                  {
                    path: 'onboarding',
                    ...page(status, 'OnboardingPage'),
                    ...title('Your profile'),
                  },
                  { path: 'pending', ...page(status, 'PendingPage'), ...title('Under review') },
                  { path: 'rejected', ...page(status, 'RejectedPage'), ...title('Changes needed') },
                  {
                    path: 'suspended',
                    ...page(status, 'SuspendedPage'),
                    ...title('Account suspended'),
                  },
                ],
              },
            ],
          },

          // The panel (active accounts)
          {
            element: <RequireRole roles={['admin', 'advertiser', 'publisher']} />,
            children: [
              {
                element: <PanelLayout />,
                children: [
                  {
                    path: 'notifications',
                    ...page(
                      () => import('./pages/notifications/NotificationsPage'),
                      'NotificationsPage',
                    ),
                    ...title('Notifications'),
                  },
                  {
                    path: 'downloads/:exportId',
                    ...page(() => import('./pages/reports/DownloadPage'), 'DownloadPage'),
                    ...title('Download'),
                  },
                  {
                    path: 'settings',
                    ...page(settings, 'SettingsLayout'),
                    ...title('Settings'),
                    children: [
                      { index: true, element: <Navigate to="profile" replace /> },
                      {
                        path: 'profile',
                        ...page(settings, 'ProfileSettingsPage'),
                        ...title('Profile'),
                      },
                      {
                        path: 'security',
                        ...page(settings, 'SecuritySettingsPage'),
                        ...title('Security'),
                      },
                      {
                        path: 'notifications',
                        ...page(settings, 'NotificationSettingsPage'),
                        ...title('Email notifications', 'Notifications'),
                      },
                      {
                        path: 'email-reports',
                        ...page(
                          () => import('./pages/settings/EmailReportsPage'),
                          'EmailReportsSettingsPage',
                        ),
                        ...title('Email reports'),
                      },
                    ],
                  },
                  {
                    element: <RequireRole roles={['advertiser']} />,
                    children: [
                      { path: 'advertiser', ...page(homes, 'AdvertiserHome'), ...title('Home') },
                      {
                        path: 'advertiser/reports',
                        ...page(reports, 'AdvertiserReportsPage'),
                        ...title('Reports'),
                      },
                      {
                        path: 'advertiser/campaigns',
                        ...title('Campaigns'),
                        children: [
                          { index: true, ...page(campaignsList, 'CampaignsPage') },
                          {
                            path: 'new',
                            ...page(campaignWizard, 'CampaignWizardPage'),
                            ...title('New campaign'),
                          },
                          {
                            path: ':campaignId',
                            ...page(campaignDetail, 'CampaignPage'),
                            ...title('Campaign'),
                          },
                          {
                            path: ':campaignId/setup',
                            ...page(campaignWizard, 'CampaignWizardPage'),
                            ...title('Campaign setup'),
                          },
                        ],
                      },
                      {
                        path: 'advertiser/conversions',
                        ...page(
                          () => import('./pages/conversions/ConversionsPage'),
                          'ConversionsPage',
                        ),
                        ...title('Conversions'),
                      },
                      {
                        path: 'advertiser/wallet',
                        ...title('Wallet'),
                        children: [
                          {
                            index: true,
                            ...page(() => import('./pages/wallet/WalletPage'), 'WalletPage'),
                          },
                          {
                            path: 'payments/:orderId',
                            ...page(
                              () => import('./pages/wallet/PaymentStatusPage'),
                              'PaymentStatusPage',
                            ),
                            ...title('Payment'),
                          },
                        ],
                      },
                    ],
                  },
                  {
                    element: <RequireRole roles={['publisher']} />,
                    children: [
                      { path: 'publisher', ...page(homes, 'PublisherHome'), ...title('Home') },
                      {
                        path: 'publisher/payouts',
                        ...title('Payouts'),
                        children: [
                          {
                            index: true,
                            ...page(() => import('./pages/publisher/PayoutsPage'), 'PayoutsPage'),
                          },
                          {
                            path: 'kyc',
                            ...page(() => import('./pages/publisher/KycPage'), 'KycPage'),
                            ...title('Payout details'),
                          },
                        ],
                      },
                      {
                        path: 'publisher/reports',
                        ...page(reports, 'PublisherReportsPage'),
                        ...title('Reports'),
                      },
                      {
                        path: 'publisher/sites',
                        ...title('Websites'),
                        children: [
                          {
                            index: true,
                            ...page(() => import('./pages/publisher/SitesPage'), 'SitesPage'),
                          },
                          {
                            path: ':siteId',
                            ...page(() => import('./pages/publisher/SitePage'), 'SitePage'),
                            ...title('Website'),
                          },
                        ],
                      },
                      {
                        // Publisher apps (M13, plan 15 P10).
                        path: 'publisher/apps',
                        ...title('Apps'),
                        children: [
                          {
                            index: true,
                            ...page(() => import('./pages/publisher/AppsPage'), 'AppsPage'),
                          },
                          {
                            path: ':appId',
                            ...page(() => import('./pages/publisher/AppPage'), 'AppPage'),
                            ...title('App'),
                          },
                        ],
                      },
                      {
                        path: 'publisher/install-guide',
                        ...page(
                          () => import('./pages/publisher/InstallGuidePage'),
                          'InstallGuidePage',
                        ),
                        ...title('Install guide'),
                      },
                    ],
                  },
                  {
                    path: 'admin',
                    element: <RequireRole roles={['admin']} />,
                    ...title('Admin'),
                    children: [
                      { index: true, ...page(homes, 'AdminHome'), ...title('Dashboard') },
                      {
                        path: 'advertisers',
                        lazy: async () => {
                          const { AdminUsersPage } = await import('./pages/admin/AdminUsersPage');
                          return { element: <AdminUsersPage key="advertiser" role="advertiser" /> };
                        },
                        ...title('Advertisers'),
                      },
                      {
                        path: 'publishers',
                        lazy: async () => {
                          const { AdminUsersPage } = await import('./pages/admin/AdminUsersPage');
                          return { element: <AdminUsersPage key="publisher" role="publisher" /> };
                        },
                        ...title('Publishers'),
                      },
                      {
                        path: 'users/:id',
                        ...page(
                          () => import('./pages/admin/AdminUserDetailPage'),
                          'AdminUserDetailPage',
                        ),
                        ...title('User'),
                      },
                      {
                        path: 'sites',
                        ...title('Websites and apps'),
                        children: [
                          { index: true, ...page(adminSites, 'AdminSitesPage') },
                          {
                            path: ':id',
                            ...page(adminSites, 'AdminSiteDetailPage'),
                            ...title('Review'),
                          },
                        ],
                      },
                      {
                        path: 'ads',
                        ...title('Ad review'),
                        children: [
                          { index: true, ...page(adminAds, 'AdminAdsPage') },
                          { path: ':id', ...page(adminAds, 'AdminAdDetailPage'), ...title('Ad') },
                        ],
                      },
                      {
                        path: 'campaigns',
                        ...title('Campaigns'),
                        children: [
                          { index: true, ...page(adminCampaigns, 'AdminCampaignsPage') },
                          {
                            path: ':id',
                            ...page(adminCampaigns, 'AdminCampaignDetailPage'),
                            ...title('Campaign'),
                          },
                        ],
                      },
                      {
                        path: 'reports',
                        ...page(reports, 'AdminReportsPage'),
                        ...title('Platform reports'),
                      },
                      {
                        path: 'finance',
                        ...page(() => import('./pages/admin/AdminFinancePage'), 'AdminFinancePage'),
                        ...title('Finance'),
                      },
                      {
                        path: 'fraud',
                        ...page(() => import('./pages/admin/AdminFraudPage'), 'AdminFraudPage'),
                        ...title('Fraud'),
                      },
                      {
                        path: 'ai',
                        ...page(() => import('./pages/admin/AdminAiPage'), 'AdminAiPage'),
                        ...title('AI assistant'),
                      },
                      {
                        path: 'social',
                        ...title('Social channels'),
                        children: [
                          { index: true, ...page(adminSocial, 'AdminSocialPage') },
                          {
                            path: 'callback/:channel',
                            ...page(adminSocial, 'AdminSocialCallbackPage'),
                            ...title('Connecting'),
                          },
                        ],
                      },
                      {
                        path: 'blocklist',
                        ...page(
                          () => import('./pages/admin/AdminBlocklistPage'),
                          'AdminBlocklistPage',
                        ),
                        ...title('Blocklist'),
                      },
                      {
                        path: 'messages',
                        ...page(
                          () => import('./pages/admin/AdminMessagesPage'),
                          'AdminMessagesPage',
                        ),
                        ...title('Messages'),
                      },
                      {
                        path: 'categories',
                        ...page(
                          () => import('./pages/admin/AdminCategoriesPage'),
                          'AdminCategoriesPage',
                        ),
                        ...title('Categories'),
                      },
                      {
                        path: 'team',
                        ...page(() => import('./pages/admin/AdminTeamPage'), 'AdminTeamPage'),
                        ...title('Admin team'),
                      },
                      {
                        path: 'audit-log',
                        ...page(() => import('./pages/admin/AuditLogPage'), 'AuditLogPage'),
                        ...title('Audit log'),
                      },
                      {
                        path: 'invoices',
                        ...page(
                          () => import('./pages/admin/AdminInvoicesPage'),
                          'AdminInvoicesPage',
                        ),
                        ...title('Invoices'),
                      },
                      {
                        path: 'placements',
                        ...page(
                          () => import('./pages/admin/PlacementRulesPage'),
                          'PlacementRulesPage',
                        ),
                        ...title('Placement rules'),
                      },
                      {
                        path: 'house-ads',
                        ...page(() => import('./pages/admin/HouseAdsPage'), 'HouseAdsPage'),
                        ...title('House ads'),
                      },
                      {
                        path: 'settings',
                        ...page(
                          () => import('./pages/admin/AdminSettingsPage'),
                          'AdminSettingsPage',
                        ),
                        ...title('Platform settings'),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },

      { path: '403', element: <ForbiddenPage />, ...title('No access') },
      ...devRoutes,
      { path: '*', element: <NotFoundPage />, ...title('Not found') },
    ],
  },
];

export const router = createBrowserRouter(routes);
