// シフトと給与の「計算だけ」をする関数（DB も保存先も さわらない。テストしやすいように分けてある）。
//   シフト：勤務の型（早番・遅番など）、日ごとの人数の過不足、月の集計、AI を使わない下書き
//   給与の目安：法人の計算基準（割増率・締め日・端数処理）と、シフトの時刻から、月の勤務時間と支給額の目安を出す
// ※ 給与の数字は「目安」。週 40 時間の残業・祝日・変形労働時間制などは見ていない（画面と Excel にも書く）。

/* ================= 型 ================= */
export interface Pattern { key: string; name: string; short: string; start: string; end: string; breakMin: number; off: boolean; color: string }
export interface Slot { name: string; from: string; to: string; need: number; needSat: number }
export interface ShiftRow { id: string; staffId: string | null; name: string; job: string }
export interface ShiftData {
  month: string; nurseryId: string; status: 'draft' | 'fixed';
  rows: ShiftRow[];
  /** cells[行の ID][日（1〜31）] = 勤務の型の key */
  cells: Record<string, Record<string, string>>;
  /** 希望休：wishes[行の ID] = [日, 日, …] */
  wishes: Record<string, number[]>;
  /** この月を作ったときの型と必要人数（あとで園の設定が変わっても、過去の月の計算が変わらないように写しておく） */
  patterns: Pattern[]; slots: Slot[];
}
export interface PayRules {
  /** 深夜（nightFrom〜nightTo）の割増率。例 0.25 */
  nightRate: number; overtimeRate: number; holidayRate: number;
  nightFrom: string; nightTo: string;
  /** 1 日に これを超えたら残業（分）。例 480＝8 時間 */
  dailyLimitMin: number;
  /** 法定休日の曜日（0＝日曜）。この曜日に働いた分は休日の割増 */
  holidayWeekdays: number[];
  /** 締め日。0＝月末、1〜28＝毎月その日 */
  closingDay: number;
  /** 1 日の勤務時間の丸め（分。1＝丸めない、15・30＝切り捨て） */
  timeUnitMin: number;
  /** 金額の端数：round＝四捨五入、floor＝切り捨て、ceil＝切り上げ */
  rounding: 'round' | 'floor' | 'ceil';
  /** 金額の丸めの単位（円）。1・10・100 */
  roundUnit: number;
  /** 月給の人の、月の所定時間の標準（職員ごとの値があれば そちら） */
  monthlyHours: number;
}
export interface PayStaff { payType: 'hourly' | 'monthly' | ''; wage: number; monthlyHours?: number }

/* ================= 既定（標準の形。園・法人が変えられる） ================= */
export const DEFAULT_PATTERNS: Pattern[] = [
  { key: 'early', name: '早番', short: '早', start: '07:00', end: '16:00', breakMin: 60, off: false, color: 'sky' },
  { key: 'mid', name: '中番', short: '中', start: '08:30', end: '17:30', breakMin: 60, off: false, color: 'green' },
  { key: 'late', name: '遅番', short: '遅', start: '10:00', end: '19:00', breakMin: 60, off: false, color: 'orange' },
  { key: 'short', name: '短時間', short: '短', start: '09:00', end: '13:00', breakMin: 0, off: false, color: 'purple' },
  { key: 'off', name: '休み', short: '休', start: '', end: '', breakMin: 0, off: true, color: 'gray' },
  { key: 'paid', name: '有休', short: '有', start: '', end: '', breakMin: 0, off: true, color: 'pink' },
];
export const DEFAULT_SLOTS: Slot[] = [
  { name: '朝', from: '07:00', to: '09:00', need: 1, needSat: 1 },
  { name: '日中', from: '09:00', to: '16:00', need: 2, needSat: 1 },
  { name: '夕方', from: '16:00', to: '19:00', need: 1, needSat: 1 },
];
export const DEFAULT_RULES: PayRules = { nightRate: 0.25, overtimeRate: 0.25, holidayRate: 0.35, nightFrom: '22:00', nightTo: '05:00', dailyLimitMin: 480, holidayWeekdays: [0], closingDay: 0, timeUnitMin: 1, rounding: 'round', roundUnit: 1, monthlyHours: 160 };

