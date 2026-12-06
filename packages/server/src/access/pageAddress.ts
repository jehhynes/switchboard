/**
 * The local web page's URL, which a needs-you system notification's click and the browser extension open: `web.port`'s page until the HTTP server
 * attaches the one it serves.
 */
export class PageAddress {
  private attached: (() => Promise<string>) | null = null;

  constructor(private readonly port: () => number) {}

  url(): Promise<string> {
    return this.attached?.() ?? Promise.resolve(`http://127.0.0.1:${this.port()}/page/`);
  }

  attach(url: () => Promise<string>): void {
    this.attached = url;
  }
}
