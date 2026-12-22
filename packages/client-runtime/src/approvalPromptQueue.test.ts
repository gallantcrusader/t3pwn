import { describe, expect, it } from "vite-plus/test";

import { createApprovalPromptQueue } from "./approvalPromptQueue.ts";

describe("createApprovalPromptQueue", () => {
  it("shows one prompt at a time and offers a failed one again before the rest", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ id: string }>((prompt, answer) => {
      shown.push(prompt.id);
      answers.push(answer);
    });

    queue.offer([{ id: "a" }, { id: "b" }]);
    queue.offer([{ id: "a" }]);
    expect(shown).toEqual(["a"]);

    answers.at(-1)!("retry");
    expect(shown).toEqual(["a", "a"]);
    answers.at(-1)!("done");
    expect(shown).toEqual(["a", "a", "b"]);
  });

  it("queues prompts one at a time and handles retry, later, and drop", () => {
    const presented: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ readonly id: string }>((prompt, answer) => {
      presented.push(prompt.id);
      answers.push(answer);
    });

    queue.offer([{ id: "a" }, { id: "b" }]);
    expect(presented).toEqual(["a"]);

    // Retry re-shows "a" immediately.
    answers.shift()!("retry");
    expect(presented).toEqual(["a", "a"]);

    // Done advances to "b".
    answers.shift()!("done");
    expect(presented).toEqual(["a", "a", "b"]);

    // Later defers "b" until the next offer.
    answers.shift()!("later");
    expect(presented).toEqual(["a", "a", "b"]);

    queue.offer([]);
    expect(presented).toEqual(["a", "a", "b", "b"]);

    // Dropping the active prompt forgets it so it can be offered again later.
    queue.drop((p) => p.id === "b");
    answers.shift()!("later");
    expect(queue.known.has("b")).toBe(false);
  });

  it("does not queue a second copy of a dropped prompt that is offered again while on screen", () => {
    const shown: string[] = [];
    const answers: Array<(outcome: "done" | "retry" | "later") => void> = [];
    const queue = createApprovalPromptQueue<{ id: string }>((prompt, answer) => {
      shown.push(prompt.id);
      answers.push(answer);
    });

    queue.offer([{ id: "a" }]);
    queue.drop((prompt) => prompt.id === "a");
    queue.offer([{ id: "a" }]);
    expect(queue.known.has("a")).toBe(true);

    // Wanted again, so a failed answer asks again.
    answers.at(-1)!("retry");
    expect(shown).toEqual(["a", "a"]);
    answers.at(-1)!("done");
    expect(shown).toEqual(["a", "a"]);
  });
});
