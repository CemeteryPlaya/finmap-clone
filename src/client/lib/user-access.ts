/** Доступ пользователя в окне «Пользователь» (спецификации 2026-11-23-company-access, 2026-11-24-workshop §9). */
export interface Access {
  isAdmin: boolean;
  companyIds: number[];
  /** Из открытых — где «Без аналитики». */
  noAnalyticsIds: number[];
}

export interface AccessPatch {
  isAdmin?: boolean;
  companyIds?: number[];
  noAnalyticsIds?: number[];
  /** Что было при открытии окна: сервер откажет (409), если доступ за это время изменили. */
  companyIdsWas?: number[];
  noAnalyticsIdsWas?: number[];
}

const sorted = (ids: readonly number[]) => [...ids].sort((a, b) => a - b);
const sameIds = (a: readonly number[], b: readonly number[]) => sorted(a).join() === sorted(b).join();
const sameOpen = (a: Access, b: Access) => sameIds(a.companyIds, b.companyIds) && sameIds(a.noAnalyticsIds, b.noAnalyticsIds);

export const sameAccess = (a: Access, b: Access) => a.isAdmin === b.isAdmin && sameOpen(a, b);

/** Открыть или закрыть компанию; закрытая теряет и «Без аналитики». */
export function toggleCompany(a: Access, id: number, on: boolean): Access {
  const without = (ids: readonly number[]) => ids.filter((x) => x !== id);
  return on ? { ...a, companyIds: [...a.companyIds, id] } : { ...a, companyIds: without(a.companyIds), noAnalyticsIds: without(a.noAnalyticsIds) };
}

export function setNoAnalytics(a: Access, id: number, on: boolean): Access {
  return { ...a, noAnalyticsIds: on ? [...a.noAnalyticsIds.filter((x) => x !== id), id] : a.noAnalyticsIds.filter((x) => x !== id) };
}

/** Только то, что изменили в окне: нетронутый доступ не отправляется и не возвращает снятое в другом месте. */
export function accessPatch(base: Access, edited: Access): AccessPatch {
  return {
    ...(edited.isAdmin !== base.isAdmin ? { isAdmin: edited.isAdmin } : {}),
    ...(sameOpen(base, edited)
      ? {}
      : {
          companyIds: sorted(edited.companyIds),
          noAnalyticsIds: sorted(edited.noAnalyticsIds),
          companyIdsWas: sorted(base.companyIds),
          noAnalyticsIdsWas: sorted(base.noAnalyticsIds),
        }),
  };
}
