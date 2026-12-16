import { describe, expect, it } from 'vitest';
import { linkFate } from './link-fate';

describe('where a link goes', () => {
  it('only the app’s own screen sends links to the owner’s browser', () => {
    expect(linkFate('app', 'https://bakery.example/', false)).toBe('chrome');
    expect(linkFate('app', 'file:///C:/app/index.html', true)).toBe('stay');
    expect(linkFate('app', 'mailto:a@bakery.example', false)).toBe('block');
  });

  it('a web page moves inside its own window and never leaves it', () => {
    expect(linkFate('web', 'https://www.bakery.example/home', false)).toBe('stay');
    for (const url of ['tel:+12125550142', 'mailto:a@bakery.example', 'itms-apps://x', 'intent://x', 'ms-settings:x', 'file:///C:/x']) expect(linkFate('web', url, false)).toBe('block');
  });

  it('a window nobody named goes nowhere', () => {
    expect(linkFate('other', 'https://bakery.example/', false)).toBe('block');
  });
});
