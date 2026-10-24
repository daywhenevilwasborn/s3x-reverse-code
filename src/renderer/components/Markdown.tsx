import type { ReactNode } from 'react';
import { shellContract } from '@shared/contracts/core';
import { parseMarkdown, type Block, type Inline } from '@shared/markdown';
import { api } from '../lib/api';

const shell = api(shellContract);

function renderInline(nodes: Inline[], keyPrefix = ''): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}${i}`;
    switch (node.t) {
      case 'text':
        return node.v;
      case 'br':
        return <br key={key} />;
      case 'code':
        return <code key={key}>{node.v}</code>;
      case 'strong':
        return <strong key={key}>{renderInline(node.c, `${key}.`)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(node.c, `${key}.`)}</em>;
      case 'del':
        return <del key={key}>{renderInline(node.c, `${key}.`)}</del>;
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            onClick={(e) => {
              e.preventDefault();
              void shell.openExternal({ url: node.href });
            }}
          >
            {renderInline(node.c, `${key}.`)}
          </a>
        );
    }
  });
}

function renderBlock(block: Block, i: number): ReactNode {
  switch (block.t) {
    case 'h': {
      const Tag = `h${Math.min(6, block.level)}` as 'h1';
      return <Tag key={i}>{renderInline(block.c)}</Tag>;
    }
    case 'p':
      return <p key={i}>{renderInline(block.c)}</p>;
    case 'quote':
      return <blockquote key={i}>{renderInline(block.c)}</blockquote>;
    case 'hr':
      return <hr key={i} />;
    case 'code':
      return (
        <pre key={i}>
          <code>{block.v}</code>
        </pre>
      );
    case 'ul':
    case 'ol': {
      const items = block.items.map((item, j) => (
        <li key={j} className={item.checked === null ? undefined : 'task'}>
          {item.checked !== null && <input type="checkbox" className="check" checked={item.checked} readOnly />} {renderInline(item.c)}
        </li>
      ));
      return block.t === 'ul' ? <ul key={i}>{items}</ul> : <ol key={i} start={block.start}>{items}</ol>;
    }
  }
}

/** Safe markdown: parsed into an AST and rendered as React elements (no HTML injection possible). */
export function Markdown({ source }: { source: string }) {
  return <div className="markdown">{parseMarkdown(source).map(renderBlock)}</div>;
}
