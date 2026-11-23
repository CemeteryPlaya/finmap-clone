import { describe, expect, it } from 'vitest';
import { accessPatch, sameAccess } from '../../src/client/lib/user-access';

describe('доступ в окне «Пользователь»', () => {
  const base = { isAdmin: false, companyIds: [10, 2] };

  it('нетронутый доступ не отправляется (порядок не важен)', () => {
    expect(accessPatch(base, { isAdmin: false, companyIds: [2, 10] })).toEqual({});
    expect(sameAccess(base, { isAdmin: false, companyIds: [2, 10] })).toBe(true);
  });

  it('отправляется только изменённое; компании — с тем, что было', () => {
    expect(accessPatch(base, { ...base, isAdmin: true })).toEqual({ isAdmin: true });
    expect(accessPatch(base, { ...base, companyIds: [10] })).toEqual({ companyIds: [10], companyIdsWas: [2, 10] });
  });
});
