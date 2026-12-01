import { useEffect, useState } from 'react';
import { Check, Copy, Download, Rss, FileCode2 } from 'lucide-react';
import {
  OpenDataManifestSchema,
  SITE_URL,
  type OpenDataManifest,
  type OpenDataset,
} from '../lib/open-data';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function fileNameFromPath(path: string): string {
  return path.split('/').at(-1) ?? 'ratepro-export';
}

export function OpenDataPanel({ market }: { market: 'SG' | 'JP' }) {
  const [manifest, setManifest] = useState<OpenDataManifest>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [copied, setCopied] = useState<string>('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetch('/data/open/v1/manifest.json', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw Error(`Open Data catalog unavailable (${res.status})`);
        return res.json();
      })
      .then((raw) => {
        const parsed = OpenDataManifestSchema.parse(raw);
        if (!controller.signal.aborted) setManifest(parsed);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'Unable to load Open Data catalog');
      });
    return () => controller.abort();
  }, [retry]);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied((prev) => (prev === id ? '' : prev)), 2000);
    } catch {
      /* Clipboard unavailable in restricted contexts. */
    }
  }

  const label = market === 'SG' ? 'Singapore' : 'Japan';
  const primaryCsv =
    market === 'SG'
      ? `${SITE_URL}/data/open/v1/sg-rates.csv`
      : `${SITE_URL}/data/open/v1/jp-rates.csv`;
  const curlSnippet = `curl -sS ${primaryCsv}`;
  const pythonSnippet = `import pandas as pd\ndf = pd.read_csv("${primaryCsv}")`;

  return (
    <section className="open-data-panel" aria-label={`${label} open data downloads and feeds`}>
      <div className="open-data-head">
        <div>
          <div className="eyebrow">OPEN DATA PORTAL · PUBLIC EXPORTS</div>
          <h2>Download &amp; subscribe ({label})</h2>
          <p className="calc-footnote">
            Static CSV, JSON, and Atom XML feeds generated directly from validated observations.
            CORS-enabled with SHA-256 digests for spreadsheets, research notebooks, and AI agents.
          </p>
        </div>
        <div className="open-data-meta-links">
          <a
            className="text-link"
            href="/data/open/v1/manifest.json"
            target="_blank"
            rel="noreferrer"
          >
            <FileCode2 size={14} aria-hidden="true" /> manifest.json ↗
          </a>
          <a className="text-link" href="/llms.txt" target="_blank" rel="noreferrer">
            <FileCode2 size={14} aria-hidden="true" /> llms.txt ↗
          </a>
        </div>
      </div>

      {error && (
        <p role="alert">
          {error}.{' '}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}

      {!manifest && !error && <p role="status">Loading {label} Open Data catalog…</p>}

      {manifest && (
        <>
          <div className="open-data-grid">
            {manifest.datasets
              .filter((dataset) => dataset.market === market)
              .map((dataset: OpenDataset) => (
                <article className="watch-card open-data-card" key={dataset.id}>
                  <div className="open-data-card-top">
                    <span className={`open-data-badge open-data-badge-${dataset.format}`}>
                      {dataset.format.toUpperCase()}
                    </span>
                    <span className="open-data-stats">
                      {dataset.rows} {dataset.rows === 1 ? 'row' : 'rows'} ·{' '}
                      {formatBytes(dataset.bytes)}
                    </span>
                  </div>
                  <h3>{dataset.title}</h3>
                  <p>{dataset.description}</p>
                  <div className="open-data-card-foot">
                    <code className="open-data-hash" title={`SHA-256: ${dataset.sha256}`}>
                      sha256:{dataset.sha256.slice(0, 10)}
                    </code>
                    <a
                      className="open-data-action"
                      href={dataset.path}
                      download={
                        dataset.format !== 'atom' ? fileNameFromPath(dataset.path) : undefined
                      }
                      target={dataset.format === 'atom' ? '_blank' : undefined}
                      rel={dataset.format === 'atom' ? 'noreferrer' : undefined}
                    >
                      {dataset.format === 'atom' ? (
                        <>
                          <Rss size={14} aria-hidden="true" /> Subscribe XML
                        </>
                      ) : (
                        <>
                          <Download size={14} aria-hidden="true" /> Download{' '}
                          {dataset.format.toUpperCase()}
                        </>
                      )}
                    </a>
                  </div>
                </article>
              ))}
          </div>

          <details className="open-data-snippets">
            <summary>Quick start for scripts, notebooks &amp; AI agents</summary>
            <div className="open-data-code-list">
              <div className="open-data-code-block">
                <div className="open-data-code-head">
                  <span>Terminal (curl)</span>
                  <button
                    type="button"
                    className="open-data-copy"
                    onClick={() => void copyText('curl', curlSnippet)}
                  >
                    {copied === 'curl' ? (
                      <>
                        <Check size={13} aria-hidden="true" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" /> Copy
                      </>
                    )}
                  </button>
                </div>
                <pre>
                  <code>{curlSnippet}</code>
                </pre>
              </div>
              <div className="open-data-code-block">
                <div className="open-data-code-head">
                  <span>Python (pandas)</span>
                  <button
                    type="button"
                    className="open-data-copy"
                    onClick={() => void copyText('python', pythonSnippet)}
                  >
                    {copied === 'python' ? (
                      <>
                        <Check size={13} aria-hidden="true" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" /> Copy
                      </>
                    )}
                  </button>
                </div>
                <pre>
                  <code>{pythonSnippet}</code>
                </pre>
              </div>
            </div>
            <p className="calc-footnote">
              License: {manifest.license}. Catalog generated {manifest.generatedAt}.
            </p>
          </details>
        </>
      )}
    </section>
  );
}