/* ================= 小さな道具 ================= */
/** 'HH:MM' → 分。形が正しくなければ null */
export function toMin(hm: unknown): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm ?? '').trim()); if (!m) return null;
  const h = +m[1]!, mi = +m[2]!; return h <= 24 && mi < 60 && h * 60 + mi <= 1440 ? h * 60 + mi : null;
}
export const hm = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const daysIn = (month: string): number => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y!, m!, 0)).getUTCDate(); };
/** 曜日（0＝日曜） */
export const weekday = (month: string, day: number): number => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y!, m! - 1, day)).getUTCDay(); };
export const prevMonth = (month: string): string => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y!, m! - 2, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const num = (v: unknown, min: number, max: number, dflt: number): number => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt; };
const txt = (v: unknown, max: number): string => (typeof v === 'string' ? v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const COLORS = ['blue', 'teal', 'green', 'orange', 'pink', 'purple', 'brown', 'gray', 'indigo', 'sky', 'yellow', 'red'];

/** 画面から来た「勤務の型」を、決まった形にそろえる（おかしな値は捨てる。最大 12 個） */
export function cleanPatterns(input: unknown): Pattern[] {
  const out: Pattern[] = []; const seen = new Set<string>();
  for (const [i, p] of (Array.isArray(input) ? input : []).slice(0, 12).entries()) {
    const name = txt(p?.name, 12); if (!name) continue;
    let key = txt(p?.key, 20).replace(/[^a-z0-9_]/gi, '').toLowerCase() || `p${i + 1}`; while (seen.has(key)) key += 'x'; seen.add(key);
    const off = !!p?.off; const s = toMin(p?.start), e = toMin(p?.end);
    if (!off && (s === null || e === null || e <= s)) continue;   // 時刻のない勤務は作れない（日をまたぐ勤務は MVP では扱わない）
    out.push({ key, name, short: txt(p?.short, 2) || name.slice(0, 1), start: off ? '' : hm(s!), end: off ? '' : hm(e!), breakMin: off ? 0 : Math.round(num(p?.breakMin, 0, Math.max(0, e! - s! - 1), 0)), off, color: COLORS.includes(p?.color) ? p.color : 'gray' });
  }
  return out;
}
/** 時間帯ごとの必要人数を、決まった形にそろえる（最大 8 個） */
export function cleanSlots(input: unknown): Slot[] {
  const out: Slot[] = [];
  for (const s of (Array.isArray(input) ? input : []).slice(0, 8)) {
    const f = toMin(s?.from), t = toMin(s?.to); if (f === null || t === null || t <= f) continue;
    out.push({ name: txt(s?.name, 12) || `${hm(f)}〜`, from: hm(f), to: hm(t), need: Math.round(num(s?.need, 0, 99, 0)), needSat: Math.round(num(s?.needSat ?? s?.need, 0, 99, 0)) });
  }
  return out;
}
/** 給与の計算基準を、決まった形にそろえる（欠けている所は既定） */
export function cleanRules(input: any): PayRules {
  const d = DEFAULT_RULES; const r = input && typeof input === 'object' ? input : {};
  const rate = (v: unknown, dflt: number) => Math.round(num(v, 0, 3, dflt) * 10000) / 10000;
  const nf = toMin(r.nightFrom), nt = toMin(r.nightTo);
  const hol = Array.isArray(r.holidayWeekdays) ? [...new Set(r.holidayWeekdays.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6))] as number[] : d.holidayWeekdays;
  return {
    nightRate: rate(r.nightRate, d.nightRate), overtimeRate: rate(r.overtimeRate, d.overtimeRate), holidayRate: rate(r.holidayRate, d.holidayRate),
    nightFrom: nf === null ? d.nightFrom : hm(nf), nightTo: nt === null ? d.nightTo : hm(nt),
    dailyLimitMin: Math.round(num(r.dailyLimitMin, 60, 1440, d.dailyLimitMin)), holidayWeekdays: hol,
    closingDay: Math.round(num(r.closingDay, 0, 28, d.closingDay)), timeUnitMin: [1, 5, 10, 15, 30].includes(Number(r.timeUnitMin)) ? Number(r.timeUnitMin) : d.timeUnitMin,
    rounding: r.rounding === 'floor' || r.rounding === 'ceil' ? r.rounding : 'round', roundUnit: [1, 10, 100].includes(Number(r.roundUnit)) ? Number(r.roundUnit) : d.roundUnit,
    monthlyHours: num(r.monthlyHours, 1, 400, d.monthlyHours),
  };
}

