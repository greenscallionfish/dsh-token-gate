/**
 * token-gate 的加载健壮性回归：注册期异常不得逃逸成宿主加载失败。
 *
 * 背景：DSH 0.7.0 那次事故（读未注入服务 → 宿主起不来）说明 apply() 抛错代价极高。
 * 这里模拟新版 DSH 的几种敌对上下文，要求 apply() 一律不抛错。
 *
 *   node tools/apply-guards.mjs
 */
const results = [];
const check = (label, ok, detail = "") => results.push({ label, ok, detail: ok ? "" : String(detail) });

const mod = await import("../index.js");

const baseLogger = { info() {}, warn() {}, error() {} };

// 1) ctx.on 抛错（例如事件名被改）
{
  const ctx = {
    logger: baseLogger,
    inject(_deps, cb) {
      cb(ctx);
    },
    on() {
      throw new Error("cannot listen to unknown event 'tools/pre-execute'");
    },
    effect(fn) {
      fn();
      return () => {};
    },
    tools: { register: () => () => {} },
    webServer: { register: () => () => {} },
  };
  let error = null;
  try {
    mod.apply(ctx, {});
  } catch (e) {
    error = e;
  }
  check("ctx.on 抛错时 apply 不抛", error === null, error?.message);
}

// 2) ctx.inject 抛错（webServer 服务消失）
{
  const ctx = {
    logger: baseLogger,
    inject() {
      throw new Error('cannot inject "webServer"');
    },
    on: () => () => {},
    effect(fn) {
      fn();
      return () => {};
    },
    tools: { register: () => () => {} },
  };
  let error = null;
  try {
    mod.apply(ctx, {});
  } catch (e) {
    error = e;
  }
  check("ctx.inject 抛错时 apply 不抛", error === null, error?.message);
}

// 3) tools.register 抛错
{
  const ctx = {
    logger: baseLogger,
    inject() {},
    on: () => () => {},
    effect(fn) {
      fn();
      return () => {};
    },
    tools: {
      register() {
        throw new Error("tools.register signature changed");
      },
    },
  };
  let error = null;
  try {
    mod.apply(ctx, {});
  } catch (e) {
    error = e;
  }
  check("tools.register 抛错时 apply 不抛", error === null, error?.message);
}

// 4) 连 logger 都没有
{
  const ctx = {
    inject() {
      throw new Error("no webServer");
    },
    on() {
      throw new Error("no events");
    },
    effect() {},
  };
  let error = null;
  try {
    mod.apply(ctx, {});
  } catch (e) {
    error = e;
  }
  check("无 logger 且注册全失败时 apply 不抛", error === null, error?.message);
}

// 5) 声明层面：不硬依赖任何服务，否则服务改名会让插件整体失活
{
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../index.js", import.meta.url), "utf8");
  const inject = /export const inject\s*=\s*(\[[^\]]*\])/.exec(source)?.[1] ?? "(缺失)";
  check("inject 为空（不硬依赖 tools/webServer）", inject === "[]", inject);
  check("tools 走受保护读取", source.includes("service(ctx, 'tools')?.register?"));
  check("不再直接访问 ctx.tools", !/ctx\.tools\b/.test(source));
}

const passed = results.filter((r) => r.ok).length;
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.detail ? `  (${r.detail})` : ""}`);
console.log(`\n${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
