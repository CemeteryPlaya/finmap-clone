import { createBrowserRouter, Navigate } from 'react-router';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { ClubBarPage } from './pages/club/ClubBarPage';
import { ClubGuestsPage } from './pages/club/ClubGuestsPage';
import { ClubLoadPage } from './pages/club/ClubLoadPage';
import { ClubOverviewPage } from './pages/club/ClubOverviewPage';
import { ClubRevenuePage } from './pages/club/ClubRevenuePage';
import { CashflowPage } from './pages/analytics/CashflowPage';
import { AnalyticsSettings } from './pages/settings/AnalyticsSettings';
import { IndicatorsPage } from './pages/analytics/IndicatorsPage';
import { PnlPage } from './pages/analytics/PnlPage';
import { ProjectsPage } from './pages/analytics/ProjectsPage';
import { StatementPage } from './pages/analytics/StatementPage';
import { CompanyGate } from './pages/CompanyGate';
import { CompanyLayout } from './pages/CompanyLayout';
import { JournalPage } from './pages/JournalPage';
import { SenetPage } from './pages/SenetPage';
import { LoginPage } from './pages/LoginPage';
import { NewCompanyPage } from './pages/NewCompanyPage';
import { RequireAuth } from './pages/RequireAuth';
import { StockIndex, StockPage } from './pages/StockPage';
import { BalanceTab } from './pages/stock/BalanceTab';
import { DocsTab } from './pages/stock/DocsTab';
import { AnalyticsTab as StockAnalyticsTab } from './pages/stock/AnalyticsTab';
import { ItemsTab } from './pages/stock/ItemsTab';
import { WorkshopBalanceTab } from './pages/workshop/BalanceTab';
import { OrdersTab } from './pages/workshop/OrdersTab';
import { ProductsTab } from './pages/workshop/ProductsTab';
import { PurchasesTab } from './pages/workshop/PurchasesTab';
import { ReportsTab } from './pages/workshop/ReportsTab';
import { SettlementsTab } from './pages/workshop/SettlementsTab';
import { ShiftTab } from './pages/workshop/ShiftTab';
import { WorkshopSalesPage } from './pages/analytics/WorkshopSalesPage';
import { WorkshopIndex, WorkshopPage } from './pages/workshop/WorkshopPage';
import { CompaniesSettings } from './pages/settings/CompaniesSettings';
import { ProjectsSettings } from './pages/settings/ProjectsSettings';
import { AccountsSettings } from './pages/settings/AccountsSettings';
import { CategoriesSettings } from './pages/settings/CategoriesSettings';
import { CounterpartiesSettings } from './pages/settings/CounterpartiesSettings';
import { TagsSettings } from './pages/settings/TagsSettings';
import { WarehousesSettings } from './pages/settings/WarehousesSettings';
import { SplitPresetsSettings } from './pages/settings/SplitPresetsSettings';
import { RatesSettings } from './pages/settings/RatesSettings';
import { ProfileSettings } from './pages/settings/ProfileSettings';
import { UsersSettings } from './pages/settings/UsersSettings';
import { IntegrationsSettings } from './pages/settings/IntegrationsSettings';
import { AuditSettings } from './pages/settings/AuditSettings';
import { BackupSettings } from './pages/settings/BackupSettings';
import { JournalViewSettings } from './pages/settings/JournalViewSettings';
import { AdminOnly, AnalyticsOnly, SettingsIndex, SettingsLayout, SettingsRedirect } from './pages/settings/SettingsLayout';

export const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  {
    path: '/',
    element: <RequireAuth />,
    children: [
      { index: true, element: <CompanyGate /> },
      { path: 'companies/new', element: <NewCompanyPage /> },
      {
        path: 'c/:companyId',
        element: <CompanyLayout />,
        children: [
          { index: true, element: <Navigate to="log" replace /> },
          { path: 'log', element: <JournalPage /> },
          { path: 'senet', element: <Navigate to="shifts" replace /> },
          { path: 'senet/:tab', element: <SenetPage /> },
          {
            path: 'analytics',
            children: [
              { index: true, element: <AnalyticsPage /> },
              { path: 'cashflow', element: <CashflowPage /> },
              { path: 'pnl', element: <PnlPage /> },
              { path: 'statement', element: <StatementPage /> },
              { path: 'projects', element: <ProjectsPage /> },
              { path: 'indicators', element: <IndicatorsPage /> },
              // отчёты клуба (спецификация «Аналитика клуба», §2.1)
              { path: 'club', element: <ClubOverviewPage /> },
              { path: 'club/revenue', element: <ClubRevenuePage /> },
              { path: 'club/load', element: <ClubLoadPage /> },
              { path: 'club/guests', element: <ClubGuestsPage /> },
              { path: 'club/bar', element: <ClubBarPage /> },
              { path: 'workshop-sales', element: <WorkshopSalesPage /> },
              { path: '*', element: <Navigate to=".." replace /> },
            ],
          },
          {
            path: 'stock',
            element: <StockPage />,
            children: [
              { index: true, element: <StockIndex /> },
              { path: 'balance', element: <BalanceTab /> },
              { path: 'docs', element: <DocsTab /> },
              { path: 'items', element: <ItemsTab /> },
              { path: 'analytics', element: <StockAnalyticsTab /> },
              { path: '*', element: <StockIndex /> },
            ],
          },
          {
            // «Производство» (спецификация 2026-11-24-workshop, §8)
            path: 'workshop',
            element: <WorkshopPage />,
            children: [
              { index: true, element: <WorkshopIndex /> },
              { path: 'shift', element: <ShiftTab /> },
              { path: 'orders', element: <OrdersTab /> },
              { path: 'balance', element: <WorkshopBalanceTab /> },
              { path: 'purchases', element: <PurchasesTab /> },
              { path: 'products', element: <ProductsTab /> },
              { path: 'reports', element: <ReportsTab /> },
              { path: 'settlements', element: <SettlementsTab /> },
              { path: '*', element: <WorkshopIndex /> },
            ],
          },
          {
            path: 'settings',
            element: <SettingsLayout />,
            children: [
              { index: true, element: <SettingsIndex /> },
              { path: 'profile', element: <ProfileSettings /> },
              { path: 'companies', element: <CompaniesSettings /> },
              { path: 'counterparties', element: <CounterpartiesSettings /> },
              { path: 'accounts', element: <AccountsSettings /> },
              { path: 'categories', element: <CategoriesSettings /> },
              { path: 'projects', element: <ProjectsSettings /> },
              { path: 'projects/split-presets', element: <SplitPresetsSettings /> },
              { path: 'split-presets', element: <SettingsRedirect section="projects/split-presets" /> },
              { path: 'tags', element: <TagsSettings /> },
              { path: 'warehouses', element: <WarehousesSettings /> },
              { path: 'users', element: <AdminOnly><UsersSettings /></AdminOnly> },
              { path: 'integrations', element: <IntegrationsSettings /> },
              { path: 'rates', element: <RatesSettings /> },
              { path: 'backup', element: <AdminOnly><BackupSettings /></AdminOnly> },
              { path: 'journal', element: <JournalViewSettings /> },
              { path: 'analytics', element: <AnalyticsOnly><AnalyticsSettings /></AnalyticsOnly> },
              { path: 'audit', element: <AuditSettings /> },
              { path: '*', element: <SettingsRedirect section="counterparties" /> },
            ],
          },
        ],
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);
