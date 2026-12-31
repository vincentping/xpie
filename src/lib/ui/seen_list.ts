// 管理页：“最近看到的 operation 及次数”。内容一律按文本渲染。

/** 管理页最多保留的不同 operation 数；超出时丢弃次数最少的。 */
export const MAX_TRACKED = 500;

/** 合并一次上报的次数；返回按次数降序、名称升序排列的列表。 */
export function mergeCounts(total: Map<string, number>, counts: Record<string, number>): Array<[string, number]> {
  for (const [operation, count] of Object.entries(counts)) {
    total.set(operation, (total.get(operation) ?? 0) + count);
  }
  const sorted = [...total].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [operation] of sorted.splice(MAX_TRACKED)) total.delete(operation);
  return sorted;
}

export function renderSeenList(list: HTMLElement, empty: HTMLElement, sorted: Array<[string, number]>): void {
  const items = sorted.map(([operation, count]) => {
    const item = list.ownerDocument.createElement("li");
    item.textContent = `${operation}：${count} 次`;
    return item;
  });
  list.replaceChildren(...items);
  empty.hidden = items.length > 0;
}
