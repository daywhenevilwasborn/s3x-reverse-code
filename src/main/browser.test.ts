import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, session: {}, shell: {}, BrowserWindow: class {}, WebContentsView: class {} }));

const { blank, chromeUserAgent, safeUrl, sameSite } = await import('./browser');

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

  it('a black player is told from a dark night', () => {
    const night = new Uint8Array(4 * 7000).fill(3);
    expect(blank(night)).toBe(true);
    night[4 * 7 * 20 + 1] = 40; // one lamp
    expect(blank(night)).toBe(false);
  });

  it('a stranger’s page may lead on only within its own site', () => {
    expect(sameSite('http://player.town.example/cam', 'https://www.town.example/cam/live')).toBe(true);
    expect(sameSite('https://town.example/cam', 'https://ads.example/win')).toBe(false);
    expect(sameSite('https://town.example/cam', 'javascript:alert(1)')).toBe(false);
    expect(sameSite('about:blank', 'https://town.example')).toBe(false);
    expect(sameSite('https://www.town.co.uk/cam', 'https://player.town.co.uk/1')).toBe(true);
    expect(sameSite('https://www.town.co.uk/cam', 'https://ads.co.uk/1')).toBe(false);
  });
});
