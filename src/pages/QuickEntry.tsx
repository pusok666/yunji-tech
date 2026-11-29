import { useMemo, useState } from 'react';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  DatePicker,
  Divider,
  Empty,
  Input,
  InputNumber,
  Segmented,
  Space,
  Spin,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { InboxOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { hashKey, parseDraft } from '../lib/draft.ts';
import type { DraftEntry } from '../lib/draft.ts';
import { applyBooking, buildNote, findDuplicate, planBooking } from '../lib/booking.ts';
import { useStore } from '../store';

const { Text, Paragraph } = Typography;

const EXAMPLES = ['今天卖了3杯美式，一杯28', '张姐订了500的货，先付200', '买了3个纸箱 花了45'];

function confidenceTag(score: number) {
  if (score >= 0.75) return <Tag color="green">置信度 {score}　可直接记</Tag>;
  if (score >= 0.5) return <Tag color="gold">置信度 {score}　建议核对</Tag>;
  return <Tag color="red">置信度 {score}　请人工填写</Tag>;
}

export default function QuickEntry() {
  const { message } = AntApp.useApp();
  const { data, save } = useStore();
  const [text, setText] = useState('');
  const [entry, setEntry] = useState<DraftEntry | null>(null);
  const [uploading, setUploading] = useState(false);
  const [visionMsg, setVisionMsg] = useState<string | null>(null);

  async function sha256Hex(file: File): Promise<string> {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
  }

  async function onImage(file: File) {
    setUploading(true);
    setVisionMsg(null);
    try {
      const [sha, dataUrl] = await Promise.all([sha256Hex(file), readAsDataUrl(file)]);
      const resp = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl }),
        signal: AbortSignal.timeout(60000),
      });
      if (resp.status === 501) {
        setVisionMsg('视觉模型还没配置 Key：先用文字输入或手动填，不影响记账。');
        return;
      }
      if (!resp.ok) {
        const detail = (await resp.json().catch(() => ({}))) as { message?: string };
        setVisionMsg(`识别失败（${resp.status}）：${detail.message ?? '服务暂时不可用'}。请改用文字输入。`);
        return;
      }
      const payload = (await resp.json()) as { entry: Omit<DraftEntry, 'note'> };
      setEntry({
        ...payload.entry,
        date: payload.entry.date || dayjs().format('YYYY-MM-DD'),
        note: `截图 ${sha.slice(0, 16)}`,
        paidAmount: payload.entry.paidAmount ?? null,
      });
      setText('');
    } catch (e) {
      setVisionMsg(`识别服务连不上：${(e as Error).message}。可以先用文字输入。`);
    } finally {
      setUploading(false);
    }
  }

  function run(input?: string) {
    const value = (input ?? text).trim();
    if (!value) {
      message.warning('先写一句今天发生了什么，例如“今天卖了3杯美式，一杯28”');
      return;
    }
    setEntry(parseDraft(value));
  }

  function patch(next: Partial<DraftEntry>) {
    setEntry((prev) => (prev ? { ...prev, ...next } : prev));
  }

  function commit() {
    if (!entry || !draft) return;
    const dup = findDuplicate(entry, data);
    if (dup) {
      message.warning(`这句话已经记过了（去重键 ${hashKey(entry.note)}），本次不重复入账`);
      return;
    }
    let plan;
    try {
      plan = planBooking(entry, data);
    } catch (e) {
      message.error((e as Error).message);
      return;
    }
    const result = applyBooking(plan, save);
    if (!result.ok) {
      message.error(result.message);
      return;
    }
    message.success(plan.message);
    setText('');
    setEntry(null);
  }

  const draft = useMemo(() => {
    if (!entry || entry.amount === null || entry.amount <= 0) return null;
    const titleFromItems = entry.items.map((it) => it.name || '商品').filter(Boolean).join('、');
    const fallback = entry.customer
      ? `${entry.customer}·${entry.category ?? entry.type}`
      : entry.note.slice(0, 24);
    return {
      title: titleFromItems || fallback,
      type: entry.type,
      category: entry.category ?? '未分类',
      amount: entry.amount,
      date: entry.date,
      notes: buildNote(entry),
    };
  }, [entry]);

  return (
    <div style={{ maxWidth: 880, margin: '0 auto' }}>
      <Card
        title="一句话记账"
        extra={<Text type="secondary">本地解析 · 确认后写入账本</Text>}
        style={{ marginBottom: 16 }}
      >
        <Paragraph type="secondary" style={{ marginTop: 0 }}>
          把今天发生的事写成一句话，系统帮你拆成金额、客户、日期和商品。识别不准的地方可以当场改。
        </Paragraph>
        <Input.TextArea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPressEnter={(e) => {
            if (!e.shiftKey) {
              e.preventDefault();
              run();
            }
          }}
          autoSize={{ minRows: 2, maxRows: 5 }}
          placeholder="例如：今天卖了3杯美式，一杯28；张姐订了500的货，先付200"
          maxLength={200}
          showCount
        />
        <Space wrap style={{ marginTop: 12 }}>
          <Button type="primary" onClick={() => run()}>
            解析这句话
          </Button>
          {EXAMPLES.map((ex) => (
            <Tag
              key={ex}
              style={{ cursor: 'pointer' }}
              onClick={() => {
                setText(ex);
                run(ex);
              }}
            >
              {ex}
            </Tag>
          ))}
        </Space>

        <Divider style={{ margin: '16px 0 12px' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            或者发一张订单截图
          </Text>
        </Divider>

        <Spin spinning={uploading} tip="正在识别截图…">
          <Upload.Dragger
            accept="image/png,image/jpeg,image/webp"
            showUploadList={false}
            disabled={uploading}
            beforeUpload={(f) => {
              void onImage(f as File);
              return false;
            }}
          >
            <p style={{ margin: '8px 0 4px' }}>
              <InboxOutlined style={{ fontSize: 28, color: '#3f6fca' }} />
            </p>
            <p style={{ margin: 0 }}>把订单截图拖进来，或点击选择</p>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#8a94a6' }}>
              图片只在识别时上传；账目数据仍保存在本机浏览器
            </p>
          </Upload.Dragger>
        </Spin>

        {visionMsg && (
          <Alert type="info" showIcon style={{ marginTop: 12 }} message={visionMsg} />
        )}
      </Card>

      {!entry && (
        <Card>
          <Empty description="还没有草稿。上面写一句话，或点一个示例试试。" />
        </Card>
      )}

      {entry && (
        <Card title="确认卡" extra={confidenceTag(entry.confidence)}>
          {entry.warnings.length > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message="这几处没把握，请核对"
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {entry.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              }
            />
          )}

          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <div>
              <Text type="secondary">类型</Text>
              <div style={{ marginTop: 6 }}>
                <Segmented
                  options={['收入', '支出']}
                  value={entry.type}
                  onChange={(v) => patch({ type: v as DraftEntry['type'] })}
                />
              </div>
            </div>

            <div>
              <Text type="secondary">金额（元）</Text>
              <div style={{ marginTop: 6 }}>
                <InputNumber
                  min={0}
                  step={1}
                  precision={2}
                  style={{ width: 220 }}
                  status={entry.amount === null ? 'error' : undefined}
                  placeholder="未识别到金额，请填写"
                  value={entry.amount ?? undefined}
                  onChange={(v) => patch({ amount: typeof v === 'number' ? v : null })}
                />
              </div>
            </div>

            <div>
              <Text type="secondary">日期</Text>
              <div style={{ marginTop: 6 }}>
                <DatePicker
                  allowClear={false}
                  value={dayjs(entry.date)}
                  onChange={(d) => d && patch({ date: d.format('YYYY-MM-DD') })}
                />
              </div>
            </div>

            <div>
              <Text type="secondary">客户（可不填）</Text>
              <div style={{ marginTop: 6 }}>
                <Input
                  style={{ width: 260 }}
                  placeholder="例如：张姐"
                  value={entry.customer ?? ''}
                  onChange={(e) => patch({ customer: e.target.value || null })}
                />
              </div>
            </div>

            <div>
              <Text type="secondary">商品明细</Text>
              <div style={{ marginTop: 6 }}>
                {entry.items.length === 0 ? (
                  <Text type="secondary">未识别到明细，只按总额记账也可以。</Text>
                ) : (
                  <Space wrap>
                    {entry.items.map((it, i) => (
                      <Tag key={`${it.name}-${i}`}>
                        {it.name || '未命名'} × {it.qty} {it.unit}
                        {typeof it.unitPrice === 'number' ? ` @${it.unitPrice}` : ''}
                      </Tag>
                    ))}
                  </Space>
                )}
              </div>
            </div>

            <div>
              <Text type="secondary">去重键（同一句话不会记两次）</Text>
              <div style={{ marginTop: 6 }}>
                <Text code>{hashKey(entry.note)}</Text>
              </div>
            </div>
          </Space>

          <Divider />

          <Space wrap>
            <Button type="primary" disabled={!draft} onClick={() => commit()}>
              确认记账
            </Button>
            <Button
              onClick={() => {
                setText('');
                setEntry(null);
              }}
            >
              清空
            </Button>
          </Space>

          {draft && (
            <div style={{ marginTop: 16 }}>
              <Text type="secondary">将要写入的流水（预览）</Text>
              <pre
                style={{
                  background: '#f7f9fc',
                  border: '1px solid #e8edf5',
                  borderRadius: 8,
                  padding: 12,
                  marginTop: 8,
                  fontSize: 12,
                  lineHeight: 1.6,
                  overflowX: 'auto',
                }}
              >
                {JSON.stringify(draft, null, 2)}
              </pre>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
