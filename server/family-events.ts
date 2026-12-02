import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database } from "./db.js";
import { familyAuth } from "./family-auth.js";
import { familyContext } from "./family-context.js";
import { settleSavings } from "./family-savings.js";

const familyListeners = new Map<number, Set<() => void>>();

export function notifyFamilyChanged(familyId: number) {
  const listeners = familyListeners.get(familyId);
  if (!listeners) return;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      /* ignore individual listener errors */
    }
  }
}

// The polling unit is also exercised without a network socket in focused tests.
export function familyEventPoll(db: Database, req: FastifyRequest, write: (frame: string) => void, end: () => void) {
  const { read } = familyContext(db);
  let closed = false, running = false, pending = false, last = "";
  const stop = () => { closed = true; };
  async function tick() {
    if (closed) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      // Recheck current session and suspension on every tick. Only the session's
      // family revision is observed; no record payload is sent over this stream.
      await read(req, false, async (q) => {
        await settleSavings(q);
        const revision = String((await q.query("SELECT revision FROM families WHERE id=$family")).rows[0].revision);
        if (closed) return;
        write(revision === last ? ": keepalive\n\n" : `data: ${revision}\n\n`);
        last = revision;
      });
    } catch {
      if (!closed) { closed = true; end(); }
    } finally {
      running = false;
      if (pending && !closed) {
        pending = false;
        void tick();
      }
    }
  }
  return { tick, stop, get closed() { return closed; } };
}

export function registerFamilyEvents(app: FastifyInstance, db: Database) {
  const connections = new Set<() => void>();
  app.addHook("onClose", async () => { for (const close of connections) close(); });
  app.get("/api/events", async (req, reply) => {
    const actor = await familyAuth(db).authenticate(req);
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream", "Cache-Control": "no-store",
      Connection: "keep-alive", "X-Accel-Buffering": "no",
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = familyEventPoll(db, req, frame => {
      // End a slow connection instead of building an unbounded output buffer.
      if (!reply.raw.write(frame)) close();
    }, () => close());
    const onNotify = () => {
      if (!poll.closed) void poll.tick();
    };
    let set = familyListeners.get(actor.family_id);
    if (!set) {
      set = new Set();
      familyListeners.set(actor.family_id, set);
    }
    set.add(onNotify);
    const close = () => {
      poll.stop();
      if (timer) clearTimeout(timer);
      const listeners = familyListeners.get(actor.family_id);
      if (listeners) {
        listeners.delete(onNotify);
        if (!listeners.size) familyListeners.delete(actor.family_id);
      }
      connections.delete(close);
      if (!reply.raw.writableEnded) reply.raw.end();
    };
    connections.add(close);
    reply.raw.on("close", close);
    const keepalive = async () => {
      await poll.tick();
      if (!poll.closed) {
        timer = setTimeout(keepalive, 30000);
        timer.unref();
      }
    };
    void keepalive();
  });
}
