import { splitCitations } from "@inspectra/judges";
import Link from "next/link";

/**
 * Renders judge text with every cited step number (`[3]`, `[2, 3]`) as a link that selects
 * that step. Numbers that don't map to a step in this trace stay plain text.
 */
export function CitedText({
  text,
  hrefFor,
}: {
  text: string;
  hrefFor: (n: number) => string | null;
}) {
  return (
    <>
      {splitCitations(text).map((segment, i) => {
        if (segment.kind === "text") return segment.text;
        const href = hrefFor(segment.n);
        const key = `${i}-${segment.n}`;
        return href ? (
          <Link
            key={key}
            href={href}
            scroll={false}
            title={`Show step ${segment.n}`}
            className="font-mono text-accent hover:underline"
          >
            {segment.n}
          </Link>
        ) : (
          <span key={key} className="font-mono">
            {segment.n}
          </span>
        );
      })}
    </>
  );
}
