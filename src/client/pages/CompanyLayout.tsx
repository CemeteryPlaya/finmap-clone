import { useEffect } from 'react';
import { Navigate, NavLink, Outlet, useMatch, useParams } from 'react-router';
import { AccountsDrawerButton, AccountsPanel } from '../components/AccountsPanel';
import { AppHeader } from '../components/AppHeader';
import { CompanyBlockButton } from '../components/CompaniesDrawer';
import { HistoryButton } from '../components/HistoryDrawer';
import { ImportPanelHost } from '../components/import/ImportPanel';
import { LoadError } from '../components/LoadError';
import { MobileTabBar } from '../components/MobileTabBar';
import { AccessBanner } from '../components/senet/AccessBanner';
import { useSenetConnections } from '../lib/senet';
import { senetTabVisible } from '../lib/senet-reconcile';
import { NewOperationButtons, OperationFormHost } from '../components/operation/OperationFormHost';
import { mainCardClass } from '../components/ui';
import { useStockWarehouses } from '../lib/stock';
import { showStockTab, useWorkshops } from '../lib/workshop';
import { savePreference, useCompanies, usePreferences, type Company } from '../lib/queries';

export interface CompanyOutletContext {
  company: Company;
}

const tab = ({ isActive }: { isActive: boolean }) =>
  `rounded-full px-5 py-2 text-lg font-semibold ${isActive ? 'bg-ink text-white' : 'text-muted hover:text-ink'}`;

export function CompanyLayout() {
  const { companyId } = useParams();
  // зона настроек (§4.1 этапа 1.5): слева навигация разделов вместо панели счетов, вкладок нет
  const inSettings = useMatch('/c/:companyId/settings/*') !== null;
  const companies = useCompanies();
  const prefs = usePreferences();
  const company = companies.data?.find((c) => String(c.id) === companyId);
  const currentId = company?.id;
  const inAnalytics = useMatch('/c/:companyId/analytics/*') !== null;
  const savedId = prefs.data?.lastCompanyId;

  // запоминаем последнюю открытую компанию; сбой не критичен — стартовый экран откроет первую активную
  useEffect(() => {
    if (currentId === undefined || prefs.data === undefined || savedId === currentId) return;
    savePreference('lastCompanyId', currentId).catch(() => undefined);
  }, [currentId, savedId, prefs.data]);

  if (!companies.data) {
    if (companies.error) return <LoadError message={companies.error.message} onRetry={() => void companies.refetch()} />;
    return <div className="p-8 text-muted">Загрузка…</div>;
  }
  if (!company) return <Navigate to="/" replace />;
  if (inAnalytics && company.role === 'no_analytics') return <Navigate to={`/c/${company.id}/log`} replace />;
  return <CompanyShell company={company} companies={companies.data} inSettings={inSettings} />;
}

/** Оболочка компании: хуки Senet нужны уже известной компании. */
function CompanyShell({ company, companies: list, inSettings }: { company: Company; companies: Company[]; inSettings: boolean }) {
  const senet = useSenetConnections(company.id);
  const workshops = useWorkshops(company.id);
  // склады нужны только компании с цехом: остальным «Склад» виден всегда
  const hasWorkshops = (workshops.data?.length ?? 0) > 0;
  const warehouses = useStockWarehouses(company.id, hasWorkshops);

  return (
    <OperationFormHost company={company}>
      <ImportPanelHost company={company}>
        <div className="min-h-dvh bg-chrome">
          <AppHeader
            // в зоне настроек панель счетов не нужна (§8.6)
            menuButton={inSettings ? undefined : <AccountsDrawerButton company={company} />}
            company={<CompanyBlockButton current={company} companies={list} />}
            // архивная компания — только чтение: кнопок новых операций нет ни на компьютере, ни на телефоне
            actions={company.archivedAt ? undefined : <NewOperationButtons />}
            tools={<HistoryButton company={company} />}
            menu={{ companyId: company.id, companyName: company.name }}
          />
          <div className="flex items-start gap-4 md:mx-4">
            {inSettings ? (
              <Outlet context={{ company } satisfies CompanyOutletContext} />
            ) : (
              <>
                <AccountsPanel company={company} />
                <main className={mainCardClass}>
                  <nav className="mb-6 flex gap-2 max-md:hidden">
                    <NavLink to={`/c/${company.id}/log`} className={tab}>
                      Журнал
                    </NavLink>
                    {senetTabVisible(senet.data) && (
                      <NavLink to={`/c/${company.id}/senet/shifts`} className={tab}>
                        Сверка Senet
                      </NavLink>
                    )}
                    {company.role !== 'no_analytics' && (
                      <NavLink to={`/c/${company.id}/analytics`} className={tab}>
                        Аналитика
                      </NavLink>
                    )}
                    {hasWorkshops && (
                      <NavLink to={`/c/${company.id}/workshop`} className={tab}>
                        Производство
                      </NavLink>
                    )}
                    {showStockTab(warehouses.data, workshops.data) && (
                      <NavLink to={`/c/${company.id}/stock`} className={tab}>
                        Склад
                      </NavLink>
                    )}
                  </nav>
                  <AccessBanner companyId={company.id} />
                  <Outlet context={{ company } satisfies CompanyOutletContext} />
                </main>
              </>
            )}
          </div>
          <MobileTabBar company={company} />
        </div>
      </ImportPanelHost>
    </OperationFormHost>
  );
}
