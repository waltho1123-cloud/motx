import type { AppState } from '../types';
import { request } from './client';

export type Role = 'admin' | 'user';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  hasPassword: boolean;
}

export interface AdminUser extends User {
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuthConfig {
  hubLoginUrl: string | null;
}

export interface CanvasResponse {
  state: AppState | null;
  updatedAt: string | null;
}

export interface CreateUserInput {
  email: string;
  name: string;
  role: Role;
  password?: string;
}

export interface UpdateUserInput {
  email?: string;
  name?: string;
  role?: Role;
  isActive?: boolean;
  /** 字串＝設定新密碼；null＝移除密碼 */
  password?: string | null;
}

export function getAuthConfig(): Promise<AuthConfig> {
  return request<AuthConfig>('GET', '/api/auth/config');
}

export async function login(email: string, password: string): Promise<User> {
  const res = await request<{ user: User }>('POST', '/api/auth/login', {
    body: { email, password },
  });
  return res.user;
}

export function logout(): Promise<void> {
  return request<void>('POST', '/api/auth/logout');
}

export async function getMe(): Promise<User> {
  const res = await request<{ user: User }>('GET', '/api/auth/me');
  return res.user;
}

export function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  return request<void>('POST', '/api/auth/change-password', {
    body: { currentPassword, newPassword },
  });
}

export function getCanvas(): Promise<CanvasResponse> {
  return request<CanvasResponse>('GET', '/api/canvas');
}

export function putCanvas(
  state: AppState,
  options: { keepalive?: boolean } = {},
): Promise<{ updatedAt: string }> {
  return request<{ updatedAt: string }>('PUT', '/api/canvas', {
    body: { state },
    keepalive: options.keepalive,
  });
}

export async function listUsers(): Promise<AdminUser[]> {
  const res = await request<{ users: AdminUser[] }>('GET', '/api/admin/users');
  return res.users;
}

export async function createUser(input: CreateUserInput): Promise<AdminUser> {
  const res = await request<{ user: AdminUser }>('POST', '/api/admin/users', { body: input });
  return res.user;
}

export async function updateUser(id: string, patch: UpdateUserInput): Promise<AdminUser> {
  const res = await request<{ user: AdminUser }>(
    'PATCH',
    `/api/admin/users/${encodeURIComponent(id)}`,
    { body: patch },
  );
  return res.user;
}

export function deleteUser(id: string): Promise<void> {
  return request<void>('DELETE', `/api/admin/users/${encodeURIComponent(id)}`);
}
