import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * Rendu Markdown sûr (tableaux GFM, listes, code) : le HTML brut n'est PAS interprété et les liens
 * ne sont rendus que pour http(s)/mailto. Styles via les tokens `hud-*` uniquement.
 */
function MarkdownImpl({ children, className = '' }: { children: string; className?: string }) {
  return (
    <div className={`hud-md break-words text-sm leading-relaxed ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(url) => (/^(https?:|mailto:)/i.test(url) ? url : '')}
        components={{
          a: ({ children: c, href }) => (href ? <a href={href} target="_blank" rel="noreferrer noopener" className="text-hud-primary underline">{c}</a> : <span>{c}</span>),
          table: ({ children: c }) => <div className="my-2 overflow-x-auto"><table className="w-full border-collapse text-xs">{c}</table></div>,
          th: ({ children: c }) => <th className="border border-hud-border bg-hud-accent/10 px-2 py-1 text-left font-semibold">{c}</th>,
          td: ({ children: c }) => <td className="border border-hud-border px-2 py-1 align-top">{c}</td>,
          pre: ({ children: c }) => <pre className="my-2 overflow-x-auto rounded-md border border-hud-border bg-hud-bg/60 p-2 text-xs">{c}</pre>,
          code: ({ children: c, className: k }) => <code className={k ? k : 'rounded bg-hud-accent/15 px-1 py-0.5 text-xs'}>{c}</code>,
          ul: ({ children: c }) => <ul className="my-1 list-disc pl-5">{c}</ul>,
          ol: ({ children: c }) => <ol className="my-1 list-decimal pl-5">{c}</ol>,
          h1: ({ children: c }) => <h3 className="mt-3 mb-1 text-base font-semibold text-hud-primary">{c}</h3>,
          h2: ({ children: c }) => <h3 className="mt-3 mb-1 text-base font-semibold text-hud-primary">{c}</h3>,
          h3: ({ children: c }) => <h4 className="mt-2 mb-1 font-semibold text-hud-primary">{c}</h4>,
          p: ({ children: c }) => <p className="my-1">{c}</p>,
          blockquote: ({ children: c }) => <blockquote className="my-2 border-l-2 border-hud-accent pl-3 text-hud-muted">{c}</blockquote>,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
export const Markdown = memo(MarkdownImpl);
