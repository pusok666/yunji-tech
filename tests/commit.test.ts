// 写入侧测试：去重、回落、封顶、异常、未来日期、截图链路冒烟
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BusinessData, Order, Transaction } from '../src/types.ts';
import { parseDraft, hashKey } from '../src/lib/draft.ts';
import { applyBooking, buildNote, findDuplicate, planBooking } from '../src/lib/booking.ts';
import { validateData } from '../src/lib/business.ts';

const NOW = new Date('2026-11-26T10:00:00');

function fixture(): BusinessData {
  return {
    version: 1,
    customers: [
      {
        id: 'CUS-001',
        name: '山野咖啡',
        contact: '林晓',
        phone: '13800101000',
        email: '',
        industry: '专业服务',
        level: '普通客户',
        date: '2026-11-01',
        notes: '',
      },
    ],
    orders: [],
    products: [],
    transactions: [],
  };
}

function fakeSave(data: BusinessData) {
  return (key: 'orders' | 'transactions', value: Order | Transaction) => {
    if (key === 'orders') data.orders.unshift(value as Order);
    else data.transactions.unshift(value as Transaction);
  };
}

test('A. 同一句话提交两次不重复入账（第二次被去重键拦下）', () => {
  const data = fixture();
  const entry = parseDraft('客户山野咖啡订了1200的货，先付600', { now: NOW });
  const plan = planBooking(entry, data, NOW);
  assert.equal(plan.kind, 'order');
  assert.equal(applyBooking(plan, fakeSave(data)).ok, true);

  // 第二次：先被 findDuplicate 命中
  const dup = findDuplicate(entry, data);
  assert.ok(dup, '第二次应命中去重');
  assert.ok(buildNote(entry).includes(`来源 ${hashKey(entry.note)}`));
  assert.ok(buildNote(entry).includes('置信度'));
  assert.equal(data.orders.length, 1, '不能多出第二条');
});

test('B. 客户名精确匹配失败时回落为收支流水', () => {
  const data = fixture();
  const entry = parseDraft('张姐订了500的货，先付200', { now: NOW });
  const plan = planBooking(entry, data, NOW);
  assert.equal(plan.kind, 'transaction');
  assert.equal(plan.record.amount, 500);
  assert.equal((plan.record as Order).customerId, undefined);
});

test('C. paidAmount 超过 amount 时被封顶', () => {
  const data = fixture();
  const entry = { ...parseDraft('客户山野咖啡订了500的货', { now: NOW }), paidAmount: 9999 };
  const plan = planBooking(entry, data, NOW);
  assert.equal(plan.kind, 'order');
  const order = plan.record as Order;
  assert.equal(order.amount, 500);
  assert.equal(order.paidAmount, 500);
  assert.equal(order.status, '已完成');
});

test('D. save 抛错时返回可展示的提示，不抛出、不白屏', () => {
  const data = fixture();
  const entry = parseDraft('客户山野咖啡订了1200的货，先付600', { now: NOW });
  const plan = planBooking(entry, data, NOW);
  const result = applyBooking(plan, () => {
    throw new Error('本地空间不足');
  });
  assert.equal(result.ok, false);
  assert.equal((result as { message: string }).message, '本地空间不足');
});

test('E. 未来日期被拒绝，且文案写明原因', () => {
  const data = fixture();
  const entry = { ...parseDraft('今天卖了800', { now: NOW }), date: '2026-12-31' };
  assert.throws(() => planBooking(entry, data, NOW), /晚于今天/);

  // 与 validateData 的口径一致：未来日期整份数据不合法
  const bad = fixture();
  bad.transactions.push({
    id: 'FIN-X',
    title: '测试',
    type: '收入',
    category: '未分类',
    amount: 100,
    date: '2026-12-31',
    notes: '',
  });
  assert.equal(validateData(bad), false);
});

test('F. 截图链路冒烟：图片指纹当原文时，去重键稳定且可拦截', () => {
  const data = fixture();
  const sha = 'abcdef0123456789';
  const base = parseDraft('客户山野咖啡订了1200的货，先付600', { now: NOW });
  const shot = { ...base, note: `截图 ${sha}` };

  const key1 = hashKey(shot.note);
  const key2 = hashKey(`截图 ${sha}`);
  assert.equal(key1, key2, '同一张图必须得到同一个键');

  const plan = planBooking(shot, data, NOW);
  assert.equal(applyBooking(plan, fakeSave(data)).ok, true);
  assert.ok(findDuplicate(shot, data), '同一张图第二次应被拦下');

  const other = { ...shot, note: '截图 0000000000000000' };
  assert.equal(findDuplicate(other, data), null, '另一张图不应被误拦');
  assert.ok(buildNote(shot).includes(`来源 ${key1}`));
});
