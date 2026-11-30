// Browser module for token-gate.
//
// One sidebar row (`sidebar.panellist`) whose id addresses the panel in the layout's
// root-scoped `main` keyed slot. Styles live in a component-local <style> element so
// hover states and a real layout system work — and unmounting removes them.
//
// Conventions: theme tokens only, no DOM outside the component, timers cleaned up.

window.__ModuleLoader__.load({
  id: 'dsh-token-gate',

  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const ENDPOINT = '/plugins/dsh-token-gate/api/summary';
    const MEASURE = '/plugins/dsh-token-gate/api/measure';
    const MEASURE_STREAM = '/plugins/dsh-token-gate/api/measure-stream';
    /** Above this size the file is streamed as a raw body instead of base64-in-JSON. */
    const STREAM_THRESHOLD = 16 * 1024 * 1024;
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
    const pct = (value, total) => (total > 0 ? ((value / total) * 100).toFixed(value / total < 0.01 ? 2 : 1) : '—');
    const shortPath = (value) => String(value ?? '').replace(/^.*[\\/]/, '');

    const CSS = `
      .tgk-root { height:100%; min-height:0; box-sizing:border-box; overflow-y:auto; overflow-x:hidden;
        overscroll-behavior:contain; padding:18px 24px 64px; color:var(--dsw-alias-text-primary, inherit);
        font-size:13px; line-height:1.6; }
      .tgk-inner { max-width: 1000px; }
      .tgk-root > :not(style) { max-width: 1000px; margin-left:auto; margin-right:auto; }
      .tgk-head { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; }
      .tgk-title { margin:0; font-size:16px; font-weight:650; letter-spacing:.01em; }
      .tgk-sub { font-size:12px; opacity:.6; margin-top:2px; }
      .tgk-btn { font:inherit; font-size:12px; padding:4px 12px; border-radius:999px; cursor:pointer;
        border:1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.34)); background:transparent; color:inherit;
        transition: background .15s, border-color .15s; white-space:nowrap; }
      .tgk-btn:hover { background: rgba(128,128,128,.1); border-color: rgba(128,128,128,.5); }
      .tgk-btn[disabled] { opacity:.45; cursor:default; }
      .tgk-card { border:1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.24)); border-radius:12px;
        background: var(--dsw-alias-bg-secondary, rgba(128,128,128,.05)); padding:14px 16px; }
      .tgk-hero { margin-top:14px; }
      .tgk-num { font-size:38px; font-weight:660; line-height:1.05; letter-spacing:-.02em; font-variant-numeric: tabular-nums; }
      .tgk-unit { font-size:12px; font-weight:400; opacity:.45; margin-left:7px; letter-spacing:0; }
      .tgk-chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:9px; }
      .tgk-chip { font-size:11px; padding:1px 8px; border-radius:999px; opacity:.8; white-space:nowrap;
        border:1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.28)); }
      .tgk-bar { height:5px; border-radius:999px; background: rgba(128,128,128,.16); overflow:hidden; margin-top:11px; }
      .tgk-bar > i { display:block; height:100%; border-radius:999px; background: linear-gradient(90deg, #4a7cf7, #7c4aff); }
      .tgk-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap:8px; }
      .tgk-kv .k { font-size:11px; opacity:.52; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .tgk-kv .v { font-size:17px; font-weight:620; font-variant-numeric: tabular-nums; margin-top:1px; }
      .tgk-sec { margin-top:20px; }
      .tgk-sec > h3 { margin:0 0 7px; font-size:11px; font-weight:600; letter-spacing:.08em; text-transform:uppercase; opacity:.45; }
      .tgk-table { width:100%; border-collapse:collapse; font-variant-numeric: tabular-nums; }
      .tgk-table th { text-align:left; font-size:11px; font-weight:600; opacity:.45; padding:5px 7px;
        border-bottom:1px solid rgba(128,128,128,.2); white-space:nowrap; }
      .tgk-table td { padding:6px 7px; font-size:12.5px; border-bottom:1px solid rgba(128,128,128,.09); }
      .tgk-table tbody tr:hover td { background: rgba(128,128,128,.06); }
      .tgk-table tbody tr.on td { background: rgba(74,124,247,.08); }
      .tgk-table td.trunc { max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .tgk-r { text-align:right; }
      .tgk-badge { display:inline-block; font-size:10px; font-weight:650; padding:0 7px; border-radius:999px; line-height:1.7; }
      .tgk-badge.ok { background: rgba(48,164,108,.16); color:#2f9e68; }
      .tgk-badge.warn { background: rgba(242,169,0,.18); color:#b98200; }
      .tgk-badge.bad { background: rgba(229,72,77,.16); color:#d93a40; }
      .tgk-badge.mute { background: rgba(128,128,128,.16); opacity:.85; }
      .tgk-drop { margin-top:12px; border:1.5px dashed rgba(128,128,128,.35); border-radius:12px; padding:18px 16px;
        text-align:center; cursor:pointer; transition: border-color .15s, background .15s; }
      .tgk-drop:hover, .tgk-drop.on { border-color:#4a7cf7; background: rgba(74,124,247,.06); }
      .tgk-drop .t { font-weight:600; margin-bottom:3px; }
      .tgk-drop .d { font-size:11px; opacity:.55; line-height:1.5; }
      .tgk-row { display:flex; gap:8px; margin-top:10px; align-items:center; flex-wrap:wrap; }
      .tgk-input { font:inherit; font-size:12px; padding:6px 10px; border-radius:8px; color:inherit; flex:1; min-width:200px;
        background: var(--dsw-alias-bg-secondary, rgba(128,128,128,.07));
        border:1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.3)); }
      .tgk-input:focus { outline:none; border-color:#4a7cf7; }
      .tgk-seg { display:inline-flex; gap:2px; padding:2px; border-radius:999px;
        background: rgba(128,128,128,.12); border:1px solid rgba(128,128,128,.18); }
      .tgk-seg-item { font:inherit; font-size:11.5px; padding:3px 10px; border-radius:999px; border:0;
        background:transparent; color:inherit; opacity:.62; cursor:pointer; transition: background .12s, opacity .12s; }
      .tgk-seg-item:hover { opacity:.85; }
      .tgk-seg-item.on { background: rgba(128,128,128,.3); opacity:1; }
      .tgk-dd { position:relative; display:inline-block; }
      .tgk-dd-btn { display:inline-flex; align-items:center; gap:6px; font:inherit; font-size:12px; padding:4px 10px;
        border-radius:8px; cursor:pointer; color:inherit; background: var(--dsw-alias-bg-secondary, rgba(128,128,128,.08));
        border:1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.3)); transition: border-color .15s; }
      .tgk-dd-btn:hover { border-color: rgba(128,128,128,.55); }
      .tgk-dd-label { opacity:.5; font-size:11px; }
      .tgk-dd-value { font-weight:600; }
      .tgk-dd-caret { opacity:.5; font-size:10px; }
      .tgk-dd-list { position:absolute; z-index:40; top:calc(100% + 4px); left:0; min-width:230px; padding:4px;
        border-radius:10px; background: var(--dsw-alias-bg-primary, #1b1b1b);
        border:1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.32));
        box-shadow: 0 8px 24px rgba(0,0,0,.28); max-height:260px; overflow-y:auto; }
      .tgk-dd-item { display:flex; align-items:baseline; justify-content:space-between; gap:10px; width:100%;
        text-align:left; font:inherit; font-size:12px; padding:6px 8px; border-radius:7px; border:0;
        background:transparent; color:inherit; cursor:pointer; }
      .tgk-dd-item:hover { background: rgba(128,128,128,.12); }
      .tgk-dd-item.on { background: rgba(74,124,247,.14); }
      .tgk-dd-item-label { white-space:nowrap; }
      .tgk-dd-item-hint { font-size:10.5px; opacity:.45; white-space:nowrap; }
      .tgk-err { color:#d93a40; font-size:12px; margin-top:8px; }
      .tgk-note { font-size:11px; opacity:.52; margin-top:5px; line-height:1.55; }
      .tgk-banner { margin-top:14px; padding:9px 12px; border-radius:10px; font-size:12px;
        border:1px solid #f2a900; background: rgba(242,169,0,.08); }
      .tgk-skel { border-radius:8px; background: linear-gradient(90deg, rgba(128,128,128,.1), rgba(128,128,128,.2), rgba(128,128,128,.1));
        background-size: 200% 100%; animation: tgk-shimmer 1.4s infinite; }
      @keyframes tgk-shimmer { 0% { background-position: 200% 0 } 100% { background-position: -200% 0 } }
      .tgk-empty { text-align:center; padding:22px 12px; opacity:.6; font-size:12px; }
      .tgk-details { margin-top:22px; border-top:1px solid rgba(128,128,128,.2); padding-top:10px; }
      .tgk-details > summary { cursor:pointer; font-size:12px; font-weight:600; opacity:.7; outline:none; list-style:none; }
      .tgk-details > summary::-webkit-details-marker { display:none; }
      .tgk-details > summary::before { content:'▸ '; opacity:.6; }
      .tgk-details[open] > summary::before { content:'▾ '; }
      .tgk-details > summary:hover { opacity:.95; }
      .tgk-notes { margin-top:10px; display:grid; gap:8px; }
      .tgk-note-row { display:grid; grid-template-columns: 84px 1fr; gap:12px; font-size:11.5px; }
      .tgk-note-row > span:first-child { opacity:.5; }
      .tgk-note-row > span:last-child { line-height:1.65; }
    `;

    function Badge({ level, children }) {
      const cls = level === 'block' || level === 'bad' ? 'bad' : level === 'warn' ? 'warn' : level === 'allow' || level === 'ok' ? 'ok' : 'mute';
      return h('span', { className: `tgk-badge ${cls}` }, children);
    }

    function useSummary() {
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(true);
      const [updatedAt, setUpdatedAt] = useState(null);

      const load = useCallback(async () => {
        try {
          const response = await fetch(ENDPOINT, { headers: { accept: 'application/json' } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          setData(await response.json());
          setUpdatedAt(new Date());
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
        // Poll, plus refresh the moment the panel becomes visible again — a background
        // tab would otherwise show stale numbers.
        const timer = setInterval(run, REFRESH_MS);
        const onVisible = () => {
          if (document.visibilityState === 'visible') run();
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', run);
        return () => {
          alive = false;
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener('focus', run);
        };
      }, [load]);

      return { data, error, loading, updatedAt, reload: load };
    }

    function TokenGateIcon() {
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 20h16' }),
        h('path', { d: 'M7.5 20v-5' }),
        h('path', { d: 'M12 20V9' }),
        h('path', { d: 'M16.5 20v-8' }),
      );
    }

    function CostMatrix({ tokens, models, current, turns = 20 }) {
      const names = Object.keys(models ?? {});
      if (!names.length) return null;

      const rows = [];
      for (const name of names) {
        const spec = models[name];
        for (const window of ['off_peak', 'peak']) {
          const miss = spec.cache_miss?.[window] ?? 0;
          const hit = spec.cache_hit?.[window] ?? 0;
          const first = (tokens / 1e6) * miss;
          const resident = ((tokens * turns) / 1e6) * hit;
          rows.push({ label: spec.label ?? name, window, first, resident, total: first + resident });
        }
      }

      return h('table', { className: 'tgk-table' },
        h('thead', null, h('tr', null,
          h('th', null, '模型'),
          h('th', null, '时段'),
          h('th', { className: 'tgk-r' }, '首次读取'),
          h('th', { className: 'tgk-r' }, `携带 ${turns} 轮`),
          h('th', { className: 'tgk-r' }, '合计'),
        )),
        h('tbody', null, ...rows.map((row, index) =>
          h('tr', { key: `cm-${index}`, className: row.window === current ? 'on' : '' },
            h('td', null, row.label),
            h('td', null,
              row.window === 'peak' ? '高峰' : '空闲',
              row.window === current ? h('span', { className: 'tgk-badge ok', style: { marginLeft: 6 } }, '当前') : null),
            h('td', { className: 'tgk-r' }, money(row.first)),
            h('td', { className: 'tgk-r' }, money(row.resident)),
            h('td', { className: 'tgk-r' }, money(row.total)),
          ),
        )),
      );
    }

    function CostPanel({ data, tokens }) {
      const keys = Object.keys(data.models ?? {});
      const [model, setModel] = useState(keys[0]);
      const [windowChoice, setWindowChoice] = useState('auto');
      const [showMatrix, setShowMatrix] = useState(false);

      if (!keys.length) return null;

      const effective = windowChoice === 'auto' ? data.window : windowChoice;
      const spec = data.models[model] ?? {};
      const miss = spec.cache_miss?.[effective] ?? 0;
      const hit = spec.cache_hit?.[effective] ?? 0;
      const first = (tokens / 1e6) * miss;
      const resident = ((tokens * 20) / 1e6) * hit;
      const worst = (tokens / 1e6) * (spec.cache_miss?.peak ?? miss);

      const shortLabel = (name) =>
        String(data.models[name]?.label ?? name).replace(/^DeepSeek-/i, '').replace(/-\d{4}$/, '');

      const card = (label, value) =>
        h('div', { className: 'tgk-card tgk-kv' }, h('div', { className: 'k' }, label), h('div', { className: 'v' }, value));

      return h('div', null,
        h('div', { className: 'tgk-row', style: { marginTop: 0 } },
          h(Dropdown, {
            value: model,
            onChange: setModel,
            label: '模型',
            options: keys.map((key) => ({
              value: key,
              label: shortLabel(key),
              hint: (data.models[key]?.aliases ?? []).join(' / ') || undefined,
            })),
          }),
          h(Dropdown, {
            value: windowChoice,
            onChange: setWindowChoice,
            label: '时段',
            options: [
              { value: 'auto', label: `自动（当前${data.window === 'peak' ? '高峰' : '空闲'}）` },
              { value: 'off_peak', label: '空闲', hint: '半价' },
              { value: 'peak', label: '高峰', hint: '工作日 9–12 / 14–18' },
            ],
          }),
          h('span', { className: 'tgk-note', style: { marginTop: 0 } },
            `${spec.label ?? model} · ${effective === 'peak' ? '高峰时段' : '空闲时段'} · 未命中 ${miss}/M · 命中 ${hit}/M`),
        ),
        h('div', { className: 'tgk-grid', style: { marginTop: 10 } },
          card('首次读取（未命中）', money(first)),
          card('携带 20 轮（命中）', money(resident)),
          card('最坏情况（全程未命中）', money(worst)),
        ),
        h('div', { className: 'tgk-note' },
          h('a', {
            href: '#',
            onClick: (event) => {
              event.preventDefault();
              setShowMatrix((value) => !value);
            },
            style: { color: 'inherit', opacity: 0.8 },
          }, showMatrix ? '收起全部模型对照 ▴' : '查看全部模型 × 时段对照 ▾'),
        ),
        showMatrix
          ? h('div', { style: { marginTop: 8 } }, h(CostMatrix, { tokens, models: data.models, current: effective }))
          : null,
      );
    }

    function FileTable({ data }) {
      if (!data.by_file?.length) return h('div', { className: 'tgk-empty' }, '还没有记录。把文件拖到上面，或让模型读一次文件。');
      const total = data.all_time?.tokens ?? 0;
      return h(
        'table',
        { className: 'tgk-table' },
        h('thead', null, h('tr', null,
          h('th', null, '文件'),
          h('th', { className: 'tgk-r' }, 'token'),
          h('th', { className: 'tgk-r' }, '占比'),
          h('th', { className: 'tgk-r' }, '费用'),
          h('th', { className: 'tgk-r' }, '次数'),
        )),
        h('tbody', null, ...data.by_file.slice(0, 8).map((file, index) =>
          h('tr', { key: `f-${index}` },
            h('td', { className: 'trunc', title: file.path }, shortPath(file.path) || '(stdin)'),
            h('td', { className: 'tgk-r' }, num(file.tokens)),
            h('td', { className: 'tgk-r' }, `${pct(file.tokens, total)}%`),
            h('td', { className: 'tgk-r' }, money(file.cost)),
            h('td', { className: 'tgk-r' }, num(file.count)),
          ),
        )),
      );
    }

    function RecentTable({ data }) {
      if (!data.recent?.length) return h('div', { className: 'tgk-empty' }, '暂无记录。');
      return h(
        'table',
        { className: 'tgk-table' },
        h('thead', null, h('tr', null,
          h('th', null, '时间'),
          h('th', null, '类型'),
          h('th', null, '文件'),
          h('th', { className: 'tgk-r' }, 'token'),
          h('th', { className: 'tgk-r' }, '费用'),
          h('th', null, '裁定'),
        )),
        h('tbody', null, ...data.recent.slice(0, 10).map((entry, index) =>
          h('tr', { key: `r-${index}` },
            h('td', null, new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false })),
            h('td', null, entry.kind ?? '-'),
            h('td', { className: 'trunc', title: entry.path ?? '' }, shortPath(entry.path) || '(stdin)'),
            h('td', { className: 'tgk-r' }, num(entry.tokens)),
            h('td', { className: 'tgk-r' }, money(entry.cost)),
            h('td', null, h(Badge, { level: entry.verdict }, entry.verdict ?? '-')),
          ),
        )),
      );
    }

    function UploadResult({ result, models }) {
      if (result.kind === 'empty') {
        return h('div', { className: 'tgk-card', style: { marginTop: 12 } },
          h('div', { className: 'tgk-sub' }, shortPath(result.name ?? '文件')),
          h('div', { className: 'tgk-num', style: { fontSize: 28 } }, '0', h('span', { className: 'tgk-unit' }, 'tokens')),
          h('div', { className: 'tgk-note' }, result.estimate_note ?? '空文件：没有任何内容可读'),
        );
      }
      if (result.kind === 'binary' || result.kind === 'unknown') {
        return h('div', { className: 'tgk-card', style: { marginTop: 12 } },
          h('div', { className: 'tgk-sub' }, result.name),
          h('div', { style: { marginTop: 6 } }, '这种内容无法直接计数。'),
          h('div', { className: 'tgk-note' }, result.estimate_note ?? ''));
      }

      const isImage = result.kind === 'image';
      const isFile = result.kind === 'file';
      const isTimed = result.kind === 'audio' || result.kind === 'video';
      const ranges = result.plan?.ranges?.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join('、');
      const badge =
        result.confidence === 'exact' ? (isFile ? `精确 · ${result.took_ms}ms` : '精确')
        : result.confidence === 'estimated' ? `采样 ±${result.sample?.error_pct ?? 1}%${isFile ? ` · ${result.took_ms}ms` : ''}`
        : result.confidence === 'rough' ? '粗估'
        : '不可靠';

      let meta;
      if (isImage) meta = `${result.width}×${result.height} ${result.format}${result.tokens_capped ? ' · 已触顶' : ''}`;
      else if (isTimed) meta = `${result.duration_seconds} 秒 · ${result.container}${result.frames ? ` · ${result.frames} 帧` : ''}${result.asr_cost != null ? ` · ASR 约 ¥${Number(result.asr_cost).toFixed(3)}` : ''}`;
      else if (isFile) meta = `${result.size_human} · ${result.path}`;
      else meta = `${num(result.chars ?? 0)} 字符${result.format ? ` · ${result.format}` : ''}${result.lines ? ` · ${result.lines} 行` : ''}`;

      return h('div', { className: 'tgk-card', style: { marginTop: 12 } },
        h('div', { className: 'tgk-sub' }, shortPath(result.name ?? result.path ?? '文件')),
        h('div', { className: 'tgk-num', style: { fontSize: 32 } }, num(result.tokens), h('span', { className: 'tgk-unit' }, 'tokens')),
        h('div', { className: 'tgk-chips' },
          h('span', { className: 'tgk-chip' }, meta),
          h(Badge, { level: result.confidence === 'exact' ? 'ok' : result.confidence === 'rough' ? 'warn' : 'mute' }, badge),
          result.duplicates?.redundantRatio
            ? h('span', { className: 'tgk-chip' }, `重复 ${(result.duplicates.redundantRatio * 100).toFixed(0)}%`)
            : null,
        ),
        result.estimate_note ? h('div', { className: 'tgk-note' }, result.estimate_note) : null,
        !isImage && !isFile && !isTimed && ranges
          ? h('div', { className: 'tgk-note' }, `建议只读：行 ${ranges}（${num(result.plan.picked_tokens)} token，占 ${(result.plan.coverage * 100).toFixed(0)}%，省 ${num(result.plan.saved_tokens)}）`)
          : null,
        result.cost
          ? h(CostMatrix, { tokens: result.tokens, models, current: result.cost.window })
          : null,
      );
    }

    function Dropdown({ value, options, onChange, label }) {
      const [open, setOpen] = useState(false);
      const ref = useRef(null);
      const current = options.find((option) => option.value === value);

      useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
          if (ref.current && !ref.current.contains(event.target)) setOpen(false);
        };
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);

      return h('div', { className: 'tgk-dd', ref },
        h('button', {
          type: 'button',
          className: 'tgk-dd-btn',
          onClick: () => setOpen((value) => !value),
          'aria-haspopup': 'listbox',
          'aria-expanded': open,
        },
          label ? h('span', { className: 'tgk-dd-label' }, label) : null,
          h('span', { className: 'tgk-dd-value' }, current?.label ?? '—'),
          h('span', { className: 'tgk-dd-caret' }, '▾'),
        ),
        open
          ? h('div', { className: 'tgk-dd-list', role: 'listbox' },
              ...options.map((option) =>
                h('button', {
                  key: option.value,
                  type: 'button',
                  role: 'option',
                  'aria-selected': option.value === value,
                  className: `tgk-dd-item${option.value === value ? ' on' : ''}`,
                  onClick: () => {
                    onChange(option.value);
                    setOpen(false);
                  },
                },
                  h('span', { className: 'tgk-dd-item-label' }, option.label),
                  option.hint ? h('span', { className: 'tgk-dd-item-hint' }, option.hint) : null,
                ),
              ),
            )
          : null,
      );
    }

    function MeasureControls({ models }) {
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(null);
      const [error, setError] = useState(null);
      const [dragging, setDragging] = useState(false);
      const [path, setPath] = useState('');
      const [mode, setMode] = useState('auto');
      const inputRef = useRef(null);

      const send = useCallback(async (payload) => {
        setBusy(true);
        setError(null);
        try {
          const response = await fetch(MEASURE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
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

      const sendFile = useCallback(async (file) => {
        setBusy(true);
        setError(null);
        try {
          let body;
          if (file.size > STREAM_THRESHOLD) {
            // Stream the bytes: the renderer never holds the whole file.
            const response = await fetch(MEASURE_STREAM, {
              method: 'POST',
              headers: {
                'content-type': 'application/octet-stream',
                'x-tg-name': encodeURIComponent(file.name),
                'x-tg-mode': 'auto',
              },
              body: file,
            });
            body = await response.json();
            if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
          } else {
            const base64 = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]+;base64,/, ''));
              reader.onerror = () => reject(new Error('读取文件失败'));
              reader.readAsDataURL(file);
            });
            const response = await fetch(MEASURE, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ name: file.name, mime: file.type, base64 }),
            });
            body = await response.json();
            if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
          }
          setResult(body);
        } catch (cause) {
          setResult(null);
          setError(String(cause?.message ?? cause));
        } finally {
          setBusy(false);
        }
      }, []);

      return h('div', null,
        h('div', {
          className: `tgk-drop${dragging ? ' on' : ''}`,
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
            if (file) sendFile(file);
          },
        },
          h('input', {
            ref: inputRef,
            type: 'file',
            style: { display: 'none' },
            onChange: (event) => {
              const file = event.target.files?.[0];
              if (file) sendFile(file);
              event.target.value = '';
            },
          }),
          h('div', { className: 't' }, busy ? '正在测算…' : '拖一个文件进来，先看要花多少 token'),
          h('div', { className: 'd' }, '任意大小：≤16MB 直接上传，更大的走流式（不占内存，上限 2GB）· ≤8MB 精确，更大自动采样 · 文件不出本机'),
        ),

        h('div', { className: 'tgk-row' },
          h('input', {
            className: 'tgk-input',
            value: path,
            placeholder: '超大文件也可直接拖入；或粘本机路径（不经浏览器）：D:\\docs\\big.txt',
            onChange: (event) => setPath(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && path.trim()) send({ path: path.trim(), mode });
            },
          }),
          h(Dropdown, {
            value: mode,
            onChange: setMode,
            label: '模式',
            options: [
              { value: 'auto', label: '自动', hint: '≤8MB 精确 / 更大采样' },
              { value: 'exact', label: '强制精确', hint: '慢' },
              { value: 'sample', label: '强制采样', hint: '快' },
            ],
          }),
          h('button', {
            className: 'tgk-btn',
            disabled: busy || !path.trim(),
            onClick: () => send({ path: path.trim(), mode }),
          }, busy ? '…' : '测量'),
        ),

        error ? h('div', { className: 'tgk-err' }, `测算失败：${error}`) : null,
        result ? h(UploadResult, { result, models }) : null,
      );
    }

    function Thresholds({ data, onSaved }) {
      const profileKey = data.limits_active_profile ?? 'default';
      const active = data.limits?.[profileKey] ?? { warn_tokens: 20000, block_tokens: 200000 };
      const [warn, setWarn] = useState(active.warn_tokens);
      const [block, setBlock] = useState(active.block_tokens);
      const [costWarn, setCostWarn] = useState(active.cost_warn ?? '');
      const [costBlock, setCostBlock] = useState(active.cost_block ?? '');
      const [busy, setBusy] = useState(false);
      const [message, setMessage] = useState(null);

      useEffect(() => {
        setWarn(active.warn_tokens);
        setBlock(active.block_tokens);
        setCostWarn(active.cost_warn ?? '');
        setCostBlock(active.cost_block ?? '');
      }, [active.warn_tokens, active.block_tokens, active.cost_warn, active.cost_block]);

      const save = useCallback(async () => {
        setBusy(true);
        setMessage(null);
        try {
          const response = await fetch('/plugins/dsh-token-gate/api/limits', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              profile: profileKey,
              warn_tokens: Number(warn),
              block_tokens: Number(block),
              cost_warn: costWarn === '' ? null : Number(costWarn),
              cost_block: costBlock === '' ? null : Number(costBlock),
            }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
          setMessage('已保存，下一次读取立即生效');
          onSaved?.();
        } catch (cause) {
          setMessage(`保存失败：${cause?.message ?? cause}`);
        } finally {
          setBusy(false);
        }
      }, [warn, block, costWarn, costBlock, profileKey, onSaved]);

      const source =
        data.limits_source === 'user' ? '用户自定义' : data.limits_source === 'package' ? '包内默认' : '内置默认';
      const numberInput = (value, onChange, extra = {}) =>
        h('input', {
          className: 'tgk-input',
          type: 'number',
          min: 0,
          value,
          style: { maxWidth: 130, flex: '0 0 auto' },
          onChange: (event) => onChange(event.target.value),
          ...extra,
        });

      return h('details', { className: 'tgk-details', style: { marginTop: 18 } },
        h('summary', null, `阈值设置（当前：${source}）`),

        h('div', { className: 'tgk-row' },
          h('span', { className: 'tgk-note', style: { marginTop: 0, minWidth: 46 } }, 'token'),
          h('span', { className: 'tgk-note', style: { marginTop: 0 } }, '预警线'),
          numberInput(warn, setWarn, { step: 1000 }),
          h('span', { className: 'tgk-note', style: { marginTop: 0 } }, '硬阈值'),
          numberInput(block, setBlock, { step: 1000 }),
          h('span', { className: 'tgk-note', style: { marginTop: 0 } }, 'token'),
        ),

        h('div', { className: 'tgk-row' },
          h('span', { className: 'tgk-note', style: { marginTop: 0, minWidth: 46 } }, '花费'),
          h('span', { className: 'tgk-note', style: { marginTop: 0 } }, '预警线 ¥'),
          numberInput(costWarn, setCostWarn, { step: 0.01, placeholder: '不启用' }),
          h('span', { className: 'tgk-note', style: { marginTop: 0 } }, '硬阈值 ¥'),
          numberInput(costBlock, setCostBlock, { step: 0.1, placeholder: '不启用' }),
          h('button', { className: 'tgk-btn', disabled: busy, onClick: save }, busy ? '保存中…' : '保存'),
        ),

        h('div', { className: 'tgk-note' },
          '任一条越线都会触发：token 看整份文件的 token 数，花费看「首次读取」的预估金额（按当前模型与时段）。花费留空表示只看 token。'),
        (() => {
          const models = data.models ?? {};
          const windowKey = data.window ?? 'off_peak';
          const rows = Object.entries(models).map(([key, spec]) => {
            const miss = spec.cache_miss?.[windowKey];
            const warnEq = miss && costWarn !== '' ? Math.round((Number(costWarn) * 1e6) / miss) : null;
            const blockEq = miss && costBlock !== '' ? Math.round((Number(costBlock) * 1e6) / miss) : null;
            return {
              label: spec.label ?? key,
              warnEq,
              blockEq,
              warnBinding: warnEq == null ? 'token' : warnEq < Number(warn) ? '花费' : 'token',
              blockBinding: blockEq == null ? 'token' : blockEq < Number(block) ? '花费' : 'token',
            };
          });
          if (!rows.length) return null;
          const fmtTok = (value) => (value == null ? '—' : `${value.toLocaleString('en-US')} tok`);
          return h('div', { style: { marginTop: 10 } },
            h('div', { className: 'tgk-note', style: { marginBottom: 4 } },
              `按当前时段（${windowKey === 'peak' ? '高峰' : '空闲'}）把花费阈值换算成 token：`),
            h('table', { className: 'tgk-table' },
              h('thead', null, h('tr', null,
                h('th', null, '模型'),
                h('th', { className: 'tgk-r' }, '花费预警 ≈'),
                h('th', { className: 'tgk-r' }, '花费硬阈 ≈'),
                h('th', null, '实际先触发'),
              )),
              h('tbody', null, ...rows.map((row, index) =>
                h('tr', { key: `eq-${index}` },
                  h('td', null, row.label),
                  h('td', { className: 'tgk-r' }, fmtTok(row.warnEq)),
                  h('td', { className: 'tgk-r' }, fmtTok(row.blockEq)),
                  h('td', null, `预警：${row.warnBinding} · 拦截：${row.blockBinding}`),
                ),
              )),
            ),
            h('div', { className: 'tgk-note' }, '两者是「或」关系：谁先越线谁生效，不会叠加也不会互相覆盖。'),
          );
        })(),
        message
          ? h('div', { className: message.startsWith('已保存') ? 'tgk-note' : 'tgk-err' }, message)
          : null,
      );
    }

    function Notes({ data }) {
      const update = data.update;
      const tokenizerLine = data.tokenizer?.ready
        ? `本地词表已就绪${data.tokenizer.sha256_ok ? '（SHA-256 校验通过）' : '（校验失败，建议 tokengate tokenizer --force）'}`
        : '本地词表未就绪';
      const upstreamLine = update
        ? update.ok
          ? update.changed
            ? `官方归档已变化（${num(update.remote_archive_bytes)} vs 基线 ${num(update.local_archive_bytes)} 字节）：升级插件，或用 --tokenizer 指向你核对过的新文件`
            : `与官方一致（${num(update.local_archive_bytes)} 字节）`
          : `本次未能检查（${update.error}），离线时属正常`
        : '尚未检查';

      const groups = [
        {
          title: '计数是怎么来的',
          rows: [
            ['token 数字', '用 DeepSeek 官方 tokenizer 在本地算，不联网。已与 API 返回的 usage.prompt_tokens 做过 26 类样本比对（中英文、代码、表格、emoji、base64、零宽字符等），逐条误差 0.00%。'],
            ['为什么仍是下界', '真实请求还包含 system prompt、工具 schema、消息包装，这些本地看不到。所以"文件本身"的钱算得准，"整次请求"只会更贵，不会更便宜。'],
            ['置信度标签', '精确 = 词表实测；采样 ±1% = 超过 8MB 时按 32 个窗口外推；粗估 = 音视频按时长与语速推算；不可靠 = PDF 抽不出可信文本。'],
          ],
        },
        {
          title: '两个阈值怎么配合',
          rows: [
            ['token 阈值', '按整份文件的 token 数判断：超过预警线弹确认框，超过硬阈值直接拒绝。'],
            ['花费阈值', '按"首次读取"的预估金额判断（用当前会话的模型 + 当前时段的价格）。留空或填 0 表示不启用，只看 token。'],
            ['两者关系', '是「或」关系：谁先越线谁生效，不叠加也不互相覆盖。阈值设置里的换算表会直接告诉你"哪条先触发"。'],
            ['读完之后还要继续花钱', '内容一旦进入上下文，之后每一轮对话都会重新计费（按缓存命中价，约为未命中的 1/50）。读取前弹窗里的"携带 20 轮"就是这笔常驻成本。'],
          ],
        },
        {
          title: '价格与时段',
          rows: [
            ['峰谷', `北京时间工作日 9–12、14–18 为高峰（双倍价），其余时段半价。当前：${data.window === 'peak' ? '高峰' : '空闲'}。法定调休需要在价格表的 holidays 里手工维护。`],
            ['缓存', '同一前缀再次出现按命中价计费。命不命中由服务端决定，本地只能给区间，估不出精确账单。'],
            ['价格时效', data.price_updated_at ? `价格表更新于 ${data.price_updated_at}${data.price_stale_warning ? '，已过期，请核对官方价格页' : ''}。` : '价格表日期未知。'],
            ['货币', '包内价格是 DeepSeek 官方的人民币报价。如果走 OpenRouter 等第三方网关（美元、可能加价），把 prices.json 的 currency 改成 USD 并换成网关报价即可。'],
          ],
        },
        {
          title: '格式与大小上限',
          rows: [
            ['上传', '≤16MB 直接上传；更大的文件由浏览器以字节流发送，宿主流式落盘再测量，上限 2GB——整个过程渲染进程不持有整个文件。'],
            ['图片 / 音视频', '图片按官方缩放规则估算（≈1300×1300、单张上限 1024），可能有 ±10~30% 偏差；音频按 3 字/秒估转写量；视频帧数取决于实际抽帧。'],
            ['文档', 'docx / pptx / xlsx / epub 与带文本层的 PDF 可精确提取；扫描版 PDF 与嵌入 CID 字体的 PDF 明确标"不可靠"，需走官方 OCR。'],
            ['路径模式', '本机已有文件用路径测量是零拷贝，可强制精确；精确模式上限 512MB，超过请改用采样或先分段。'],
          ],
        },
        {
          title: '数据与版本',
          rows: [
            ['隐私', '所有测量都在本机完成，文件内容不出机器。账本（记录了读过什么、多少 token、多少钱）存在用户数据目录，超过 8MB 自动轮转，只保留最近 20,000 条。'],
            ['词表与模型换代', `${tokenizerLine}；${upstreamLine}。模型换代通常伴随新词表，用 tokengate check-update 能发现，升级插件后重跑 tokengate calibrate --extended 复核。`],
            ['模型别名', '官方文档里 deepseek-v4-flash、deepseek-v4-flash-vision-exp 等旧名仍可调用，按 Flash 价格计费；插件会自动把会话里的模型名映射到对应价格。'],
            ['自检命令', 'tokengate tokenizer --force（重下并校验词表）· tokengate calibrate --extended（26 样本回归）· tokengate limits（看/改阈值）'],
          ],
        },
      ];

      return h('details', { className: 'tgk-details' },
        h('summary', null, '注意事项与精度说明'),
        ...groups.map((group, groupIndex) =>
          h('div', { key: `g-${groupIndex}`, style: { marginTop: groupIndex === 0 ? 10 : 16 } },
            h('div', { className: 'tgk-note', style: { fontWeight: 650, opacity: 0.72, marginBottom: 6 } }, group.title),
            h('div', { className: 'tgk-notes' },
              ...group.rows.map(([label, text], index) =>
                h('div', { key: `r-${groupIndex}-${index}`, className: 'tgk-note-row' },
                  h('span', null, label),
                  h('span', null, text)),
              ),
            ),
          ),
        ),
      );
    }

    function TokenGatePanel() {
      const { data, error, loading, updatedAt, reload } = useSummary();

      if (loading) {
        return h('div', { className: 'tgk-root' },
          h('style', null, CSS),
          h('div', { className: 'tgk-skel', style: { height: 20, width: 180 } }),
          h('div', { className: 'tgk-skel', style: { height: 120, marginTop: 18 } }),
          h('div', { className: 'tgk-skel', style: { height: 60, marginTop: 14 } }),
        );
      }
      if (error) {
        return h('div', { className: 'tgk-root' },
          h('style', null, CSS),
          h('div', { className: 'tgk-err' }, `读取统计失败：${error}`),
          h('div', { className: 'tgk-sub' }, '插件可能刚重启，稍后点「刷新」重试。'),
        );
      }
      if (!data) return h('div', { className: 'tgk-root' }, h('style', null, CSS), h('div', { className: 'tgk-sub' }, '暂无数据。'));

      const last = data.last;
      const tokens = last?.tokens ?? 0;
      const context = data.context ?? 0;
      const usage = context ? Math.min(100, (tokens / context) * 100) : 0;

      return h('div', { className: 'tgk-root' },
        h('style', null, CSS),

        h('div', { className: 'tgk-head' },
          h('div', null,
            h('h1', { className: 'tgk-title' }, 'Token 测量预警'),
            h('div', { className: 'tgk-sub' }, `读之前先算清楚 · 价格表 ${data.price_updated_at ?? '?'} · ${data.window === 'peak' ? '高峰时段' : '空闲时段'} · 最后更新 ${updatedAt ? updatedAt.toLocaleTimeString('zh-CN', { hour12: false }) : '—'}（每 15 秒自动刷新）`),
          ),
          h('button', { className: 'tgk-btn', onClick: reload, title: '重新读取本地账本' }, '刷新'),
        ),

        h('div', { className: 'tgk-card tgk-hero' },
          h('div', { className: 'tgk-sub' }, last ? `最近一次测量 · ${shortPath(last.path)}` : '最近一次测量'),
          h('div', { className: 'tgk-num' }, last ? num(tokens) : '—', h('span', { className: 'tgk-unit' }, 'tokens')),
          h('div', { className: 'tgk-chips' },
            h('span', { className: 'tgk-chip' }, `字符 ${num(last?.chars ?? 0)}`),
            h('span', { className: 'tgk-chip' }, `约 ${(last?.tok_per_char ?? 0).toFixed(2)} 字符 / token`),
            context ? h('span', { className: 'tgk-chip' }, `占上下文 ${pct(tokens, context)}%`) : null,
            context ? h('span', { className: 'tgk-chip' }, `≈ ${(tokens / context).toFixed(3)} 个上下文`) : null,
            last?.verdict ? h(Badge, { level: last.verdict }, last.verdict) : null,
          ),
          context
            ? h('div', { className: 'tgk-bar' }, h('i', { style: { width: `${usage}%` } }))
            : null,
        ),

        h(MeasureControls, { models: data.models }),

        h('div', { className: 'tgk-sec' },
          h('h3', null, '费用估算'),
          h(CostPanel, { data, tokens }),
        ),

        h('div', { className: 'tgk-sec' },
          h('h3', null, '今日'),
          h('div', { className: 'tgk-grid' },
            h('div', { className: 'tgk-card tgk-kv' }, h('div', { className: 'k' }, 'token'), h('div', { className: 'v' }, num(data.today.tokens))),
            h('div', { className: 'tgk-card tgk-kv' }, h('div', { className: 'k' }, '费用'), h('div', { className: 'v' }, money(data.today.cost))),
            h('div', { className: 'tgk-card tgk-kv' },
              h('div', { className: 'k' }, '放行 / 预警 / 拦截'),
              h('div', { className: 'v' }, `${data.today.verdicts.allow}/${data.today.verdicts.warn}/${data.today.verdicts.block}`)),
            h('div', { className: 'tgk-card tgk-kv' }, h('div', { className: 'k' }, '累计费用'), h('div', { className: 'v' }, money(data.all_time.cost))),
          ),
        ),

        h('div', { className: 'tgk-sec' }, h('h3', null, '最贵的文件'), h(FileTable, { data })),
        h('div', { className: 'tgk-sec' }, h('h3', null, '最近记录'), h(RecentTable, { data })),

        data.update?.ok && data.update.changed
          ? h('div', { className: 'tgk-banner' },
              '⚠ 官方词表已更新：本地基线 ', num(data.update.local_archive_bytes),
              ' 字节，当前上游 ', num(data.update.remote_archive_bytes),
              ' 字节。请升级本插件，或用 --tokenizer 指向你核对过的新文件；升级前计数可能与线上不一致。')
          : null,

        h(Thresholds, { data, onSaved: reload }),

        h(Notes, { data }),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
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
