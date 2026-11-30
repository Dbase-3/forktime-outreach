// Live updates for a workspace's open screens: Server-Sent Events. Each message
// names what changed ({type: "call" | "campaign" | "contacts", id}); the screen
// refetches it. A ping every 20 s keeps proxies from closing a quiet stream;
// the browser reconnects by itself when it does close (and screens fall back to
// polling if it can't connect at all).

import { Controller, Sse, type MessageEvent } from "@nestjs/common";
import { interval, map, merge, type Observable } from "rxjs";
import { Ctx } from "../../common/decorators";
import { LiveEvents } from "../../common/live-events";
import type { RequestContext } from "../../common/request";

@Controller("w/:ws")
export class LiveController {
  constructor(private readonly live: LiveEvents) {}

  @Sse("events")
  events(@Ctx() ctx: RequestContext): Observable<MessageEvent> {
    return merge(
      this.live.stream(String(ctx.workspaceId)).pipe(map((e): MessageEvent => ({ type: "change", data: e }))),
      interval(20_000).pipe(map((): MessageEvent => ({ type: "ping", data: "" }))),
    );
  }
}
