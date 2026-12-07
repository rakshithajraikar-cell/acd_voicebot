import { useRef, useState } from 'react';
import { CheckCircle2, CircleAlert, CircleX } from 'lucide-react';
import { ModeBanner } from './ModeBanner';

type ToolDecision = 'pending' | 'approved' | 'rejected' | null;

const decisionCopy: Record<Exclude<ToolDecision, null>, string> = {
  pending:
    'Awaiting your choice in this simulation. Simulated, not real backend enforcement. Local rejection does not prove backend safety.',
  approved:
    'Approval simulated, not real backend enforcement. No decision was sent; no tool was executed. Simulated, not real backend enforcement.',
  rejected:
    'Rejection simulated, not real backend enforcement. No decision was sent; no tool was executed. Simulated, not real backend enforcement; local rejection does not prove backend safety.',
};

export function ToolApprovalDemo() {
  const [decision, setDecision] = useState<ToolDecision>(null);
  const [announcement, setAnnouncement] = useState('');
  const requestButtonRef = useRef<HTMLButtonElement>(null);

  function decide(nextDecision: Exclude<ToolDecision, null>) {
    setDecision(nextDecision);
    setAnnouncement(
      `Local approval preview choice recorded: ${nextDecision}. Simulated, not real backend enforcement. No decision was sent; no tool was executed.`,
    );
    requestButtonRef.current?.focus();
  }

  return (
    <section className="panel tool-approval-panel" aria-labelledby="tool-approval-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">MOCK PREVIEW · NO BACKEND ENFORCEMENT</p>
          <h2 id="tool-approval-heading">Tool approval preview</h2>
        </div>
        <span className="approval-preview-warning" aria-hidden="true">
          <CircleAlert size={16} />
        </span>
      </div>
      <ModeBanner mode="demo" compact />
      <p className="panel-description">
        Simulated, not real backend enforcement. This local preview sends no decision and cannot
        execute a tool. Local rejection does not prove backend safety.
      </p>
      <button
        ref={requestButtonRef}
        className="button button-outline"
        type="button"
        aria-label="Open mock approval preview"
        onClick={() => {
          if (decision !== 'pending') {
            setDecision('pending');
            setAnnouncement(
              'Local approval preview opened. Simulated, not real backend enforcement.',
            );
          }
        }}
      >
        Open mock approval preview
      </button>
      <div
        className="visually-hidden"
        role="status"
        aria-label="Approval preview announcements"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>
      {decision && (
        <div
          className={`tool-approval-request tool-approval-${decision}`}
          role="group"
          aria-label={decision === 'pending' ? 'Mock approval preview' : 'Mock approval result'}
        >
          <ModeBanner mode="demo" compact />
          <p>
            <strong>Mock request:</strong> Draft a meeting agenda
          </p>
          <p className="tool-approval-decision">
            {decision === 'approved' ? (
              <CheckCircle2 size={15} aria-hidden="true" />
            ) : decision === 'rejected' ? (
              <CircleX size={15} aria-hidden="true" />
            ) : (
              <CircleAlert size={15} aria-hidden="true" />
            )}
            {decisionCopy[decision]}
          </p>
          {decision === 'pending' && (
            <div className="tool-approval-actions">
              <button
                className="button button-primary"
                type="button"
                onClick={() => decide('approved')}
              >
                Simulate approve
              </button>
              <button
                className="button button-danger"
                type="button"
                onClick={() => decide('rejected')}
              >
                Simulate reject
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
