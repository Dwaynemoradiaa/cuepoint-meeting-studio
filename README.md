# Cuepoint

Cuepoint is a meeting studio for making video calls, asking questions about the discussion, and finding the moment behind a decision. A cue point marks a place in a recording. Here it links a spoken claim or commitment to its timestamp and supporting document.

## First five minutes on Windows

1. Extract the release ZIP into a folder. Install Python 3.11 or 3.12 if Windows cannot find Python.
2. Double-click **Start Cuepoint.cmd** in the extracted folder. The first run installs dependencies and opens a browser. Keep the terminal open.
3. Choose **Start a meeting**, enter your display name and click **Enter meeting**. A meeting title is optional. Your microphone and camera start off.
4. In the room, use **Copy invite**. A participant can open the link directly or choose **Join with a link** on the lobby. A localhost invitation works on the same computer. Use the HTTPS deployment below for people on other devices.

For on-device server transcription, double-click **Start Cuepoint with local captions.cmd**. Its first run installs Faster-Whisper and downloads an English model. Open **Captions → Start my captions** in your call. Room creation, chat, timestamped notes, and document search work without provider keys.

## During a meeting

The video stage opens first. Pick a tool on the control bar to reveal its side panel. On small screens more controls are available under **More**.

| Control | What you can do |
| --- | --- |
| Mic, Camera, Share | Turn devices on or off and share your screen. |
| Chat | Send messages to people in this room. |
| Captions | Start your own captions, see other speakers, or save a timestamped written note. Using the browser’s speech service requires a separate opt-in. |
| Kid | Open your private live answer panel. Kid can answer spoken questions using general knowledge or optional meeting documents. |
| More → Ask copilot | Ask about a shared document or the conversation. With captions on, say “Hey Cuepoint, which decisions were made?” Select a citation to read its source. |
| More → Shared documents | Paste source material or import a TXT, Markdown, or CSV file up to 96 KB. |
| More → Decisions and source checks / Follow-ups | Save decisions and assign tasks with links to specific transcript moments. Spoken commitments can generate suggested follow-ups. |
| More → Record my microphone | Share a clip of your own audio. Others see the recording indicator. |
| More → Detect raised hand locally | Turn on the camera and hold an open palm in its upper half. Raise your hand manually from the same menu. |
| Leave | Leave and rejoin later, or choose **End for everyone** as host to close the room and open its recap. |

## Kid in a live call

1. On the Cuepoint service in Render, open **Environment**, add `GEMINI_API_KEY` with your Google AI Studio key, save and deploy. For a local run, put the same value in `.env`. The default answer model is `gemini-flash-latest`. Override it with `KID_MODEL` if needed. An existing OpenAI-compatible `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL` also work. Keys belong on the server.
2. Each participant who wants suggestions chooses **Kid → Turn on Kid**. The room shows **Kid on**. Each person who wants their spoken questions recognized chooses **Start my captions**. On Render, choose **Use Gemini captions** to stream microphone audio for transcription using the same key. You can also choose browser recognition on a supported device. Configured Deepgram or Faster-Whisper providers remain available.
3. Ask a question aloud. In a two-person meeting Kid can infer the other participant. In a group use their display name or “Host”. Clear follow-ups use the recent exchange. An open group question can be claimed once with **Answer this**. Private answers stream into the recipient’s panel. **Expand** gives long explanations more room.
4. **Kid settings → Use shared documents** includes relevant excerpts in the next answer. The model can answer general questions without documents.

