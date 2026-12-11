import { setImmediate as tick } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createLimiter } from "./limiter";

describe("createLimiter", () => {
  it("never runs more than the limit, and runs everything in order", async () => {
    const limit = createLimiter(2);
    const started: number[] = [];
    let running = 0;
    let peak = 0;
    const results = await Promise.all(
      [0, 1, 2, 3, 4].map((n) =>
        limit(async () => {
          started.push(n);
          peak = Math.max(peak, ++running);
          await tick();
          running--;
          return n * 10;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(results).toEqual([0, 10, 20, 30, 40]);
  });

  it("frees the slot when a task fails", async () => {
    const limit = createLimiter(1);
    const fail = () => limit(() => Promise.reject(new Error("boom")));
    await expect(Promise.all([fail(), fail()])).rejects.toThrow("boom");
    expect(await limit(async () => "ok")).toBe("ok");
  });

  it("does not let a newcomer past the limit while a slot is handed over", async () => {
    const limit = createLimiter(1);
    let running = 0;
    let peak = 0;
    const task = async () => {
      peak = Math.max(peak, ++running);
      await tick();
      running--;
    };
    const first = limit(task).then(() => limit(task));
    await Promise.all([first, limit(task), limit(task)]);
    expect(peak).toBe(1);
  });
});
