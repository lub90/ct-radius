import { knownSecrets, redactError } from "./redact.js";

/**
 * Undo steps of the live contract run, run last-in first-out. Every step runs even when an earlier one fails; `run`
 * returns the failures (label and redacted reason), so a cleanup problem is never hidden. `done` lists what was
 * removed (for the output).
 */
export class Cleanup {
  private steps: { label: string; fn: () => Promise<void> }[] = [];
  readonly done: string[] = [];

  constructor(private readonly secrets: () => readonly string[] = knownSecrets) {}

  add(label: string, fn: () => Promise<void>): void {
    this.steps.push({ label, fn });
  }

  async run(): Promise<string[]> {
    const failures: string[] = [];
    while (this.steps.length > 0) {
      const step = this.steps.pop()!;
      try {
        await step.fn();
        this.done.push(step.label);
      } catch (e) {
        // the first line only: a cleanup failure must be readable at a glance
        failures.push(`${step.label}: ${redactError(e, this.secrets()).split("\n")[0]}`);
      }
    }
    return failures;
  }
}
