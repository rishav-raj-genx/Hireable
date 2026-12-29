'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createInterviewRecordingPath,
  INTERVIEW_RECORDING_BUCKET,
  selectInterviewRecordingMimeType,
} from '@/lib/interview-recording';
import { getSupabaseBrowserClient } from '@/lib/supabase-client';

export type InterviewRecorderStatus =
  | 'idle'
  | 'requesting_permission'
  | 'recording'
  | 'uploading'
  | 'uploaded'
  | 'error';

interface UseInterviewRecorderOptions {
  interviewId: string;
  userId: string | null | undefined;
  deviceId?: string;
  getExternalStream?: () => MediaStream | null;
  onError?: (message: string) => void;
  onUploadComplete?: (audioUrl: string) => void;
}

export interface UseInterviewRecorderReturn {
  status: InterviewRecorderStatus;
  chunks: readonly Blob[];
  audioUrl: string | null;
  error: string | null;
  startRecording: () => Promise<void>;
  stopAndUpload: () => Promise<string | null>;
  discardRecording: () => Promise<void>;
  setCaptureEnabled: (enabled: boolean) => void;
}

function getErrorMessage(error: unknown): string {
  const errName = error instanceof Error ? error.name : '';
  if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
    return 'Microphone permission denied. Allow microphone access in your browser site settings and retry.';
  }
  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
    return 'No microphone was found. Connect a microphone and select it in audio settings.';
  }
  if (errName === 'NotReadableError' || errName === 'TrackStartError') {
    return 'Microphone is busy or unavailable. Close other apps using your mic and retry.';
  }
  if (errName === 'OverconstrainedError') {
    return 'The selected microphone is no longer available. Choose another input device and retry.';
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return 'The interview recording could not be saved.';
}

