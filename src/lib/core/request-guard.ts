/**
 * Monotonic request generation guard + AbortController coordinator.
 *
 * Guarantees that:
 * 1. Starting a new request aborts any prior in-flight request.
 * 2. Stale/out-of-order responses from earlier generations are ignored.
 * 3. Cancelling or disposing prevents late state writes after unmount.
 */
export class MonotonicRequestGuard {
  private generation = 0;
  private activeController: AbortController | null = null;
  private disposed = false;

  /**
   * Starts a new request generation, aborting any previously active request.
   */
  begin(): { token: number; signal: AbortSignal } {
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
    this.generation += 1;
    const controller = new AbortController();
    this.activeController = controller;
    if (this.disposed) {
      controller.abort();
    }
    return { token: this.generation, signal: controller.signal };
  }

  /**
   * Returns true iff `token` matches the latest generation and guard is not disposed.
   */
  isCurrent(token: number): boolean {
    return !this.disposed && token === this.generation;
  }

  /**
   * Marks the current generation as settled if `token` is still current.
   */
  finish(token: number): boolean {
    if (!this.isCurrent(token)) {
      return false;
    }
    this.activeController = null;
    return true;
  }

  /**
   * Cancels any active request and advances the generation so late responses are dropped.
   */
  cancel(): void {
    this.generation += 1;
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
  }

  /**
   * Permanently disposes the guard (for unmount cleanup).
   */
  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  /**
   * Current generation counter (useful for diagnostics and tests).
   */
  get currentGeneration(): number {
    return this.generation;
  }
}
