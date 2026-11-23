import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Field } from '../../components/Field';
import { Modal } from '../../components/Modal';
import { Pending, StaleNotice } from '../../components/QueryState';
import { SettingsList } from '../../components/SettingsList';
import { alertClass, btnDanger, btnPrimary, btnSecondary, inputClass } from '../../components/ui';
import { api, type ApiError } from '../../lib/api';
import { queryClient, useMe } from '../../lib/query';
import { useCompanies, useUsers, type AppUser, type Company } from '../../lib/queries';
import { SHARED_NOTE } from '../../lib/settings-sections';
import { useEditedItem, useHeldWhile, type EditingId } from '../../lib/use-edited';
import { accessPatch, sameAccess, setNoAnalytics, toggleCompany, type Access, type AccessPatch } from '../../lib/user-access';

const invalidateUsers = () =>
  Promise.all([queryClient.invalidateQueries({ queryKey: ['users'] }), queryClient.invalidateQueries({ queryKey: ['me'] })]);

/** Сколько компаний открыто: «нет компаний», «1 компания», «3 компании». */
export function companiesNote(n: number): string {
  if (n === 0) return 'нет компаний';
  const d = n % 10;
  const teen = n % 100 > 10 && n % 100 < 15;
  return `${n} ${!teen && d === 1 ? 'компания' : !teen && d > 1 && d < 5 ? 'компании' : 'компаний'}`;
}

/** Пометка в строке: «это вы», «администратор» или число компаний, «отключён». */
const userNote = (u: AppUser, meId: number) =>
  [u.id === meId ? 'это вы' : null, u.isAdmin ? 'администратор' : companiesNote(u.companyIds.length), u.disabledAt ? 'отключён' : null].filter((s): s is string => s !== null).join(', ') || undefined;

/** Окно пользователя: 'new' — «Новый пользователь», id — «Пользователь» (свежие данные из списка), null — закрыто. */
type Editing = EditingId;

/**
 * «Пользователи» (§7.4 этапа 1.5): «Добавить пользователя» слева вверху, строки «имя, логин серым, ✎»;
 * ✎ — окно «Пользователь»: имя, доступ к компаниям, сброс пароля, отключение (у себя — только имя). Раздел администратора.
 */
export function UsersSettings() {
  const users = useUsers();
  const me = useMe();
  const companies = useCompanies();
  const [editing, setEditing] = useState<Editing>(null);
  const edited = useEditedItem(users.data, editing);
  if (!users.data || !me.data || !companies.data) return <Pending queries={[users, me, companies]} />;
  const meId = me.data.user.id;
  const list = users.data;

  return (
    <section>
      <StaleNotice queries={[users]} />
      <h1 className="mb-2 text-2xl font-bold">Пользователи</h1>
      <p className="mb-1 text-sm font-medium text-muted">{SHARED_NOTE}</p>
      <p className="mb-4 text-sm text-muted">Пользователь видит только открытые ему компании, администратор — все. Сброс пароля и отключение сразу завершают сеансы пользователя.</p>
      <SettingsList
        label="Пользователи"
        rows={list.map((u) => ({
          id: u.id,
          name: u.name,
          secondary: u.login,
          note: userNote(u, meId),
          archived: u.disabledAt !== null,
          editLabel: `Изменить ${u.name} (${u.login})`,
        }))}
        search={false}
        addLabel="Добавить пользователя"
        onAdd={() => setEditing('new')}
        onEdit={(row) => setEditing(row.id)}
        empty="Пользователей нет."
      />
      <Modal open={editing !== null} title={editing === 'new' ? 'Новый пользователь' : 'Пользователь'} onClose={() => setEditing(null)} className="max-w-lg">
        {editing === 'new' && <NewUserForm companies={companies.data} onDone={() => setEditing(null)} />}
        {typeof editing === 'number' && <UserEditor key={editing} companies={companies.data} user={edited.item} gone={edited.gone} meId={meId} onDone={() => setEditing(null)} />}
      </Modal>
    </section>
  );
}

interface Patch extends AccessPatch {
  name?: string;
  password?: string;
  disabled?: boolean;
}