/* ================= シフト：人数の過不足 ================= */
export interface DayCover { day: number; weekday: number; working: number; slots: { name: string; need: number; have: number }[]; state: 'none' | 'short' | 'ok' | 'over' }
/** その日の、時間帯ごとの人数（30 分きざみで数えて、いちばん少ない所）と、足りているか */
export function coverOfDay(data: Pick<ShiftData, 'month' | 'rows' | 'cells' | 'patterns' | 'slots'>, day: number): DayCover {
  const wd = weekday(data.month, day); const pat = new Map(data.patterns.map((p) => [p.key, p]));
  const spans: [number, number][] = [];
  for (const r of data.rows) { const p = pat.get(data.cells[r.id]?.[String(day)] ?? ''); if (p && !p.off) spans.push([toMin(p.start)!, toMin(p.end)!]); }
  const slots = data.slots.map((s) => {
    const need = wd === 0 ? 0 : wd === 6 ? s.needSat : s.need; const f = toMin(s.from)!, t = toMin(s.to)!; let have = Infinity;
    for (let m = f; m < t; m += 30) have = Math.min(have, spans.filter(([a, b]) => a <= m && b >= Math.min(m + 30, t)).length);
    return { name: s.name, need, have: have === Infinity ? 0 : have };
  });
  const needed = slots.filter((s) => s.need > 0);
  const state = !needed.length ? 'none' : needed.some((s) => s.have < s.need) ? 'short' : needed.every((s) => s.have >= s.need + 2) ? 'over' : 'ok';
  return { day, weekday: wd, working: spans.length, slots, state };
}
export interface ShiftStats { rows: number; days: number; cells: number; filled: number; filledPct: number; shortDays: number; overDays: number }
/** 月の集計：埋まり具合（％）と、人が足りない日の数。各園の状況（本部）にも使う。数だけで、名前は入らない。 */
export function shiftStats(data: ShiftData): ShiftStats {
  const days = daysIn(data.month); const keys = new Set(data.patterns.map((p) => p.key)); let filled = 0, shortDays = 0, overDays = 0;
  for (const r of data.rows) for (let d = 1; d <= days; d++) if (keys.has(data.cells[r.id]?.[String(d)] ?? '')) filled++;
  for (let d = 1; d <= days; d++) { const c = coverOfDay(data, d); if (c.state === 'short') shortDays++; else if (c.state === 'over') overDays++; }
  const cells = data.rows.length * days;
  return { rows: data.rows.length, days, cells, filled, filledPct: cells ? Math.round((filled / cells) * 100) : 0, shortDays, overDays };
}

/** AI を使わない下書き（見本の返事のとき・AI の答えが使えないときの土台）。希望休を入れ、日曜は休み、週に 1 日ずつ ずらして休みを入れ、勤務の型を順番に回す。 */
export function ruleDraft(data: Pick<ShiftData, 'month' | 'rows' | 'patterns' | 'wishes'>): Record<string, Record<string, string>> {
  const work = data.patterns.filter((p) => !p.off).map((p) => p.key); const off = data.patterns.find((p) => p.off)?.key ?? '';
  const out: Record<string, Record<string, string>> = {}; const days = daysIn(data.month);
  data.rows.forEach((r, i) => {
    const row: Record<string, string> = {}; const wish = new Set(data.wishes[r.id] ?? []); const restDay = 1 + (i % 6);   // 月〜土のどこかを、人ごとに ずらして休みにする
    for (let d = 1; d <= days; d++) {
      const wd = weekday(data.month, d);
      if (wish.has(d) || wd === 0 || (data.rows.length >= 4 && wd === restDay)) { if (off) row[String(d)] = off; continue; }
      if (work.length) row[String(d)] = work[(i + Math.floor((d - 1) / 7)) % work.length]!;   // 週ごとに早番・中番・遅番を回す
    }
    out[r.id] = row;
  });
  return out;
}
/** 取り込む前に、セルの中身を確かめる：知らない行・日・型は捨てる */
export function cleanCells(input: unknown, rows: ShiftRow[], patterns: Pattern[], month: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}; const keys = new Set(patterns.map((p) => p.key)); const days = daysIn(month);
  const src = input && typeof input === 'object' ? (input as Record<string, any>) : {};
  for (const r of rows) {
    const row: Record<string, string> = {}; const s = src[r.id];
    if (s && typeof s === 'object') for (const [d, k] of Object.entries(s)) { const n = Number(d); if (Number.isInteger(n) && n >= 1 && n <= days && typeof k === 'string' && keys.has(k)) row[String(n)] = k; }
    out[r.id] = row;
  }
  return out;
}