If your browser reports a speech network error, choose **Use Cuepoint captions**. The Render Docker image includes an English recognizer that processes the microphone on the meeting server. Gemini Live can also switch to it on disconnect. The default limit is three concurrent English caption streams per server process on the free instance. Set `CUEPOINT_CAPTION_STREAMS` when you have measured capacity on a larger instance. Kid still uses the configured answer model. When Google explicitly rejects a Gemini key, the room shows the error before enabling Kid. [English caption model and license](https://alphacephei.com/vosk/models)

Captions remain part of the shared transcript. Kid sends the spoken question and relevant follow-up context to the configured model. Answers are delivered over the recipient’s authenticated request and held in that browser tab for the call. **Turn off Kid** clears the private answer history. Interim text depends on the speech provider. Shared microphones identify the participant who owns the device.

## After the call

The recap opens on the actual meeting’s duration, participants, decisions, and open follow-ups. Select **Transcript**, **Sources**, **Insights**, or **Copilot** to explore further. **Export** downloads Markdown notes or structured JSON, and shared audio clips are playable in the overview. Returning participants can open **My meetings** on the same browser to find past rooms, compare completed meetings in **Team trends**, and update follow-ups. A room membership is stored in the browser you used to join.

## Deploy on Render for calls on different devices

1. Push the extracted project folder to a **new GitHub repository**. Its top level should show `Dockerfile`, `render.yaml`, `frontend/`, and `backend/`.
2. In Render, choose **New → Blueprint**, connect that repository, and review the proposed `cuepoint-meeting-studio` web service. The Dockerfile builds the React frontend and runs FastAPI together.
3. After the deploy succeeds, open the service’s **onrender.com** URL. Create a room there and copy its invite. To limit who can create rooms, set `CUEPOINT_HOST_CODE` on the service.
4. For durable team use, configure a PostgreSQL database with the `vector` extension and S3-compatible object storage. The basic blueprint runs with SQLite and local clips on Render’s ephemeral filesystem. A restart or redeploy can discard that local data.

The included blueprint requests a single free web service. Media relays, databases, object storage, model calls, and capacity beyond that service use whatever infrastructure you configure. [Render Docker guide](https://render.com/docs/docker) · [Persistent storage](https://render.com/docs/disks)

## Runtime options

Copy `.env.example` to `.env` for local configuration. Enter the same names in your host's environment settings for a deployed service.

| Feature | Configuration |
| --- | --- |
| Small-room video | WebRTC mesh and STUN work by default. Set `TURN_URL`, `TURN_USERNAME`, and `TURN_PASSWORD` to reach participants behind restrictive networks. The mesh room limit is eight. |
| Larger-room video | Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. Cuepoint issues short-lived participant grants. LiveKit routes media. The application room limit becomes 64. Provision and measure the capacity of your media server for your participants. |
| Streaming speech | Set `DEEPGRAM_API_KEY`. Its live stream includes word-level diarization and shows numbered voices when people share one microphone. The local alternative is `STT_PROVIDER=whisper` plus the dependencies in `requirements-whisper.txt`. Set `WHISPER_MODEL` to select a different model or local path. The optional Docker build argument is `WITH_WHISPER=1`. |
| Grounded model answers | Set `LLM_API_KEY`, optionally `LLM_BASE_URL` and `LLM_MODEL`, for an OpenAI-compatible chat-completions API. The copilot sends the question and selected room passages. Without a key, it returns relevant source text. If the model fails or omits citations, Cuepoint shows the retrieved evidence. |
| Database and semantic search | Set `DATABASE_URL` to a PostgreSQL URL. The database user needs access to pgvector. Set `ENABLE_EMBEDDINGS=1` to index meeting passages using a compatible 1,536-dimensional embedding model. The first queries index documents in batches. |
| Recording storage | Set `S3_BUCKET`, credentials and `AWS_REGION`. Set `S3_ENDPOINT_URL` for an S3-compatible provider such as R2. Clips are readable through room-authenticated routes and limited to 24 MiB each. |
| Background analytics | Set `REDIS_URL` and run `celery -A backend.cuepoint.jobs:queue worker -l INFO`. Closing a meeting or completing a follow-up can refresh its versioned analytics cache in the background. Review requests also compute fresh results if the worker is unavailable. |

Copilot evidence and vector search are scoped to the meeting. Audio sharing and captions are separate choices. Gemini Live receives the opted-in microphone stream when you select Gemini captions. Faster-Whisper processes the input on the Cuepoint server. Deepgram receives the opted-in audio when configured. Browser recognition can use the browser vendor’s service. Raised-hand detection uses your camera on your own device and broadcasts a hand-raised event. The portable release bundles the model and WebAssembly files.

## Understanding the numbers

The **Insights** tab measures speaking time and words per minute from caption timing. Typed notes are omitted. An overlapping start means another person had more than 0.2 seconds of speech left. Listening time is estimated from time present minus speaking time. Lexical tone markers reflect words in the transcript. Deepgram’s shared-mic voice numbers apply within one speech stream. Participant charts group by microphone owner.

**Team trends** aggregates completed meetings joined in this browser. It shows speaking share grouped by display name, frequently repeated concern topics, per-meeting comparisons, and follow-up completion. Give people distinct display names when comparing participants. The two databases and the SFU architecture support separate deployments and workers. The room limits are configuration limits. The release has not undergone a production concurrency benchmark.

## Develop and verify

Use Node 22+ and Python 3.11 or 3.12. The source contains the React UI, FastAPI API, collaboration protocol, meeting artwork, and tests.

```sh
npm ci
npm run build:web
python -m pip install -r requirements.txt
python -m uvicorn backend.cuepoint.api:app --port 8000
```

Open `http://localhost:8000`. Rebuild the UI after editing its source. The desktop launcher includes prebuilt assets. For the local multi-service stack, `docker compose up --build` starts FastAPI, PostgreSQL with pgvector, Redis, and the analysis worker.

```sh
npm run build
npm test
python -m unittest discover -s tests -p "test_*.py"
```

The optional WebRTC integration test uses `aiortc` to deliver real audio and video frames over two local peer connections. The optional speech integration uses FFmpeg and the installed Whisper model. From the project root, run `python -m tests.speech_integration` after installing `requirements-whisper.txt`.

The hosted workspace uses the included edge adapter with D1 room records, R2 clips, incremental signaling, and browser captions where available. The downloadable FastAPI edition adds server-streamed speech, LiveKit, PostgreSQL/vector search, and the Redis worker. To invite colleagues, use a deployment they can open.

## Assets

The cobalt wave background was made for Cuepoint. Synthetic speech and example conversations are available to automated tests in `tests/fixtures`. The Inter font license is bundled in `frontend/public/media`. The MediaPipe Tasks Vision 0.10.21 JavaScript/WASM runtime and the official Gesture Recognizer model are bundled in `frontend/public/vision/vendor`. Third-party licenses also accompany the compiled JavaScript. [MediaPipe Gesture Recognizer](https://developers.google.com/edge/mediapipe/solutions/vision/gesture_recognizer) · [Model](https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task)
