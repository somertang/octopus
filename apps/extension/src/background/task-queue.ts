// 串行采集任务队列：逐个执行 + 随机延迟，遇人机验证页由调用方主动 pause() 熔断。
type Task = () => Promise<void>;

export class TaskQueue {
  private queue: Task[] = [];
  private running = false;
  private paused = false;
  private readonly minDelay: number;
  private readonly maxDelay: number;

  constructor(minDelay = 3500, maxDelay = 6500) {
    this.minDelay = minDelay;
    this.maxDelay = maxDelay;
  }

  enqueue(task: Task) {
    this.queue.push(task);
    void this.drain();
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    void this.drain();
  }

  get size() {
    return this.queue.length;
  }

  get isPaused() {
    return this.paused;
  }

  private delay() {
    const ms = this.minDelay + Math.random() * (this.maxDelay - this.minDelay);
    return new Promise((r) => setTimeout(r, ms));
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length && !this.paused) {
      const task = this.queue.shift();
      if (!task) break;
      try {
        await task();
      } catch (e) {
        console.warn("[octopus] task failed", e);
      }
      await this.delay();
    }
    this.running = false;
  }
}
