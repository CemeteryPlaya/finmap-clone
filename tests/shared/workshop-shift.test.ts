import { describe, expect, it } from 'vitest';
import { basesFor, deviationBp, labelDate, normOf, outOfTolerance, replacementDefault } from '../../src/shared/workshop/shift';

const TZ = 'Asia/Almaty';

describe('смена цеха (§8)', () => {
  it('открыта вечером — завтрашняя дата, ночью и утром — сегодняшняя', () => {
    expect(labelDate(new Date('2026-11-23T16:10:00Z'), TZ)).toBe('2026-11-24'); // 21:10
    expect(labelDate(new Date('2026-11-23T23:00:00Z'), TZ)).toBe('2026-11-24'); // 04:00
    expect(labelDate(new Date('2026-11-24T06:59:00Z'), TZ)).toBe('2026-11-24'); // 11:59
    expect(labelDate(new Date('2026-11-24T07:00:00Z'), TZ)).toBe('2026-11-25'); // 12:00
  });

  it('норма, отклонение, допуск', () => {
    expect(normOf(33_000, 7200)).toBe(237_600);
    expect(deviationBp(236_000, 237_600)).toBe(-67);
    expect(deviationBp(1, 0)).toBeNull();
    expect(outOfTolerance(-501, 500)).toBe(true);
    expect(outOfTolerance(500, 500)).toBe(false);
    expect(outOfTolerance(null, 0)).toBe(false);
  });

  it('замена — половина вниз; мешков под заявку — вверх до десятой', () => {
    expect([replacementDefault(10_000), replacementDefault(7_000), replacementDefault(1_000)]).toEqual([5_000, 3_000, 0]);
    expect(basesFor(240_000, 33_000)).toBe(7_300);
    expect(basesFor(33_000, 33_000)).toBe(1_000);
    expect(basesFor(10_000, 0)).toBeNull();
  });
});
