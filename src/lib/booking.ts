import dayjs from 'dayjs';
import type { BusinessData, Order, Transaction } from '../types.ts';
import { hashKey } from './draft.ts';
import type { DraftEntry } from './draft.ts';

export type BookingPlan =
  | { kind: 'order'; record: Order; message: string }
  | { kind: 'transaction'; record: Transaction; message: string };

export type SaveFn = (key: 'orders' | 'transactions', value: Order | Transaction) => void;

/**
 * 唯一一处生成 notes 的地方：预览与实际写入都调用它，避免两边不一致。
 * 格式：来源 <去重键> · 置信度 <0..1> · <原文>
 */
export function buildNote(entry: DraftEntry): string {
  return `来源 ${hashKey(entry.note)} · 置信度 ${entry.confidence} · ${entry.note}`;
}

/** 去重：按 notes 里的“来源 <键>”前缀扫描订单与流水 */
export function findDuplicate(entry: DraftEntry, data: BusinessData): Order | Transaction | null {
  const needle = `来源 ${hashKey(entry.note)}`;
  return (
    data.orders.find((o) => (o.notes || '').includes(needle)) ??
    data.transactions.find((t) => (t.notes || '').includes(needle)) ??
    null
  );
}

/** 把草稿翻译成待写入的记录（不落库），失败时抛出可直接展示给用户的中文错误 */
export function planBooking(entry: DraftEntry, data: BusinessData, now = new Date()): BookingPlan {
  if (entry.amount === null || entry.amount <= 0) {
    throw new Error('金额必须大于 0，请先在确认卡里填写');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
    throw new Error('日期格式不正确，请重新选择');
  }
  const todayStr = dayjs(now).format('YYYY-MM-DD');
  if (entry.date > todayStr) {
    throw new Error(`日期 ${entry.date} 晚于今天（${todayStr}），请改成实际销售日期`);
  }

  const titleFromItems = entry.items
    .map((it) => (it.name || '').trim())
    .filter(Boolean)
    .join('、');
  const title = titleFromItems || (entry.customer ? `${entry.customer}·${entry.category ?? entry.type}` : entry.note.slice(0, 24));
  const category = entry.category ?? '未分类';
  const amount = Math.round(entry.amount * 100) / 100;
  const notes = buildNote(entry);
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();

  const matched = entry.customer ? data.customers.find((c) => c.name === entry.customer) : undefined;
  if (entry.type === '收入' && matched) {
    const paid = Math.min(entry.paidAmount ?? 0, amount);
    const record: Order = {
      id: `YJ-${stamp}`,
      customerId: matched.id,
      title,
      category,
      amount,
      paidAmount: paid,
      status: paid >= amount ? '已完成' : '进行中',
      date: entry.date,
      dueDate: dayjs(entry.date).add(14, 'day').format('YYYY-MM-DD'),
      notes,
    };
    return { kind: 'order', record, message: '已记为一笔订单，可在「订单管理」查看' };
  }

  const record: Transaction = {
    id: `FIN-${stamp}`,
    title,
    type: entry.type,
    category,
    amount,
    date: entry.date,
    notes,
  };
  return { kind: 'transaction', record, message: `已记入收支流水，可在「收支管理」查看` };
}

/** 写入成功返回 ok，写入失败把错误变成一句可展示的话，不抛、不白屏 */
export function applyBooking(
  plan: BookingPlan,
  save: SaveFn,
): { ok: true } | { ok: false; message: string } {
  try {
    save(plan.kind === 'order' ? 'orders' : 'transactions', plan.record);
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : '写入失败，请稍后重试';
    return { ok: false, message: msg };
  }
}
