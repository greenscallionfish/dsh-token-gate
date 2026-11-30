// Browser module for the token-gate chip.
//
// Loaded by the DSH Web client module loader: the factory registers one React
// component into the composer dock. Clicking the chip expands an inline panel with
// today's tokens/cost, the most expensive files, and recent gate decisions — all read
// from the plugin's own local endpoint (same origin, loopback only).
//
// Conventions from the harness UI rules: theme tokens only, no DOM outside the
// component, timers cleaned up in the effect, no imports of Harness Client packages.

window.__ModuleLoader__.load({
  id: 'dsh-token-gate',

  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const ENDPOINT = '/plugins/dsh-token-gate/api/summary';
    const REFRESH_MS = 15000;

    const money = (value) => {
      if (!Number.isFinite(value)) return '-';
      if (value === 0) return '¥0';
      if (value < 0.0001) return '<¥0.0001';
      if (value < 0.01) return `¥${Number(value.toPrecision(2))}`;
      if (value < 1) return `¥${value.toFixed(3)}`;
      return `¥${value.toFixed(2)}`;
    };

    const count = (value) => (Number.isFinite(value) ? value.toLocaleString('en-US') : '-');

    const truncate = (text, max) => {
      const value = String(text ?? '');
      return value.length > max ? `${value.slice(0, max - 1)}…` : value;
    };

    const styles = {
      wrap: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, width: '100%' },
      chip: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 10px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
        background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.08))',
        color: 'var(--dsw-alias-text-primary, inherit)',
        font: 'inherit',
        fontSize: 12,
        lineHeight: 1.4,
        cursor: 'pointer',
      },
      dot: (level) => ({
        width: 7,
        height: 7,
        borderRadius: '50%',
        background:
          level === 'block'
            ? '#e5484d'
            : level === 'warn'
              ? '#f2a900'
              : 'var(--dsw-alias-success, #30a46c)',
        flex: '0 0 auto',
      }),
      panel: {
        width: '100%',
        maxWidth: 560,
        border: '1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,0.35))',
        borderRadius: 10,
        padding: '10px 12px',
        background: 'var(--dsw-alias-bg-secondary, rgba(128,128,128,0.06))',
        color: 'var(--dsw-alias-text-primary, inherit)',
        fontSize: 12,
        lineHeight: 1.6,
      },
      row: { display: 'flex', justifyContent: 'space-between', gap: 12 },
      muted: { opacity: 0.65 },
      table: { width: '100%', borderCollapse: 'collapse', marginTop: 6 },
      th: { textAlign: 'left', fontWeight: 600, opacity: 0.6, padding: '2px 4px', fontSize: 11 },
      td: { padding: '2px 4px', verticalAlign: 'top' },
      num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
      section: { marginTop: 8 },
    };

    function StatRow({ label, value, hint }) {
      return h(
        'div',
        { style: styles.row },
        h('span', { style: styles.muted }, label),
        h(
          'span',
          { style: { fontVariantNumeric: 'tabular-nums' }, title: hint ?? undefined },
          value,
        ),
      );
    }

    function Panel({ data, onRefresh }) {
      const today = data.today;
      const all = data.all_time;
      const verdictTotal = today.verdicts
        ? today.verdicts.allow + today.verdicts.warn + today.verdicts.block
        : 0;

      return h(
        'div',
        { style: styles.panel },
        h(
          'div',
          { style: styles.row },
          h('strong', null, 'token-gate · 今日用量'),
          h(
            'button',
            {
              onClick: onRefresh,
              style: { ...styles.chip, padding: '1px 8px', fontSize: 11 },
              title: '重新读取本地账本',
            },
            '刷新',
          ),
        ),
        h(StatRow, { label: '今日 token', value: count(today.tokens) }),
        h(StatRow, { label: '今日费用', value: money(today.cost), hint: `价格窗口：${data.window === 'peak' ? '高峰' : '空闲'}` }),
        h(StatRow, {
          label: '今日裁定',
          value: `${today.verdicts.allow} 放行 / ${today.verdicts.warn} 预警 / ${today.verdicts.block} 拦截`,
        }),
        h(StatRow, { label: '累计', value: `${count(all.tokens)} tok · ${money(all.cost)}` }),

        data.by_file?.length
          ? h(
              'div',
              { style: styles.section },
              h('div', { style: styles.muted }, '最贵的文件'),
              h(
                'table',
                { style: styles.table },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { style: styles.th }, '文件'),
                    h('th', { style: { ...styles.th, ...styles.num } }, 'token'),
                    h('th', { style: { ...styles.th, ...styles.num } }, '费用'),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  data.by_file.slice(0, 4).map((file, index) =>
                    h(
                      'tr',
                      { key: `file-${index}` },
                      h('td', { style: styles.td, title: file.path }, truncate(file.path, 42)),
                      h('td', { style: { ...styles.td, ...styles.num } }, count(file.tokens)),
                      h('td', { style: { ...styles.td, ...styles.num } }, money(file.cost)),
                    ),
                  ),
                ),
              ),
            )
          : null,

        data.recent?.length
          ? h(
              'div',
              { style: styles.section },
              h('div', { style: styles.muted }, '最近'),
              ...data.recent.slice(0, 4).map((entry, index) =>
                h(
                  'div',
                  { key: `recent-${index}`, style: styles.row },
                  h(
                    'span',
                    { title: entry.path ?? undefined },
                    `${entry.verdict ?? '-'} · ${truncate(entry.path ?? '(stdin)', 30)}`,
                  ),
                  h('span', { style: styles.num }, `${count(entry.tokens)} tok`),
                ),
              ),
            )
          : null,

        h(
          'div',
          { style: { ...styles.section, ...styles.muted } },
          `价格表 ${data.price_updated_at ?? '?'} · tokenizer ${data.tokenizer.ready ? (data.tokenizer.sha256_ok ? '已校验' : '校验失败') : '未就绪'}${data.price_stale_warning ? ' · 价格表已过期' : ''}`,
        ),
      );
    }

    function TokenGateChip() {
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [open, setOpen] = useState(false);

      const load = useCallback(async () => {
        try {
          const response = await fetch(ENDPOINT, { headers: { accept: 'application/json' } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          setData(await response.json());
          setError(null);
        } catch (cause) {
          setError(String(cause?.message ?? cause));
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

      const level =
        data?.today?.verdicts?.block > 0 ? 'block' : data?.today?.verdicts?.warn > 0 ? 'warn' : 'allow';
      const label = error
        ? 'token 统计不可用'
        : data
          ? `今日 ${count(data.today.tokens)} tok · ${money(data.today.cost)}`
          : 'token 统计加载中…';

      return h(
        'div',
        { style: styles.wrap },
        h(
          'button',
          {
            style: styles.chip,
            onClick: () => setOpen((value) => !value),
            title: error ?? '点击查看 token 用量明细',
            'aria-expanded': open,
          },
          h('span', { style: styles.dot(level) }),
          h('span', null, label),
          h('span', { style: { opacity: 0.6 } }, open ? '▾' : '▴'),
        ),
        open ? (error ? h('div', { style: styles.panel }, `读取失败：${error}`) : data ? h(Panel, { data, onRefresh: load }) : null) : null,
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'token-gate-chip', order: 90 },
            TokenGateChip,
          ),
        );
      },
    };
  },
});
