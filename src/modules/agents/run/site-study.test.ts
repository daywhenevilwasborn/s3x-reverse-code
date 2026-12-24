import { describe, expect, it } from 'vitest';
import { studyUrlProblem, summarizeInspection } from './site-study';

describe('site study (REA)', () => {
  it('opens only public http(s) pages', () => {
    expect(studyUrlProblem('https://example.com/path')).toBeNull();
    for (const bad of ['file:///C:/x', 'http://localhost:3000', 'http://127.0.0.1/', 'http://192.168.1.5/', 'http://10.0.0.2', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:c0a8:1]/', 'http://100.64.0.1/', 'https://user:pw@example.com', 'http://nas.local/', 'not a url']) {
      expect(studyUrlProblem(bad), bad).not.toBeNull();
    }
  });

  it('turns a page inspection into a short summary with the likely stack', () => {
    const sum = summarizeInspection({
      normalized_result: {
        target: { title: 'Demo', url: 'https://demo.test/' },
        dom: { total_nodes: 4, nodes: [{ node_name: 'DIV', node_type: 1 }, { node_name: 'DIV', node_type: 1 }, { node_name: 'CANVAS', node_type: 1 }, { node_name: '#text', node_type: 3 }] },
        scripts: { total: 1, items: [{ url: 'https://demo.test/assets/three.module.js', length: 2048, source_map_url: null, is_module: true }] },
        resources: [
          { url: 'https://demo.test/assets/three.module.js', type: 'Script', origin: 'https://demo.test', content_size: 2048 },
          { url: 'https://fonts.gstatic.com/a.woff2', type: 'Font', origin: 'https://fonts.gstatic.com', content_size: 4096 },
        ],
      },
    });
    expect(sum['title']).toBe('Demo');
    expect(sum['top_tags']).toContain('div×2');
    expect(sum['stack_guess']).toContain('three.js');
    expect(sum['third_party_hosts']).toEqual(['https://fonts.gstatic.com (1)']);
    expect((sum['resources'] as Record<string, string>)['Font']).toBe('1 шт, 4 КБ');
  });
});
