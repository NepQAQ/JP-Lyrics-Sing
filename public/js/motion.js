// 动效开关（设置项 motion）与系统「减弱动态效果」的唯一判定入口。
// 纯函数、不触碰 DOM，便于单测；CSS 侧的兜底见 css/app-polish.css 末尾的
// 「prefers-reduced-motion: reduce / .motion-off」统一区块。

/** 关闭动效时挂在 <html> 上的 class（与 reduced-motion 走同一条静态路径）。 */
export const MOTION_OFF_CLASS = 'motion-off';

/** 卡片翻面时长（ms），需与 css/card-swipe.css 里 .pr-inner 的 transition 保持一致。 */
export const FLIP_MS = 600;

/**
 * 是否处于系统「减弱动态效果」。
 * @param {Function} [matchMedia] 可注入的 matchMedia（测试用），默认取 window.matchMedia
 */
export function prefersReducedMotion(matchMedia) {
  const mm = typeof matchMedia === 'function'
    ? matchMedia
    : (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null);
  if (!mm) return false;
  try {
    const mq = mm('(prefers-reduced-motion: reduce)');
    return !!(mq && mq.matches);
  } catch {
    return false;
  }
}

/** 动效是否应当播放：设置里开着，且系统没要求减弱。 */
export function motionEnabled({ setting = true, reduce = false } = {}) {
  return setting !== false && !reduce;
}

/** 把时长按动效开关换算成实际等待时间（关闭动效时立即完成）。 */
export function motionDelay(ms, { setting = true, reduce = false } = {}) {
  return motionEnabled({ setting, reduce }) ? Math.max(0, Number(ms) || 0) : 0;
}

/** 在 <html> 上同步 .motion-off；返回动效是否仍然开启。 */
export function applyMotionClass(root, setting) {
  if (!root || !root.classList) return motionEnabled({ setting });
  const off = setting === false;
  root.classList.toggle(MOTION_OFF_CLASS, off);
  return !off;
}