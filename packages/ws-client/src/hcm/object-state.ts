import { ResourceQueue } from "./resource-queue.js";
import { randomUUID } from "node:crypto";

/** Full object/schema snapshot returned to a client, scoped to one API instance. */
export interface ObjectSnapshot {
  id: string;
  formUrl: string;
  xml: string;
  schemaXml: string;
  token: string;
  readAt: number;
}

/** Bounded full-read grants, with local serialization but no external atomic CAS guarantee. */
export class ObjectReadState extends ResourceQueue {
  private readonly snapshots = new Map<string, ObjectSnapshot>();
  constructor(private readonly now: () => number = () => performance.now()) {
    super();
  }

  /** Record only a complete, validated response. A new read invalidates the old token. */
  record(read: Omit<ObjectSnapshot, "token" | "readAt">): string {
    this.prune();
    const snapshot = { ...read, token: randomUUID(), readAt: this.now() };
    this.snapshots.delete(read.id);
    this.snapshots.set(read.id, snapshot);
    while (this.snapshots.size > 32) this.snapshots.delete(this.snapshots.keys().next().value!);
    return snapshot.token;
  }

  /** Require and consume an exact-ID grant, including for a rejected or uncertain mutation attempt. */
  consume(id: string, token: string): ObjectSnapshot {
    this.prune();
    const snapshot = this.snapshots.get(id);
    if (!snapshot || snapshot.token !== token) throw new Error("ReadRequired: Read the full object again to obtain a fresh read token");
    this.snapshots.delete(id);
    return snapshot;
  }

  invalidate(id: string): void {
    this.snapshots.delete(id);
  }

  private prune(): void {
    for (const [id, snapshot] of this.snapshots) if (this.now() - snapshot.readAt >= 30 * 60 * 1000) this.snapshots.delete(id);
  }
}
