export async function generateContentProxy(params: {
  model: string;
  contents: any[];
  systemInstruction?: string;
  generationConfig?: any;
}) {
  const response = await fetch('/api/ai/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!response.ok) {
    const err = await response.json();
    throw new Error(err.error || 'Failed to generate content');
  }
  return response.json();
}

/**
 * Streams a line: `onClip` runs for each sentence as soon as its audio is ready, so
 * speech starts in well under a second instead of after the whole answer.
 */
export async function streamTTS(
  text: string,
  voice: string,
  lang: string,
  onClip: (base64: string) => Promise<void>,
): Promise<void> {
  const response = await fetch('/api/tts/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, lang }),
  });
  if (!response.ok || !response.body) throw new Error('TTS stream failed');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let played = 0;

  const handle = async (line: string) => {
    const payload = JSON.parse(line);
    if (typeof payload.audio === 'string' && payload.audio) {
      await onClip(payload.audio);
      played += 1;
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) await handle(line);
    }
    if (done) break;
  }
  if (buffer.trim()) await handle(buffer.trim());
  if (played === 0) throw new Error('TTS returned no audio');
}

/**
 * Returns one or more audio clips (base64). Long lines come back as several clips so
 * the first one can start playing immediately instead of waiting for the whole line.
 */
export async function generateTTS(text: string, voice: string, lang: string): Promise<string[]> {
  const response = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, lang }),
  });
  if (!response.ok) throw new Error('TTS request failed');
  const data = await response.json();
  if (Array.isArray(data.clips) && data.clips.length > 0) return data.clips as string[];
  if (typeof data.audio === 'string' && data.audio) return [data.audio];
  throw new Error('TTS returned no audio');
}
