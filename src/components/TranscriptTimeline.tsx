import { useEffect, useRef } from 'react';
import {
  AudioLines,
  Bot,
  CheckCircle2,
  CircleAlert,
  Gauge,
  PencilLine,
  UserRound,
} from 'lucide-react';
import { upsertTranscriptEvent } from '../stores/transcriptStore';
import type { TranscriptEvent } from '../types';
import { useLiveRegions } from './liveRegionContext';

type TranscriptTimelineProps = {
  events: readonly TranscriptEvent[];
  isSimulated?: boolean;
};

function formatTimestamp(timestamp: string): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

function SpeakerIcon({ type }: { type: TranscriptEvent['type'] }) {
  if (type === 'user') return <UserRound size={15} aria-hidden="true" />;
  if (type === 'assistant') return <Bot size={15} aria-hidden="true" />;
  return <AudioLines size={14} aria-hidden="true" />;
}

function getSpeakerLabel(type: TranscriptEvent['type']): string {
  if (type === 'user') return 'You';
  if (type === 'assistant') return 'Assistant';
  return 'System';
}

function RevisedLabel() {
  return (
    <span className="transcript-revised-label">
      <PencilLine size={10} aria-hidden="true" />
      Revised
    </span>
  );
}

function FinalTranscriptLabel() {
  return (
    <span className="transcript-final-label">
      <CheckCircle2 size={10} aria-hidden="true" />
      Transcript received
    </span>
  );
}

function SimulatedTranscriptLabel() {
  return (
    <span className="transcript-simulated-label">
      <CircleAlert size={10} aria-hidden="true" />
      Simulated
    </span>
  );
}

function ConfidenceLabel({ confidence }: { confidence: number }) {
  const percentage = Math.round(confidence * 100);

  return (
    <span className="transcript-confidence-label" aria-label={`Confidence: ${percentage}%`}>
      <Gauge size={10} aria-hidden="true" />
      Confidence: {percentage}%
    </span>
  );
}

function compareEvents(a: TranscriptEvent, b: TranscriptEvent): number {
  const timestampDifference = Date.parse(a.timestamp) - Date.parse(b.timestamp);
  if (timestampDifference !== 0) return timestampDifference;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function TranscriptTimeline({ events, isSimulated = false }: TranscriptTimelineProps) {
  const timelineRef = useRef<HTMLDivElement>(null);
  const previousEventsRef = useRef(events);
  const hasMountedRef = useRef(false);
  const announcementTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { announceStatus } = useLiveRegions();

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      previousEventsRef.current = events;
      return;
    }

    const previousEventsBySegment = new Map(
      previousEventsRef.current.map((event) => [event.segmentId, event]),
    );
    const changedEvents = events.filter((event) => {
      if (!event.isFinal || event.type === 'system') return false;
      const previousEvent = previousEventsBySegment.get(event.segmentId);
      return (
        !previousEvent ||
        previousEvent.text !== event.text ||
        previousEvent.isFinal !== event.isFinal ||
        previousEvent.revision !== event.revision ||
        previousEvent.revisedAt !== event.revisedAt
      );
    });
    previousEventsRef.current = events;

    if (changedEvents.length > 0) {
      const sortedChangedEvents = [...changedEvents].sort(compareEvents);
      const latestChangedEvent = sortedChangedEvents[sortedChangedEvents.length - 1];
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current);
        announcementTimerRef.current = null;
      }

      const speakerLabel = getSpeakerLabel(latestChangedEvent.type);
      const previousEvent = previousEventsBySegment.get(latestChangedEvent.segmentId);
      const isRevision =
        previousEvent !== undefined &&
        previousEvent.isFinal &&
        (latestChangedEvent.revision > previousEvent.revision ||
          latestChangedEvent.revisedAt !== previousEvent.revisedAt);
      const updateAnnouncement = isRevision
        ? `Transcript revised. ${speakerLabel}: ${latestChangedEvent.text}`
        : `${speakerLabel}: ${latestChangedEvent.text}`;
      announcementTimerRef.current = setTimeout(() => {
        announceStatus(updateAnnouncement);
        announcementTimerRef.current = null;
      }, 300);
    }
  }, [announceStatus, events]);

  useEffect(() => {
    const timeline = timelineRef.current;
    if (timeline) {
      if (typeof timeline.scrollTo === 'function') {
        timeline.scrollTo({ top: timeline.scrollHeight, behavior: 'smooth' });
      } else {
        timeline.scrollTop = timeline.scrollHeight;
      }
    }
  }, [events]);

  useEffect(
    () => () => {
      if (announcementTimerRef.current !== null) {
        clearTimeout(announcementTimerRef.current);
      }
    },
    [],
  );

  if (events.length === 0) {
    return (
      <div className="empty-transcript">
        <span className="empty-icon">
          <AudioLines size={20} aria-hidden="true" />
        </span>
        <strong>No transcript yet</strong>
        <span>Start a session to see events here.</span>
      </div>
    );
  }

  const deduplicatedEvents = events.reduce<TranscriptEvent[]>(upsertTranscriptEvent, []);
  const sortedEvents = [...deduplicatedEvents].sort(compareEvents);

  return (
    <>
      <div
        ref={timelineRef}
        className="transcript-scroll-region"
        role="region"
        aria-label="Conversation transcript"
        tabIndex={0}
      >
        <ol className="transcript-list">
          {sortedEvents.map((event) => (
            <li
              className={`transcript-item transcript-${event.type} ${
                event.isFinal ? 'transcript-item-final' : 'transcript-item-interim'
              }`}
              key={event.segmentId}
              data-segment-id={event.segmentId}
              data-final={event.isFinal}
              data-revision={event.revision}
            >
              {event.type === 'system' ? (
                <div className="timeline-notice">
                  <span className="timeline-notice-icon">
                    <SpeakerIcon type={event.type} />
                  </span>
                  <span className="timeline-notice-speaker">{getSpeakerLabel(event.type)}</span>
                  <span className="timeline-notice-text">{event.text}</span>
                  {(event.revision > 1 || event.revisedAt) && <RevisedLabel />}
                  {event.confidence !== undefined && (
                    <ConfidenceLabel confidence={event.confidence} />
                  )}
                  {isSimulated && <SimulatedTranscriptLabel />}
                  <time dateTime={event.timestamp}>{formatTimestamp(event.timestamp)}</time>
                </div>
              ) : (
                <>
                  <span
                    className={`speaker-avatar speaker-${event.speaker.toLowerCase().replace('-', '')}`}
                  >
                    <SpeakerIcon type={event.type} />
                  </span>
                  <div className="transcript-content">
                    <div className="transcript-meta">
                      <strong>{getSpeakerLabel(event.type)}</strong>
                      <time dateTime={event.timestamp}>{formatTimestamp(event.timestamp)}</time>
                      {event.type === 'assistant' && <span className="assistant-tag">AI</span>}
                      {(event.revision > 1 || event.revisedAt) && <RevisedLabel />}
                      {event.confidence !== undefined && (
                        <ConfidenceLabel confidence={event.confidence} />
                      )}
                      {isSimulated && <SimulatedTranscriptLabel />}
                      {!event.isFinal ? (
                        <span className="transcript-interim-label">Listening · interim</span>
                      ) : (
                        event.type === 'user' && <FinalTranscriptLabel />
                      )}
                    </div>
                    <p>{event.text}</p>
                  </div>
                </>
              )}
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
