// 单元测试用的最小 window：postMessage 异步派发给所有 message 监听者，event.source 为本窗口。

export type FakeMessageEvent = { data: unknown; source: unknown };

export class FakeWindow {
  readonly location = { origin: "https://x.com", href: "https://x.com/home" };
  readonly posted: unknown[] = [];
  private readonly listeners: Array<(event: MessageEvent) => void> = [];

  postMessage(message: unknown, _targetOrigin: string): void {
    this.posted.push(message);
    this.dispatch({ data: structuredClone(message), source: this });
  }

  /** 模拟来自其他来源（如 iframe）的消息。 */
  dispatch(event: FakeMessageEvent): void {
    setTimeout(() => {
      for (const listener of [...this.listeners]) listener(event as unknown as MessageEvent);
    }, 0);
  }

  addEventListener(_type: "message", listener: (event: MessageEvent) => void): void {
    this.listeners.push(listener);
  }
}

/** 一次 flushMessages 最多等待的派发轮数；握手与转发链最多只有几轮。 */
const FLUSH_ROUNDS = 20;

/**
 * 等待已排队的消息派发完毕，包括派发过程中新排队的消息（握手是一轮接一轮的）。
 * 不按时间等待：每一轮排在此前所有 setTimeout(0) 之后，机器忙时也不会提前结束。
 */
export async function flushMessages(): Promise<void> {
  for (let i = 0; i < FLUSH_ROUNDS; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}
