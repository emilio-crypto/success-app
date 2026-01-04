'use client';

import React from 'react';
import { decodePassphrase } from '@/lib/client-utils';
import { DebugMode } from '@/lib/Debug';
import { KeyboardShortcuts } from '@/lib/KeyboardShortcuts';
import { RecordingIndicator } from '@/lib/RecordingIndicator';
import { ConnectionDetails } from '@/lib/types';
import { SuccessClassControlBar } from '@/lib/SuccessClassControlBar';
import { ChatPanel } from '@/lib/ChatPanel';
import { ParticipantsPanel } from '@/lib/ParticipantsPanel';
import { AgentPanel } from '@/lib/AgentPanel';
import { LiveCaptions } from '@/lib/LiveCaptions';
import roomStyles from '@/styles/SuccessClass.module.css';
import {
  LocalUserChoices,
  PreJoin,
  RoomContext,
  LayoutContextProvider,
  GridLayout,
  FocusLayout,
  FocusLayoutContainer,
  ParticipantTile,
  useTracks,
  useCreateLayoutContext,
  useLayoutContext,
  usePinnedTracks,
  isTrackReference,
  RoomAudioRenderer,
  ConnectionStateToast,
} from '@livekit/components-react';
import { TranscriptSegment } from '@/lib/LiveCaptions';
import {
  ExternalE2EEKeyProvider,
  RoomOptions,
  VideoCodec,
  VideoPresets,
  Room,
  DeviceUnsupportedError,
  RoomConnectOptions,
  RoomEvent,
  TrackPublishDefaults,
  VideoCaptureOptions,
  AudioCaptureOptions,
  ConnectionState,
  Track,
  RemoteParticipant,
  RemoteTrackPublication,
  RemoteTrack,
} from 'livekit-client';
import { useRouter, useParams } from 'next/navigation';
import { useSetupE2EE } from '@/lib/useSetupE2EE';
import { useLowCPUOptimizer } from '@/lib/usePerfomanceOptimiser';
import { toast } from 'react-hot-toast';

const CONN_DETAILS_ENDPOINT =
  process.env.NEXT_PUBLIC_CONN_DETAILS_ENDPOINT ?? '/api/connection-details';

// Icons
const ChevronRightIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="20" height="20">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const ChevronLeftIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="20" height="20">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

type SidebarPanel = 'participants' | 'agent' | 'chat' | 'captions' | 'settings' | 'translator' | 'tools';

export function PageClientImpl(props: {
  roomName: string;
  region?: string;
  hq: boolean;
  codec: VideoCodec;
}) {
  const [preJoinChoices, setPreJoinChoices] = React.useState<LocalUserChoices | undefined>(
    undefined,
  );
  // Loading state to prevent flash of PreJoin on refresh
  const [isLoading, setIsLoading] = React.useState(true);

  const preJoinDefaults = React.useMemo(() => {
    return {
      username: '',
      videoEnabled: true,
      audioEnabled: true,
    };
  }, []);
  const [connectionDetails, setConnectionDetails] = React.useState<ConnectionDetails | undefined>(
    undefined,
  );

  // Restore session on mount
  React.useEffect(() => {
    const restoreSession = async () => {
      try {
        const savedSession = sessionStorage.getItem('lk_session_storage');
        if (savedSession) {
          const session = JSON.parse(savedSession);
          // Only restore if it's for the same room
          if (session.roomName === props.roomName) {
            setConnectionDetails(session.connectionDetails);
            setPreJoinChoices(session.userChoices);
          }
        }
      } catch (error) {
        console.error('Failed to restore session:', error);
      } finally {
        setIsLoading(false);
      }
    };
    restoreSession();
  }, [props.roomName]);

  const handlePreJoinSubmit = React.useCallback(async (values: LocalUserChoices) => {
    setPreJoinChoices(values);
    const url = new URL(CONN_DETAILS_ENDPOINT, window.location.origin);
    url.searchParams.append('roomName', props.roomName);
    url.searchParams.append('participantName', values.username);
    if (props.region) {
      url.searchParams.append('region', props.region);
    }
    const connectionDetailsResp = await fetch(url.toString());
    const connectionDetailsData = await connectionDetailsResp.json();
    setConnectionDetails(connectionDetailsData);
    
    // Save to session storage
    sessionStorage.setItem('lk_session_storage', JSON.stringify({
      roomName: props.roomName,
      connectionDetails: connectionDetailsData,
      userChoices: values,
      timestamp: Date.now(),
    }));
  }, [props.roomName, props.region]);
  
  const handlePreJoinError = React.useCallback((e: any) => console.error(e), []);

  if (isLoading) {
    return (
      <div className={roomStyles.videoPlaceholder}>
        Loading...
      </div>
    );
  }

  return (
    <main data-lk-theme="default" className="lk-room-container">
      {connectionDetails === undefined || preJoinChoices === undefined ? (
        <div className={roomStyles.preJoinContainer}>
          <PreJoin
            defaults={preJoinDefaults}
            onSubmit={handlePreJoinSubmit}
            onError={handlePreJoinError}
          />
        </div>
      ) : (
        <VideoConferenceComponent
          connectionDetails={connectionDetails}
          userChoices={preJoinChoices}
          options={{ codec: props.codec, hq: props.hq }}
        />
      )}
    </main>
  );
}

