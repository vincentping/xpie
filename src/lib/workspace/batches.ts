// 分批读取工作空间：每批占用一次串行队列，批与批之间让出，收藏、编辑、删除插在中间执行。

/** 一批最多占用多久（毫秒）：到了就不再开始新的读取。留出已经开始的读取与环境检查的时间，合起来不超过约 200 毫秒。 */
export const BATCH_MS = 100;
/** 一批最多几个：读得很快时也要让出。 */
export const BATCH_ITEMS = 64;
/** 一批之内同时读几个。 */
export const READ_CONCURRENCY = 4;

export type BatchDeps = {
  serial<T>(job: () => Promise<T>): Promise<T>;
  clock(): number;
  /** 每批开始前：还能不能继续（工作空间没有换、授权还在）。 */
  proceed(): boolean;
  /** 每批读完后：文件夹还在不在。不在时这一批的结果不能用（每个文件都会像是“被删除”）。 */
  valid(): Promise<boolean>;
};

/**
 * 依次读 items。apply 在串行队列中、这一批读完时同步调用，它返回的 Promise 在让出队列之后才等。
 * 返回是否全部读完；中途停下时，没有通过检查的那一批不会 apply。
 */
export async function inBatches<T, R>(
  items: readonly T[],
  deps: BatchDeps,
  read: (item: T) => Promise<R>,
  apply: (results: Array<[T, R]>, done: number) => Promise<void> | void,
  maxItems = BATCH_ITEMS,
): Promise<boolean> {
  let at = 0;
  while (at < items.length) {
    const batch = await deps.serial(async () => {
      if (!deps.proceed()) return null;
      const started = deps.clock();
      const from = at;
      const results: Array<[T, R]> = [];
      const worker = async (): Promise<void> => {
        while (at < items.length && at - from < maxItems && (at === from || deps.clock() - started < BATCH_MS)) {
          const item = items[at++]!;
          results.push([item, await read(item)]);
        }
      };
      await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));
      if (!(await deps.valid()) || !deps.proceed()) return null;
      return { applied: apply(results, at) };
    });
    if (batch === null) return false;
    await batch.applied;
  }
  return true;
}
