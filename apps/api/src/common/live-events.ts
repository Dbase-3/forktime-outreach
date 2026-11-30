// Live updates for open screens (Phase 4: "live progress over SSE"). Anything
// that changes what a screen shows says so here: a call's line or end, a
// campaign's progress or status, contacts arriving. Each workspace's screens
// listen on GET /w/:ws/events (Server-Sent Events) and refetch what changed.
//
// In-process: it reaches the screens connected to this process, which is all
// of them while the API and the jobs worker share one process (production
// today). A separate worker process would need Redis pub/sub here.

import { Injectable } from "@nestjs/common";
import { Subject, filter, map, type Observable } from "rxjs";

export interface LiveEvent {
  type: "call" | "campaign" | "contacts";
  id?: string;
}

@Injectable()
export class LiveEvents {
  private readonly bus = new Subject<{ ws: string; event: LiveEvent }>();

  emit(ws: { toString(): string }, event: LiveEvent): void {
    this.bus.next({ ws: String(ws), event });
  }

  /** This workspace's events. */
  stream(ws: string): Observable<LiveEvent> {
    return this.bus.pipe(
      filter((e) => e.ws === ws),
      map((e) => e.event),
    );
  }
}

