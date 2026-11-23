import { formatMoney, MONEY_SCREEN_BEFORE } from '../../shared/money';
import type { StockValue } from './stock';

export interface StockPanelRow {
  key: string;
  warehouseId: number;
  name: string;
  /** «₸ 120 000». */
  money: string;
  /** Адрес «Остатков» этого склада (§4.4: щелчок по строке открывает «Остатки» склада). */
  href: string;
  /** В стоимости есть продажи без партии (R9): рядом со стоимостью — предупреждающий знак. */
  hasDeficit: boolean;
}

export interface StockPanel {
  rows: StockPanelRow[];
  /** «Склад: ₸ 120 000» — итог группы; в «Всего на счетах» он не входит. */
  total: string;
}

/** Группа «Склад» левой панели (§4.4 спецификации «Склад»): строка на склад со стоимостью и итог; нет складов — группы нет. */
export function stockPanel(value: StockValue | undefined, companyId: number, currency: string): StockPanel | null {
  if (!value || value.warehouses.length === 0) return null;
  const money = (minor: number) => formatMoney(minor, currency, MONEY_SCREEN_BEFORE);
  return {
    rows: value.warehouses.flatMap((w) => {
      const row = { key: String(w.warehouseId), warehouseId: w.warehouseId, name: w.name, money: money(w.value), href: `/c/${companyId}/stock/balance?warehouse=${w.warehouseId}`, hasDeficit: w.hasDeficit };
      if (!w.parts) return [row];
      // цех: материалы и продукция отдельно, ведут в «Производство → Остатки»
      const href = `/c/${companyId}/workshop/balance?workshop=${w.projectId}`;
      return [
        { ...row, key: `${w.warehouseId}:materials`, name: `${w.name}: материалы`, money: money(w.parts.materials), href },
        { ...row, key: `${w.warehouseId}:products`, name: `${w.name}: продукция`, money: money(w.parts.products), href, hasDeficit: false },
      ];
    }),
    total: `Склад: ${money(value.total)}`,
  };
}
