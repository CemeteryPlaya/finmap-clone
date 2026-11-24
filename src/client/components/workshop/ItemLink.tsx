import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { itemHref, type ItemKind } from '../../lib/workshop';

/** Подчёркнутая ссылка внутри таблиц и списков «Производства». */
export const linkClass = 'rounded underline decoration-muted/40 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-focus';

/**
 * Название изделия или материала — ссылка: изделие открывает свою карточку, материал — историю закупа. Закрытие окна
 * возвращает туда, откуда пришли (`state.back`).
 */
export function ItemLink(props: { companyId: number; workshopId: number; kind: ItemKind; itemId: number; children: ReactNode }) {
  return (
    <Link to={itemHref(props.companyId, props.workshopId, props.kind, props.itemId)} state={{ back: true }} className={linkClass}>
      {props.children}
    </Link>
  );
}

/** Позиция из `?item=` и её закрытие: назад, если пришли по ссылке; иначе адрес без позиции. */
export function useLinkedItem(): { itemId: number | null; close: () => void } {
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const raw = search.get('item');
  return {
    itemId: raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : null,
    close: () => {
      if ((location.state as { back?: boolean } | null)?.back) return void navigate(-1);
      const next = new URLSearchParams(search);
      next.delete('item');
      setSearch(next, { replace: true });
    },
  };
}
