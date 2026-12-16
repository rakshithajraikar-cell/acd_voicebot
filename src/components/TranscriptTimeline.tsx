import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Bot,
  CheckCircle2,
  CircleAlert,
  Gauge,
  PencilLine,
  UserRound,
  Volume2,
  VolumeX,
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

function getSpeechSynthesis(): SpeechSynthesis | null {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis?.speak !== 'function' ||
    typeof window.speechSynthesis?.cancel !== 'function' ||
    typeof SpeechSynthesisUtterance !== 'function'
  ) {
    return null;
  }

  return window.speechSynthesis;
}

export function TranscriptTimeline({ events, isSimulated = false }: TranscriptTimelineProps) {
  const timelineRef = useRef<HTMLDivElement>(null);
  const previousEventsRef = useRef(events);
  const hasMountedRef = useRef(false);
  const announcementTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSpeechRef = useRef<{
    segmentId: string;
    utterance: SpeechSynthesisUtterance;
  } | null>(null);
  const [speakingSegmentId, setSpeakingSegmentId] = useState<string | null>(null);
  const [autoSpeakEnabled, setAutoSpeakEnabled] = useState(true);
  const autoSpokenKeysRef = useRef<Set<string>>(new Set());
  const { announceAlert, announceStatus } = useLiveRegions();
  const speechSupported = getSpeechSynthesis() !== null;

  const stopSpeech = useCallback(
    (announce: boolean) => {
      if (!activeSpeechRef.current) return;
      activeSpeechRef.current = null;
      setSpeakingSegmentId(null);
      const speechSynthesis = getSpeechSynthesis();
      if (!speechSynthesis) {
        announceAlert('Speech playback is no longer available in this browser.');
        return;
      }

      try {
        speechSynthesis.cancel();
        if (announce) announceStatus('Speech playback stopped.');
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Unknown speech playback error.';
        announceAlert(`Could not stop speech playback: ${detail}`);
      }
    },
    [announceAlert, announceStatus],
  );

  const startSpeaking = useCallback(
    (segmentId: string, text: string) => {
      const speechSynthesis = getSpeechSynthesis();
      if (!speechSynthesis) return;

      if (activeSpeechRef.current) {
        activeSpeechRef.current = null;
        setSpeakingSegmentId(null);
        try {
          speechSynthesis.cancel();
        } catch (error) {
          const detail = error instanceof Error ? error.message : 'Unknown speech playback error.';
          announceAlert(`Could not stop the previous speech playback: ${detail}`);
          return;
        }
      }

      const spokenText = text.replace(/^AI Co-Pilot Answer:\s*/i, '').trim() || text;
      const utterance = new SpeechSynthesisUtterance(spokenText);
      activeSpeechRef.current = { segmentId, utterance };
      setSpeakingSegmentId(segmentId);
      utterance.onend = () => {
        if (activeSpeechRef.current?.utterance !== utterance) return;
        activeSpeechRef.current = null;
        setSpeakingSegmentId(null);
        announceStatus('Speech playback finished.');
      };
      utterance.onerror = (event) => {
        if (activeSpeechRef.current?.utterance !== utterance) return;
        activeSpeechRef.current = null;
        setSpeakingSegmentId(null);
        announceAlert(`Speech playback failed (${event.error}). Check browser speech settings.`);
      };

      try {
        speechSynthesis.speak(utterance);
        if (speechSynthesis.paused && typeof speechSynthesis.resume === 'function') {
          speechSynthesis.resume();
        }
      } catch (error) {
        if (activeSpeechRef.current?.utterance === utterance) {
          activeSpeechRef.current = null;
          setSpeakingSegmentId(null);
        }
        const detail = error instanceof Error ? error.message : 'Unknown speech playback error.';
        announceAlert(`Speech playback failed: ${detail}`);
      }
    },
    [announceAlert, announceStatus],
  );

  function speakResponse(segmentId: string, text: string) {
    if (activeSpeechRef.current?.segmentId === segmentId) {
      stopSpeech(true);
      return;
    }
    startSpeaking(segmentId, text);
  }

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

      if (autoSpeakEnabled && speechSupported) {
        const assistantUpdates = sortedChangedEvents.filter((event) => event.type === 'assistant');
        const latestAssistant = assistantUpdates[assistantUpdates.length - 1];
        if (latestAssistant) {
          const spokenKey = `${latestAssistant.segmentId}:${latestAssistant.revision}:${latestAssistant.text}`;
          if (!autoSpokenKeysRef.current.has(spokenKey)) {
            autoSpokenKeysRef.current.add(spokenKey);
            startSpeaking(latestAssistant.segmentId, latestAssistant.text);
          }
        }
      }
    }
  }, [announceStatus, autoSpeakEnabled, events, speechSupported, startSpeaking]);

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
      if (activeSpeechRef.current) {
        activeSpeechRef.current = null;
        try {
          getSpeechSynthesis()?.cancel();
        } catch (error) {
          console.error('Failed to stop speech playback when the transcript closed.', error);
        }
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
      <div className="transcript-speech-controls">
        <p className="transcript-speech-note">
          {autoSpeakEnabled
            ? 'Assistant responses speak automatically when received.'
            : 'Auto-speak is off. Use Speak response on any reply to listen.'}
        </p>
        {speechSupported && (
          <button
            className="button button-quiet"
            type="button"
            aria-pressed={autoSpeakEnabled}
            onClick={() => {
              const next = !autoSpeakEnabled;
              setAutoSpeakEnabled(next);
              if (!next) stopSpeech(false);
            }}
          >
            {autoSpeakEnabled ? 'Auto-speak: On' : 'Auto-speak: Off'}
          </button>
        )}
      </div>
      {!speechSupported && (
        <p className="transcript-speech-unavailable">
          Browser speech output is unavailable. Assistant responses remain available as text.
        </p>
      )}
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
                    {event.type === 'assistant' && event.isFinal && event.text.trim() && (
                      <button
                        className="button button-outline transcript-speech-button"
                        type="button"
                        aria-label={
                          speakingSegmentId === event.segmentId
                            ? 'Stop speaking assistant response'
                            : 'Speak assistant response'
                        }
                        disabled={!speechSupported}
                        onClick={() => speakResponse(event.segmentId, event.text)}
                      >
                        {speakingSegmentId === event.segmentId ? (
                          <VolumeX size={14} aria-hidden="true" />
                        ) : (
                          <Volume2 size={14} aria-hidden="true" />
                        )}
                        {speakingSegmentId === event.segmentId ? 'Stop speech' : 'Speak response'}
                      </button>
                    )}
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
