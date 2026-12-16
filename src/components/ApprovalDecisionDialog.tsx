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
import { useLiveRegions } from './liveRegionContext';
import { ModeBanner } from './ModeBanner';

type DecisionFailureKind = 'timeout' | 'network' | 'http';

type DecisionState =
  | Readonly<{ status: 'idle' }>
  | Readonly<{ status: 'submitting'; decision: 'approve' | 'reject'; isRetrying?: boolean }>
  | Readonly<{ status: 'success'; approved: boolean; response: ApprovalDecisionResponse }>
  | Readonly<{
      status: 'error';
      decision: 'approve' | 'reject';
      failureKind: DecisionFailureKind;
      httpStatus?: number;
      message: string;
    }>;

type ApprovalDecisionDialogProps = Readonly<{
  request: PendingApprovalRequest | null;
  client: Pick<ApiClient, 'submitApprovalDecision'>;
  mode?: ClientMode;
  backendDemoMode?: boolean;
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
  backendDemoMode = false,
  onDecisionRecorded,
  onStartNewRequest,
}: ApprovalDecisionDialogProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [decisionState, setDecisionState] = useState<DecisionState>({ status: 'idle' });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const resultHeadingRef = useRef<HTMLElement>(null);
  const failureHeadingRef = useRef<HTMLElement>(null);
  const previousDecisionStatusRef = useRef<DecisionState['status']>(decisionState.status);
  const attemptedActionKeysRef = useRef(new Set<string>());
  const decisionIdempotencyKeysRef = useRef(new Map<string, IdempotencyKey>());
  const isSubmittingRef = useRef(false);
  const wasOpenRef = useRef(false);
  const requestKey = request ? `${request.sessionId}\u0000${request.actionId}` : undefined;
  const decisionActionDescription =
    request?.message?.trim() || request?.toolName.replace(/[_-]+/g, ' ') || 'this operation';
  const activeRequestKeyRef = useRef(requestKey);
  const previousRequestKeyRef = useRef(requestKey);
  const { announceAlert, announceStatus, clearAlert } = useLiveRegions();

  useEffect(() => {
    activeRequestKeyRef.current = requestKey;
    if (previousRequestKeyRef.current === requestKey) return;
    previousRequestKeyRef.current = requestKey;
    clearAlert();
    setDecisionState({ status: 'idle' });
    setIsOpen(false);
  }, [clearAlert, requestKey]);

  useEffect(() => {
    if (!isOpen) {
      if (wasOpenRef.current) {
        if (openerRef.current?.isConnected) {
          openerRef.current.focus();
        } else {
          resultHeadingRef.current?.focus();
        }
        openerRef.current = null;
        wasOpenRef.current = false;
      }
      return;
    }

    wasOpenRef.current = true;
    titleRef.current?.focus();

    function keepFocusInDialog(event: FocusEvent) {
      const dialog = dialogRef.current;
      if (!dialog || !(event.target instanceof Node) || dialog.contains(event.target)) return;

      const firstFocusable = dialog.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (firstFocusable ?? titleRef.current)?.focus();
    }

    document.addEventListener('focusin', keepFocusInDialog);
    return () => document.removeEventListener('focusin', keepFocusInDialog);
  }, [isOpen]);

  useEffect(() => {
    const previous = previousDecisionStatusRef.current;
    previousDecisionStatusRef.current = decisionState.status;
    if (previous === decisionState.status) return;

    if (decisionState.status === 'submitting') {
      clearAlert();
      announceStatus(
        decisionState.isRetrying ? 'Retrying approval decision…' : 'Sending approval decision…',
      );
      return;
    }
    if (decisionState.status === 'success') {
      clearAlert();
      resultHeadingRef.current?.focus();
      if (!onDecisionRecorded) {
        announceStatus(
          decisionState.approved ? 'Approval decision recorded.' : 'Request rejected.',
        );
      }
      return;
    }
    if (decisionState.status === 'error') {
      failureHeadingRef.current?.focus();
      const errorTitle =
        decisionState.failureKind === 'timeout'
          ? 'Approval decision timed out.'
          : decisionState.failureKind === 'network'
            ? 'Network error sending approval decision.'
            : 'Approval decision failed.';
      announceAlert(`${errorTitle} ${decisionState.message}`);
    }
  }, [announceAlert, announceStatus, clearAlert, decisionState, onDecisionRecorded]);

  function openDialog() {
    if (!request) return;
    const activeElement = document.activeElement;
    openerRef.current =
      activeElement instanceof HTMLElement ? activeElement : triggerRef.current;
    announceStatus(`Approval review opened for ${request.toolName}.`);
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
    const isRetrying = decisionState.status === 'error' && decisionState.failureKind === 'timeout';
    setDecisionState({ status: 'submitting', decision, isRetrying });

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
      const hasExpectedStatus =
        mode === 'demo'
          ? approved
            ? response.status === 'approved' ||
              response.status === 'simulated_completed' ||
              response.status === 'approved_and_executed'
            : response.status === 'rejected_by_user'
          : approved
            ? response.status === 'approved_and_executed'
            : response.status === 'rejected_by_user';
      if (!hasExpectedStatus) {
        throw new Error('The backend did not confirm the requested approval outcome.');
      }
      if (mode === 'live') {
        if (
          response.session_id !== request.sessionId ||
          !response.workflow_id ||
          !response.step_id ||
          !response.correlation_id ||
          (request.workflowId && response.workflow_id !== request.workflowId) ||
          (request.stepId && response.step_id !== request.stepId) ||
          (request.correlationId && response.correlation_id !== request.correlationId) ||
          response.tool_status !== (approved ? 'executed' : 'cancelled')
        ) {
          throw new Error('The backend response did not confirm the correlated tool outcome.');
        }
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
      setDecisionState({ status: 'error', decision, failureKind, httpStatus, message });
      if (failureKind === 'timeout') {
        attemptedActionKeysRef.current.delete(requestKey);
      }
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
          <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
        </div>
        <p className="panel-description">
          No pending approval request has been received from the active session.
        </p>
      </section>
    );
  }

  const alreadyAttempted = requestKey ? attemptedActionKeysRef.current.has(requestKey) : false;
  const canSubmit = typeof client.submitApprovalDecision === 'function' && !alreadyAttempted;
  const canRetryTimedOutDecision =
    decisionState.status === 'error' && decisionState.failureKind === 'timeout';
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
    announceStatus('Starting a new request.');
    onStartNewRequest?.();
  }

  function renderDecisionResult(verificationDisclaimer: string) {
    if (decisionState.status !== 'success') return null;
    return (
      <div className="approval-backend-result">
        <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
        <strong ref={resultHeadingRef} className="approval-result-heading" tabIndex={-1}>
          {isRejectedOutcome
            ? `Rejected. No action was taken. · ${decisionState.response.status}`
            : `Decision recorded · ${decisionState.response.status}`}
        </strong>
        <span>{decisionState.response.message}</span>
        {typeof decisionState.response.result?.filename === 'string' && (
          <span>Saved note: {decisionState.response.result.filename}</span>
        )}
        {typeof decisionState.response.result?.output === 'string' && (
          <span>{decisionState.response.result.output}</span>
        )}
        <span>
          {mode === 'demo'
            ? 'The demo records the decision but does not write a real note.'
            : backendDemoMode
              ? 'This backend is in demo mode and does not write a real note.'
              : isRejectedOutcome
                ? 'The backend rejected the action without dispatching it.'
                : 'The backend reports that the approved note was saved.'}
        </span>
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
      <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
      {mode === 'demo' && (
        <p className="workflow-step-simulated" role="note">
          Simulated
        </p>
      )}
      <p className="approval-stage-badge">
        <ShieldAlert size={14} aria-hidden="true" />
        <span>{stageBadgeLabel}</span>
      </p>
      <div className="approval-dialog-details">
        <p>
          <strong>Operation summary:</strong>{' '}
          {request.operationSummary || request.message || request.toolName}
        </p>
        <p>
          <strong>Affected resource:</strong> {request.affectedResource || 'Not provided'}
        </p>
        <p>
          <strong>Risk level:</strong> {request.riskLevel}
        </p>
        {request.preview && (
          <div className="approval-note-preview">
            <strong>Note content to be saved:</strong>
            <pre>{request.preview}</pre>
          </div>
        )}
      </div>
      <p className="panel-description">
        The approval decision response is checked against this session and action. Workflow progress
        is confirmed separately by correlated session events.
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
      {!isOpen && decisionState.status === 'idle' && !alreadyAttempted && (
        <div className="approval-dialog-actions">
          <button
            className="button button-danger"
            type="button"
            aria-label={`Reject action: ${decisionActionDescription}`}
            onKeyDown={handleDecisionKeyDown}
            onClick={() => void submitDecision(false)}
            disabled={!canSubmit || decisionState.status !== 'idle'}
          >
            Reject action
          </button>
          <button
            className="button button-primary"
            type="button"
            aria-label={`Approve action: ${decisionActionDescription}`}
            onKeyDown={handleDecisionKeyDown}
            onClick={() => void submitDecision(true)}
            disabled={!canSubmit || decisionState.status !== 'idle'}
          >
            Approve action
          </button>
        </div>
      )}

      {!isOpen &&
        renderDecisionResult(
          mode === 'demo'
            ? 'Demo mode uses mock data and does not execute a production action.'
            : backendDemoMode
              ? 'Backend demo mode simulates tool results; no note is written.'
              : 'Approval state is held in memory and is lost on backend restart.',
        )}
      {!isOpen && decisionState.status === 'error' && (
        <div
          className="approval-backend-error"
          data-failure-kind={decisionState.failureKind}
        >
          <strong ref={failureHeadingRef} className="approval-result-heading" tabIndex={-1}>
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
            {canRetryTimedOutDecision
              ? 'The first request may have been processed. Retrying the same decision returns the existing result instead of executing it twice.'
              : 'Backend state may be unknown. This interface will not resubmit because duplicate decision handling has not been verified.'}
          </span>
          {canRetryTimedOutDecision && (
            <button
              className="button button-outline"
              type="button"
              onClick={() => void submitDecision(decisionState.decision === 'approve')}
            >
              Retry
            </button>
          )}
        </div>
      )}
      {!isOpen && decisionState.status === 'submitting' && (
        <>
          <p className="approval-dialog-submitting">
            <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
            {decisionState.isRetrying
              ? 'Retrying…'
              : `Sending ${decisionState.decision} decision…`}
          </p>
          {decisionState.isRetrying && (
            <button className="button button-outline" type="button" disabled>
              Retry
            </button>
          )}
        </>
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
            <ModeBanner mode={mode} compact backendDemoMode={backendDemoMode} />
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
                {request.operationSummary || request.message || request.toolName}
              </p>
              <p>
                <strong>Affected resource:</strong> {request.affectedResource || 'Not provided'}
              </p>
              {request.preview && (
                <div className="approval-note-preview">
                  <strong>Note content to be saved:</strong>
                  <pre>{request.preview}</pre>
                </div>
              )}
            </div>
            <p id="approval-dialog-warning" className="approval-dialog-warning">
              <CircleAlert size={16} aria-hidden="true" />
              {mode === 'demo'
                ? 'This decision only affects the local mock scenario; no production action is executed.'
                : backendDemoMode
                  ? 'This backend is in demo mode; approvals and tool results are simulated.'
                  : 'Approving creates the displayed note in the configured notes directory. No shell commands, deletes, or other file writes are permitted.'}
            </p>

            {renderDecisionResult(
              mode === 'demo'
                ? 'Demo mode uses mock data and does not execute a production action.'
                : backendDemoMode
                  ? 'Backend demo mode simulates tool results; no note is written.'
                  : 'Approval state is held in memory and is lost on backend restart.',
            )}
            {decisionState.status === 'error' && (
              <div
                className="approval-backend-error"
                data-failure-kind={decisionState.failureKind}
              >
                <strong
                  ref={failureHeadingRef}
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
                  {canRetryTimedOutDecision
                    ? 'The first request may have been processed. Retrying the same decision returns the existing result instead of executing it twice.'
                    : 'Backend state may be unknown. Duplicate decision handling is unverified, so no automatic retry is offered.'}
                </span>
                {canRetryTimedOutDecision && (
                  <button
                    className="button button-outline"
                    type="button"
                    onClick={() => void submitDecision(decisionState.decision === 'approve')}
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            {decisionState.status === 'idle' && (
              <>
                {!client.submitApprovalDecision && (
                  <p className="approval-dialog-unavailable">
                    The configured client does not provide the backend decision route. No decision
                    has been sent.
                  </p>
                )}
                {alreadyAttempted ? (
                  <p className="approval-dialog-unavailable">
                    A decision request for this action was already attempted in this session.
                    Duplicate handling is not verified, so it cannot be resubmitted.
                  </p>
                ) : (
                  <div className="approval-dialog-actions">
                    <button
                      className="button button-danger"
                      type="button"
                      aria-label={`Reject action: ${decisionActionDescription}`}
                      onKeyDown={handleDecisionKeyDown}
                      onClick={() => void submitDecision(false)}
                      disabled={!canSubmit || decisionState.status !== 'idle'}
                    >
                      Reject action
                    </button>
                    <button
                      className="button button-primary"
                      type="button"
                      aria-label={`Approve action: ${decisionActionDescription}`}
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
              <>
                <p className="approval-dialog-submitting">
                  <LoaderCircle className="loading-spinner" size={15} aria-hidden="true" />
                  {decisionState.isRetrying
                    ? 'Retrying…'
                    : `Sending ${decisionState.decision} decision…`}
                </p>
                {decisionState.isRetrying && (
                  <button className="button button-outline" type="button" disabled>
                    Retry
                  </button>
                )}
              </>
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
