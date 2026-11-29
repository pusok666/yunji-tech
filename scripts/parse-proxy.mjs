// 服务端解析代理：浏览器只把图片 POST 到这里，API Key 只存在于服务端环境变量。
// 未配置 Key 时返回 501 + {error:'not_configured'}，前端据此降级为手工输入，不会假报成功。
//
// 环境变量（三选一，都是 OpenAI 兼容的 chat/completions 形态）：
//   VISION_API_URL   例如 https://ark.cn-beijing.volces.com/api/v3
//   VISION_API_KEY   服务端密钥（不要写进前端代码）
//   VISION_MODEL     例如 doubao-1.5-vision-pro / glm-4v-flash
//
// 只接受 POST /api/parse，body: { image: "data:image/...;base64,..." }

const MAX_BODY = 8 * 1024 * 1024; // 8MB

const SYSTEM_PROMPT = `你是记账助手。用户会给一张订单或收款截图，请抽取字段并只输出 JSON，不要输出任何解释。
JSON 结构：
{
  "type": "收入" 或 "支出",
  "amount": 数字或 null,
  "paidAmount": 数字或 null,
  "date": "YYYY-MM-DD",
  "customer": "客户名" 或 null,
  "items": [{"name": "商品名", "qty": 数字, "unit": "个", "unitPrice": 数字}],
  "category": "餐饮" 或 "商品" 或 "服务" 或 "采购" 或 "物流" 或 "场地" 或 "人力" 或 null,
  "confidence": 0 到 1 的数字,
  "warnings": ["不确定的地方"]
}
规则：
1. 只填截图里确实出现过的信息，看不清就填 null 并在 warnings 里说明，不要猜。
2. 金额填数字，不要带货币符号和千分位。
3. 看不到日期时 date 填空字符串。
4. confidence 低于 0.6 表示需要人工核对。`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('图片过大，请压缩到 8MB 以内'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalize(parsed) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const items = Array.isArray(parsed.items)
    ? parsed.items
        .filter((it) => it && typeof it === 'object')
        .map((it) => ({
          name: typeof it.name === 'string' ? it.name.slice(0, 20) : '',
          qty: num(it.qty) ?? 1,
          unit: typeof it.unit === 'string' ? it.unit.slice(0, 4) : '个',
          unitPrice: num(it.unitPrice) ?? undefined,
        }))
        .slice(0, 20)
    : [];
  return {
    type: parsed.type === '支出' ? '支出' : '收入',
    amount: num(parsed.amount),
    paidAmount: num(parsed.paidAmount),
    date: typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : '',
    customer: typeof parsed.customer === 'string' && parsed.customer.trim() ? parsed.customer.trim().slice(0, 12) : null,
    items,
    category: typeof parsed.category === 'string' && parsed.category.trim() ? parsed.category.trim().slice(0, 8) : null,
    confidence: Math.max(0, Math.min(1, num(parsed.confidence) ?? 0.5)),
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((w) => typeof w === 'string').slice(0, 5) : [],
  };
}

export function parseProxy() {
  return {
    name: 'yunji-parse-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/parse', async (req, res) => {
        if (req.method !== 'POST') {
          send(res, 405, { error: 'method_not_allowed' });
          return;
        }
        const url = process.env.VISION_API_URL;
        const key = process.env.VISION_API_KEY;
        const model = process.env.VISION_MODEL;
        if (!url || !key || !model) {
          send(res, 501, {
            error: 'not_configured',
            message: '视觉模型未配置：请在启动前设置 VISION_API_URL / VISION_API_KEY / VISION_MODEL。',
          });
          return;
        }
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          send(res, 400, { error: 'bad_request', message: e instanceof Error ? e.message : '请求无法解析' });
          return;
        }
        const image = typeof body.image === 'string' ? body.image : '';
        if (!/^data:image\/(png|jpe?g|webp);base64,/.test(image)) {
          send(res, 400, { error: 'bad_image', message: '只接受 png/jpeg/webp 的 dataURL 图片' });
          return;
        }
        try {
          const upstream = await fetch(`${url.replace(/\/$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({
              model,
              temperature: 0,
              messages: [
                { role: 'system', content: SYSTEM_PROMPT },
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: '请解析这张订单/收款截图，只返回 JSON。' },
                    { type: 'image_url', image_url: { url: image } },
                  ],
                },
              ],
            }),
            signal: AbortSignal.timeout(45000),
          });
          if (!upstream.ok) {
            const detail = await upstream.text().catch(() => '');
            send(res, 502, { error: 'upstream_error', status: upstream.status, message: detail.slice(0, 300) });
            return;
          }
          const data = await upstream.json();
          const content = data?.choices?.[0]?.message?.content;
          const text = Array.isArray(content)
            ? content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('')
            : String(content ?? '');
          const parsed = extractJson(text);
          if (!parsed) {
            send(res, 422, { error: 'unparsable', message: '模型没有返回可解析的 JSON', raw: text.slice(0, 300) });
            return;
          }
          send(res, 200, { entry: normalize(parsed), model });
        } catch (e) {
          send(res, 502, { error: 'request_failed', message: e instanceof Error ? e.message : '调用失败' });
        }
      });
    },
  };
}