function createRecordingId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useInterviewRecorder({
  interviewId,
  userId,
  deviceId,
  getExternalStream,
  onError,
  onUploadComplete,
}: UseInterviewRecorderOptions): UseInterviewRecorderReturn {
  const [status, setStatus] = useState<InterviewRecorderStatus>('idle');
  const [chunks, setChunks] = useState<Blob[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const ownsStreamRef = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const recordingBlobRef = useRef<Blob | null>(null);
  const startPromiseRef = useRef<Promise<void> | null>(null);
  const uploadPromiseRef = useRef<Promise<string | null> | null>(null);
  const uploadedUrlRef = useRef<string | null>(null);
  const captureEnabledRef = useRef(true);
  const mountedRef = useRef(true);
  const cancelTokenRef = useRef(0);
  const callbacksRef = useRef({ onError, onUploadComplete, getExternalStream });

  useEffect(() => {
    callbacksRef.current = { onError, onUploadComplete, getExternalStream };
  }, [onError, onUploadComplete, getExternalStream]);

  const releaseOwnedStream = useCallback(() => {
    if (ownsStreamRef.current) {
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    }
    mediaStreamRef.current = null;
    ownsStreamRef.current = false;
  }, []);

  const reportError = useCallback((caught: unknown) => {
    const message = getErrorMessage(caught);
    if (mountedRef.current) {
      setError(message);
      setStatus('error');
    }
    callbacksRef.current.onError?.(message);
  }, []);

  const setCaptureEnabled = useCallback((enabled: boolean) => {
    captureEnabledRef.current = enabled;
    // Only mutate track state when this hook owns the capture stream; LiveKit owns shared tracks.
    if (ownsStreamRef.current) {
      mediaStreamRef.current?.getAudioTracks().forEach((track) => {
        track.enabled = enabled;
      });
    }
  }, []);

  const startRecording = useCallback(async () => {
    if (mediaRecorderRef.current?.state === 'recording') return;
    if (startPromiseRef.current) return startPromiseRef.current;

    const currentToken = ++cancelTokenRef.current;
    const startPromise = (async () => {
      try {
        if (!userId) throw new Error('You must be signed in to record an interview.');
        if (typeof MediaRecorder === 'undefined') {
          throw new Error('MediaRecorder is not supported by this browser.');
        }

        const mimeType = selectInterviewRecordingMimeType(MediaRecorder.isTypeSupported.bind(MediaRecorder));
        if (!mimeType) {
          throw new Error('This browser cannot create WebM interview recordings.');
        }

        if (mountedRef.current) {
          setStatus('requesting_permission');
          setError(null);
        }

        // Reuse the active LiveKit microphone stream when available to avoid dual live captures.
        const sharedStream = callbacksRef.current.getExternalStream?.() ?? null;
        let stream: MediaStream;
        let ownsStream = false;

        if (sharedStream && sharedStream.getAudioTracks().some((t) => t.readyState === 'live')) {
          stream = sharedStream;
        } else {
          if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            throw new Error('Audio recording is not supported by this browser.');
          }
          const audioConstraint: boolean | MediaTrackConstraints = deviceId
            ? { deviceId: { exact: deviceId } }
            : true;
          stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
          ownsStream = true;
        }

        // Release immediately if unmounted or stopped while getUserMedia was pending.
        if (!mountedRef.current || cancelTokenRef.current !== currentToken) {
          if (ownsStream) {
            stream.getTracks().forEach((track) => track.stop());
          }
          return;
        }

        if (ownsStream) {
          stream.getAudioTracks().forEach((track) => {
            track.enabled = captureEnabledRef.current;
          });
        }
        mediaStreamRef.current = stream;
        ownsStreamRef.current = ownsStream;
        chunksRef.current = [];
        recordingBlobRef.current = null;
        if (mountedRef.current) setChunks([]);

        const recorder = new MediaRecorder(stream, { mimeType });
        recorder.addEventListener('dataavailable', (event: BlobEvent) => {
          if (cancelTokenRef.current !== currentToken) return;
          if (event.data.size === 0) return;
          const nextChunks = [...chunksRef.current, event.data];
          chunksRef.current = nextChunks;
          if (mountedRef.current) setChunks(nextChunks);
        });
        recorder.addEventListener('error', (event: Event) => {
          if (cancelTokenRef.current !== currentToken) return;
          const recorderError = 'error' in event && event.error instanceof Error
            ? event.error
            : new Error('The browser stopped recording unexpectedly.');
          reportError(recorderError);
        });

        mediaRecorderRef.current = recorder;
        recorder.start(1000);
        if (mountedRef.current) setStatus('recording');
      } catch (caught) {
        releaseOwnedStream();
        reportError(caught);
        throw caught;
      }
    })();

    startPromiseRef.current = startPromise;
    try {
      await startPromise;
    } finally {
      startPromiseRef.current = null;
    }
  }, [deviceId, releaseOwnedStream, reportError, userId]);

  const stopRecorder = useCallback(async (): Promise<Blob | null> => {
    if (recordingBlobRef.current) return recordingBlobRef.current;

    cancelTokenRef.current += 1;
    await startPromiseRef.current;
    const recorder = mediaRecorderRef.current;
    if (!recorder) {
      releaseOwnedStream();
      return null;
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      const handleStop = () => {
        const recording = new Blob(chunksRef.current, { type: recorder.mimeType });
        recordingBlobRef.current = recording;
        resolve(recording);
      };
      const handleError = (event: Event) => {
        const recorderError = 'error' in event && event.error instanceof Error
          ? event.error
          : new Error('The browser could not finalize the interview recording.');
        reject(recorderError);
      };

      recorder.addEventListener('stop', handleStop, { once: true });
      recorder.addEventListener('error', handleError, { once: true });
      if (recorder.state === 'inactive') {
        handleStop();
      } else {
        recorder.stop();
      }
    });

    releaseOwnedStream();
    mediaRecorderRef.current = null;
    return blob.size > 0 ? blob : null;
  }, [releaseOwnedStream]);

  const discardRecording = useCallback(async (): Promise<void> => {
    cancelTokenRef.current += 1;
    chunksRef.current = [];
    recordingBlobRef.current = null;
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Recorder may have already stopped concurrently.
      }
    }
    releaseOwnedStream();
    if (mountedRef.current) {
      setChunks([]);
      setError(null);
      setStatus(uploadedUrlRef.current ? 'uploaded' : 'idle');
    }
  }, [releaseOwnedStream]);

  const stopAndUpload = useCallback(async (): Promise<string | null> => {
    if (uploadedUrlRef.current) return uploadedUrlRef.current;
    if (uploadPromiseRef.current) return uploadPromiseRef.current;

    const uploadToken = cancelTokenRef.current;
    const uploadPromise = (async () => {
      try {
        if (!userId) throw new Error('You must be signed in to save an interview recording.');
        const recording = await stopRecorder();
        if (!recording || cancelTokenRef.current !== uploadToken) return null;

        if (mountedRef.current) {
          setStatus('uploading');
          setError(null);
        }

        const objectPath = createInterviewRecordingPath(userId, interviewId, createRecordingId());
        const client = getSupabaseBrowserClient();
        const { error: uploadError } = await client.storage
          .from(INTERVIEW_RECORDING_BUCKET)
          .upload(objectPath, recording, {
            contentType: 'audio/webm',
            cacheControl: '3600',
            upsert: false,
          });
        if (uploadError) throw new Error(`Recording upload failed: ${uploadError.message}`);

        const { data: updatedSession, error: updateError } = await client
          .from('interview_sessions')
          .update({ audio_url: objectPath })
          .eq('id', interviewId)
          .eq('user_id', userId)
          .select('id')
          .maybeSingle();

        if (updateError || !updatedSession) {
          await client.storage.from(INTERVIEW_RECORDING_BUCKET).remove([objectPath]);
          throw new Error(updateError?.message ?? 'The interview session was not found.');
        }

        uploadedUrlRef.current = objectPath;
        chunksRef.current = [];
        recordingBlobRef.current = null;
        if (mountedRef.current) {
          setAudioUrl(objectPath);
          setChunks([]);
          setStatus('uploaded');
        }
        callbacksRef.current.onUploadComplete?.(objectPath);
        return objectPath;
      } catch (caught) {
        reportError(caught);
        throw caught;
      }
    })();

    uploadPromiseRef.current = uploadPromise;
    try {
      return await uploadPromise;
    } finally {
      uploadPromiseRef.current = null;
    }
  }, [interviewId, reportError, stopRecorder, userId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelTokenRef.current += 1;
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore teardown errors if recorder already stopped.
        }
      }
      releaseOwnedStream();
      mediaRecorderRef.current = null;
    };
  }, [releaseOwnedStream]);

  return {
    status,
    chunks,
    audioUrl,
    error,
    startRecording,
    stopAndUpload,
    discardRecording,
    setCaptureEnabled,
  };
}
