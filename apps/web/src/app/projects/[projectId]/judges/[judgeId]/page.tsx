import {
  computeJudgeCalibration,
  KAPPA_TUNING_THRESHOLD,
  listAnnotationPairsForJudge,
  MIN_CALIBRATION_PAIRS,
} from "@inspectra/evals";
import { getJudge } from "@inspectra/judges";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  Badge,
  Button,
  CodeBlock,
  EmptyState,
  PageHeader,
  Panel,
  PanelHeader,
  Stat,
  TextLink,
} from "@/components/ui";
import { formatRelative } from "@/lib/format";
import { formatNumber, formatRate } from "@/lib/format-eval";
import { runJudgeOnRecentAction, toggleJudgeAction } from "@/server/actions";
import { db } from "@/server/db";
import { listRecentFindingsForJudge, observedPassRate } from "@/server/judge-queries";
import { requireProject } from "@/server/session";

const VERDICT_TONE = { pass: "ok", fail: "danger", error: "neutral" } as const;

export default async function JudgeDetailPage({
  params,
}: {
  params: Promise<{ projectId: string; judgeId: string }>;
}) {
  const { projectId, judgeId } = await params;
  const { scope } = await requireProject(projectId);
  const judge = await getJudge(db, scope, judgeId);
  if (!judge) notFound();

  const [pairs, findings, observed] = await Promise.all([
    listAnnotationPairsForJudge(db, scope, judgeId),
    listRecentFindingsForJudge(scope, judgeId),
    observedPassRate(scope, judgeId),
  ]);
  const calibration = computeJudgeCalibration(pairs, observed.rate ?? undefined);
  const disagreements = pairs.filter((p) => p.humanFailed !== p.judgeFailed);
  const traceHref = (traceId: string) => `/projects/${projectId}/traces/${traceId}`;

  return (
    <>
      <div className="mb-2 text-sm">
        <TextLink href={`/projects/${projectId}/judges`}>← Judges</TextLink>
      </div>
      <PageHeader
        title={judge.name}
        description={judge.kind === "code" ? "Code grader" : "LLM judge"}
        actions={
          <div className="flex gap-2">
            <form action={runJudgeOnRecentAction.bind(null, projectId, judge.id)}>
              <Button variant="secondary">Run on recent traces</Button>
            </form>
            <form action={toggleJudgeAction.bind(null, projectId, judge.id, !judge.enabled)}>
              <Button variant="secondary">{judge.enabled ? "Pause" : "Resume"}</Button>
            </form>
          </div>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader>Configuration</PanelHeader>
          <div className="space-y-4 p-4 text-sm">
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <Stat label="Status">
                <Badge tone={judge.enabled ? "ok" : "neutral"}>
                  {judge.enabled ? "active" : "paused"}
                </Badge>
              </Stat>
              <Stat label="Version">
                <span className="font-mono">v{judge.version}</span>
              </Stat>
              <Stat label="Sample">
                <span className="font-mono">{judge.sampleRate}%</span>
              </Stat>
              {judge.template && <Stat label="Template">{judge.template}</Stat>}
            </div>
            <p className="whitespace-pre-line text-muted">{judge.prompt}</p>
            {judge.kind === "code" && (
              <CodeBlock className="max-h-80">
                {JSON.stringify(judge.codeConfig, null, 2)}
              </CodeBlock>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader>Calibration against human labels</PanelHeader>
          <div className="space-y-4 p-4 text-sm">
            {calibration.n === 0 ? (
              <p className="text-muted">
                No labelled traces yet. Agree or disagree with this judge's findings on trace pages
                to measure how often it matches human judgment.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {calibration.needsTuning ? (
                    <Badge tone="warn">
                      needs tuning: kappa below {KAPPA_TUNING_THRESHOLD} or undefined
                    </Badge>
                  ) : (
                    <Badge tone="ok">agrees with humans</Badge>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  <Stat label="Labels (n)">
                    <span className="font-mono">{calibration.n}</span>
                  </Stat>
                  <Stat label="TPR">
                    <span className="font-mono">{formatRate(calibration.tpr)}</span>
                  </Stat>
                  <Stat label="TNR">
                    <span className="font-mono">{formatRate(calibration.tnr)}</span>
                  </Stat>
                  <Stat label="Cohen's kappa">
                    <span className="font-mono">{formatNumber(calibration.cohenKappa)}</span>
                  </Stat>
                  <Stat label="Observed pass rate">
                    <span className="font-mono">{formatRate(calibration.observedPassRate)}</span>
                  </Stat>
                  <Stat label="Corrected pass rate">
                    {calibration.correctedPassRate === null ? (
                      <span className="text-muted">
                        {calibration.n < MIN_CALIBRATION_PAIRS
                          ? `needs ≥${MIN_CALIBRATION_PAIRS} labels`
                          : "not reliable (TPR + TNR ≤ 1)"}
                      </span>
                    ) : (
                      <span className="font-mono">{formatRate(calibration.correctedPassRate)}</span>
                    )}
                  </Stat>
                </div>
                <p className="text-xs text-muted">
                  TPR: share of human passes the judge also passed. TNR: share of human failures the
                  judge also failed. The corrected rate (Rogan-Gladen) estimates the true pass rate
                  from the observed rate over the last{" "}
                  <span className="font-mono">{observed.n}</span> graded traces.
                </p>
              </>
            )}
          </div>
          {disagreements.length > 0 && (
            <div className="border-t border-line">
              <div className="px-4 pt-3 text-xs font-medium tracking-wide text-muted uppercase">
                Disagreements ({disagreements.length})
              </div>
              <ul className="divide-y divide-line">
                {disagreements.map((d) => (
                  <li key={d.findingId}>
                    <Link
                      href={traceHref(d.traceId)}
                      className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm hover:bg-glass-strong"
                    >
                      <Badge tone={d.humanFailed ? "danger" : "ok"}>
                        human {d.humanFailed ? "failed" : "passed"}
                      </Badge>
                      <Badge tone={d.judgeFailed ? "danger" : "ok"}>
                        judge {d.judgeFailed ? "failed" : "passed"}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate text-muted">
                        {d.note || d.judgeReason}
                      </span>
                      <span className="font-mono text-xs text-muted">{d.traceId.slice(0, 16)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>

      <h2 className="mt-8 mb-3 font-semibold">Recent findings</h2>
      {findings.length === 0 ? (
        <EmptyState title="No findings yet">
          This judge has not graded any traces. Run it on recent traces to try it out.
        </EmptyState>
      ) : (
        <Panel className="divide-y divide-line">
          {findings.map((f) => (
            <Link
              key={f.id}
              href={traceHref(f.traceId)}
              className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-glass-strong"
            >
              <Badge tone={VERDICT_TONE[f.verdict as keyof typeof VERDICT_TONE] ?? "neutral"}>
                {f.verdict === "error" ? "judge error" : f.verdict === "fail" ? "failed" : "passed"}
              </Badge>
              <span className="min-w-0 flex-1 truncate">
                {f.failed && f.summary ? f.summary : f.reason || f.error}
              </span>
              <span className="font-mono text-xs text-muted">{f.traceId.slice(0, 16)}</span>
              <span className="text-xs text-muted">{formatRelative(f.createdAt)}</span>
            </Link>
          ))}
        </Panel>
      )}
    </>
  );
}
