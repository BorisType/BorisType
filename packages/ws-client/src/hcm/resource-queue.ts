/** Reserve keys together before dispatch. A null key set runs exclusively in this queue. */
export class ResourceQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private barrier = Promise.resolve();

  run<T>(keys: readonly [string, ...string[]] | null, action: () => Promise<T>): Promise<T> {
    const before = keys === null ? [this.barrier, ...this.tails.values()] : keys.map((key) => this.tails.get(key) ?? this.barrier);
    const result = (before.length === 1 ? before[0]! : Promise.all(before)).then(action);
    const release = () => {
      for (const key of keys ?? []) if (this.tails.get(key) === done) this.tails.delete(key);
    };
    const done = result.then(release, release);
    if (keys === null) {
      this.barrier = done;
      this.tails.clear();
    } else {
      for (const key of keys) this.tails.set(key, done);
    }
    return result;
  }
}
