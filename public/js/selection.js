// 多行选择（段落练习）：纯逻辑模块，无 DOM、无持久化（换歌时由 main.js 清空）。
// 行 id 来自 song.lines[].id；排序语义由调用方（拿到 song 行序）负责。

const sel = new Set();
const changeListeners = new Set();
const modeListeners = new Set();
let active = false;

function emitChange() {
  const ids = [...sel];
  changeListeners.forEach((fn) => { try { fn(ids); } catch (e) { console.error(e); } });
}
function emitMode() {
  modeListeners.forEach((fn) => { try { fn(active); } catch (e) { console.error(e); } });
}

export const selection = {
  /** 多行选择模式是否开启（M 键 / 按钮切换） */
  isActive: () => active,
  /** 切换模式；关闭时清空选区 */
  setActive(on) {
    on = !!on;
    if (active === on) return active;
    active = on;
    if (!on) selection.clear();
    emitMode();
    return active;
  },
  /** 切换某行的选中态 */
  toggle(id) {
    if (sel.has(id)) sel.delete(id); else sel.add(id);
    emitChange();
    return sel.has(id);
  },
  /** 从 a 到 b 的区间全部选中（按 allIds 的行序，顺序无关） */
  addRange(a, b, allIds) {
    const ia = allIds.indexOf(a);
    const ib = allIds.indexOf(b);
    if (ia >= 0 && ib >= 0) {
      const lo = Math.min(ia, ib), hi = Math.max(ia, ib);
      for (let i = lo; i <= hi; i++) sel.add(allIds[i]);
    }
    emitChange();
  },
  /** 清空选区 */
  clear() {
    if (!sel.size) return;
    sel.clear();
    emitChange();
  },
  /** 已选行 id（点击顺序） */
  get: () => [...sel],
  size: () => sel.size,
  has: (id) => sel.has(id),
  /** 订阅选区变化，返回取消函数 */
  onChange(fn) { changeListeners.add(fn); return () => changeListeners.delete(fn); },
  /** 订阅模式开关，返回取消函数 */
  onMode(fn) { modeListeners.add(fn); return () => modeListeners.delete(fn); },
};