function VideoConferenceComponent(props: {
  userChoices: LocalUserChoices;
  connectionDetails: ConnectionDetails;
  options: {
    hq: boolean;
    codec: VideoCodec;
  };
}) {
  const keyProvider = React.useMemo(() => new ExternalE2EEKeyProvider(), []);
  const { worker, e2eePassphrase } = useSetupE2EE();
  const e2eeEnabled = !!(e2eePassphrase && worker);

  const { roomName } = useParams<{ roomName: string }>();
  const [e2eeSetupComplete, setE2eeSetupComplete] = React.useState(false);
  const [activeSidebarPanel, setActiveSidebarPanel] = React.useState<SidebarPanel>('participants');
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [captionsEnabled, setCaptionsEnabled] = React.useState(true);
  const [isBroadcasting, setIsBroadcasting] = React.useState(false);
  const [captionEngine, setCaptionEngine] = React.useState<'deepgram' | 'webspeech'>('webspeech');
  const [captionLanguage, setCaptionLanguage] = React.useState('auto');
  const [captionAudioSource, setCaptionAudioSource] = React.useState<'auto' | 'microphone' | 'screen'>('auto');
  const [transcriptSegments, setTranscriptSegments] = React.useState<TranscriptSegment[]>([]);
  const [continuousSaveEnabled, setContinuousSaveEnabled] = React.useState(false);
  const [voiceFocusEnabled, setVoiceFocusEnabled] = React.useState(true);
  const [vadEnabled, setVadEnabled] = React.useState(true);
  const [noiseSuppressionEnabled, setNoiseSuppressionEnabled] = React.useState(true);
  const [echoCancellationEnabled, setEchoCancellationEnabled] = React.useState(true);
  const [autoGainEnabled, setAutoGainEnabled] = React.useState(true);
  const [waitingRoomEnabled, setWaitingRoomEnabled] = React.useState(false);
  const [waitingList, setWaitingList] = React.useState<{ identity: string; name: string }[]>([]);
  const [admittedIds, setAdmittedIds] = React.useState<Set<string>>(new Set());
  const [isListening, setIsListening] = React.useState(false);
  const [targetLanguage, setTargetLanguage] = React.useState('en');
  const [translationQueue, setTranslationQueue] = React.useState<string[]>([]);
  const [isAudioPlaying, setIsAudioPlaying] = React.useState(false);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const [transcriptions, setTranscriptions] = React.useState<{ id: string; speakerId: string; text: string; timestamp: number }[]>([]);
  const lastSeenTextMap = React.useRef<Map<string, string>>(new Map());
  const layoutContext = useCreateLayoutContext();

  const playJoinSound = React.useCallback(() => {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.32);
      setTimeout(() => ctx.close(), 500);
    } catch (error) {
      console.warn('Join sound failed', error);
    }
  }, []);

  const roomOptions = React.useMemo((): RoomOptions => {
    let videoCodec: VideoCodec | undefined = props.options.codec ? props.options.codec : 'vp9';
    if (e2eeEnabled && (videoCodec === 'av1' || videoCodec === 'vp9')) {
      videoCodec = undefined;
    }
    const videoCaptureDefaults: VideoCaptureOptions = {
      deviceId: props.userChoices.videoDeviceId ?? undefined,
      resolution: props.options.hq ? VideoPresets.h2160 : VideoPresets.h720,
    };
    const publishDefaults: TrackPublishDefaults = {
      dtx: false,
      videoSimulcastLayers: props.options.hq
        ? [VideoPresets.h1080, VideoPresets.h720]
        : [VideoPresets.h540, VideoPresets.h216],
      red: !e2eeEnabled,
      videoCodec,
    };
    return {
      videoCaptureDefaults: videoCaptureDefaults,
      publishDefaults: publishDefaults,
      audioCaptureDefaults: {
        deviceId: props.userChoices.audioDeviceId ?? undefined,
      },
      adaptiveStream: true,
      dynacast: true,
      e2ee: keyProvider && worker && e2eeEnabled ? { keyProvider, worker } : undefined,
      singlePeerConnection: true,
    };
  }, [e2eeEnabled, keyProvider, worker, props.userChoices, props.options.hq, props.options.codec]);

  const room = React.useMemo(() => new Room(roomOptions), [roomOptions]);
  const audioCaptureOptions = React.useMemo<AudioCaptureOptions>(() => {
    const activeDeviceId = room.getActiveDevice('audioinput') ?? props.userChoices.audioDeviceId ?? undefined;
    return {
      deviceId: activeDeviceId,
      channelCount: 1,
      sampleRate: 48000,
      autoGainControl: autoGainEnabled,
      echoCancellation: echoCancellationEnabled,
      noiseSuppression: noiseSuppressionEnabled,
      voiceIsolation: voiceFocusEnabled ? true : undefined,
    };
  }, [
    room,
    props.userChoices.audioDeviceId,
    autoGainEnabled,
    echoCancellationEnabled,
    noiseSuppressionEnabled,
    voiceFocusEnabled,
  ]);

  React.useEffect(() => {
    if (e2eeEnabled) {
      keyProvider
        .setKey(decodePassphrase(e2eePassphrase))
        .then(() => {
          room.setE2EEEnabled(true).catch((e) => {
            if (e instanceof DeviceUnsupportedError) {
              alert(
                `You're trying to join an encrypted meeting, but your browser does not support it. Please update it to the latest version and try again.`,
              );
              console.error(e);
            } else {
              throw e;
            }
          });
        })
        .then(() => setE2eeSetupComplete(true));
    } else {
      setE2eeSetupComplete(true);
    }
  }, [e2eeEnabled, room, e2eePassphrase, keyProvider]);

  const connectOptions = React.useMemo((): RoomConnectOptions => {
    return {
      autoSubscribe: true,
    };
  }, []);

  const router = useRouter();
  const handleOnLeave = React.useCallback(() => {
    sessionStorage.removeItem('lk_session_storage');
    router.push('/');
  }, [router]);
  const handleError = React.useCallback((error: Error) => {
    console.error(error);
    alert(`Encountered an unexpected error, check the console logs for details: ${error.message}`);
  }, []);
  const handleEncryptionError = React.useCallback((error: Error) => {
    console.error(error);
    alert(
      `Encountered an unexpected encryption error, check the console logs for details: ${error.message}`,
    );
  }, []);

  React.useEffect(() => {
    room.on(RoomEvent.Disconnected, handleOnLeave);
    room.on(RoomEvent.EncryptionError, handleEncryptionError);
    room.on(RoomEvent.MediaDevicesError, handleError);
    room.on(RoomEvent.ParticipantConnected, (participant) => {
      playJoinSound();
      if (waitingRoomEnabled && !participant.isLocal) {
        setWaitingList((prev) => [
          ...prev,
          { identity: participant.identity, name: participant.name || participant.identity },
        ]);
        setAdmittedIds((prev) => {
          const next = new Set(prev);
          next.delete(participant.identity);
          return next;
        });
      } else {
        setAdmittedIds((prev) => {
          const next = new Set(prev);
          next.add(participant.identity);
          return next;
        });
      }
    });
    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      setWaitingList((prev) => prev.filter((p) => p.identity !== participant.identity));
      setAdmittedIds((prev) => {
        const next = new Set(prev);
        next.delete(participant.identity);
        return next;
      });
    });

    if (e2eeSetupComplete) {
      room
        .connect(
          props.connectionDetails.serverUrl,
          props.connectionDetails.participantToken,
          connectOptions,
        )
        .catch((error) => {
          handleError(error);
        });
      if (props.userChoices.videoEnabled) {
        room.localParticipant.setCameraEnabled(true).catch((error) => {
          handleError(error);
        });
      }
      if (props.userChoices.audioEnabled) {
        room.localParticipant.setMicrophoneEnabled(true, audioCaptureOptions).catch((error) => {
          handleError(error);
        });
      }
    }
    return () => {
      room.off(RoomEvent.Disconnected, handleOnLeave);
      room.off(RoomEvent.EncryptionError, handleEncryptionError);
      room.off(RoomEvent.MediaDevicesError, handleError);
      room.removeAllListeners(RoomEvent.ParticipantConnected);
      room.removeAllListeners(RoomEvent.ParticipantDisconnected);
    };
  }, [
    e2eeSetupComplete,
    room,
    props.connectionDetails,
    props.userChoices,
    connectOptions,
    handleOnLeave,
    handleEncryptionError,
    handleError,
    audioCaptureOptions,
    playJoinSound,
    waitingRoomEnabled,
  ]);

  const lowPowerMode = useLowCPUOptimizer(room);

  React.useEffect(() => {
    if (room.state !== ConnectionState.Connected) {
      return;
    }
    if (!room.localParticipant.isMicrophoneEnabled) {
      return;
    }
    setAdmittedIds((prev) => {
      const next = new Set(prev);
      next.add(room.localParticipant.identity);
      return next;
    });
    room.localParticipant.setMicrophoneEnabled(true, audioCaptureOptions).catch((error) => {
      console.warn('Failed to apply audio processing settings', error);
    });
  }, [room, audioCaptureOptions]);

  React.useEffect(() => {
    if (lowPowerMode) {
      console.warn('Low power mode enabled');
    }
  }, [lowPowerMode]);

  const handleTranscriptSegment = React.useCallback(
    async (segment: TranscriptSegment) => {
      setTranscriptSegments((prev) => [...prev, segment]);
      
      const speakerId = room.localParticipant?.identity ?? 'local';
      const speakerName = room.localParticipant?.name ?? 'Unknown Speaker';

      // 1. Save to Supabase if enabled
      if (continuousSaveEnabled) {
        try {
          await fetch('/api/transcription/save-live', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              meetingId: roomName,
              sourceText: segment.text,
              sourceLang: segment.language ?? captionLanguage,
              speakerId,
            }),
          });
        } catch (error) {
          console.warn('Live transcription save failed', error);
        }
      }

      // 2. Publish to transcription stream for others to translate/hear
      try {
        await fetch('/api/transcription/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            meetingId: roomName,
            speakerId,
            speakerName,
            text: segment.text,
            isFinal: segment.isFinal,
            language: segment.language ?? captionLanguage,
          }),
        });
      } catch (error) {
        console.warn('Failed to publish segment to stream', error);
      }
    },
    [continuousSaveEnabled, roomName, captionLanguage, room],
  );

  // Fetch initial transcriptions from Supabase on mount
  React.useEffect(() => {
    if (!roomName) return;

    const fetchInitialTranscripts = async () => {
      try {
        const res = await fetch(`/api/transcription?meetingId=${roomName}`);
        if (res.ok) {
          const data = await res.json();
          // Assuming data is an array of segments
          const formatted = data.map((d: any) => ({
            id: d.id,
            speakerId: d.speaker_id || 'unknown',
            text: d.source_text,
            timestamp: new Date(d.created_at).getTime(),
          }));
          // Sort descending
          setTranscriptions(formatted.sort((a: any, b: any) => b.timestamp - a.timestamp));
          
          // Seed the delta tracker with existing text to avoid repeating history
          formatted.forEach((t: any) => {
            if (!lastSeenTextMap.current.has(t.speakerId)) {
                lastSeenTextMap.current.set(t.speakerId, t.text.trim());
            }
          });
        }
      } catch (error) {
        console.warn('Failed to fetch initial transcripts', error);
      }
    };

    fetchInitialTranscripts();
  }, [roomName]);

  // Audio Muting Logic - Mute others when listening to translation
  React.useEffect(() => {
    if (!room) return;

    const remoteAudioTracks = Array.from(room.remoteParticipants.values()).flatMap((p: RemoteParticipant) => 
      Array.from(p.audioTrackPublications.values())
    ).filter((t: RemoteTrackPublication) => t.source === Track.Source.Microphone);
    
    remoteAudioTracks.forEach((trackPub: RemoteTrackPublication) => {
      if (trackPub.track) {
        if (isListening) {
          (trackPub.track as any).setMuted?.(true);
          // If using standard HTML elements, we might need to find them and mute
          const elements = trackPub.track.attachedElements;
          elements.forEach((el: HTMLMediaElement) => {
            el.muted = true;
          });
        } else {
          (trackPub.track as any).setMuted?.(false);
          const elements = trackPub.track.attachedElements;
          elements.forEach((el: HTMLMediaElement) => {
            el.muted = false;
          });
        }
      }
    });

    // Also handle future tracks
    const handleTrackSubscribed = (track: RemoteTrack) => {
      if (track.source === Track.Source.Microphone) {
        if (isListening) {
          track.attachedElements.forEach((el: HTMLMediaElement) => {
            el.muted = true;
          });
        }
      }
    };

    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    return () => {
      room.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    };
  }, [isListening, room]);

  // SSE listener for remote transcriptions (to avoid local echo and handle cumulative text)
  React.useEffect(() => {
    if (!isListening || !roomName) {
      if (!isListening) {
         lastSeenTextMap.current.clear();
      }
      return;
    }

    const eventSource = new EventSource(`/api/transcription/stream?meetingId=${roomName}`);

    eventSource.onmessage = async (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type !== 'transcript' || !data.text || !data.isFinal) return;

        const speakerId = data.speakerId || 'unknown';
        const fullText = data.text.trim();

        // Update UI Feed (Descending)
        setTranscriptions(prev => {
          const existingIdx = prev.findIndex(t => t.speakerId === speakerId);
          if (existingIdx !== -1) {
            const next = [...prev];
            next[existingIdx] = { ...next[existingIdx], text: fullText, timestamp: Date.now() };
            return next.sort((a, b) => b.timestamp - a.timestamp);
          }
          return [{ id: Math.random().toString(), speakerId, text: fullText, timestamp: Date.now() }, ...prev];
        });

        // Skip translation if it's the local participant's own speech (no echo)
        if (data.speakerId === room.localParticipant?.identity) return;

        // Delta Extraction Logic
        const lastSeen = lastSeenTextMap.current.get(speakerId) || '';

        // If the current text starts with the last seen text, extract the delta
        let delta = fullText;
        if (fullText.startsWith(lastSeen)) {
          delta = fullText.substring(lastSeen.length).trim();
        }

        // If no meaningful new text, skip
        if (!delta || delta.length < 2) return;

        // Update last seen for this speaker
        lastSeenTextMap.current.set(speakerId, fullText);

        // 1. Translate via Ollama
        const transRes = await fetch('/api/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: delta,
            targetLanguage: targetLanguage,
          }),
        });
        
        if (!transRes.ok) return;
        const { translatedText } = await transRes.json();

        // 2. TTS via Cartesia
        const ttsRes = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: translatedText }),
        });

        if (!ttsRes.ok) return;
        const audioBlob = await ttsRes.blob();
        const audioUrl = URL.createObjectURL(audioBlob);

        // 3. Add to audio queue for playback
        setTranslationQueue((prev) => [...prev, audioUrl]);
      } catch (error) {
        console.warn('Failed to process message from stream', error);
      }
    };

    eventSource.onerror = (error) => {
      console.error('SSE connection error', error);
      eventSource.close();
    };

    return () => {
      eventSource.close();
    };
  }, [isListening, roomName, targetLanguage, room]);

  // Audio queue runner
  React.useEffect(() => {
    if (translationQueue.length > 0 && !isAudioPlaying && isListening) {
      const nextAudio = translationQueue[0];
      setIsAudioPlaying(true);
      
      if (!audioRef.current) {
        audioRef.current = new Audio();
      }
      
      audioRef.current.src = nextAudio;
      audioRef.current.play().catch(console.error);
      
      audioRef.current.onended = () => {
        setTranslationQueue((prev) => prev.slice(1));
        setIsAudioPlaying(false);
        URL.revokeObjectURL(nextAudio);
      };
    }
  }, [translationQueue, isAudioPlaying, isListening]);

  // Stop audio if listening is toggled off
  React.useEffect(() => {
    if (!isListening) {
      audioRef.current?.pause();
      setIsAudioPlaying(false);
      setTranslationQueue([]);
    }
  }, [isListening]);

  const admitParticipant = React.useCallback((identity: string) => {
    setWaitingList((prev) => prev.filter((p) => p.identity !== identity));
    setAdmittedIds((prev) => {
      const next = new Set(prev);
      next.add(identity);
      return next;
    });
  }, []);

  const handleSaveTranscription = async () => {
    if (transcriptSegments.length === 0) {
      toast.error('No transcription to save');
      return;
    }
    const toastId = toast.loading('Saving transcription...');
    try {
      const response = await fetch('/api/transcription/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          meetingId: roomName, // Use roomName as meeting ID
          segments: transcriptSegments,
        }),
      });
      if (!response.ok) {
        throw new Error('Failed to save');
      }
      toast.success('Transcription saved!', { id: toastId });
    } catch (error) {
      console.error(error);
      toast.error('Failed to save transcription', { id: toastId });
    }
  };

  const handleSidebarPanelToggle = (panel: SidebarPanel) => {
    setSidebarCollapsed((prevCollapsed) => {
      if (!prevCollapsed && activeSidebarPanel === panel) {
        return true;
      }
      return false;
    });
    setActiveSidebarPanel(panel);
  };

  const renderSidebarPanel = () => {
    if (sidebarCollapsed) {
      return null;
    }
    switch (activeSidebarPanel) {
      case 'participants':
        return (
          <ParticipantsPanel
            alias="Participants"
            waitingRoomEnabled={waitingRoomEnabled}
            onWaitingRoomToggle={(enabled) => {
              setWaitingRoomEnabled(enabled);
              if (!enabled) {
                // Admit everyone waiting
                setAdmittedIds((prev) => {
                  const next = new Set(prev);
                  waitingList.forEach((p) => next.add(p.identity));
                  return next;
                });
                setWaitingList([]);
              }
            }}
            waitingList={waitingList}
            onAdmitParticipant={admitParticipant}
            admittedIds={admittedIds}
          />
        );
      case 'agent':
        return <AgentPanel />;
      case 'chat':
        return <ChatPanel />;
      case 'captions':
        return (
          <CaptionsPanel
            captionsEnabled={captionsEnabled}
            onCaptionsToggle={setCaptionsEnabled}
            continuousSaveEnabled={continuousSaveEnabled}
            onContinuousSaveChange={setContinuousSaveEnabled}
            captionLanguage={captionLanguage}
            onCaptionLanguageChange={setCaptionLanguage}
            captionEngine={captionEngine}
            onCaptionEngineChange={setCaptionEngine}
            captionAudioSource={captionAudioSource}
            onCaptionAudioSourceChange={setCaptionAudioSource}
            onSaveTranscription={handleSaveTranscription}
            transcriptCount={transcriptSegments.length}
          />
        );
      case 'settings':
        return (
          <SettingsPanel
            voiceFocusEnabled={voiceFocusEnabled}
            onVoiceFocusChange={setVoiceFocusEnabled}
            vadEnabled={vadEnabled}
            onVadChange={setVadEnabled}
            noiseSuppressionEnabled={noiseSuppressionEnabled}
            onNoiseSuppressionChange={setNoiseSuppressionEnabled}
            echoCancellationEnabled={echoCancellationEnabled}
            onEchoCancellationChange={setEchoCancellationEnabled}
            autoGainEnabled={autoGainEnabled}
            onAutoGainChange={setAutoGainEnabled}
          />
        );
      case 'translator':
        return (
          <TranslatorPanel
            isListening={isListening}
            onListenToggle={setIsListening}
            targetLanguage={targetLanguage}
            onTargetLanguageChange={setTargetLanguage}
            transcriptions={transcriptions}
          />
        );
      case 'tools':
        return <ToolsPanel />;
      default:
        return null;
    }
  };

  return (
    <div
      className={`lk-room-container ${roomStyles.roomLayout} ${sidebarCollapsed ? roomStyles.roomLayoutCollapsed : ''}`}
    >
      <RoomContext.Provider value={room}>
        <LayoutContextProvider value={layoutContext}>
          <KeyboardShortcuts />
          <RoomAudioRenderer />
          <ConnectionStateToast />
          
          {/* Main video grid */}
          <div className={roomStyles.videoGridContainer}>
            <VideoGrid allowedParticipantIds={admittedIds} />
            <LiveCaptions 
              room={room} 
              enabled={captionsEnabled} 
              vadEnabled={vadEnabled}
              broadcastEnabled={isBroadcasting}
              engine={captionEngine}
              language={captionLanguage}
              audioSource={captionAudioSource}
              onEngineFallback={setCaptionEngine}
              onTranscriptSegment={handleTranscriptSegment}
            />
          </div>
          
          {/* Right Sidebar */}
          <div className={`${roomStyles.chatPanel} ${sidebarCollapsed ? roomStyles.chatPanelCollapsed : ''}`}>
            <button 
              className={roomStyles.sidebarToggle}
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              title={sidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
            >
              {sidebarCollapsed ? <ChevronLeftIcon /> : <ChevronRightIcon />}
            </button>
            <div className={roomStyles.sidebarContent}>
              {renderSidebarPanel()}
            </div>
          </div>
          
          {/* Custom control bar */}
          <SuccessClassControlBar 
            onParticipantsToggle={() => handleSidebarPanelToggle('participants')}
            onAgentToggle={() => handleSidebarPanelToggle('agent')}
            onChatToggle={() => handleSidebarPanelToggle('chat')}
            onCaptionsToggle={() => handleSidebarPanelToggle('captions')}
            onTranslatorToggle={() => handleSidebarPanelToggle('translator')}
            onSettingsToggle={() => handleSidebarPanelToggle('settings')}
            onToolsToggle={() => handleSidebarPanelToggle('tools')}
            onBroadcastToggle={() => setIsBroadcasting((prev) => !prev)}
            isParticipantsOpen={!sidebarCollapsed && activeSidebarPanel === 'participants'}
            isAgentOpen={!sidebarCollapsed && activeSidebarPanel === 'agent'}
            isChatOpen={!sidebarCollapsed && activeSidebarPanel === 'chat'}
            isCaptionsOpen={!sidebarCollapsed && activeSidebarPanel === 'captions'}
            isTranslatorOpen={!sidebarCollapsed && activeSidebarPanel === 'translator'}
            isSettingsOpen={!sidebarCollapsed && activeSidebarPanel === 'settings'}
            isToolsOpen={!sidebarCollapsed && activeSidebarPanel === 'tools'}
            isBroadcasting={isBroadcasting}
            audioCaptureOptions={audioCaptureOptions}
          />
          
          <DebugMode />
          <RecordingIndicator />
        </LayoutContextProvider>
      </RoomContext.Provider>
    </div>
  );
}

