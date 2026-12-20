/** 大屏样式作用域的静态回归锁（views/screen/screen.scss）。
 *
 * 大屏与主应用同住一个 SPA，样式是双向都会漏的：
 * 1. 大屏的规则不挂在 .kk-screen 下——同标签页「返回系统」后本样式仍驻留，会去改
 *    主应用的同名元素；
 * 2. 大屏的类名与全局词汇同名——全局规则（src/style/*.scss 与各页面未加 scoped 的
 *    <style>）会落进大屏。实测 .kk-band 撞上 kk.scss 的 flex 居中：选中横带六块被
 *    垂直居中、24h 趋势图容器 0 高，typecheck / vitest / lint 当时全绿，只有真浏览器
 *    里看得见。
 *
 * 两条都只读源文件断言，不渲染、不依赖执行顺序。源文件用 node:fs 直读而不是
 * import.meta.glob + ?raw：vitest 对 .scss 的 glob 导入返回空串（实测），空串会让
 * 下面每条断言都平凡成立——所以另加非空转断言，读不到内容必须红。 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "..");

const toPosix = (p: string) => p.split(sep).join("/");

/** 目录下指定扩展名的全部文件；skip 按相对 src 的路径整支剪掉 */
function walk(
  dir: string,
  exts: string[],
  skip: (rel: string) => boolean = () => false
): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (skip(toPosix(relative(src, full)))) continue;
    if (statSync(full).isDirectory()) out.push(...walk(full, exts, skip));
    else if (exts.some(ext => name.endsWith(ext))) out.push(full);
  }
  return out;
}

const read = (p: string) => readFileSync(p, "utf8");

const screenScss = read(join(here, "screen.scss"));

/** 大屏自己的模板与样式：[相对路径, 源文件] */
const screenSource = walk(here, [".vue", ".scss", ".tsx"]).map(
  p => [toPosix(relative(here, p)), read(p)] as const
);

/** 全局词汇的来源：src/style 下的 scss + 各页面 .vue 里没加 scoped 的 <style> 块
 *  （大屏自己的文件不算——index.vue 的 <style src> 块本来就没加 scoped） */
const globalCss = [
  ...walk(join(src, "style"), [".scss"]).map(read),
  ...walk(src, [".vue"], rel => rel.startsWith("views/screen/")).map(raw =>
    Array.from(raw.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style>/g))
      .filter(m => !m[1].includes("scoped"))
      .map(m => m[2])
      .join("\n")
  )
].join("\n");

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** 全局样式里定义过的 kk-* 类名 */
function globalClasses(): Set<string> {
  return new Set(
    Array.from(stripComments(globalCss).matchAll(/\.kk-[\w-]+/g), m =>
      m[0].slice(1)
    )
  );
}

/** 大屏模板与样式里出现过的 kk-* 类名 → 出处（含只在模板里用、本地没定义的） */
function screenClasses(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [path, raw] of screenSource) {
    for (const m of stripComments(raw).matchAll(
      /(?<![-\w])kk-[A-Za-z][\w-]*/g
    )) {
      const where = out.get(m[0]) ?? new Set<string>();
      where.add(path);
      out.set(m[0], where);
    }
  }
  return out;
}

describe("screen.scss 作用域", () => {
  it("窗口态允许纵向滚动铺满宽度，全屏态保持整屏不滚动", () => {
    expect(screenScss).toMatch(/overflow:\s*hidden/);
    expect(screenScss).toMatch(
      /&--windowed\s*\{[\s\S]*?overflow:\s*hidden\s+auto/
    );
  });

  it("窗口态滚动条槽位恒定占位，断开 clientWidth↔scale 的 ResizeObserver 反馈环", () => {
    // 舞台缩放由 useElementSize 量到的 clientWidth 驱动（utils/scale.ts）。
    // 若滚动条随内容高度出现/消失，clientWidth 跳变一个滚动条宽度 → scale 变 →
    // 舞台高度变 → 滚动条再变，逐帧抖动。实测 462 帧两档 scale 反复横跳。
    // stable 让槽位始终计入 clientWidth，反馈环断开；必须紧跟在 windowed 规则内。
    const windowed = screenScss.match(/&--windowed\s*\{([\s\S]*?)\n  \}/);
    expect(windowed).not.toBeNull();
    expect(windowed![1]).toMatch(/scrollbar-gutter:\s*stable/);
  });

  it("源文件确实读到了（否则下面两条断言平凡成立）", () => {
    expect(screenScss).toContain("--sc-bg:");
    expect(screenSource.length).toBeGreaterThan(10);
    // 空态与横带是撞过名的那两个，必须在扫描范围内
    const names = [...screenClasses().keys()];
    expect(names).toContain("kk-blank");
    expect(names).toContain("kk-hband");
    // 全局词汇至少要认出撞过的那三个，否则「不撞名」只是没看见
    const defined = globalClasses();
    for (const name of ["kk-band", "kk-empty", "kk-main"]) {
      expect(defined.has(name), `全局词汇应含 ${name}`).toBe(true);
    }
  });

  it("顶层选择器一律挂在 .kk-screen 下，没有裸露的类或元素选择器", () => {
    const bare = screenScss
      .split(/\r?\n/)
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => /^[.#*[:a-z]/.test(line))
      .filter(
        ([, line]) =>
          !line.startsWith("@") && !/^\.kk-screen(?![a-z])/i.test(line)
      )
      .map(([no, line]) => `${no}: ${line}`);
    expect(bare).toEqual([]);
  });

  it("大屏用到的类名不与全局词汇同名（否则全局规则漏进大屏）", () => {
    const defined = globalClasses();
    const hit = [...screenClasses()]
      .filter(([name]) => defined.has(name))
      .map(([name, where]) => `${name}（${[...where].join(", ")}）`);
    expect(hit).toEqual([]);
  });
});
