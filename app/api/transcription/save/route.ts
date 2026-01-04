import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return null;
  }

  return createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function POST(request: NextRequest) {
  try {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return new NextResponse('Supabase env is not configured', { status: 503 });
    }

    const { meetingId, segments } = await request.json();

    if (!meetingId || !segments || !Array.isArray(segments)) {
      return new NextResponse('Invalid payload', { status: 400 });
    }

    if (segments.length === 0) {
      return NextResponse.json({ saved: 0 });
    }

    // Consolidate segments into one text block
    const fullText = segments
      .map((seg: any) => {
        const speaker = seg.speakerName || seg.source || 'Unknown';
        return `[${speaker}]: ${seg.text}`;
      })
      .join('\n');

    const sourceLang = segments[0]?.language || 'auto';
    const speakerId = segments[0]?.source || 'batch';

    // Check for existing transcript, most recent first
    const { data: existingRows, error: fetchError } = await supabase
      .from('transcript_segments')
      .select('id, source_text')
      .eq('meeting_id', meetingId)
      .order('created_at', { ascending: false })
      .limit(1);

    if (fetchError) {
      console.error('Supabase fetch error:', fetchError);
      return new NextResponse('Database error', { status: 500 });
    }

    const existing = existingRows && existingRows.length > 0 ? existingRows[0] : null;

    if (existing) {
      const updatedText = existing.source_text + '\n\n-- MANUAL SAVE --\n' + fullText;
      const { error: updateError } = await supabase
        .from('transcript_segments')
        .update({
          source_text: updatedText,
          source_lang: sourceLang,
          speaker_id: speakerId,
          created_at: new Date().toISOString(),
        })
        .eq('id', existing.id);

      if (updateError) {
        console.error('Supabase update error:', updateError);
        return new NextResponse('Database error', { status: 500 });
      }
    } else {
      const { error: insertError } = await supabase
        .from('transcript_segments')
        .insert({
          meeting_id: meetingId,
          source_text: fullText,
          source_lang: sourceLang,
          speaker_id: speakerId,
        });

      if (insertError) {
        console.error('Supabase insert error:', insertError);
        return new NextResponse('Database error', { status: 500 });
      }
    }

    return NextResponse.json({ saved: segments.length });
  } catch (error) {
    console.error('Save transcription error:', error);
    return new NextResponse('Internal error', { status: 500 });
  }
}