function CaptionsPanel({
  captionsEnabled,
  onCaptionsToggle,
  continuousSaveEnabled,
  onContinuousSaveChange,
  captionLanguage,
  onCaptionLanguageChange,
  captionEngine,
  onCaptionEngineChange,
  captionAudioSource,
  onCaptionAudioSourceChange,
  onSaveTranscription,
  transcriptCount,
}: {
  captionsEnabled: boolean;
  onCaptionsToggle: (enabled: boolean) => void;
  continuousSaveEnabled: boolean;
  onContinuousSaveChange: (enabled: boolean) => void;
  captionLanguage: string;
  onCaptionLanguageChange: (lang: string) => void;
  captionEngine: 'deepgram' | 'webspeech';
  onCaptionEngineChange: (engine: 'deepgram' | 'webspeech') => void;
  captionAudioSource: 'auto' | 'microphone' | 'screen';
  onCaptionAudioSourceChange: (source: 'auto' | 'microphone' | 'screen') => void;
  onSaveTranscription: () => void;
  transcriptCount: number;
}) {
  const [speakerLabels, setSpeakerLabels] = React.useState(true);

  return (
    <div className={roomStyles.sidebarPanel}>
      <div className={roomStyles.sidebarHeader}>
        <h3>Captions</h3>
      </div>
      <div className={roomStyles.sidebarBody}>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Live captions</span>
            <span className={roomStyles.sidebarCardHint}>Auto-generated captions for everyone.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={captionsEnabled}
              onChange={(event) => onCaptionsToggle(event.target.checked)}
              aria-label="Live captions"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Caption Engine</span>
            <span className={roomStyles.sidebarCardHint}>Service provider.</span>
          </div>
          <select
            title="Caption Engine"
            aria-label="Caption Engine"
            className={roomStyles.sidebarSelect}
            value={captionEngine}
            onChange={(event) => onCaptionEngineChange(event.target.value as 'deepgram' | 'webspeech')}
          >
            <option value="deepgram">Deepgram (High Accuracy)</option>
            <option value="webspeech">Web Speech (Browser Native)</option>
          </select>
        </div>

        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Audio source</span>
            <span className={roomStyles.sidebarCardHint}>
              Auto uses shared tab/screen audio when available.
            </span>
          </div>
          <select
            title="Audio source"
            aria-label="Audio source"
            className={roomStyles.sidebarSelect}
            value={captionAudioSource}
            onChange={(event) =>
              onCaptionAudioSourceChange(event.target.value as 'auto' | 'microphone' | 'screen')
            }
          >
            <option value="auto">Auto (Mic or Share)</option>
            <option value="microphone">Microphone</option>
            <option value="screen">Screen share audio</option>
          </select>
        </div>

        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Caption language</span>
            <span className={roomStyles.sidebarCardHint}>Auto-detect or choose a language.</span>
          </div>
          <select
            title="Caption Language"
            aria-label="Caption Language"
            className={roomStyles.sidebarSelect}
            value={captionLanguage}
            onChange={(event) => onCaptionLanguageChange(event.target.value)}
          >
            <option value="auto">Auto-detect</option>
            <option value="en">English</option>
            <option value="es">Spanish</option>
            <option value="fr">French</option>
            <option value="de">German</option>
            <option value="it">Italian</option>
            <option value="pt">Portuguese</option>
            <option value="zh">Chinese</option>
          </select>
        </div>

        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Speaker labels</span>
            <span className={roomStyles.sidebarCardHint}>Show names in captions.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={speakerLabels}
              onChange={(event) => setSpeakerLabels(event.target.checked)}
              aria-label="Speaker labels"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>

        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Continuous Save</span>
            <span className={roomStyles.sidebarCardHint}>
              Auto-save captions to a single database record.
            </span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={continuousSaveEnabled}
              onChange={(event) => onContinuousSaveChange(event.target.checked)}
              aria-label="Toggle continuous transcription save"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}

function SettingsPanel({
  voiceFocusEnabled,
  onVoiceFocusChange,
  vadEnabled,
  onVadChange,
  noiseSuppressionEnabled,
  onNoiseSuppressionChange,
  echoCancellationEnabled,
  onEchoCancellationChange,
  autoGainEnabled,
  onAutoGainChange,
}: {
  voiceFocusEnabled: boolean;
  onVoiceFocusChange: (enabled: boolean) => void;
  vadEnabled: boolean;
  onVadChange: (enabled: boolean) => void;
  noiseSuppressionEnabled: boolean;
  onNoiseSuppressionChange: (enabled: boolean) => void;
  echoCancellationEnabled: boolean;
  onEchoCancellationChange: (enabled: boolean) => void;
  autoGainEnabled: boolean;
  onAutoGainChange: (enabled: boolean) => void;
}) {
  const [mirrorSelfView, setMirrorSelfView] = React.useState(true);
  const [videoQuality, setVideoQuality] = React.useState('high');

  return (
    <div className={roomStyles.sidebarPanel}>
      <div className={roomStyles.sidebarHeader}>
        <h3>Settings</h3>
      </div>
      <div className={roomStyles.sidebarBody}>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Voice focus</span>
            <span className={roomStyles.sidebarCardHint}>Use browser voice isolation when available.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={voiceFocusEnabled}
              onChange={(event) => onVoiceFocusChange(event.target.checked)}
              aria-label="Voice focus"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Noise suppression</span>
            <span className={roomStyles.sidebarCardHint}>Reduce background noise.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={noiseSuppressionEnabled}
              onChange={(event) => onNoiseSuppressionChange(event.target.checked)}
              aria-label="Noise suppression"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Echo cancellation</span>
            <span className={roomStyles.sidebarCardHint}>Reduce speaker feedback loops.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={echoCancellationEnabled}
              onChange={(event) => onEchoCancellationChange(event.target.checked)}
              aria-label="Echo cancellation"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Auto gain</span>
            <span className={roomStyles.sidebarCardHint}>Normalize microphone volume.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={autoGainEnabled}
              onChange={(event) => onAutoGainChange(event.target.checked)}
              aria-label="Auto gain control"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Voice activity detection</span>
            <span className={roomStyles.sidebarCardHint}>Gate silence for captions.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={vadEnabled}
              onChange={(event) => onVadChange(event.target.checked)}
              aria-label="Voice activity detection"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Mirror self-view</span>
            <span className={roomStyles.sidebarCardHint}>Flip your camera preview.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={mirrorSelfView}
              onChange={(event) => setMirrorSelfView(event.target.checked)}
              aria-label="Mirror self-view"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Video quality</span>
            <span className={roomStyles.sidebarCardHint}>Balance clarity and bandwidth.</span>
          </div>
          <select
            title="Video Quality"
            aria-label="Video Quality"
            className={roomStyles.sidebarSelect}
            value={videoQuality}
            onChange={(event) => setVideoQuality(event.target.value)}
          >
            <option value="high">High</option>
            <option value="balanced">Balanced</option>
            <option value="data-saver">Data saver</option>
          </select>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Developer documentation</span>
            <span className={roomStyles.sidebarCardHint}>
              API endpoints, auth, and integration examples.
            </span>
          </div>
          <a
            className={roomStyles.sidebarCardButton}
            href="/docs"
            target="_blank"
            rel="noreferrer"
          >
            Open docs
          </a>
        </div>
      </div>
    </div>
  );
}

function ToolsPanel() {
  return (
    <div className={roomStyles.sidebarPanel}>
      <div className={roomStyles.sidebarHeader}>
        <div className={roomStyles.sidebarHeaderText}>
          <h3>Tools</h3>
          <span className={roomStyles.sidebarHeaderMeta}>Functions and integrations</span>
        </div>
      </div>
      <div className={roomStyles.sidebarBody}>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Function tools</span>
            <span className={roomStyles.sidebarCardHint}>Built-in actions for this room.</span>
          </div>
        </div>
        <div className={roomStyles.toolsList}>
          <div className={roomStyles.toolItem}>
            <div className={roomStyles.toolInfo}>
              <span className={roomStyles.toolName}>Raise hand</span>
              <span className={roomStyles.toolMeta}>Signal the host without interrupting.</span>
            </div>
            <span className={roomStyles.toolBadge}>Live</span>
          </div>
          <div className={roomStyles.toolItem}>
            <div className={roomStyles.toolInfo}>
              <span className={roomStyles.toolName}>Broadcast captions</span>
              <span className={roomStyles.toolMeta}>Control who streams transcription.</span>
            </div>
            <span className={roomStyles.toolBadge}>Live</span>
          </div>
          <div className={roomStyles.toolItem}>
            <div className={roomStyles.toolInfo}>
              <span className={roomStyles.toolName}>Pin to stage</span>
              <span className={roomStyles.toolMeta}>Focus on a speaker or screen.</span>
            </div>
            <span className={roomStyles.toolBadge}>Live</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function TranslatorPanel({
  isListening,
  onListenToggle,
  targetLanguage,
  onTargetLanguageChange,
  transcriptions,
}: {
  isListening: boolean;
  onListenToggle: (enabled: boolean | ((prev: boolean) => boolean)) => void;
  targetLanguage: string;
  onTargetLanguageChange: (lang: string | ((prev: string) => string)) => void;
  transcriptions: { id: string; speakerId: string; text: string; timestamp: number }[];
}) {
  const [autoTranslate, setAutoTranslate] = React.useState(false);
  const [translateCaptions, setTranslateCaptions] = React.useState(false);
  const room = React.useContext(RoomContext);
  
  // Check if any remote participant is currently broadcasting transcription
  // For this UI, we'll highlight if transcription is enabled in the room
  const isBroadcasting = true; // Placeholder for active broadcast detection

  return (
    <div className={roomStyles.sidebarPanel}>
      <div className={roomStyles.sidebarHeader}>
        <h3>Translator</h3>
      </div>
      <div className={roomStyles.sidebarBody}>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Target language</span>
            <span className={roomStyles.sidebarCardHint}>Choose your translation language.</span>
          </div>
          <select
            title="Target Language"
            aria-label="Target Language"
            className={roomStyles.sidebarSelect}
            value={targetLanguage}
            onChange={(event) => onTargetLanguageChange(event.target.value)}
          >
            <option value="en">English</option>
            <option value="es">Spanish</option>
            <option value="fr">French</option>
            <option value="de">German</option>
            <option value="it">Italian</option>
            <option value="pt">Portuguese</option>
            <option value="zh">Chinese</option>
            <option value="ja">Japanese</option>
            <option value="ko">Korean</option>
          </select>
        </div>

        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Listen to Translation</span>
            <span className={roomStyles.sidebarCardHint}>
              Hear real-time translations via AI voice.
            </span>
          </div>
          <button
            className={`${roomStyles.sidebarCardButton} ${isListening ? roomStyles.sidebarCardButtonActive : ''} ${isBroadcasting ? roomStyles.sidebarCardButtonHighlight : ''}`}
            onClick={() => onListenToggle(!isListening)}
            title={isListening ? 'Stop listening' : 'Start listening'}
          >
            {isListening ? 'Stop Listening' : 'Start Listening'}
            {isBroadcasting && !isListening && (
              <span className={roomStyles.broadcastPulse} />
            )}
          </button>
        </div>

        <hr className={roomStyles.separator} />

        <div className={roomStyles.transcriptFeed}>
        {transcriptions.length === 0 ? (
          <div className={roomStyles.emptyFeed}>No transcriptions yet.</div>
        ) : (
          transcriptions.map((t) => (
            <div key={t.id} className={roomStyles.transcriptItem}>
              <div className={roomStyles.transcriptMeta}>
                <span className={roomStyles.transcriptSpeaker}>{t.speakerId}</span>
                <span className={roomStyles.transcriptTime}>
                  {new Date(t.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <div className={roomStyles.transcriptText}>{t.text}</div>
            </div>
          ))
        )}
        </div>

        <hr className={roomStyles.separator} />

        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Auto-translate chat</span>
            <span className={roomStyles.sidebarCardHint}>Translate chat messages to your language.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={autoTranslate}
              onChange={(event) => setAutoTranslate(event.target.checked)}
              aria-label="Auto-translate chat"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
        <div className={roomStyles.sidebarCard}>
          <div className={roomStyles.sidebarCardText}>
            <span className={roomStyles.sidebarCardLabel}>Translate captions</span>
            <span className={roomStyles.sidebarCardHint}>Show captions in your language.</span>
          </div>
          <label className={roomStyles.sidebarSwitch}>
            <input
              type="checkbox"
              checked={translateCaptions}
              onChange={(event) => setTranslateCaptions(event.target.checked)}
              aria-label="Translate captions"
            />
            <span className={roomStyles.sidebarSwitchTrack}>
              <span className={roomStyles.sidebarSwitchThumb} />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}

function VideoGrid({ allowedParticipantIds }: { allowedParticipantIds: Set<string> }) {
  const layoutContext = useLayoutContext();
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: false },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const focusTrack = usePinnedTracks(layoutContext)?.[0];
  const focusTrackRef = focusTrack && isTrackReference(focusTrack) ? focusTrack : undefined;
  const focusTrackSid = focusTrackRef?.publication?.trackSid;
  const autoPinnedSidRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const dispatch = layoutContext?.pin?.dispatch;
    if (!dispatch) {
      return;
    }

    const screenShareTracks = tracks
      .filter(isTrackReference)
      .filter((track) => track.source === Track.Source.ScreenShare && track.publication?.isSubscribed);
    const currentPinnedSid = focusTrackRef?.publication?.trackSid ?? null;
    const hasManualPin = currentPinnedSid && currentPinnedSid !== autoPinnedSidRef.current;

    if (hasManualPin) {
      autoPinnedSidRef.current = null;
      return;
    }

    if (!currentPinnedSid && screenShareTracks.length > 0) {
      const target = screenShareTracks[0];
      autoPinnedSidRef.current = target.publication.trackSid ?? null;
      dispatch({ msg: 'set_pin', trackReference: target });
      return;
    }

    if (autoPinnedSidRef.current) {
      const stillExists = screenShareTracks.some(
        (track) => track.publication.trackSid === autoPinnedSidRef.current,
      );
      if (!stillExists) {
        dispatch({ msg: 'clear_pin' });
        autoPinnedSidRef.current = null;
      }
    }
  }, [layoutContext, tracks, focusTrackRef]);

  // Filter to only show local participant camera and any screen shares
  // Remote participants are shown in the Trainor sidebar only
  const filteredTracks = tracks.filter((track) => {
    // Always show screen shares
    if (track.source === Track.Source.ScreenShare) {
      return true;
    }
    // Only show local participant's camera in the grid
    if (track.participant?.isLocal) {
      return true;
    }
    if (track.participant && allowedParticipantIds.has(track.participant.identity)) {
      return true;
    }
    if (focusTrackSid && isTrackReference(track) && track.publication.trackSid === focusTrackSid) {
      return true;
    }
    return false;
  });

  const focusIsInGrid =
    !!focusTrackRef &&
    filteredTracks.some(
      (track) => isTrackReference(track) && track.publication.trackSid === focusTrackRef.publication?.trackSid,
    );
  const activeFocusTrack = focusIsInGrid ? focusTrackRef : undefined;

  // If no tracks to show, display a placeholder
  if (filteredTracks.length === 0) {
    return (
      <div className={roomStyles.videoPlaceholder}>
        Your camera will appear here
      </div>
    );
  }

  return !activeFocusTrack ? (
    <GridLayout tracks={filteredTracks} style={{ height: '100%' }}>
      <ParticipantTile />
    </GridLayout>
  ) : (
    <FocusLayoutContainer className={roomStyles.focusLayoutContainer}>
      <FocusLayout trackRef={activeFocusTrack} />
    </FocusLayoutContainer>
  );
}
