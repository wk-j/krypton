// Krypton — Docs Artifact Request Queue (spec 174).
//
// A per-lane queue of browser→lane requests, drained into a system turn on the
// lane's next idle transition. Deliberately NOT the peer `LaneInbox`: that is
// `InterLaneEnvelope`-typed and runs peer-only drain logic (inter-lane rows,
// pending-clear, auto-accept, "handling peer" label). This shares only the
// drain-on-`lane:status` primitive — a request is human→lane work, not
// lane↔lane mail. (Spec 149/172's comment queues lived here until spec 418.)

import type {
  DocArtifactRequestEnvelope,
  HarnessLaneStatus,
  LaneBusEvent,
} from './types';
import type { LaneBus } from './lane-bus';

/** spec 116 parity: a request may drain while a lane is idle OR awaiting_peer. */
function canDrain(status: HarnessLaneStatus): boolean {
  return status === 'idle' || status === 'awaiting_peer';
}

export type AcceptOutcome = 'accepted' | 'duplicate';

/** Drain-on-idle core for browser→lane queues. Subclasses supply the
 *  surface-specific `composePrompt`. */
abstract class BaseFeedbackQueue<E extends { batchId: string }> {
  protected queues = new Map<string, E[]>();
  /** Idempotency: a retried POST carrying a seen batchId is dropped. */
  protected seenBatches = new Set<string>();
  private unsubscribe: () => void;

  constructor(
    bus: LaneBus,
    protected statusOf: (laneId: string) => HarnessLaneStatus | null,
    protected inject: (laneId: string, text: string) => void,
  ) {
    this.unsubscribe = bus.subscribe((e) => this.onBus(e));
  }

  dispose(): void {
    this.unsubscribe();
    this.queues.clear();
    this.seenBatches.clear();
  }

  /** Accept a batch into the lane's queue. De-dupes by batchId; drains
   *  immediately if the lane is already idle. */
  accept(laneId: string, envelope: E): AcceptOutcome {
    if (this.seenBatches.has(envelope.batchId)) return 'duplicate';
    this.seenBatches.add(envelope.batchId);
    const queue = this.queues.get(laneId) ?? [];
    queue.push(envelope);
    this.queues.set(laneId, queue);
    const status = this.statusOf(laneId);
    if (status && canDrain(status)) this.drain(laneId);
    return 'accepted';
  }

  depth(laneId: string): number {
    return this.queues.get(laneId)?.length ?? 0;
  }

  /** Drop a lane's queue (lane closed / `#new`). Seen batchIds are kept so a
   *  late retry of an already-drained batch still de-dupes. */
  dropLane(laneId: string): void {
    this.queues.delete(laneId);
  }

  private onBus(event: LaneBusEvent): void {
    if (event.type === 'lane:status') {
      if (canDrain(event.payload.next)) this.drain(event.payload.laneId);
    } else if (event.type === 'lane:closed') {
      this.dropLane(event.payload.laneId);
    }
  }

  private drain(laneId: string): void {
    const queue = this.queues.get(laneId);
    if (!queue || queue.length === 0) return;
    const status = this.statusOf(laneId);
    // Re-check: a sibling drainer (the inter-lane coordinator) may have flipped
    // the lane to busy on this same idle event. If so, wait for the next idle.
    if (!status || !canDrain(status)) return;
    this.queues.set(laneId, []);
    const text = this.composePrompt(queue);
    this.inject(laneId, text);
  }

  protected abstract composePrompt(envelopes: E[]): string;
}

/** Docs browser artifact requests (spec 174). A request is browser→active-lane
 *  work, not feedback: the lane reads the source markdown, creates a normal HTML
 *  artifact through artifact_new, edits the scaffold, then registers it. */
export class DocArtifactRequestQueue extends BaseFeedbackQueue<DocArtifactRequestEnvelope> {
  protected composePrompt(envelopes: DocArtifactRequestEnvelope[]): string {
    const groups = new Map<string, string[]>();
    for (const env of envelopes) {
      const titles = groups.get(env.docPath) ?? [];
      titles.push(env.title);
      groups.set(env.docPath, titles);
    }

    const total = [...groups.values()].reduce((n, titles) => n + titles.length, 0);
    const many = total !== 1;
    const header =
      `The user is reading documentation in the Docs browser and asked you to generate ` +
      `${total} HTML artifact${many ? 's' : ''} from source markdown.\n` +
      'Read each SOURCE markdown file named below, then create a browser artifact for each requested title: ' +
      'call artifact_new, edit the issued scaffold, and call artifact_register.\n\n' +
      'Do not edit the source markdown. Preserve factual claims from the source, but you may restructure the artifact ' +
      'for browser reading: tables, diagrams, checklists, summaries, or navigation are appropriate when they make the ' +
      'document clearer. Keep a visible repo-relative source path in each artifact.';

    const sections: string[] = [];
    for (const [docPath, titles] of groups) {
      const lines = titles.map((title) => `- Create artifact titled ${JSON.stringify(title)}.`);
      sections.push(`### Source: ${docPath}\n\n${lines.join('\n')}`);
    }

    return `${header}\n\n${sections.join('\n\n')}`;
  }
}
