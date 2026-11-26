import { describe, expect, it } from 'vitest';
import { compareVersions, partVersions, versionExposed } from './web-versions';

describe('old software a page shows', () => {
  it('reads WordPress from the generator tag or its own files, and judges it against 6.6', () => {
    const old = partVersions('<meta name="generator" content="WordPress 5.8.3" />');
    expect(old).toEqual([expect.objectContaining({ part: 'WordPress', version: '5.8.3', outdated: true })]);
    expect(partVersions('<link href="/wp-includes/css/dist/block-library/style.min.css?ver=6.7.1" rel="stylesheet">')[0]).toMatchObject({ version: '6.7.1', outdated: false });
    expect(versionExposed('<meta name="generator" content="WordPress 6.7.1">')).toBe(true);
    expect(versionExposed('<meta name="generator" content="Wix.com">')).toBe(false);
  });
  it('flags jQuery under 3.5 and Bootstrap with CVE-2019-8331, not the fixed versions', () => {
    const v = partVersions('<script src="https://code.jquery.com/jquery-1.12.4.min.js"></script><link href="https://cdn.jsdelivr.net/npm/bootstrap@4.1.3/dist/css/bootstrap.min.css">');
    expect(v.find((p) => p.part === 'jQuery')).toMatchObject({ version: '1.12.4', outdated: true });
    expect(v.find((p) => p.part === 'Bootstrap')).toMatchObject({ version: '4.1.3', outdated: true });
    const ok = partVersions('<script src="/wp-includes/js/jquery/jquery.min.js?ver=3.7.1"></script><script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>');
    expect(ok.every((p) => !p.outdated)).toBe(true);
    expect(partVersions('<script src="/js/jquery-ui-1.12.1.min.js"></script>')).toEqual([]);
  });
  it('compares dotted versions', () => {
    expect(compareVersions('6.5.9', '6.6')).toBe(-1);
    expect(compareVersions('3.5.0', '3.5')).toBe(0);
    expect(compareVersions('4.3.1', '4.3.0')).toBe(1);
  });
});
