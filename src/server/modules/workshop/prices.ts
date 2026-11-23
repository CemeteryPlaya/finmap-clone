import { sql } from 'drizzle-orm';
import type { Executor } from '../../db/client';
import { rows } from '../../db/raw';

/** Последний закуп материала: строка «Поступления» — сумма за количество. */
export interface LastPrice {
  amount: number;
  qty: number;
  at: string;
  docId: number;
}

/**
 * Цена последнего закупа (спецификация 2026-11-24-workshop, §5): последняя проведённая строка «Поступления» материала в
 * компании с `at` не позже момента, кроме документов цеха (выход — не закуп). Закупов нет — материала в ответе нет.
 */
export async function lastPrices(ex: Executor, companyId: number, itemIds: readonly number[], at: string): Promise<Map<number, LastPrice>> {
  const out = new Map<number, LastPrice>();
  if (itemIds.length === 0) return out;
  const found = await rows<{ itemId: number; amount: number; qty: number; at: string; docId: number }>(
    ex,
    sql`
    SELECT l.item_id AS itemId, l.amount AS amount, l.qty AS qty, d.at AS at, d.id AS docId
      FROM stock_doc_lines l JOIN stock_docs d ON d.id = l.doc_id
     WHERE d.company_id = ${companyId} AND d.type = 'receipt' AND d.status = 'posted' AND d.deleted_at IS NULL
       AND d.source <> 'workshop' AND d.at <= ${at} AND l.amount IS NOT NULL
       AND l.item_id IN (${sql.join(itemIds.map((id) => sql`${id}`), sql`, `)})
     ORDER BY d.at, d.id, l.position`,
  );
  for (const r of found) out.set(Number(r.itemId), { amount: Number(r.amount), qty: Number(r.qty), at: r.at, docId: Number(r.docId) });
  return out;
}

/** Строка истории закупа материала — новые сверху. */
export interface PriceRow extends LastPrice {
  number: string;
  supplier: string | null;
}

export async function priceHistory(ex: Executor, companyId: number, itemId: number, limit = 100): Promise<PriceRow[]> {
  const found = await rows<{ amount: number; qty: number; at: string; docId: number; number: string; supplier: string | null }>(
    ex,
    sql`
    SELECT l.amount AS amount, l.qty AS qty, d.at AS at, d.id AS docId, d.number AS number, c.name AS supplier
      FROM stock_doc_lines l JOIN stock_docs d ON d.id = l.doc_id LEFT JOIN counterparties c ON c.id = d.counterparty_id
     WHERE d.company_id = ${companyId} AND d.type = 'receipt' AND d.status = 'posted' AND d.deleted_at IS NULL
       AND d.source <> 'workshop' AND l.amount IS NOT NULL AND l.item_id = ${itemId}
     ORDER BY d.at DESC, d.id DESC, l.position DESC LIMIT ${limit}`,
  );
  return found.map((r) => ({ ...r, amount: Number(r.amount), qty: Number(r.qty), docId: Number(r.docId) }));
}
