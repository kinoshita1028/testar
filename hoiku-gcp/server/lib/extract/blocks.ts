// 取り出した中身の共通の形。どの種類のファイルも、まずこの「ブロックの並び」にする。
export type Block =
  | { kind: 'heading'; level: number; text: string; page?: number }
  | { kind: 'para'; text: string; page?: number }
  | { kind: 'table'; sheet?: string; caption?: string; header: string[]; rows: { n: number; cells: string[] }[]; page?: number };   // n = 元の行番号（xlsx はシートの行、ほかは表の中の行）
export interface Extracted { blocks: Block[]; pageCount: number | null; warnings: string[] }

/** 文字のそろえ方（本文用）：NFC、縦書き用の字形だけ NFKC、制御文字を消す、行末の空白を取る */
export function cleanText(s: string): string {
  return s.normalize('NFC')
    .replace(/[︐-︙︰-﹏]/g, (c) => c.normalize('NFKC'))
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => { const cp = parseInt(h, 16); return cp >= 0x20 || cp === 0x0a ? String.fromCharCode(cp) : ''; })
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​﻿]/g, '')
    .replace(/\r\n?/g, '\n').replace(/[ \t　]+$/gm, '');
}
/** 表のセルを 1 行にする */
export function cellText(s: string): string {
  return cleanText(s).split('\n').map((x) => x.trim()).filter(Boolean).join('／').replace(/｜/g, '／').replace(/[ \t]+/g, ' ').trim();
}
