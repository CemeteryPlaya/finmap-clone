import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useInstallApp } from '../lib/install-app';
import { focusHeadingSoon, isPlainLeftClick, pathOf } from '../lib/focus-heading';
import { queryClient, useMe } from '../lib/query';
import { ACCOUNT_GROUP_LABEL } from '../lib/settings-sections';
import { WORKSHOP_SETTINGS_PARAM } from '../lib/workshop';
import { Drawer } from './Drawer';
import { GearIcon } from './icons';
import { headerIconClass } from './ui';

function withSettings(search: string): string {
  const next = new URLSearchParams(search);
  next.set(WORKSHOP_SETTINGS_PARAM, '1');
  return `?${next}`;
}

const itemClass = 'flex items-center justify-between gap-3 rounded-xl px-3 py-3 text-sm hover:bg-field';

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  // группа ссылок с именем-подзаголовком (итоги 1.5-1b №1)
  return (
    <div role="group" aria-labelledby={id} className="mb-4">
      <p id={id} className="mb-1 truncate px-3 text-xs font-semibold uppercase tracking-wide text-muted">
        {title}
      </p>
      {children}
    </div>
  );
}

/**
 * «Установить приложение» (PWA): кнопка, когда браузер предлагает установку; на iPhone и iPad — подсказка, как добавить
 * на экран «Домой»; уже установлено или браузер не умеет — пункта нет.
 */
function InstallAppItem() {
  const { mode, install } = useInstallApp();
  const [hint, setHint] = useState(false);
  if (mode === 'prompt') {
    return (
      <button type="button" onClick={() => void install()} className={`w-full text-left ${itemClass}`}>
        Установить приложение
      </button>
    );
  }
  if (mode !== 'ios') return null;
  return (
    <div>
      <button type="button" aria-expanded={hint} onClick={() => setHint((v) => !v)} className={`w-full text-left ${itemClass}`}>
        Установить приложение
      </button>
      {hint && <p className="px-3 pb-3 text-sm text-muted">В Safari нажмите «Поделиться», затем «На экран „Домой“».</p>}
    </div>
  );
}

/**
 * Шестерёнка в шапке и правая панель «Настройки» (§3.3 этапа 1.5): в шапке панели — имя и логин пользователя;
 * «Мой аккаунт» и «Моя компания: …» — ссылки в зону настроек; «Выйти» красным последним, без подтверждения.
 * companyId — компания для ссылок (на странице без компании — последняя открытая; нет компаний — ссылок нет);
 * companyName — только на странице компании (группа «Моя компания»).
 */
export function SettingsMenuButton({ companyId, companyName }: { companyId: number | null; companyName: string | null }) {
  const [open, setOpen] = useState(false);
  const navigated = useRef(false);
  const me = useMe();
  const navigate = useNavigate();
  const location = useLocation();
  const logout = useMutation({
    mutationFn: () => api<void>('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      queryClient.clear();
      navigate('/login', { replace: true });
    },
  });
  // переход: фокус на <h1> новой страницы запускается здесь, до перехода (панель может исчезнуть вместе с шапкой
  // страницы без компании, и её close не наступит)
  const go = (e: MouseEvent, to: string) => {
    if (!isPlainLeftClick(e)) return; // новая вкладка и т. п.: панель и фокус остаются
    navigated.current = true;
    focusHeadingSoon(pathOf(to));
    setOpen(false);
  };
  const item = (to: string, label: string) => (
    <Link to={to} onClick={(e) => go(e, to)} className={itemClass}>
      <span>{label}</span>
      <span aria-hidden="true" className="text-muted">
        ›
      </span>
    </Link>
  );

  return (
    <>
      <button type="button" aria-label="Настройки" title="Настройки" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className={headerIconClass}>
        <GearIcon />
      </button>
      <Drawer
        open={open}
        side="right"
        title={me.data?.user.name ?? 'Настройки'}
        subtitle={me.data?.user.login}
        onClose={() => setOpen(false)}
        afterClose={() => {
          const handled = navigated.current;
          navigated.current = false;
          return handled;
        }}
      >
        {companyId !== null && (
          <Group title={ACCOUNT_GROUP_LABEL}>
            {item(`/c/${companyId}/settings/profile`, 'Профиль')}
            {item(`/c/${companyId}/settings/companies`, 'Мои компании')}
          </Group>
        )}
        {companyId !== null && companyName !== null && (
          <Group title={`Моя компания: ${companyName}`}>
            {me.data?.user.isAdmin && item(`/c/${companyId}/settings/users`, 'Пользователи')}
            {item(`/c/${companyId}/settings/counterparties`, 'Настройки компании')}
            {/* на страницах цеха — его настройки: окно открывает сама страница по `?settings=1` */}
            {location.pathname.startsWith(`/c/${companyId}/workshop/`) && (
              <Link
                to={{ pathname: location.pathname, search: withSettings(location.search) }}
                replace
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  navigated.current = true; // фокус заберёт окно настроек
                  setOpen(false);
                }}
                className={itemClass}
              >
                <span>Настройки цеха</span>
                <span aria-hidden="true" className="text-muted">
                  ›
                </span>
              </Link>
            )}
          </Group>
        )}
        <div className="border-t border-field pt-3">
          <InstallAppItem />
          <button
            type="button"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
            className="w-full rounded-xl px-3 py-3 text-left text-sm font-semibold text-expense-strong hover:bg-field disabled:opacity-50"
          >
            Выйти
          </button>
        </div>
      </Drawer>
    </>
  );
}
