import type { ServerResponse } from "node:http";

// Server-Sent Events fan-out. Messages are serialized once by the caller and written as-is to every client.

export type Client = { res: ServerResponse; token: string | null };

// Below the 60 s default idle timeout of an AWS ALB, so idle streams are not cut.
const HEARTBEAT_MS = 15_000;
// A client that has not read this much is stalled; drop it rather than buffer without bound.
const MAX_BUFFERED_BYTES = 256 * 1024;

export function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export class Hub {
  readonly clients = new Set<Client>();
  private readonly heartbeat = setInterval(() => this.broadcast(": ping\n\n"), HEARTBEAT_MS).unref();

  add(res: ServerResponse, token: string | null): Client {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.socket?.setNoDelay(true);
    // Spread reconnects over 1-3 s so a server restart does not bring every client back at the same instant.
    res.write(`retry: ${1000 + Math.floor(Math.random() * 2000)}\n\n`);
    const client = { res, token };
    this.clients.add(client);
    res.on("close", () => this.clients.delete(client));
    return client;
  }

  send(client: Client, chunk: string): void {
    if (client.res.writableLength > MAX_BUFFERED_BYTES) {
      client.res.destroy();
      return;
    }
    client.res.write(chunk);
  }

  broadcast(chunk: string, filter?: (c: Client) => boolean): void {
    for (const c of this.clients) if (!filter || filter(c)) this.send(c, chunk);
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const c of this.clients) c.res.end();
  }
}
