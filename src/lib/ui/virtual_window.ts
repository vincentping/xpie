// 列表与媒体墙的虚拟滚动：只生成可见范围附近的行，其余用上下两块占位撑开高度。
// 纯函数，不碰 DOM：行高由调用方给出（量过的用实际值，没量过的用估计值）。

export type VirtualWindow = {
  /** 生成第 start 行到第 end 行（不含 end）。 */
  start: number;
  end: number;
  /** 上方、下方占位的高度（像素）。 */
  before: number;
  after: number;
};

/**
 * 可见范围是 [top, bottom)（相对第一行的顶部，像素），上下各多留 overscan 像素。
 * 最多生成 maxRows 行：估计的行高偏小时也不会一次生成太多。
 */
export function windowOf(rows: number, heightOf: (row: number) => number, top: number, bottom: number, overscan: number, maxRows: number): VirtualWindow {
  const from = top - overscan;
  const to = Math.max(bottom, top) + overscan;
  let y = 0;
  let start = rows;
  let before = 0;
  let end = rows;
  for (let i = 0; i < rows; i++) {
    const h = heightOf(i);
    if (start === rows && y + h > from) {
      start = i;
      before = y;
    }
    if (start !== rows && (y >= to || i - start >= maxRows)) {
      end = i;
      break;
    }
    y += h;
  }
  // 滚到了最后一行之后（行数变少了）：显示最后几行。
  if (start === rows && rows > 0) return windowOf(rows, heightOf, Math.max(0, y - (bottom - top)), y, overscan, maxRows);
  let after = 0;
  for (let i = end; i < rows; i++) after += heightOf(i);
  return { start, end, before, after };
}

/** 第 row 行的顶部到第一行顶部的距离。 */
export function offsetOf(row: number, heightOf: (row: number) => number): number {
  let y = 0;
  for (let i = 0; i < row; i++) y += heightOf(i);
  return y;
}
