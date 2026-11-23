/** Доступ пользователя в окне «Пользователь» (спецификация 2026-11-23-company-access). */
export interface Access {
  isAdmin: boolean;
  companyIds: number[];
}

export interface AccessPatch {
  isAdmin?: boolean;
  companyIds?: number[];
  /** Что было открыто при открытии окна: сервер откажет (409), если доступ за это время изменили. */
  companyIdsWas?: number[];
}

const sorted = (ids: readonly number[]) => [...ids].sort((a, b) => a - b);
const sameIds = (a: readonly number[], b: readonly number[]) => sorted(a).join() === sorted(b).join();

export const sameAccess = (a: Access, b: Access) => a.isAdmin === b.isAdmin && sameIds(a.companyIds, b.companyIds);

/** Только то, что изменили в окне: нетронутый доступ не отправляется и не возвращает снятое в другом месте. */
export function accessPatch(base: Access, edited: Access): AccessPatch {
  return {
    ...(edited.isAdmin !== base.isAdmin ? { isAdmin: edited.isAdmin } : {}),
    ...(sameIds(edited.companyIds, base.companyIds) ? {} : { companyIds: sorted(edited.companyIds), companyIdsWas: sorted(base.companyIds) }),
  };
}
