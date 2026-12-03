// Google ドライブ・OneDrive との連携（指定した保存先から資料を取り込む）。
import type { Hono } from 'hono';
import type { Deps, Env } from './http.ts';

export function connectRoutes(app: Hono<Env>, deps: Deps): void {
  void app; void deps;
}
