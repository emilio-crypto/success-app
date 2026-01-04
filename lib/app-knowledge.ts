export const APP_KNOWLEDGE = `
App name: Success Class (LiveKit Meet).
Purpose: Video conferencing for education with LiveKit.
Stack: Next.js App Router, React, LiveKit Components, LiveKit Server SDK.

Core routes:
- /: landing page with Demo and Custom connection tabs.
- /rooms/[roomName]: main meeting room experience.
- /custom: connect to a custom LiveKit server with a token.
- /docs: developer API documentation.

Primary UI:
- Main video grid (local camera + screen share tiles).
- Right sidebar with panels (Agent, Chat, Captions, Translator, Settings).
- Bottom control bar for mic, camera, screen share, chat, agent, captions, translator, settings, invite, leave.

Features:
- End-to-end encryption toggle on join.
- Screen sharing.
- Chat panel for in-room messages.
- Participants are managed by LiveKit; room state is stored in session storage to restore on refresh.
- Optional recording endpoints if S3 settings are provided.

Server API routes:
- GET /api/connection-details: creates a LiveKit participant token.
- POST /api/room/mute: host mute controls for remote tracks.
- POST /api/room/mute-all: mute all participants (host control).
- POST /api/room/remove: remove a participant.
- POST /api/transcription: live captions via Deepgram.
- POST /api/agent: AI assistant via Ollama Cloud.
- GET /api/record/start and /api/record/stop: room recording controls.
`.trim();
