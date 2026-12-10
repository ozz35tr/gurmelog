import React from 'react';
import { ExternalLink } from 'lucide-react';

interface LinkifiedTextProps {
  text: string;
  className?: string;
}

const URL_REGEX =
  /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|(?:instagram\.com|instagr\.am|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in|maps\.app\.goo\.gl|goo\.gl|g\.page|share\.google)\/[^\s<>"']+)/gi;

const IS_URL_START_REGEX =
  /^(?:https?:\/\/|www\.|(?:instagram\.com|instagr\.am|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in|maps\.app\.goo\.gl|goo\.gl|g\.page|share\.google)\/)/i;

function splitTrailingPunctuation(rawUrl: string): { url: string; trailing: string } {
  const match = rawUrl.match(/^(.*?)([.,;:!?)]+)?$/);
  if (!match) return { url: rawUrl, trailing: '' };
  return {
    url: match[1] || rawUrl,
    trailing: match[2] || '',
  };
}

function normalizeSafeHref(rawUrl: string): string | null {
  const candidate = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const LinkifiedText: React.FC<LinkifiedTextProps> = ({ text, className = '' }) => {
  if (!text) return null;

  const lines = text.split(/\r?\n/);

  return (
    <div className={`space-y-1 break-words ${className}`}>
      {lines.map((line, lineIdx) => {
        if (!line.trim()) {
          return <div key={lineIdx} className="h-1.5" aria-hidden="true" />;
        }

        const parts = line.split(URL_REGEX);
        return (
          <p key={lineIdx} className="leading-relaxed">
            {parts.map((part, idx) => {
              if (!part) return null;
              if (!IS_URL_START_REGEX.test(part)) {
                return <React.Fragment key={idx}>{part}</React.Fragment>;
              }

              const { url, trailing } = splitTrailingPunctuation(part);
              const href = normalizeSafeHref(url);
              if (!href) {
                return <React.Fragment key={idx}>{part}</React.Fragment>;
              }

              return (
                <React.Fragment key={idx}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="inline font-medium text-emerald-700 dark:text-emerald-300 underline decoration-emerald-500/50 underline-offset-2 hover:text-emerald-800 dark:hover:text-emerald-200 break-all"
                  >
                    <span>{url}</span>
                    <ExternalLink className="w-3 h-3 ml-0.5 inline align-baseline shrink-0" />
                  </a>
                  {trailing}
                </React.Fragment>
              );
            })}
          </p>
        );
      })}
    </div>
  );
};