/** Доступ: «Администратор» или галочки компаний (архивные — с пометкой). */
function AccessFields({ companies, value, onChange, error }: { companies: Company[]; value: Access; onChange: (v: Access) => void; error?: string }) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-medium">Доступ</legend>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input type="checkbox" checked={value.isAdmin} onChange={(e) => onChange({ ...value, isAdmin: e.target.checked })} />
        Администратор — все компании, пользователи, резервное копирование
      </label>
      {!value.isAdmin && (
        <div role="group" aria-label="Компании" className="grid max-h-56 gap-1 overflow-y-auto rounded-xl bg-field px-4 py-2">
          {companies.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-x-3">
              <label className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-sm">
                <input type="checkbox" value={c.id} checked={value.companyIds.includes(c.id)} onChange={(e) => onChange(toggleCompany(value, c.id, e.target.checked))} />
                <span className="min-w-0 truncate" title={c.name}>
                  {c.name}
                  {c.archivedAt && <span className="text-muted"> · в архиве</span>}
                </span>
              </label>
              {value.companyIds.includes(c.id) && (
                <select
                  aria-label={`Доступ к «${c.name}»`}
                  value={value.noAnalyticsIds.includes(c.id) ? 'no_analytics' : 'full'}
                  onChange={(e) => onChange(setNoAnalytics(value, c.id, e.target.value === 'no_analytics'))}
                  className="min-h-9 rounded-lg bg-card px-2 text-sm"
                >
                  <option value="full">Полный доступ</option>
                  <option value="no_analytics">Без аналитики</option>
                </select>
              )}
            </div>
          ))}
          {companies.length === 0 && <p className="py-1 text-sm text-muted">Компаний пока нет.</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-expense-strong">
          {error}
        </p>
      )}
    </fieldset>
  );
}