/* ================= 給与の目安 ================= */
/** [a1,a2) と [b1,b2) の重なり（分） */
const overlap = (a1: number, a2: number, b1: number, b2: number) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
/** 勤務（start〜end、分）のうち、深夜の時間帯に入る分。深夜帯は日をまたいでよい（22:00〜05:00） */
export function nightMinutes(start: number, end: number, nightFrom: number, nightTo: number): number {
  if (nightFrom === nightTo) return 0;
  return nightFrom < nightTo ? overlap(start, end, nightFrom, nightTo) : overlap(start, end, 0, nightTo) + overlap(start, end, nightFrom, 1440);
}
export interface DayWork { work: number; night: number; overtime: number; holiday: number }
/** 1 日ぶん：働いた分（休憩を引き、丸める）、深夜、残業（1 日の上限を超えた分）、休日（法定休日の曜日なら全部） */
export function dayWork(p: Pattern | undefined, wd: number, rules: PayRules): DayWork {
  if (!p || p.off) return { work: 0, night: 0, overtime: 0, holiday: 0 };
  const s = toMin(p.start), e = toMin(p.end); if (s === null || e === null || e <= s) return { work: 0, night: 0, overtime: 0, holiday: 0 };
  let work = Math.max(0, e - s - p.breakMin); work -= work % rules.timeUnitMin;
  const night = Math.min(work, nightMinutes(s, e, toMin(rules.nightFrom)!, toMin(rules.nightTo)!));
  const isHoliday = rules.holidayWeekdays.includes(wd);
  // 休日に働いた分は休日の割増だけ（残業の割増とは重ねない）
  return { work, night, overtime: isHoliday ? 0 : Math.max(0, work - rules.dailyLimitMin), holiday: isHoliday ? work : 0 };
}
/** 金額の端数処理 */
export function roundYen(v: number, rules: Pick<PayRules, 'rounding' | 'roundUnit'>): number {
  const u = rules.roundUnit || 1; const x = Math.round(v * 1000) / 1000 / u;   // 0.1+0.2 のような小さなずれを先に消す
  return (rules.rounding === 'floor' ? Math.floor(x) : rules.rounding === 'ceil' ? Math.ceil(x) : Math.round(x)) * u;
}
export interface PayLine { days: number; workMin: number; nightMin: number; overtimeMin: number; holidayMin: number; base: number; overtimePay: number; nightPay: number; holidayPay: number; total: number; hourly: number; note: string }
/**
 * 1 人ぶんの月の目安。
 *   時給：基本＝時給 × 働いた時間。割増＝時給 × 率 × それぞれの時間（残業・深夜・休日）
 *   月給：基本＝月給。1 時間あたり＝月給 ÷ 月の所定時間。残業・休日は（1＋率）、深夜は 率 を、その時間に掛けて足す
 */
