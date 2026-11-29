// M1 验收：12 条真实说法必须被解析成正确的草稿
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDraft, toNumber, hashKey, normalizeForKey } from '../src/lib/draft.ts';

const NOW = new Date('2026-11-26T10:00:00');

function p(text: string) {
  return parseDraft(text, { now: NOW });
}

test('中文数字换算', () => {
  assert.equal(toNumber('三'), 3);
  assert.equal(toNumber('两'), 2);
  assert.equal(toNumber('十五'), 15);
  assert.equal(toNumber('二十'), 20);
  assert.equal(toNumber('三百二十'), 320);
  assert.equal(toNumber('360'), 360);
});

test('1 卖了3杯美式，一杯28 → 收入 84', () => {
  const e = p('今天卖了3杯美式，一杯28');
  assert.equal(e.type, '收入');
  assert.equal(e.amount, 84);
  assert.equal(e.items[0].qty, 3);
  assert.equal(e.items[0].unitPrice, 28);
  assert.equal(e.items[0].name, '美式');
  assert.equal(e.date, '2026-11-26');
});

test('2 卖了两条裙子共360 → 共 覆盖数量×单价', () => {
  const e = p('卖了两条裙子共360');
  assert.equal(e.type, '收入');
  assert.equal(e.amount, 360);
  assert.equal(e.items[0].qty, 2);
});

test('3 张姐订了500的货，先付200', () => {
  const e = p('张姐订了500的货，先付200');
  assert.equal(e.type, '收入');
  assert.equal(e.amount, 500);
  assert.equal(e.paidAmount, 200);
  assert.equal(e.customer, '张姐');
});

test('4 今天收入450', () => {
  const e = p('今天收入450');
  assert.equal(e.type, '收入');
  assert.equal(e.amount, 450);
});

test('5 买了包装盒120 → 支出', () => {
  const e = p('买了包装盒120');
  assert.equal(e.type, '支出');
  assert.equal(e.amount, 120);
});

test('6 客户李明买2个礼盒，一共498，已付全款', () => {
  const e = p('客户李明买2个礼盒，一共498，已付全款');
  assert.equal(e.type, '收入');
  assert.equal(e.amount, 498);
  assert.equal(e.paidAmount, 498);
  assert.equal(e.customer, '李明');
});

test('7 昨天卖了5箱，每箱120 → 600，日期为昨天', () => {
  const e = p('昨天卖了5箱，每箱120');
  assert.equal(e.date, '2026-11-25');
  assert.equal(e.amount, 600);
});

test('8 付了房租3000 → 支出 3000', () => {
  const e = p('付了房租3000');
  assert.equal(e.type, '支出');
  assert.equal(e.amount, 3000);
  assert.equal(e.category, '场地');
});

test('9 王老板拿了10件，一件35，欠200 → 350 / 已收150', () => {
  const e = p('王老板拿了10件，一件35，欠200');
  assert.equal(e.amount, 350);
  assert.equal(e.paidAmount, 150);
  assert.equal(e.customer, '王老板');
});

test('10 模糊输入 → 金额为空且低置信度', () => {
  const e = p('今天没啥生意');
  assert.equal(e.amount, null);
  assert.ok(e.confidence < 0.5);
  assert.ok(e.warnings.some((w) => w.includes('金额')));
});

test('11 9月3日卖出2单，共1280', () => {
  const e = p('9月3日卖出2单，共1280');
  assert.equal(e.date, '2026-09-03');
  assert.equal(e.amount, 1280);
});

test('12 买了3个纸箱 花了45 → 支出 45', () => {
  const e = p('买了3个纸箱 花了45');
  assert.equal(e.type, '支出');
  assert.equal(e.amount, 45);
});

test('13 两个保罗polo衫，一个300一个240 → 540（不是 2×240）', () => {
  const e = p('今天卖了两个保罗polo衫，一个300一个240');
  assert.equal(e.type, '收入');
  assert.equal(e.amount, 540);
  assert.ok(e.warnings.some((w) => w.includes('多组单价')));
});

test('14 两件外套，300和240 → 540（无单价前缀也要相加）', () => {
  const e = p('卖了两件外套，300和240');
  assert.equal(e.amount, 540);
});

test('15 同价多件仍按数量×单价（回归）', () => {
  assert.equal(p('今天卖了3杯美式，一杯28').amount, 84);
  assert.equal(p('昨天卖了5箱，每箱120').amount, 600);
});

test('16 一件保罗的裤子、一件耐克的上衣，总共800 → 款名不被截断', () => {
  const e = p('今天卖了一件保罗的裤子，一件耐克的上衣，总共800');
  assert.equal(e.amount, 800);
  assert.deepEqual(
    e.items.map((it) => it.name),
    ['保罗的裤子', '耐克的上衣'],
  );
});

test('17 中英混排品牌：两个polo衫，一个300一个240', () => {
  const e = p('两个polo衫，一个300一个240');
  assert.equal(e.amount, 540);
  assert.equal(e.items[0].name, 'polo衫');
});

test('18 货号+英文品牌：卖了两件PL925A337卫衣', () => {
  const e = p('卖了两件PL925A337卫衣，一件黑色一件雾紫，一共1200');
  assert.equal(e.amount, 1200);
  assert.equal(e.items[0].name, 'PL925A337卫衣');
  assert.equal(e.items[1].name, '黑色');
});

test('幂等键：同一句话的标点差异必须相同', () => {
  assert.equal(hashKey('今天卖了3杯美式，一杯28'), hashKey('今天卖了3杯美式 一杯28'));
  assert.notEqual(hashKey('今天卖了3杯美式'), hashKey('今天卖了4杯美式'));
  assert.equal(normalizeForKey(' A，B。 '), 'ab');
});
