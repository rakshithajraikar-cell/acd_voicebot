import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CircleAlert, LoaderCircle, ShieldAlert } from 'lucide-react';
import {
  ApiClientError,
  createActionRequestKey,
  type ApiClient,
  type ClientMode,
} from '../api/client';
import type { ApprovalDecisionResponse, IdempotencyKey } from '../api/contracts';
import type { PendingApprovalRequest } from '../types';
import { ModeBanner } from './ModeBanner';

type DecisionFailureKind = 'timeout' | 'network' | 'http';

type DecisionState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'submitting'; decision: 'approve' | 'reject' }>
  | Readonly<{ status: 'success'; approved: boolean; response: ApprovalDecisionResponse }>
  | Readonly<{
      status: 'error';
      failureKind: DecisionFailureKind;
      httpStatus?: number;
      message: string;
    }>;

type ApprovalDecisionDialogProps = Readonly<{
  request: PendingApprovalRequest | null;
  client: Pick<ApiClient, 'submitApprovalDecision'>;
  mode?: ClientMode;
  onDecisionRecorded?: (result: {
    request: PendingApprovalRequest;
    approved: boolean;
    response: ApprovalDecisionResponse;
  }) => void;
  onStartNewRequest?: () => void;
}>;

export function ApprovalDecisionDialog({
  request,
  client,
  mode = 'live',
  onDecisionRecorded,
  onStartNewRequest,
}: ApprovalDecisionDialogProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [decisionState, setDecisionState] = useState<DecisionState>({ status: 'idle' });
  const [announcement, setAnnouncement] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const decisionResultHeadingRef = useRef<HTMLElement>(null);
  const decisionErrorHeadingRef = useRef<HTMLElement>(null);
  const previousDecisionStatusRef = useRef<DecisionState['status']>(decisionState.status);
  const attemptedActionKeysRef = useRef(new Set<string>());
  const decisionIdempotencyKeysRef = useRef(new Map<string, IdempotencyKey>());
  const isSubmittingRef = useRef(false);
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

  useEffect(() => {
    const previous = previousDecisionStatusRef.current;
    previousDecisionStatusRef.current = decisionState.status;
    if (decisionState.status === 'success' && previous !== 'success') {
      decisionResultHeadingRef.current?.focus();
    } else if (decisionState.status === 'error' && previous !== 'error') {
      decisionErrorHeadingRef.current?.focus();
    }
  }, [decisionState.status]);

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

  function handleDecisionKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
    }
  }

  async function submitDecision(approved: boolean) {
    if (
      !request ||
      !requestKey ||
      !client.submitApprovalDecision ||
      isSubmittingRef.current ||
      attemptedActionKeysRef.current.has(requestKey)
    ) {
      return;
    }

    isSubmittingRef.current = true;
    attemptedActionKeysRef.current.add(requestKey);
    const idempotencyKey =
      decisionIdempotencyKeysRef.current.get(requestKey) ?? createActionRequestKey('approval');
    decisionIdempotencyKeysRef.current.set(requestKey, idempotencyKey);
    const decision = approved ? 'approve' : 'reject';
    setDecisionState({ status: 'submitting', decision });
    setAnnouncement(`Sending ${decision} decision to the backend.`);

    try {
      const response = await client.submitApprovalDecision(
        {
          session_id: request.sessionId,
          action_id: request.actionId,
          approved,
        },
        { idempotencyKey },
      );
      if (activeRequestKeyRef.current !== requestKey) return;
      if (response.action_id !== request.actionId) {
        throw new Error('The backend response did not match this approval request.');
      }
      setDecisionState({ status: 'success', approved, response });
      // Guard: submitDecision only records the decision; callers must never invoke
      // action execution when approved === false or when the backend marks it rejected.
      onDecisionRecorded?.({ request, approved, response });
    } catch (error) {
      if (activeRequestKeyRef.current !== requestKey) return;
      let failureKind: DecisionFailureKind = 'http';
      let httpStatus: number | undefined;
      if (error instanceof ApiClientError) {
        if (error.kind === 'timeout' || error.status === 408 || error.status === 504) {
          failureKind = 'timeout';
          httpStatus = error.status;
        } else if (error.kind === 'network') {
          failureKind = 'network';
        } else {
          failureKind = 'http';
          httpStatus = error.status;
        }
      }
      const message =
        error instanceof Error && error.message.trim()
          ? error.message
          : 'The approval decision request failed.';
      setDecisionState({ status: 'error', failureKind, httpStatus, message });
    } finally {
      isSubmittingRef.current = false;
    }
  }

  if (!request) {
    return (
      <section className="panel tool-approval-panel" aria-labelledby="approval-heading">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">{mode === 'demo' ? 'DEMO PREVIEW' : 'BACKEND DECISION'}</p>
            <h2 id="approval-heading">Tool approval</h2>
          </div>
          <ModeBanner mode={mode} compact />
        </div>
        <p className="panel-description">
          No pending approval request has been received from the active session.
        </p>
      </section>
    );
  }

  const alreadyAttempted = requestKey ? attemptedActionKeysRef.current.has(requestKey) : false;
  const canSubmit = typeof client.submitApprovalDecision === 'function' && !alreadyAttempted;
  const isRejectedOutcome =
    decisionState.status === 'success' &&
    (!decisionState.approved || decisionState.response.status.includes('reject'));
  const stageBadgeLabel =
    decisionState.status === 'success'
      ? isRejectedOutcome
        ? 'Rejected'
        : 'Decision recorded'
      : decisionState.status === 'error'
        ? 'Failed'
        : 'Awaiting approval';

  function handleStartNewRequestClick() {
    setIsOpen(false);
    setDecisionState({ status: 'idle' });
    setAnnouncement('Starting a new request.');
    onStartNewRequest?.();
  }

  function renderDecisionResult(verificationDisclaimer: string) {
    if (decisionState.status !== 'success') return null;
    return (
      <div className="approval-backend-result" role="status" aria-live="polite">
        <ModeBanner mode={mode} compact />
        <strong ref={decisionResultHeadingRef} className="approval-result-heading" tabIndex={-1}>
          {isRejectedOutcome
            ? `Rejected. No action was taken. · ${decisionState.response.status}`
            : `Decision recorded · ${decisionState.response.status}`}
        </strong>
        <span>{decisionState.response.message}</span>
        <span>Approval only records your decision; execution is tracked as a separate step.</span>
        <span>{verificationDisclaimer}</span>
        {isRejectedOutcome && (
          <button
            className="button button-outline"
            type="button"
            aria-label="Start a new request"
            onClick={handleStartNewRequestClick}
          >
            Start a new request
          </button>
        )}
      </div>
    );
  }

  return (
    <section className="panel tool-approval-panel" aria-labelledby="approval-heading">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Approval requested</p>
          <h2 id="approval-heading">Tool approval</h2>
        </div>
        <ShieldAlert className="approval-preview-warning" size={17} aria-hidden="true" />
      </div>
      <ModeBanner mode={mode} compact />
      <p className="approval-stage-badge">
        <ShieldAlert size={14} aria-hidden="true" />
        <span>{stageBadgeLabel}</span>
      </p>
      <div className="approval-dialog-details">
        <p>
          <strong>Operation summary:</strong> {request.toolName}
          {request.message ? ` — ${request.message}` : ''}
        </p>
        <p>
          <strong>Risk level:</strong> {request.riskLevel}
        </p>
      </div>
      <p className="panel-description">
        A pending approval event was received. The backend decision route is not verified to resolve
        workflow state or control execution; a response is not proof of either.
      </p>
      {!isOpen && decisionState.status === 'idle' && !alreadyAttempted && (
        <div className="approval-dialog-actions">
          <button
            className="button button-outline"
            type="button"
            onKeyDown={handleDecisionKeyDown}
            onClick={() => void submitDecision(false)}
            disabled={!canSubmit || decisionState.status !== 'idle'}
          >
            Reject action
          </button>
          <button
            className="button button-primary"
            type="button"
            onKeyDown={handleDecisionKeyDown}
            onClick={() => void submitDecision(true)}
            disabled={!canSubmit || decisionState.status !== 'idle'}
          >
            Approve action
          </button>
        </div>
      )}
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

      {!isOpen &&
        renderDecisionResult(
          'This response does not confirm workflow completion or executor safety.',
        )}
      {!isOpen && decisionState.status === 'error' && (
        <div
          className="approval-backend-error"
          data-failure-kind={decisionState.failureKind}
          role="alert"
          aria-live="assertive"
        >
          <strong ref={decisionErrorHeadingRef} className="approval-result-heading" tabIndex={-1}>
            {decisionState.failureKind === 'timeout'
              ? 'Decision request timed out'
              : decisionState.failureKind === 'network'
                ? 'Network error sending decision'
                : decisionState.httpStatus !== undefined
                  ? `Backend decision request failed (HTTP ${decisionState.httpStatus})`
                  : 'Backend decision request failed'}
          </strong>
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
            <ModeBanner mode={mode} compact />
            <p className="approval-stage-badge">
              <ShieldAlert size={14} aria-hidden="true" />
              <span>{stageBadgeLabel}</span>
            </p>
            <div id="approval-dialog-description" className="approval-dialog-details">
              <p>
                <strong>Action:</strong> {request.toolName}
              </p>
              <p>
                <strong>Risk level:</strong> {request.riskLevel}
              </p>
              <p>
                <strong>Operation summary:</strong>{' '}
                {request.message || 'No explanation was provided.'}
              </p>
            </div>
            <p id="approval-dialog-warning" className="approval-dialog-warning">
              <CircleAlert size={16} aria-hidden="true" />
              The event contains no affected-resource or operation details. The current backend
              route is not verified at the workflow/executor boundary. Rejecting here does not prove
              that execution was prevented.
            </p>

            {renderDecisionResult('Execution and final workflow state remain unverified.')}
            {decisionState.status === 'error' && (
              <div
                className="approval-backend-error"
                data-failure-kind={decisionState.failureKind}
                role="alert"
                aria-live="assertive"
              >
                <strong
                  ref={decisionErrorHeadingRef}
                  className="approval-result-heading"
                  tabIndex={-1}
                >
                  {decisionState.failureKind === 'timeout'
                    ? 'Decision request timed out'
                    : decisionState.failureKind === 'network'
                      ? 'Network error sending decision'
                      : decisionState.httpStatus !== undefined
                        ? `Decision request failed (HTTP ${decisionState.httpStatus})`
                        : 'Decision request failed'}
                </strong>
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
                      onKeyDown={handleDecisionKeyDown}
                      onClick={() => void submitDecision(false)}
                      disabled={!canSubmit || decisionState.status !== 'idle'}
                    >
                      Reject action
                    </button>
                    <button
                      className="button button-primary"
                      type="button"
                      onKeyDown={handleDecisionKeyDown}
                      onClick={() => void submitDecision(true)}
                      disabled={!canSubmit || decisionState.status !== 'idle'}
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
