// Minimal Server-Sent Events reader for tests and the load test.

export type Event = { event: string; data: any };

export class SseClient {
  private readonly controller = new AbortController();
  private readonly events: AsyncGenerator<Event>;

  constructor(url: string) {
    this.events = this.read(url);
  }

  private async *read(url: string): AsyncGenerator<Event> {
    const res = await fetch(url, { signal: this.controller.signal });
    let buffer = "";
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = block.match(/^data: (.*)$/m)?.[1];
        if (event && data) yield { event, data: JSON.parse(data) };
      }
    }
  }

  // Resolves with the data of the next event of the given name, skipping others.
  async next(name: string): Promise<any> {
    for (;;) {
      const { value, done } = await this.events.next();
      if (done) throw new Error(`stream ended before "${name}"`);
      if (value.event === name) return value.data;
    }
  }

  close(): void {
    this.controller.abort();
  }
}
