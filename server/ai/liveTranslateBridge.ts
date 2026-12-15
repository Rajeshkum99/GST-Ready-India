import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Modality, type LiveServerMessage } from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { adminAuth } from '../../src/lib/firebase-admin.ts';
import { getConfiguredApiKey, liveAi } from './geminiClient.ts';

const VALID_LANG_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const VALID_VOICE_RE = /^[a-zA-Z0-9_-]{2,48}$/;

export function attachLiveTranslateWebSocketBridge(httpServer: {
  on: (
    event: 'upgrade',
    listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void,
  ) => unknown;
}): void {
  const wss = new WebSocketServer({ noServer: true });
  wss.on('error', (err) => {
    console.error('Live translate WebSocketServer error:', err);
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const rawUrl = req.url ?? '/';
    let pathname = '/';
    try {
      pathname = new URL(rawUrl, 'http://localhost').pathname;
    } catch {
      return;
    }

    if (pathname !== '/ws/live-translate') {
      // Leave Vite HMR and any other upgrade paths untouched
      return;
    }

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      void handleLiveTranslateConnection(clientWs, rawUrl);
    });
  });
}

async function handleLiveTranslateConnection(clientWs: WebSocket, rawUrl: string): Promise<void> {
  let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
  let closed = false;

  const sendJson = (payload: Record<string, unknown>) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  try {
    getConfiguredApiKey();

    const parsedUrl = new URL(rawUrl, 'http://localhost');
    const token = parsedUrl.searchParams.get('token')?.trim() ?? '';
    const targetLangRaw = parsedUrl.searchParams.get('targetLang')?.trim() ?? 'hi';
    const voiceRaw = parsedUrl.searchParams.get('voice')?.trim() ?? '';

    if (!token) {
      sendJson({ error: 'Unauthorized: Missing sign-in token for live translation.' });
      clientWs.close(1008, 'Unauthorized');
      return;
    }

    await adminAuth.verifyIdToken(token);

    const targetLanguageCode = VALID_LANG_RE.test(targetLangRaw) ? targetLangRaw : 'hi';
    const usePresetVoice =
      voiceRaw && voiceRaw !== 'MIRROR' && VALID_VOICE_RE.test(voiceRaw);

    session = await liveAi.live.connect({
      model: 'gemini-4-live-translate',
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        translationConfig: {
          targetLanguageCode,
          echoTargetLanguage: false,
        },
        ...(usePresetVoice
          ? {
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceRaw } },
              },
            }
          : {}),
      },
      callbacks: {
        onopen: () => {
          sendJson({ ready: true, targetLanguageCode });
        },
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          if (content?.inputTranscription?.text) {
            sendJson({ inputTranscript: content.inputTranscription.text });
          }
          if (content?.outputTranscription?.text) {
            sendJson({ outputTranscript: content.outputTranscription.text });
          }
          for (const part of content?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              sendJson({ audio: part.inlineData.data });
            }
          }
          if (content?.interrupted) {
            sendJson({ interrupted: true });
          }
        },
        onerror: (err) => {
          const msg = err instanceof Error ? err.message : 'Live translation session error.';
          sendJson({ error: msg });
        },
        onclose: () => {
          if (!closed && clientWs.readyState === WebSocket.OPEN) {
            sendJson({ closed: true });
            clientWs.close(1000, 'Upstream closed');
          }
        },
      },
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to connect to live translation.';
    sendJson({ error: msg });
    clientWs.close(1011, msg.slice(0, 120));
    return;
  }

  clientWs.on('message', (data) => {
    if (!session || closed) return;
    try {
      const parsed = JSON.parse(data.toString()) as { audio?: string };
      if (typeof parsed.audio === 'string' && parsed.audio.length > 0) {
        session.sendRealtimeInput({
          audio: { data: parsed.audio, mimeType: 'audio/pcm;rate=16000' },
        });
      }
    } catch {
      // Ignore malformed client audio packets
    }
  });

  clientWs.on('close', () => {
    closed = true;
    try {
      session?.close();
    } catch {
      // Ignore close cleanup errors
    }
  });
}
