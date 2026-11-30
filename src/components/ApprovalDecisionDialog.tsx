import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CircleAlert, LoaderCircle, ShieldAlert } from 'lucide-react';
import type { ApiClient } from '../api/client';
import type { ApprovalDecisionResponse } from '../api/contracts';
import type { PendingApprovalRequest } from '../types';

type DecisionState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'submitting'; decision: 'approve' | 'reject' }>
  | Readonly<{ status: 'success'; response: ApprovalDecisionResponse }>
  | Readonly<{ status: 'error'; message: string }>;

type ApprovalDecisionDialogProps = Readonly<{
  request: PendingApprovalRequest | null;
  client: Pick<ApiClient, 'submitApprovalDecision'>;
}>;

export function ApprovalDecisionDialog({ request, client }: ApprovalDecisionDialogProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [decisionState, setDecisionState] = useState<DecisionState>({ status: 'idle' });
  const [announcement, setAnnouncement] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const attemptedActionKeysRef = useRef(new Set<string>());
  const wasOpenRef = useRef(false);
  const requestKey = request ? `${request.sessionId}\u0000${request.actionId}` : undefined;
  const activeRequestKeyRef = useRef(requestKey);
  const requestAnnouncement = request
    ? `A backend approval request for ${request.toolName} is ready for review.`
    : '';
  const previousRequestKeyRef = useRef(requestKey);

  useEffect(() => {
    activeRequestKeyRef.current = requestKey;
    if (previousRequestKeyRef.current === requestKey) return;
    previousRequestKeyRef.current = requestKey;
    setDecisionState({ status: 'idle' });
    setIsOpen(false);
  }, [requestKey]);

  useEffect(() => {
    setAnnouncement(requestAnnouncement);
  }, [request?.eventId, requestAnnouncement]);

  useEffect(() => {
    if (!isOpen) {
      if (wasOpenRef.current) {
        triggerRef.current?.focus();
        wasOpenRef.current = false;
      }
      return;
    }

    wasOpenRef.current = true;
    titleRef.current?.focus();
  }, [isOpen]);

  function openDialog() {
    if (!request) return;
    setAnnouncement(
      `Approval review opened for ${request.toolName}. Review the risk and available details before deciding.`,
    );
    setIsOpen(true);
  }

  function closeDialog() {
    setIsOpen(false);
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDialog();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusableElements = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusableElements?.length) {
      event.preventDefault();
      titleRef.current?.focus();
      return;
    }

    const first = focusableElements[0];
    const last = focusableElements[focusableElements.length - 1];
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === titleRef.current)
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function submitDecision(approved: boolean) {
    if (
      !request ||
      !requestKey ||
      !client.submitApprovalDecision ||
      attemptedActionKeysRef.current.has(requestKey)
    ) {
      return;
    }

    attemptedActionKeysRef.current.add(requestKey);
    const decision = approved ? 'approve' : 'reject';
    setDecisionState({ status: 'submitting', decision });
    setAnnouncement(`Sending ${decision} decision to the backend.`);

    try {
      const response = await client.submitApprovalDecision({
        session_id: request.sessionId,
        action_id: request.actionId,
        approved,
      });
      if (activeRequestKeyRef.current !== requestKey) return;
      if (response.action_id !== request.actionId) {
        throw new Error('The backend response did not match this approval request.');
      }
      setDecisionState({ status: 'success', response });
    } catch (error) {
      if (activeRequestKeyRef.current !== requestKey) return;
      const message =
        error instanceof Error && error.message.trim()
          ? error.message
          : 'The approval decision request failed.';
      setDecisionState({ status: 'error', message });
    }
  }

  if (!request) {
    return (
      <section className="panel tool-approval-panel" aria-labelledby="approval-heading">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">BACKEND DECISION</p>
            <h2 id="approval-heading">Tool approval</h2>
          </div>
        </div>
        <p className="panel-description">
          No pending approval request has been received from the active session.
        </p>
      </section>
    );
  }

  const alreadyAttempted = requestKey ? attemptedActionKeysRef.current.has(requestKey) : false;
  const canSubmit = typeof client.submitApprovalDecision === 'function' && !alreadyAttempted;

  return (
    <section className="panel tool-approval-panel" aria-labelledby="approval-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">BACKEND DECISION REQUEST</p>
          <h2 id="approval-heading">Tool approval</h2>
        </div>
        <ShieldAlert className="approval-preview-warning" size={17} aria-hidden="true" />
      </div>
      <p className="panel-description">
        A pending approval event was received. The backend decision route is not verified to resolve
        workflow state or control execution; a response is not proof of either.
      </p>
      <button
        ref={triggerRef}
        className="button button-outline"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={openDialog}
      >
        Review {request.toolName} request
      </button>

      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      {!isOpen && decisionState.status === 'success' && (
        <div className="approval-backend-result" role="status" aria-live="polite">
          <strong>Backend response · {decisionState.response.status}</strong>
          <span>{decisionState.response.message}</span>
          <span>This response does not confirm workflow completion or executor safety.</span>
        </div>
      )}
      {!isOpen && decisionState.status === 'error' && (
        <div className="approval-backend-error" role="alert">
          <strong>Backend decision request failed</strong>
          <span>{decisionState.message}</span>
          <span>
            Backend state may be unknown. This interface will not resubmit because duplicate
            decision handling has not been verified.
          </span>
        </div>
      )}

      {isOpen && (
        <div className="approval-dialog-layer">
          <div className="approval-dialog-backdrop" aria-hidden="true" />
          <section
            ref={dialogRef}
            className="approval-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approval-dialog-title"
            aria-describedby="approval-dialog-description approval-dialog-warning"
            onKeyDown={handleDialogKeyDown}
          >
            <h3 ref={titleRef} id="approval-dialog-title" tabIndex={-1}>
              Review tool approval
            </h3>
            <div id="approval-dialog-description" className="approval-dialog-details">
              <p>
                <strong>Action:</strong> {request.toolName}
              </p>
              <p>
                <strong>Risk level:</strong> {request.riskLevel}
              </p>
              <p>
                <strong>Backend explanation:</strong>{' '}
                {request.message || 'No explanation was provided.'}
              </p>
            </div>
            <p id="approval-dialog-warning" className="approval-dialog-warning">
              <CircleAlert size={16} aria-hidden="true" />
              The event contains no affected-resource or operation details. The current backend
              route is not verified at the workflow/executor boundary. Rejecting here does not prove
              that execution was prevented.
            </p>

            {decisionState.status === 'success' && (
              <div className="approval-backend-result" role="status" aria-live="polite">
                <strong>Backend response · {decisionState.response.status}</strong>
                <span>{decisionState.response.message}</span>
                <span>Execution and final workflow state remain unverified.</span>
              </div>
            )}
            {decisionState.status === 'error' && (
              <div className="approval-backend-error" role="alert">
                <strong>Decision request failed</strong>
                <span>{decisionState.message}</span>
                <span>
                  Backend state may be unknown. Duplicate decision handling is unverified, so no
                  automatic retry is offered.
                </span>
              </div>
            )}

            {decisionState.status === 'idle' && (
              <>
                {!client.submitApprovalDecision && (
                  <p className="approval-dialog-unavailable" role="status">
                    The configured client does not provide the backend decision route. No decision
                    has been sent.
                  </p>
                )}
                {alreadyAttempted ? (
                  <p className="approval-dialog-unavailable" role="status">
                    A decision request for this action was already attempted in this session.
                    Duplicate handling is not verified, so it cannot be resubmitted.
                  </p>
                ) : (
                  <div className="approval-dialog-actions">
                    <button
                      className="button button-outline"
                      type="button"
                      onClick={() => void submitDecision(false)}
                      disabled={!canSubmit}
                    >
                      Reject action
                    </button>
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => void submitDecision(true)}
                      disabled={!canSubmit}
                    >
                      Approve action
                    </button>
                  </div>
                )}
              </>
            )}
            {decisionState.status === 'submitting' && (
              <p className="approval-dialog-submitting" role="status" aria-live="polite">
                <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
                Sending {decisionState.decision} decision…
              </p>
            )}
            <button
              className="button button-outline approval-dialog-close"
              type="button"
              onClick={closeDialog}
            >
              Close review
            </button>
          </section>
        </div>
      )}
    </section>
  );
}
