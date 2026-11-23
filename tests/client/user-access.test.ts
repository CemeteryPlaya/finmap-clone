import { describe, expect, it } from 'vitest';
import { accessPatch, sameAccess, setNoAnalytics, toggleCompany } from '../../src/client/lib/user-access';

describe('доступ в окне «Пользователь»', () => {
  const base = { isAdmin: false, companyIds: [10, 2], noAnalyticsIds: [] as number[] };

  it('нетронутый доступ не отправляется (порядок не важен)', () => {
    expect(accessPatch(base, { ...base, companyIds: [2, 10] })).toEqual({});
    expect(sameAccess(base, { ...base, companyIds: [2, 10] })).toBe(true);
  });

  it('отправляется только изменённое; компании — с тем, что было', () => {
    expect(accessPatch(base, { ...base, isAdmin: true })).toEqual({ isAdmin: true });
    expect(accessPatch(base, toggleCompany(base, 2, false))).toEqual({ companyIds: [10], noAnalyticsIds: [], companyIdsWas: [2, 10], noAnalyticsIdsWas: [] });
    expect(accessPatch(base, setNoAnalytics(base, 2, true))).toEqual({ companyIds: [2, 10], noAnalyticsIds: [2], companyIdsWas: [2, 10], noAnalyticsIdsWas: [] });
  });

  it('закрытая компания теряет «Без аналитики»; включение дважды не дублирует', () => {
    const limited = setNoAnalytics(setNoAnalytics(base, 2, true), 2, true);
    expect(limited.noAnalyticsIds).toEqual([2]);
    expect(toggleCompany(limited, 2, false)).toEqual({ isAdmin: false, companyIds: [10], noAnalyticsIds: [] });
    expect(setNoAnalytics(limited, 2, false).noAnalyticsIds).toEqual([]);
  });
});