function NewUserForm({ companies, onDone }: { companies: Company[]; onDone: () => void }) {
  const [access, setAccess] = useState<Access>({ isAdmin: false, companyIds: [], noAnalyticsIds: [] });
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const create = useMutation<unknown, ApiError>({
    mutationFn: () => api('/users', { method: 'POST', body: { login, name, password, ...access } }),
    onSuccess: async () => {
      await invalidateUsers();
      onDone();
    },
  });
  const fields = create.error?.fields ?? {};
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
      className="grid gap-4"
    >
      <Field label="Логин" error={fields.login} hint="Латиница, цифры, точка, дефис">
        {(c) => <input {...c} autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} className={inputClass} />}
      </Field>
      <Field label="Имя" error={fields.name}>
        {(c) => <input {...c} value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />}
      </Field>
      <Field label="Пароль" error={fields.password} hint="Не короче 10 символов">
        {(c) => <input {...c} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />}
      </Field>
      <AccessFields companies={companies} value={access} onChange={setAccess} error={fields.companyIds} />
      {create.error && !create.error.fields && (
        <p role="alert" className={`${alertClass} mb-0`}>
          {create.error.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={create.isPending || !login.trim() || !password} className={btnPrimary}>
          Создать пользователя
        </button>
        <button type="button" onClick={onDone} className={btnSecondary}>
          Отмена
        </button>
      </div>
    </form>
  );
}

const accessOfUser = (u: AppUser | null): Access => ({ isAdmin: u?.isAdmin ?? false, companyIds: u?.companyIds ?? [], noAnalyticsIds: u?.noAnalyticsIds ?? [] });

function UserEditor({ companies, user: fresh, gone, meId, onDone }: { companies: Company[]; user: AppUser | null; gone: boolean; meId: number; onDone: () => void }) {
  const [name, setName] = useState(fresh?.name ?? '');
  // base — доступ, с которого начали правку: отправляется только изменённое относительно него
  const [base, setBase] = useState<Access>(() => accessOfUser(fresh));
  const [access, setAccess] = useState<Access>(base);
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const patch = useMutation<unknown, ApiError, Patch>({
    mutationFn: (body) => api(`/users/${fresh!.id}`, { method: 'PATCH', body }),
    // доступ изменили в другом месте: список заново, чтобы открытое снова окно показало новый
    onError: (e) => (e.status === 409 ? void invalidateUsers() : undefined),
    onSuccess: async (_data, body) => {
      await invalidateUsers();
      if (body.name !== undefined || body.companyIds !== undefined) return onDone();
      setPassword('');
      if (body.password !== undefined) setNotice('Пароль сброшен, сеансы пользователя завершены');
      else setNotice(body.disabled ? 'Пользователь отключён, его сеансы завершены' : 'Пользователь включён');
    },
  });
  // во время запроса — пользователь такой, каким был при нажатии (R5)
  const user = useHeldWhile(fresh, patch.isPending);
  const fields = patch.error?.fields ?? {};
  const run = (body: Patch) => {
    setNotice(null);
    patch.mutate(body);
  };
  // правка — прежнее «Пароль сброшен…» уже не о том, что на экране
  const edit = (set: (value: string) => void) => (value: string) => {
    setNotice(null);
    set(value);
  };

  if ((gone && !patch.isPending) || !user) return <p className="text-muted">Пользователь не найден.</p>;
  const isMe = user.id === meId;
  // доступ изменили в другом месте, а здесь его не трогали — показываем новый
  const now = accessOfUser(fresh);
  if (fresh && !patch.isPending && !sameAccess(now, base) && sameAccess(access, base)) {
    setBase(now);
    setAccess(now);
  }
  const changes: Patch = {
    ...(name.trim() !== user.name ? { name } : {}),
    // у себя доступ не меняется: права администратора с себя снять нельзя
    ...(isMe ? {} : accessPatch(base, access)),
  };
  return (
    <div className="grid gap-6">
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          run(changes);
        }}
        className="grid gap-4"
      >
        <p className="text-sm text-muted">Логин: {user.login}</p>
        <Field label="Имя" error={fields.name}>
          {(c) => <input {...c} value={name} onChange={(e) => edit(setName)(e.target.value)} className={inputClass} />}
        </Field>
        {!isMe && (
          <AccessFields
            companies={companies}
            value={access}
            onChange={(v) => {
              setNotice(null);
              setAccess(v);
            }}
            error={fields.companyIds}
          />
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={patch.isPending || !name.trim() || Object.keys(changes).length === 0} className={btnPrimary}>
            Сохранить
          </button>
          <button type="button" onClick={onDone} className={btnSecondary}>
            Отмена
          </button>
        </div>
      </form>
      {!isMe && (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!patch.isPending && password) run({ password });
          }}
          className="grid gap-3 border-t border-field pt-4"
        >
          <Field label={`Новый пароль для ${user.login}`} error={fields.password} hint="Не короче 10 символов. Сеансы пользователя будут завершены.">
            {(c) => <input {...c} type="password" autoComplete="new-password" value={password} onChange={(e) => edit(setPassword)(e.target.value)} className={inputClass} />}
          </Field>
          <div>
            {/* aria-disabled, а не disabled: во время запроса и после сброса (поле пусто) фокус остаётся на кнопке (R4) */}
            <button type="submit" aria-disabled={patch.isPending || !password || undefined} className={`${btnSecondary} aria-disabled:opacity-50`}>
              Сбросить пароль
            </button>
          </div>
        </form>
      )}
      {!isMe && (
        <div className="border-t border-field pt-4">
          <button
            type="button"
            aria-disabled={patch.isPending || undefined}
            onClick={() => {
              if (patch.isPending) return;
              // отключение сразу завершает сеансы — случайное нажатие выбило бы кассира посреди смены (M12)
              if (user.disabledAt) run({ disabled: false });
              else setConfirmDisable(true);
            }}
            className={`${user.disabledAt ? btnSecondary : btnDanger} aria-disabled:opacity-50`}
          >
            {user.disabledAt ? 'Включить' : 'Отключить'}
          </button>
          <ConfirmDialog
            open={confirmDisable}
            title={`Отключить ${user.name}?`}
            text="Его сеансы сразу завершатся."
            confirmLabel="Отключить"
            danger
            onConfirm={() => {
              setConfirmDisable(false);
              run({ disabled: true });
            }}
            onCancel={() => setConfirmDisable(false)}
          />
        </div>
      )}
      {/* живая область на месте всегда: вставленная сразу с текстом часто не объявляется */}
      <p role="status" className={notice ? 'text-sm text-muted' : 'sr-only'}>
        {notice}
      </p>
      {patch.error && !patch.error.fields && (
        <p role="alert" className={`${alertClass} mb-0`}>
          {patch.error.message}
        </p>
      )}
    </div>
  );
}
