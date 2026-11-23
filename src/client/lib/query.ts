import { MutationCache, QueryCache, QueryClient, useQuery } from '@tanstack/react-query';
import { api, ApiError } from './api';

/** Сессия истекла: сбрасываем кэш и уходим на вход (на самой странице входа ничего не делаем). */
export function handleUnauthorized(err: unknown): void {
  if (!(err instanceof ApiError) || err.status !== 401) return;
  if (window.location.pathname === '/login') return;
  queryClient.clear();
  window.location.assign('/login');
}

/** Доступ изменили при открытой странице: список компаний и права — заново, страница сама уйдёт на доступное. */
function refreshAccess(err: unknown, key: unknown): void {
  if (!(err instanceof ApiError)) return;
  if (err.status === 404 && err.message === 'Компания не найдена' && key !== 'companies') void queryClient.invalidateQueries({ queryKey: ['companies'] });
  if (err.status === 403 && err.code === 'FORBIDDEN' && key !== 'me') void queryClient.invalidateQueries({ queryKey: ['me'] });
}

export const queryClient: QueryClient = new QueryClient({
  // 401 на /auth/me — обычный первый заход без сессии: RequireAuth сам уводит на вход без перезагрузки
  queryCache: new QueryCache({
    onError: (err, query) => {
      if (query.queryKey[0] !== 'me') handleUnauthorized(err);
      refreshAccess(err, query.queryKey[0]);
    },
  }),
  mutationCache: new MutationCache({
    onError: (err) => {
      handleUnauthorized(err);
      refreshAccess(err, null);
    },
  }),
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      refetchOnWindowFocus: false,
    },
  },
});

export interface Me {
  user: { id: number; login: string; name: string; isAdmin: boolean };
}

export function useMe() {
  return useQuery<Me, ApiError>({ queryKey: ['me'], queryFn: () => api<Me>('/auth/me') });
}

/** Администратор: все компании, пользователи, бэкап (спецификация 2026-11-23-company-access). */
export function useIsAdmin(): boolean {
  return useMe().data?.user.isAdmin ?? false;
}

export function useMeta() {
  return useQuery<{ appName: string; timezone: string; uploads?: 'body' | 'blob' }, ApiError>({
    queryKey: ['meta'],
    queryFn: () => api('/meta'),
    staleTime: Infinity,
  });
}
