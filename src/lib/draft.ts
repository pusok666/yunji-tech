// 草稿契约与本地文本解析：把"今天卖了 3 杯美式，一杯 28" 变成结构化记账草稿。
// 纯函数、零依赖、不联网 —— 这是"一句话记账"的最小内核，也是截图解析的统一出口。

export type DraftType = '收入' | '支出';

export interface DraftItem {
  name: string;
  qty: number;
  unit: string;
  unitPrice?: number;
}

export interface DraftEntry {
  type: DraftType;
  amount: number | null;      // 应为正数
  paidAmount: number | null;  // 已收/已付
  date: string;               // YYYY-MM-DD
  customer: string | null;
  items: DraftItem[];
  category: string | null;
  note: string;               // 原始输入
  confidence: number;         // 0..1，低于 0.5 时界面应强制人工核对
  warnings: string[];
}

const DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
  五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const CN_NUM = '[零〇一二两三四五六七八九十百千]+';
const QTY = `(?:${CN_NUM}|\\d+(?:\\.\\d+)?)`;
const UNIT = '公斤|杯|个|件|条|箱|份|盒|袋|瓶|套|本|张|只|斤|单|台|支|包';

/** 中文数字/阿拉伯数字 → 数值；无法识别返回 null */
export function toNumber(raw: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  let section = 0;
  let number = 0;
  let seen = false;
  for (const ch of s) {
    if (ch in DIGITS) {
      number = DIGITS[ch];
      seen = true;
    } else if (ch === '十') {
      section += (number || 1) * 10;
      number = 0;
      seen = true;
    } else if (ch === '百') {
      section += (number || 1) * 100;
      number = 0;
      seen = true;
    } else if (ch === '千') {
      section += (number || 1) * 1000;
      number = 0;
      seen = true;
    } else {
      return null;
    }
  }
  return seen ? section + number : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function resolveDate(text: string, now: Date): { date: string; explicit: boolean } {
  const iso = text.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return { date: `${iso[1]}-${pad2(Number(iso[2]))}-${pad2(Number(iso[3]))}`, explicit: true };
  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (md) return { date: `${now.getFullYear()}-${pad2(Number(md[1]))}-${pad2(Number(md[2]))}`, explicit: true };
  const d = new Date(now.getTime());
  if (/前天/.test(text)) {
    d.setDate(d.getDate() - 2);
    return { date: ymd(d), explicit: true };
  }
  if (/昨天|昨日/.test(text)) {
    d.setDate(d.getDate() - 1);
    return { date: ymd(d), explicit: true };
  }
  if (/今天|今日|当天/.test(text)) return { date: ymd(d), explicit: true };
  return { date: ymd(d), explicit: false };
}

function detectType(text: string): { type: DraftType; certain: boolean } {
  // "客户李明买 2 个礼盒" 对卖家是销售，不是采购
  if (/(客户|顾客|买家|甲方)/.test(text) && /买|要了|拿了/.test(text)) {
    return { type: '收入', certain: true };
  }
  const income = /(卖|卖出|售出|收款|收到|进账|成交|订了|订金|营业额|收入)/;
  const expense = /(买|采购|进货|支出|花了|房租|水电|工资|运费|快递费|广告费|还款)/;
  if (expense.test(text) && !income.test(text)) return { type: '支出', certain: true };
  if (income.test(text)) return { type: '收入', certain: true };
  if (expense.test(text)) return { type: '支出', certain: true };
  return { type: '收入', certain: false };
}

function detectCustomer(text: string): string | null {
  const withTitle = text.match(/([\u4e00-\u9fa5]{1,3}(?:姐|哥|叔|姨|总|老板|老师|先生|女士|同学))\s*(?:订|买|要|拿|付|下单|拍)/);
  if (withTitle) return withTitle[1];
  const labeled = text.match(/(?:客户|顾客|买家|甲方)\s*[:：]?\s*([\u4e00-\u9fa5]{2,4})/);
  if (labeled) {
    const name = labeled[1].replace(/(买|订|要|拿|付|下单|的|了)+$/, '');
    if (name.length >= 2) return name;
  }
  return null;
}

function detectCategory(text: string): string | null {
  const table: Array<[RegExp, string]> = [
    [/咖啡|饮品|奶茶|餐|饭|小吃/, '餐饮'],
    [/设计|装修|广告|摄影|文案|代运营/, '服务'],
    [/礼品|礼盒|文创|周边/, '商品'],
    [/房租|水电|物业/, '场地'],
    [/采购|进货|物料|包装|纸箱/, '采购'],
    [/快递|运费|物流/, '物流'],
    [/工资|社保|人力/, '人力'],
  ];
  for (const [re, name] of table) if (re.test(text)) return name;
  return null;
}

interface Span {
  start: number;
  end: number;
}

function inside(spans: Span[], index: number): boolean {
  return spans.some((s) => index >= s.start && index < s.end);
}

/** 单价短语："每箱120" "单价28"（A 分支），以及 "一杯28" "两件35"（B 分支）。 */
function collectUnitPrices(text: string): {
  map: Map<string, number>;
  spans: Span[];
  global?: number;
  lines: Array<{ qty: number; unit: string; price: number }>;
} {
  const map = new Map<string, number>();
  const spans: Span[] = [];
  const lines: Array<{ qty: number; unit: string; price: number }> = [];

  // A：每/单价 [+单位] + 数字
  const reA = new RegExp(`(?:每|单价)\\s*(?:${UNIT})?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:元|块钱|块)?`, 'g');
  let m: RegExpExecArray | null;
  let global: number | undefined;
  while ((m = reA.exec(text)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
    const unitMatch = m[0].match(new RegExp(`(${UNIT})`));
    if (unitMatch) map.set(unitMatch[1], Number(m[1]));
    else global = Number(m[1]);
  }

  // B：数量 + 单位 + 数字（"一杯28"）
  const reB = new RegExp(`(${QTY})\\s*(${UNIT})\\s*(\\d+(?:\\.\\d+)?)\\s*(?:元|块钱|块)?`, 'g');
  while ((m = reB.exec(text)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
    map.set(m[2], Number(m[3]));
    const qty = toNumber(m[1]);
    if (qty !== null && qty > 0) lines.push({ qty, unit: m[2], price: Number(m[3]) });
  }

  return { map, spans, global, lines };
}

/** 款名允许的字符：中文 + 英文 + 数字（polo / nike / PL925A337 / 保罗） */
const NAME_CHARS = '[\\u4e00-\\u9fa5A-Za-z0-9]';

/** 清理款名：去掉起首虚词，在“下一个数量短语/合计词”处截断，去掉尾部虚词 */
function cleanName(raw: string): string {
  let s = (raw || '').trim().replace(/^(了|的|在|是)/, '');
  const cut = s.search(new RegExp(`(?:${CN_NUM}|\\d+)\\s*(?:${UNIT})|(?:共|一共|合计|总共|总计|小计|共计)`));
  if (cut > 0) s = s.slice(0, cut);
  return s.replace(/[的了在是]+$/, '').trim();
}

/** 数量短语："3杯美式" "两条裙子" "5箱"；排除"一杯28"这种单价写法 */
function collectItems(text: string, prices: { map: Map<string, number>; global?: number }): { items: DraftItem[]; spans: Span[] } {
  const items: DraftItem[] = [];
  const spans: Span[] = [];
  // 名称不再限 4 字，也不限中文：支持 "保罗的裤子" / "polo衫" / "PL925A337卫衣"
  const re = new RegExp(`(${QTY})\\s*(${UNIT})(?!\\s*\\d)\\s*(${NAME_CHARS}{0,12})`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const qty = toNumber(m[1]);
    if (qty === null || qty <= 0) continue;
    spans.push({ start: m.index, end: m.index + m[0].length });
    const name = cleanName(m[3] || '');
    items.push({ name, qty, unit: m[2], unitPrice: prices.map.get(m[2]) ?? prices.global });
  }
  if (items.length === 0) {
    const r2 = new RegExp(`(${NAME_CHARS}{2,12})\\s*(${QTY})\\s*(${UNIT})(?!\\s*\\d)`);
    const m2 = text.match(r2);
    if (m2) {
      const qty = toNumber(m2[2]);
      if (qty !== null) items.push({ name: cleanName(m2[1]), qty, unit: m2[3], unitPrice: prices.map.get(m2[3]) ?? prices.global });
    }
  }
  return { items, spans };
}

function detectTotal(text: string): number | null {
  const m = text.match(new RegExp(`(?:共|一共|合计|总共|总计|小计|共计)\\s*(\\d+(?:\\.\\d+)?|${CN_NUM})\\s*(?:元|块钱|块)?`));
  if (!m) return null;
  return toNumber(m[1]);
}

function detectPaid(text: string, amount: number | null): number | null {
  if (/(全款|付清|已结清|现结|一次性付清)/.test(text)) return amount;
  const paid = text.match(/(?:已付|先付|付了|支付|定金|首付|预付)\s*(\d+(?:\.\d+)?)/);
  if (paid) return Number(paid[1]);
  const owed = text.match(/(?:欠|未付|还差|尾款|赊账)\s*(\d+(?:\.\d+)?)/);
  if (owed && amount !== null) return Math.max(0, Math.round((amount - Number(owed[1])) * 100) / 100);
  return null;
}

/** 未被数量/单价短语占用的裸数字，作为金额候选 */
function moneyCandidates(text: string, spans: Span[]): number[] {
  const out: number[] = [];
  const re = /(\d+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (inside(spans, m.index)) continue;
    out.push(Number(m[1]));
  }
  return out.filter((v) => v > 0);
}

export interface ParseOptions {
  /** 基准日期，默认当前时间；测试时可固定 */
  now?: Date;
}

export function parseDraft(input: string, options: ParseOptions = {}): DraftEntry {
  const note = (input || '').trim();
  const now = options.now ?? new Date();
  const entry: DraftEntry = {
    type: '收入',
    amount: null,
    paidAmount: null,
    date: ymd(now),
    customer: null,
    items: [],
    category: null,
    note,
    confidence: 0.2,
    warnings: [],
  };
  if (!note) {
    entry.warnings.push('内容为空');
    return entry;
  }

  const { type, certain } = detectType(note);
  entry.type = type;
  if (certain) entry.confidence += 0.15;

  const { date, explicit } = resolveDate(note, now);
  entry.date = date;
  if (explicit) entry.confidence += 0.1;

  entry.customer = detectCustomer(note);
  if (entry.customer) entry.confidence += 0.1;

  const prices = collectUnitPrices(note);
  const { items, spans: itemSpans } = collectItems(note, prices);
  entry.items = items;
  entry.category = detectCategory(note);

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const total = detectTotal(note);
  if (total !== null) {
    entry.amount = total;
  } else {
    const priced = items.filter((it) => typeof it.unitPrice === 'number');
    const main = priced.sort((a, b) => b.qty - a.qty)[0];
    if (main) {
      const sameUnit = prices.lines.filter((l) => l.unit === main.unit);
      const linesQty = sameUnit.reduce((acc, l) => acc + l.qty, 0);
      if (sameUnit.length > 1 && linesQty === main.qty) {
        // "两个，一个300一个240" → 300 + 240，而不是 2 × 240
        entry.amount = round2(sameUnit.reduce((acc, l) => acc + l.qty * l.price, 0));
        entry.warnings.push('识别到多组单价，已按每件价格分别相加，请核对');
      } else {
        entry.amount = round2(main.qty * (main.unitPrice as number));
      }
    }
  }

  let ambiguous = false;
  if (entry.amount === null) {
    const candidates = moneyCandidates(note, [...prices.spans, ...itemSpans]);
    const single = items.length === 1 ? items[0] : null;
    if (candidates.length === 1) entry.amount = candidates[0];
    else if (candidates.length > 1) {
      if (single && candidates.length === single.qty) {
        // "两件外套，300和240" → 540
        entry.amount = round2(candidates.reduce((acc, v) => acc + v, 0));
        entry.warnings.push('按每件价格分别相加，请核对');
      } else {
        entry.amount = Math.max(...candidates);
        entry.warnings.push('金额存在多个候选，请核对');
        ambiguous = true;
      }
    }
  }

  if (entry.amount !== null) entry.confidence += 0.3;
  else entry.warnings.push('未识别到金额，请手工填写');

  entry.paidAmount = detectPaid(note, entry.amount);
  if (entry.paidAmount !== null) entry.confidence += 0.1;

  if (!entry.customer) entry.warnings.push('未识别到客户，可不填');
  if (!explicit) entry.warnings.push('未说明日期，默认今天');
  if (entry.items.length === 0) entry.warnings.push('未识别到商品明细');

  const ceiling = ambiguous ? 0.6 : 0.95;
  entry.confidence = Math.round(Math.min(ceiling, entry.confidence) * 100) / 100;
  return entry;
}

/** 归一化输入用于幂等键：去掉空白与标点差异，"同一句话"必须得到同一个值 */
export function normalizeForKey(text: string): string {
  return (text || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[。；;，,、！!？?]+/g, '')
    .toLowerCase();
}

/** 简易 FNV-1a（同步、两端可用），用于文本草稿去重；图片用 sha256 */
export function hashKey(text: string): string {
  const s = normalizeForKey(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
