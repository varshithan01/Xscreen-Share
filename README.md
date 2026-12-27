# Xcreen Share

Meeting app with screen sharing, built with Node.js, Express and LiveKit.
## Screenshots

![Xcreen Share screenshot 1](Xscreen_01.jpg)
![Xcreen Share screenshot 2](xscreen_02.jpg)
![Xcreen Share screenshot 3](xscreen_03.jpg)
![Xcreen Share screenshot 4](xscreen_04.jpg)
![Xcreen Share screenshot 5](xscreen_05.jpg)
![Xcreen Share screenshot 6](xscreen_06.jpg)

## Features
- Create a meeting with a code and invite link
- Waiting room with approve and reject
- Camera, mic, screen share and chat (private messages, file sharing (no per-file limit, 5 GB per meeting by default)), whiteboard, raise hand, reactions, quiz and invite popup
- Host, admin and participant roles, enforced on the server
- Mute, remove, promote, demote and end meeting
- Participant limit (default 20)

## Setup
1. Create a project at livekit.io.
2. `npm install`
3. Copy `.env.example` to `.env` and fill in the LiveKit values and a long random `SESSION_SECRET`.
4. `npm start`, then open http://localhost:3000

## Test
`npm test`

## Limitations
- Meetings are held in memory and reset when the server restarts.
- Removal blocks the app session, but a removed person could join again with a new request, and a technical user could reuse a LiveKit token for up to 10 minutes.
- Screen capture needs HTTPS on any host other than localhost.
