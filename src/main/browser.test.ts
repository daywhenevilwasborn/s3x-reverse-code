import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, session: {}, shell: {}, BrowserWindow: class {}, WebContentsView: class {} }));

const { chromeUserAgent, safeUrl } = await import('./browser');

describe('in-app browser', () => {
  it('shows sites a plain Chrome user agent, without the app and Electron parts', () => {
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) s3x-reverse/0.1.0 Chrome/138.0.7204.97 Electron/37.2.0 Safari/537.36';
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.7204.97 Safari/537.36';
    expect(chromeUserAgent(ua)).toBe(chrome);
    expect(chromeUserAgent(ua.replace('s3x-reverse/0.1.0', 'S3X REVERSE/0.1.0'))).toBe(chrome);
    expect(chromeUserAgent(chrome)).toBe(chrome);
  });

  it('opens web addresses, turns a bare domain into https and anything else into a search', () => {
    expect(safeUrl('https://brand-site.example/gate')).toBe('https://brand-site.example/gate');
    expect(safeUrl('brand-site.example')).toBe('https://brand-site.example');
    expect(safeUrl('s3x бренд')).toMatch(/^https:\/\/duckduckgo\.com\/\?q=/);
  });
});
