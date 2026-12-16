// 個人の試用環境。外部 DB、運営用の実キーと同時には使わない。
import { hasRealDb } from '../server/db.ts';
if (
  hasRealDb() ||
  process.env.NODE_ENV === 'production' ||
  process.env.OPENAI_API_KEY ||
  process.env.GEMINI_API_KEY ||
  process.env.GEMINI_VIA
)
  throw new Error('試用は内蔵DB・本番の鍵なしの環境で起動してください。');
process.env.HOIKU_LAB = '1';
process.env.AI_SAMPLE = '1';
process.env.DATA_DIR ??= './data/trial';
if (process.env.CODEX_PREVIEW_HOST) process.env.COOKIE_SECURE = '1';
process.env.PORT ??= '3000';
await import('../server/main.ts');
