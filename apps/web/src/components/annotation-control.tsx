import { annotateTraceAction, clearAnnotationAction } from "@/server/eval-actions";
import { Badge, Button, Input } from "./ui";

interface Existing {
  failed: boolean;
  note: string;
}

/** The human's overall Pass / Fail on a trace, with an optional note. */
export function AnnotationControl({
  projectId,
  traceId,
  existing,
}: {
  projectId: string;
  traceId: string;
  existing: Existing | null;
}) {
  const action = annotateTraceAction.bind(null, projectId, traceId, null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <form action={action} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <Input
          name="note"
          aria-label="Note"
          maxLength={2000}
          defaultValue={existing?.note ?? ""}
          placeholder="Why? (optional)"
          className="min-w-48 flex-1"
        />
        <Button
          name="verdict"
          value="pass"
          variant={existing && !existing.failed ? "primary" : "secondary"}
        >
          Pass
        </Button>
        <Button
          name="verdict"
          value="fail"
          variant={existing?.failed ? "danger" : "secondary"}
          className={existing?.failed ? "bg-danger-soft" : ""}
        >
          Fail
        </Button>
      </form>
      {existing && (
        <form action={clearAnnotationAction.bind(null, projectId, traceId, null)}>
          <Button variant="ghost">Clear</Button>
        </form>
      )}
    </div>
  );
}

/**
 * Agree / Disagree with one judge's finding. Stored as the human's own binary verdict for that
 * judge, so calibration compares two verdicts rather than an opinion about a verdict.
 */
export function FindingAgreement({
  projectId,
  traceId,
  judgeId,
  judgeFailed,
  humanFailed,
}: {
  projectId: string;
  traceId: string;
  judgeId: string;
  judgeFailed: boolean;
  humanFailed: boolean | null;
}) {
  const action = annotateTraceAction.bind(null, projectId, traceId, judgeId);
  const verdictFor = (agree: boolean) => ((agree ? judgeFailed : !judgeFailed) ? "fail" : "pass");
  if (humanFailed !== null) {
    const agreed = humanFailed === judgeFailed;
    return (
      <div className="flex items-center gap-2">
        <Badge tone={agreed ? "ok" : "warn"}>{agreed ? "you agreed" : "you disagreed"}</Badge>
        <form action={clearAnnotationAction.bind(null, projectId, traceId, judgeId)}>
          <Button variant="ghost">Undo</Button>
        </form>
      </div>
    );
  }
  return (
    <div className="flex gap-1">
      <form action={action}>
        <input type="hidden" name="verdict" value={verdictFor(true)} />
        <Button variant="secondary">Agree</Button>
      </form>
      <form action={action}>
        <input type="hidden" name="verdict" value={verdictFor(false)} />
        <Button variant="secondary">Disagree</Button>
      </form>
    </div>
  );
}
