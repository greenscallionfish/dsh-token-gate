// Browser module for token-gate.
//
// Registers one row in the left sidebar (`sidebar.panellist`) whose id addresses the
// panel component in the layout's root-scoped `main` keyed slot. Clicking the row
// opens a full statistics panel in the main area — no composer-toolbar chrome, so it
// never competes with the send button or the 全局/会话 switch.
//
// Data comes from the plugin's own loopback endpoint; nothing leaves the machine.
// Conventions: theme tokens only, no DOM outside the component, timers cleaned up.

window.__ModuleLoader__.load({
  id: 'dsh-token-gate',

  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const ENDPOINT = '/plugins/dsh-token-gate/api/summary';
    const REFRESH_MS = 15000;

    const num = (value) => (Number.isFinite(value) ? value.toLocaleString('en-US') : '-');
    const money = (value) => {
      if (!Number.isFinite(value)) return '-';
      if (value === 0) return '¥0';
      if (value < 0.0001) return '<¥0.0001';
      if (value < 0.01) return `¥${Number(value.toPrecision(2))}`;
      if (value < 1) return `¥${value.toFixed(3)}`;
      return `¥${value.toFixed(2)}`;
    };
    const share = (value, total) => (total > 0 ? `${((value / total) * 100).toFixed(value / total < 0.01 ? 2 : 1)}%` : '—');

    const t = {
      page: { padding: '20px 24px', color: 'var(--dsw-alias-text-primary, inherit)', fontSize: 13, lineHeight: 1.6, maxWidth: 880 },
      head: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 4 },
      title: { fontSize: 16, fontWeight: 600, margin: 0 },
      sub: { opacity: 0.6, fontSize: 12 },
      hero: {
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.3))',
        borderRadius: 12,
        padding: '16px 18px',
        background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.06))',
        marginTop: 14,
      },
      big: { fontSize: 40, fontWeight: 650, lineHeight: 1.1, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' },
      bigUnit: { fontSize: 14, opacity: 0.6, marginLeft: 6, fontWeight: 400 },
      heroMeta: { display: 'flex', flexWrap: 'wrap', gap: '6px 18px', marginTop: 10, fontSize: 12, opacity: 0.75 },
      cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginTop: 12 },
      card: { border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.3))', borderRadius: 10, padding: '10px 12px' },
      cardLabel: { fontSize: 11, opacity: 0.6 },
      cardValue: { fontSize: 18, fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
      sectionTitle: { fontSize: 12, fontWeight: 600, opacity: 0.55, margin: '20px 0 6px', textTransform: 'uppercase', letterSpacing: '0.04em' },
      table: { width: '100%', borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' },
      th: { textAlign: 'left', fontSize: 11, fontWeight: 600, opacity: 0.55, padding: '4px 6px', borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.3))' },
      td: { padding: '5px 6px', borderBottom: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.18))', fontSize: 12 },
      right: { textAlign: 'right' },
      pill: (level) => ({
        display: 'inline-block',
        padding: '0 7px',
        borderRadius: 999,
        fontSize: 11,
        color: '#fff',
        background: level === 'block' ? '#e5484d' : level === 'warn' ? '#f2a900' : '#30a46c',
      }),
      button: {
        font: 'inherit',
        fontSize: 12,
        padding: '3px 10px',
        borderRadius: 999,
        cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
        background: 'transparent',
        color: 'inherit',
      },
      note: { fontSize: 11, opacity: 0.55, marginTop: 18 },
      error: { color: '#e5484d', fontSize: 12 },
    };

    function useSummary() {
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(true);

      const load = useCallback(async () => {
        try {
          const response = await fetch(ENDPOINT, { headers: { accept: 'application/json' } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          setData(await response.json());
          setError(null);
        } catch (cause) {
          setError(String(cause?.message ?? cause));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        let alive = true;
        const run = () => {
          if (alive) load();
        };
        run();
        const timer = setInterval(run, REFRESH_MS);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [load]);

      return { data, error, loading, reload: load };
    }

    /** Sidebar row icon: a small bar chart. */
    function TokenGateIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 20,
          height: 20,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M4 20h16' }),
        h('path', { d: 'M7.5 20v-5' }),
        h('path', { d: 'M12 20V9' }),
        h('path', { d: 'M16.5 20v-8' }),
      );
    }

    function PriceCards({ data, tokens }) {
      const modelName = data.model ?? Object.keys(data.models)[0];
      const spec = data.models[modelName] ?? {};
      const windowKey = data.window === 'peak' ? 'peak' : 'off_peak';
      const miss = spec.cache_miss?.[windowKey] ?? 0;
      const hit = spec.cache_hit?.[windowKey] ?? 0;
      const first = (tokens / 1e6) * miss;
      const resident = ((tokens * 20) / 1e6) * hit;
      const worst = (tokens / 1e6) * (spec.cache_miss?.peak ?? miss);

      return h(
        'div',
        { style: t.cards },
        h(
          'div',
          { style: t.card },
          h('div', { style: t.cardLabel }, `首次读取（未命中 ${miss}/M · ${data.window === 'peak' ? '高峰' : '空闲'}）`),
          h('div', { style: t.cardValue }, money(first)),
        ),
        h(
          'div',
          { style: t.card },
          h('div', { style: t.cardLabel }, `携带 20 轮（命中 ${hit}/M）`),
          h('div', { style: t.cardValue }, money(resident)),
        ),
        h(
          'div',
          { style: t.card },
          h('div', { style: t.cardLabel }, '最坏情况（全程未命中）'),
          h('div', { style: t.cardValue }, money(worst)),
        ),
      );
    }

    function RecentTable({ data }) {
      if (!data.recent?.length) return h('div', { style: t.sub }, '还没有记录。');
      return h(
        'table',
        { style: t.table },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { style: t.th }, '时间'),
            h('th', { style: t.th }, '类型'),
            h('th', { style: t.th }, '文件'),
            h('th', { style: { ...t.th, ...t.right } }, 'token'),
            h('th', { style: { ...t.th, ...t.right } }, '费用'),
            h('th', { style: t.th }, '裁定'),
          ),
        ),
        h(
          'tbody',
          null,
          data.recent.slice(0, 10).map((entry, index) =>
            h(
              'tr',
              { key: `r-${index}` },
              h('td', { style: t.td }, new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false })),
              h('td', { style: t.td }, entry.kind ?? '-'),
              h('td', { style: t.td, title: entry.path ?? '' }, String(entry.path ?? '(stdin)').replace(/^.*[\\/]/, '')),
              h('td', { style: { ...t.td, ...t.right } }, num(entry.tokens)),
              h('td', { style: { ...t.td, ...t.right } }, money(entry.cost)),
              h('td', { style: t.td }, h('span', { style: t.pill(entry.verdict) }, entry.verdict ?? '-')),
            ),
          ),
        ),
      );
    }

    function FileTable({ data }) {
      if (!data.by_file?.length) return h('div', { style: t.sub }, '还没有记录。');
      const total = data.all_time?.tokens ?? 0;
      return h(
        'table',
        { style: t.table },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            h('th', { style: t.th }, '文件'),
            h('th', { style: { ...t.th, ...t.right } }, 'token'),
            h('th', { style: { ...t.th, ...t.right } }, '占比'),
            h('th', { style: { ...t.th, ...t.right } }, '费用'),
            h('th', { style: { ...t.th, ...t.right } }, '次数'),
          ),
        ),
        h(
          'tbody',
          null,
          data.by_file.slice(0, 8).map((file, index) =>
            h(
              'tr',
              { key: `f-${index}` },
              h('td', { style: t.td, title: file.path }, String(file.path ?? '').replace(/^.*[\\/]/, '') || '(stdin)'),
              h('td', { style: { ...t.td, ...t.right } }, num(file.tokens)),
              h('td', { style: { ...t.td, ...t.right } }, share(file.tokens, total)),
              h('td', { style: { ...t.td, ...t.right } }, money(file.cost)),
              h('td', { style: { ...t.td, ...t.right } }, num(file.count)),
            ),
          ),
        ),
      );
    }

    function UploadCard() {
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(null);
      const [error, setError] = useState(null);
      const [dragging, setDragging] = useState(false);
      const inputRef = useRef(null);

      const measure = useCallback(async (file) => {
        setBusy(true);
        setError(null);
        try {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]+;base64,/, ''));
            reader.onerror = () => reject(new Error('读取文件失败'));
            reader.readAsDataURL(file);
          });
          const response = await fetch('/plugins/dsh-token-gate/api/measure', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: file.name, mime: file.type, base64 }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
          setResult(body);
        } catch (cause) {
          setResult(null);
          setError(String(cause?.message ?? cause));
        } finally {
          setBusy(false);
        }
      }, []);

      const zone = {
        border: `1px dashed ${dragging ? 'var(--dsw-alias-accent, #4a7cf7)' : 'var(--dsw-alias-border-subtle, rgba(128,128,128,0.45))'}`,
        borderRadius: 11,
        padding: '18px 16px',
        marginTop: 14,
        textAlign: 'center',
        cursor: 'pointer',
        background: dragging ? 'var(--dsw-alias-bg-secondary, rgba(74,124,247,0.08))' : 'transparent',
        fontSize: 12,
        opacity: busy ? 0.6 : 1,
      };

      return h(
        'div',
        null,
        h(
          'div',
          {
            style: zone,
            role: 'button',
            tabIndex: 0,
            onClick: () => inputRef.current?.click(),
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') inputRef.current?.click();
            },
            onDragOver: (event) => {
              event.preventDefault();
              setDragging(true);
            },
            onDragLeave: () => setDragging(false),
            onDrop: (event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer?.files?.[0];
              if (file) measure(file);
            },
          },
          h('input', {
            ref: inputRef,
            type: 'file',
            style: { display: 'none' },
            onChange: (event) => {
              const file = event.target.files?.[0];
              if (file) measure(file);
              event.target.value = '';
            },
          }),
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, busy ? '正在测算…' : '拖一个文件进来，先看要花多少 token'),
          h(
            'div',
            { style: { opacity: 0.6 } },
            '文本走官方 tokenizer 精确计数（≤8MB），更大的文件自动切换为 32 窗口采样估算（±1%）；图片按官方缩放规则估算。文件在本机内存计算，不上传。',
          ),
        ),
        error ? h('div', { style: { ...t.error, marginTop: 10 } }, `测算失败：${error}`) : null,
        result ? h(UploadResult, { result }) : null,
      );
    }

    function UploadResult({ result }) {
      if (result.kind === 'binary' || result.kind === 'unknown') {
        return h(
          'div',
          { style: { ...t.card, marginTop: 10 } },
          h('div', { style: t.cardLabel }, result.name),
          h('div', null, '这种内容无法直接计数。'),
          h('div', { style: t.note }, result.estimate_note ?? ''),
        );
      }

      const isImage = result.kind === 'image';
      const isFile = result.kind === 'file';
      const isTimed = result.kind === 'audio' || result.kind === 'video';
      const tokens = result.tokens;
      const ranges = result.plan?.ranges?.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join('、');

      const badge =
        result.confidence === 'exact'
          ? isFile
            ? `精确 · ${result.took_ms}ms`
            : '精确'
          : result.confidence === 'estimated'
            ? `采样估算 ±${result.sample?.error_pct ?? 1}%${isFile ? ` · ${result.took_ms}ms` : ''}`
            : result.confidence === 'rough'
              ? '粗估（媒体转写后才有真值）'
              : '不可靠（需 OCR / 解析服务）';

      let meta;
      if (isImage) {
        meta = `${result.width}×${result.height} ${result.format}${result.tokens_capped ? ' · 已触顶' : ''}`;
      } else if (isTimed) {
        meta = `${result.duration_seconds} 秒 · ${result.container}${result.frames ? ` · ${result.frames} 帧` : ''}${result.asr_cost != null ? ` · ASR 约 ¥${Number(result.asr_cost).toFixed(3)}` : ''}`;
      } else if (isFile) {
        meta = `${result.size_human} · ${result.path}`;
      } else {
        meta = `${num(result.chars ?? 0)} 字符${result.format ? ` · ${result.format}` : ''}${result.lines ? ` · ${result.lines} 行` : ''}`;
      }

      return h(
        'div',
        { style: { ...t.card, marginTop: 10 } },
        h('div', { style: t.cardLabel }, result.name ?? (result.path ? String(result.path).replace(/^.*[\\/]/, '') : '文件')),
        h('div', { style: { ...t.big, fontSize: 30 } }, num(tokens), h('span', { style: t.bigUnit }, 'tokens')),
        h('div', { style: t.heroMeta }, h('span', null, meta), h('span', null, badge)),
        result.duplicates?.redundantRatio
          ? h('div', { style: t.note }, `重复 ${(result.duplicates.redundantRatio * 100).toFixed(0)}%（冗余 ${num(result.duplicates.redundantTokens)} token）`)
          : null,
        result.estimate_note ? h('div', { style: t.note }, result.estimate_note) : null,
        !isImage && !isFile && !isTimed && ranges
          ? h(
              'div',
              { style: { marginTop: 8, fontSize: 12 } },
              `建议只读：行 ${ranges}（${num(result.plan.picked_tokens)} token，占 ${(result.plan.coverage * 100).toFixed(0)}%，省 ${num(result.plan.saved_tokens)}）`,
            )
          : null,
        result.cost
          ? h(PriceCards, {
              data: {
                models: {
                  [result.cost.model]: {
                    cache_miss: { off_peak: result.cost.unit.miss, peak: result.cost.unit.miss },
                    cache_hit: { off_peak: result.cost.unit.hit, peak: result.cost.unit.hit },
                    output: { off_peak: result.cost.unit.out, peak: result.cost.unit.out },
                  },
                },
                window: result.cost.window,
                model: result.cost.model,
              },
              tokens,
            })
          : null,
      );
    }

    function PathCard() {
      const [path, setPath] = useState('');
      const [mode, setMode] = useState('auto');
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(null);
      const [error, setError] = useState(null);

      const run = useCallback(async () => {
        const trimmed = path.trim();
        if (!trimmed) return;
        setBusy(true);
        setError(null);
        try {
          const response = await fetch('/plugins/dsh-token-gate/api/measure', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: trimmed, mode }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
          setResult(body);
        } catch (cause) {
          setResult(null);
          setError(String(cause?.message ?? cause));
        } finally {
          setBusy(false);
        }
      }, [path, mode]);

      return h(
        'div',
        { style: { marginTop: 12 } },
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('input', {
            value: path,
            onChange: (event) => setPath(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') run();
            },
            placeholder: '超大文件用路径（任意大小，不经浏览器）：D:\\docs\\big.txt',
            style: {
              flex: 1,
              minWidth: 0,
              padding: '6px 10px',
              borderRadius: 8,
              fontSize: 12,
              color: 'inherit',
              background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.08))',
              border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
            },
          }),
          h(
            'select',
            {
              value: mode,
              onChange: (event) => setMode(event.target.value),
              style: {
                padding: '6px 8px',
                borderRadius: 8,
                fontSize: 12,
                color: 'inherit',
                background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.08))',
                border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
              },
            },
            h('option', { value: 'auto' }, '自动（≤8MB 精确 / 更大采样）'),
            h('option', { value: 'exact' }, '强制精确（慢）'),
            h('option', { value: 'sample' }, '强制采样（快）'),
          ),
          h(
            'button',
            { style: t.button, onClick: run, disabled: busy },
            busy ? '测量中…' : '测量',
          ),
        ),
        error ? h('div', { style: { ...t.error, marginTop: 8 } }, `测量失败：${error}`) : null,
        result ? h(UploadResult, { result }) : null,
      );
    }

    function Notes({ data }) {
      const update = data.update;
      const tokenizerLine = data.tokenizer?.ready
        ? `本地词表已就绪${data.tokenizer.sha256_ok ? "（SHA-256 校验通过）" : "（校验失败，建议 tokengate tokenizer --force）"}`
        : "本地词表未就绪";
      const upstreamLine = update
        ? update.ok
          ? update.changed
            ? `官方归档已变化（${num(update.remote_archive_bytes)} 字节 vs 基线 ${num(update.local_archive_bytes)}）：需要升级本插件，或用 --tokenizer 指向你核对过的新文件`
            : `与官方一致（${num(update.local_archive_bytes)} 字节）`
          : `本次未能检查（${update.error}），离线时属正常`
        : "尚未检查";

      const items = [
        ["计数口径", "数字是「文本本体」的 token 数，且已与 API 实测逐条一致（26 类样本，0.00%）。但它不含 system prompt、工具 schema、消息包装，所以账单预估仍是下界。"],
        ["精度分级", "精确 = 官方 tokenizer 实测；采样 ±1% = 超过 8MB 时按 32 个窗口外推；粗估 = 音视频按时长与语速推算；不可靠 = PDF 抽不出可信文本。"],
        ["媒体边界", "图片按官方缩放规则估算（≈1300×1300、单张上限 1024，非逐像素）；音频按 3 字/秒估转写；视频帧数取决于实际抽帧。这些都可能差几成。"],
        ["缓存与峰谷", "缓存命中价是未命中的 1/50，命不命中由服务端前缀匹配决定；北京时间工作日 9–12、14–18 为高峰（双倍）。面板给的是区间，不是账单。"],
        ["价格时效", data.price_updated_at ? `价格表更新于 ${data.price_updated_at}${data.price_stale_warning ? "，已过期，请核对官方价格页" : ""}` : "价格表日期未知"],
        ["词表同步", `${tokenizerLine}；${upstreamLine}`],
      ];

      return h(
        'details',
        { style: { marginTop: 22, borderTop: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.25))', paddingTop: 12 } },
        h('summary', { style: { cursor: 'pointer', fontSize: 12, fontWeight: 600, opacity: 0.75 } }, '注意事项与精度说明'),
        h(
          'div',
          { style: { marginTop: 8, display: 'grid', gap: 8 } },
          ...items.map(([label, text], index) =>
            h(
              'div',
              { key: `note-${index}`, style: { display: 'grid', gridTemplateColumns: '88px 1fr', gap: 10, fontSize: 12 } },
              h('span', { style: { opacity: 0.6 } }, label),
              h('span', { style: { lineHeight: 1.65 } }, text),
            ),
          ),
          h(
            'div',
            { style: { ...t.note, marginTop: 4 } },
            '更新与自检：tokengate check-update（查官方词表/价格表）· tokengate tokenizer --force（重下并校验）· tokengate calibrate --extended（26 样本回归）',
          ),
        ),
      );
    }

    function TokenGatePanel() {
      const { data, error, loading, reload } = useSummary();

      if (loading) return h('div', { style: t.page }, h('div', { style: t.sub }, '正在读取本地账本…'));
      if (error)
        return h(
          'div',
          { style: t.page },
          h('div', { style: t.error }, `读取统计失败：${error}`),
          h('div', { style: t.sub }, '插件可能刚重启，稍后点「刷新」重试。'),
        );
      if (!data) return h('div', { style: t.page }, h('div', { style: t.sub }, '暂无数据。'));

      const last = data.last;
      const tokens = last?.tokens ?? 0;
      const context = data.context ?? 0;

      return h(
        'div',
        { style: t.page },
        h(
          'div',
          { style: t.head },
          h('h1', { style: t.title }, 'Token 测量预警'),
          h(
            'button',
            { style: t.button, onClick: reload, title: '重新读取本地账本' },
            '刷新',
          ),
        ),
        h(
          'div',
          { style: t.sub },
          `机制：读之前先算清楚，超阈值弹确认 · 价格表 ${data.price_updated_at ?? '?'} · ${data.window === 'peak' ? '高峰时段' : '空闲时段'}`,
        ),

        h(
          'div',
          { style: t.hero },
          h('div', { style: t.cardLabel }, last ? `最近一次测量 · ${String(last.path ?? '').replace(/^.*[\\/]/, '')}` : '最近一次测量'),
          h(
            'div',
            { style: t.big },
            last ? num(tokens) : '—',
            h('span', { style: t.bigUnit }, 'tokens'),
          ),
          h(
            'div',
            { style: t.heroMeta },
            h('span', null, `字符 ${num(last?.chars ?? 0)}`),
            h('span', null, `约 ${(last?.tok_per_char ?? 0).toFixed(2)} 字符 / token`),
            context ? h('span', null, `占上下文 ${share(tokens, context)}`) : null,
            context ? h('span', null, `相当于 ${(tokens / context).toFixed(3)} 个上下文`) : null,
            last?.verdict ? h('span', { style: t.pill(last.verdict) }, last.verdict) : null,
          ),
        ),

        h(UploadCard, null),
        h(PathCard, null),

        h('div', { style: t.sectionTitle }, '费用估算（按最近一次测量的 token 数）'),
        h(PriceCards, { data, tokens }),

        h('div', { style: t.sectionTitle }, '今日'),
        h(
          'div',
          { style: t.cards },
          h('div', { style: t.card }, h('div', { style: t.cardLabel }, 'token'), h('div', { style: t.cardValue }, num(data.today.tokens))),
          h('div', { style: t.card }, h('div', { style: t.cardLabel }, '费用'), h('div', { style: t.cardValue }, money(data.today.cost))),
          h(
            'div',
            { style: t.card },
            h('div', { style: t.cardLabel }, '裁定（放行/预警/拦截）'),
            h(
              'div',
              { style: t.cardValue },
              `${data.today.verdicts.allow}/${data.today.verdicts.warn}/${data.today.verdicts.block}`,
            ),
          ),
          h('div', { style: t.card }, h('div', { style: t.cardLabel }, '累计费用'), h('div', { style: t.cardValue }, money(data.all_time.cost))),
        ),

        h('div', { style: t.sectionTitle }, '最贵的文件'),
        h(FileTable, { data }),

        h('div', { style: t.sectionTitle }, '最近记录'),
        h(RecentTable, { data }),

        data.update?.ok && data.update.changed
          ? h(
              'div',
              {
                style: {
                  marginTop: 16,
                  padding: '10px 12px',
                  borderRadius: 10,
                  fontSize: 12,
                  border: '1px solid #f2a900',
                  background: 'rgba(242,169,0,0.08)',
                },
              },
              '⚠ 官方词表已更新：本地基线 ',
              num(data.update.local_archive_bytes),
              ' 字节，当前上游 ',
              num(data.update.remote_archive_bytes),
              ' 字节。请升级本插件，或核对后用 --tokenizer 指向新文件；升级前计数可能与线上不一致。',
            )
          : null,

        h(Notes, { data }),

        h(
          'div',
          { style: t.note },
          `tokenizer ${data.tokenizer.ready ? (data.tokenizer.sha256_ok ? '已就绪并校验通过' : '校验失败') : '未就绪'} · 阈值 ${Object.entries(data.limits ?? {}).map(([k, v]) => `${k}=${v.warn_tokens}/${v.block_tokens}`).join(' · ') || '默认'}`,
          data.price_stale_warning ? ` · ${data.price_stale_warning}` : '',
        ),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // Left sidebar row; its id addresses the panel below.
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'dsh-token-gate', order: 90, label: 'Token 测量预警' },
            TokenGateIcon,
          ),
        );
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: 'dsh-token-gate' }, TokenGatePanel),
        );
      },
    };
  },
});
