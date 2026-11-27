import { Link, Navigate, NavLink, Outlet, useLocation, useOutletContext, useSearchParams } from 'react-router';
import type { Workshop } from '../../../shared/workshop/types';
import { Pending } from '../../components/QueryState';
import { noticeClass } from '../../components/ui';
import { WorkshopSettingsDialog } from '../../components/workshop/WorkshopSettingsDialog';
import type { Company } from '../../lib/queries';
import { DEFAULT_WORKSHOP_TAB, effectiveWorkshop, useWorkshops, WORKSHOP_SETTINGS_PARAM, WORKSHOP_TABS, workshopHref } from '../../lib/workshop';
import type { CompanyOutletContext } from '../CompanyLayout';

/** Что получают подвкладки «Производства». */
export interface WorkshopOutletContext {
  company: Company;
  workshop: Workshop;
  workshops: Workshop[];
  /** Компания или цех в архиве — только чтение. */
  readOnly: boolean;
}

/** `…/workshop` без подвкладки и неизвестные адреса — «Смена», цех из адреса остаётся. */
export function WorkshopIndex() {
  const { company } = useOutletContext<WorkshopOutletContext>();
  const { search } = useLocation();
  return <Navigate to={{ pathname: `/c/${company.id}/workshop/${DEFAULT_WORKSHOP_TAB}`, search }} replace />;
}

const pill = ({ isActive }: { isActive: boolean }) =>
  `grid min-h-11 place-items-center rounded-full px-4 text-base font-semibold ${isActive ? 'bg-ink text-white' : 'bg-field text-muted hover:text-ink'}`;

/** «Производство» (спецификация 2026-11-24-workshop, §8): подвкладки и переключатель цеха (`?workshop=`). */
export function WorkshopPage() {
  const { company } = useOutletContext<CompanyOutletContext>();
  const workshops = useWorkshops(company.id);
  const [search, setSearch] = useSearchParams();
  if (!workshops.data) {
    return (
      <section key={company.id}>
        <h1 className="mb-4 text-2xl font-bold">Производство</h1>
        <Pending queries={[workshops]} />
      </section>
    );
  }
  const workshop = effectiveWorkshop(search, workshops.data);
  if (!workshop) {
    return (
      <section key={company.id}>
        <h1 className="mb-4 text-2xl font-bold">Производство</h1>
        <p className={noticeClass}>
          Цехов пока нет. Создайте проект с типом «Производственный цех» в{' '}
          <Link to={`/c/${company.id}/settings/projects`} className="font-semibold underline">
            настройках проектов
          </Link>
          .
        </p>
      </section>
    );
  }
  const list = workshops.data.filter((w) => !w.archivedAt || w.projectId === workshop.projectId);
  const readOnly = company.archivedAt !== null || workshop.archivedAt !== null;
  const pick = (id: number) => {
    const next = new URLSearchParams(search);
    next.set('workshop', String(id));
    // прошлая смена и период — другого цеха
    for (const key of ['shift', 'from', 'to', 'item']) next.delete(key);
    setSearch(next, { replace: true });
  };
  // «Настройки цеха» открывает пункт меню ⚙ (`?settings=1`): нужны при настройке, а не каждую смену
  const settings = search.get(WORKSHOP_SETTINGS_PARAM) === '1' && !readOnly;
  const closeSettings = () => {
    const next = new URLSearchParams(search);
    next.delete(WORKSHOP_SETTINGS_PARAM);
    setSearch(next, { replace: true });
  };

  return (
    <section key={company.id}>
      {/* телефон: «Производство» уже выделено в нижней панели — заголовок только для чтения с экрана */}
      <h1 className="mb-4 text-2xl font-bold max-md:sr-only">Производство</h1>
      <nav aria-label="Разделы производства" className="mb-4 flex gap-2 overflow-x-auto pb-1 md:flex-wrap">
        {WORKSHOP_TABS.map((t) => (
          <NavLink key={t.path} to={workshopHref(company.id, t.path, workshop.projectId)} className={(s) => `${pill(s)} shrink-0`}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      {list.length > 1 && (
        <div role="group" aria-label="Цех" className="mb-4 inline-flex max-w-full gap-1 overflow-x-auto rounded-2xl bg-field p-1">
          {list.map((w) => (
            <button
              key={w.projectId}
              type="button"
              aria-pressed={w.projectId === workshop.projectId}
              onClick={() => pick(w.projectId)}
              className="min-h-11 shrink-0 rounded-xl px-4 text-base font-medium text-muted aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-ink"
            >
              {w.name}
              {w.archivedAt ? ' (в архиве)' : ''}
            </button>
          ))}
        </div>
      )}
      {readOnly && <p className={noticeClass}>{company.archivedAt ? 'Компания в архиве' : 'Цех в архиве'} — изменения недоступны.</p>}
      {/* ключ — цех: черновики и открытые окна другого цеха не остаются */}
      <div key={workshop.projectId}>
        <Outlet context={{ company, workshop, workshops: workshops.data, readOnly } satisfies WorkshopOutletContext} />
      </div>
      {settings && <WorkshopSettingsDialog company={company} workshop={workshop} onClose={closeSettings} />}
    </section>
  );
}
