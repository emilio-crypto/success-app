import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const { text, targetLanguage } = await request.json();

    if (!text || !targetLanguage) {
      return new NextResponse('Missing text or targetLanguage', { status: 400 });
    }

    const apiKey = process.env.OLLAMA_API_KEY;
    const baseUrl = process.env.OLLAMA_BASE_URL;
    const model = process.env.OLLAMA_MODEL || 'gpt-oss-120b-cloud';

    if (!apiKey || !baseUrl) {
      return new NextResponse('Ollama not configured', { status: 503 });
    }

    // System prompt to ensure clean translation for TTS
    const systemPrompt = `You are a professional real-time translator. Translate the given text into ${targetLanguage}. 
Output ONLY the translated text. Do not include explanations, notes, or quotes. 
Keep the tone natural for spoken conversation.`;

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
        temperature: 0.3,
        max_tokens: 500,
      }),
    });

    if (!response.ok) {
      const errorData = await response.text();
      console.error('Ollama API error:', errorData);
      return new NextResponse('Translation failed', { status: 500 });
    }

    const data = await response.json();
    const translatedText = data.choices?.[0]?.message?.content?.trim();

    if (!translatedText) {
      return new NextResponse('Empty translation returned', { status: 500 });
    }

    return NextResponse.json({ translatedText });
  } catch (error) {
    console.error('Translation route error:', error);
    return new NextResponse('Internal error', { status: 500 });
  }
}