export function payOf(staff: PayStaff | null, works: DayWork[], rules: PayRules): PayLine {
  const sum = (k: keyof DayWork) => works.reduce((a, w) => a + w[k], 0);
  const workMin = sum('work'), nightMin = sum('night'), overtimeMin = sum('overtime'), holidayMin = sum('holiday'); const days = works.filter((w) => w.work > 0).length;
  const line: PayLine = { days, workMin, nightMin, overtimeMin, holidayMin, base: 0, overtimePay: 0, nightPay: 0, holidayPay: 0, total: 0, hourly: 0, note: '' };
  if (!staff || !staff.payType || !(staff.wage > 0)) { line.note = '時給・月給が職員台帳にありません（時間だけ出しています）'; return line; }
  const h = (min: number) => min / 60;
  if (staff.payType === 'hourly') {
    line.hourly = staff.wage; line.base = roundYen(staff.wage * h(workMin), rules);
    line.overtimePay = roundYen(staff.wage * rules.overtimeRate * h(overtimeMin), rules); line.holidayPay = roundYen(staff.wage * rules.holidayRate * h(holidayMin), rules);
  } else {
    const hours = staff.monthlyHours && staff.monthlyHours > 0 ? staff.monthlyHours : rules.monthlyHours; line.hourly = staff.wage / hours; line.base = roundYen(staff.wage, rules);
    line.overtimePay = roundYen(line.hourly * (1 + rules.overtimeRate) * h(overtimeMin), rules); line.holidayPay = roundYen(line.hourly * (1 + rules.holidayRate) * h(holidayMin), rules);
  }
  line.nightPay = roundYen(line.hourly * rules.nightRate * h(nightMin), rules);
  line.total = line.base + line.overtimePay + line.nightPay + line.holidayPay; line.hourly = Math.round(line.hourly * 100) / 100;
  return line;
}
/** 締め日から、計算する日の並びを出す。0＝月末締め（その月の 1 日〜末日）。15 なら 前の月の 16 日〜その月の 15 日。 */
export function payPeriod(month: string, closingDay: number): { month: string; day: number }[] {
  const out: { month: string; day: number }[] = [];
  if (!closingDay) { for (let d = 1; d <= daysIn(month); d++) out.push({ month, day: d }); return out; }
  const pm = prevMonth(month); for (let d = closingDay + 1; d <= daysIn(pm); d++) out.push({ month: pm, day: d });
  for (let d = 1; d <= closingDay; d++) out.push({ month, day: d });
  return out;
}
export interface PayRow extends PayLine { rowId: string; staffId: string | null; name: string; job: string; payType: string }
/** シフト（その月と、締め日によっては前の月）から、職員ごとの目安の表を作る。wages＝職員台帳から引いた 時給・月給（staffId ごと） */
export function payrollTable(month: string, shifts: Record<string, ShiftData | null>, wages: Record<string, PayStaff>, rules: PayRules): { rows: PayRow[]; from: string; to: string; missingMonths: string[] } {
  const period = payPeriod(month, rules.closingDay); const cur = shifts[month]; const missing = [...new Set(period.map((p) => p.month))].filter((m) => !shifts[m]);
  const iso = (p: { month: string; day: number }) => `${p.month}-${String(p.day).padStart(2, '0')}`;
  const rows: PayRow[] = [];
  // 行は、その月のシフトの並び。前の月のシフトでは、同じ職員（staffId。なければ名前）の行をさがす
  for (const r of cur?.rows ?? []) {
    const works: DayWork[] = [];
    for (const p of period) {
      const s = shifts[p.month]; if (!s) continue;
      const row = p.month === month ? r : s.rows.find((x) => (r.staffId ? x.staffId === r.staffId : !x.staffId && x.name === r.name)); if (!row) continue;
      works.push(dayWork(s.patterns.find((x) => x.key === s.cells[row.id]?.[String(p.day)]), weekday(p.month, p.day), rules));
    }
    const st = r.staffId ? wages[r.staffId] ?? null : null;
    rows.push({ rowId: r.id, staffId: r.staffId, name: r.name, job: r.job, payType: st?.payType ?? '', ...payOf(st, works, rules) });
  }
  return { rows, from: iso(period[0]!), to: iso(period[period.length - 1]!), missingMonths: missing };
}
/** 分 → 「7.5」のような時間の数字（Excel と画面用） */
export const hoursOf = (min: number): number => Math.round((min / 60) * 100) / 100;
