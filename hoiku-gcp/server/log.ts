// 記録（ログ）。Cloud Run の上では、Cloud Logging が読みやすい「1 行の JSON」（severity・message）で標準出力に出す。手元では今までどおりの文。
// 決まり：本文（相談・書類・ファイル名）、鍵・トークン、個人の入力（メール・名前・接続元のアドレス）は出さない。出すのは、種類・件数・道（パス）・かかった時間だけ。
import { onCloudRun } from './gcp.ts';

export type Severity = 'DEBUG' | 'INFO' | 'NOTICE' | 'WARNING' | 'ERROR' | 'CRITICAL';
type Env = NodeJS.ProcessEnv;

/** JSON で出すか：LOG_FORMAT=json／text で決める。決めていなければ、Cloud Run の上だけ JSON */
export const jsonLogging = (env: Env = process.env): boolean => (env.LOG_FORMAT === 'json' ? true : env.LOG_FORMAT === 'text' ? false : onCloudRun(env));

const textOf = (a: unknown): string => {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return a.name;   // エラーは種類だけ（中の文に、入力が まざることがあるため）
  if (a === null || a === undefined || typeof a === 'number' || typeof a === 'boolean') return String(a);
  try { return JSON.stringify(a); } catch { return '[object]'; }
};
/** 1 行の JSON を作る（改行は中に入らない）。extra＝httpRequest など、Cloud Logging が知っている項目 */
export function logLine(severity: Severity, args: unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ severity, message: args.map(textOf).join(' ').slice(0, 2000), ...extra });
}
/** リクエストの追いかけ番号（Cloud Run が付ける X-Cloud-Trace-Context）。プロジェクトが分かるときだけ */
export function traceOf(header: string | undefined, env: Env = process.env): Record<string, string> {
  const id = /^([0-9a-f]{32})\b/i.exec(header ?? '')?.[1]; const project = (env.GOOGLE_CLOUD_PROJECT ?? '').trim();
  return id && project ? { 'logging.googleapis.com/trace': `projects/${project}/traces/${id}` } : {};
}
/** できごとを 1 つ記録する。httpRequest には、メソッド・道（? より後ろは入れない）・状態だけを入れる */
export function logEvent(severity: Severity, message: string, extra: Record<string, unknown> = {}, env: Env = process.env): void {
  const err = severity === 'ERROR' || severity === 'CRITICAL' || severity === 'WARNING';
  if (jsonLogging(env)) (err ? process.stderr : process.stdout).write(logLine(severity, [message], extra) + '\n');
  else (err ? console.error : console.log)(message);
}

let installed = false;
/** console.log / warn / error を、1 行の JSON に替える（Cloud Run の上だけ。あちこちの console.error を書き直さなくてよいように） */
export function installJsonConsole(env: Env = process.env): boolean {
  if (installed || !jsonLogging(env)) return installed;
  installed = true;
  const out = (severity: Severity, stream: NodeJS.WriteStream) => (...args: unknown[]) => { stream.write(logLine(severity, args) + '\n'); };
  console.log = out('INFO', process.stdout); console.info = out('INFO', process.stdout);
  console.warn = out('WARNING', process.stderr); console.error = out('ERROR', process.stderr);
  return true;
}
