# Kyoumei - The Beat Syncer

![Kyoumei](showcase/public/demo-poster.webp)

**[See screenshots and a demo video](https://kyoumei-kappa.vercel.app)**

Create a room, share the 6-digit code, and every device plays the same song at the same second.

## Run
```bash
npm install && npm --prefix client install
npm run build        # build the UI
npm start            # http://localhost:3001  (phones on the same Wi-Fi: http://<your-ip>:3001)
```
Dev mode (hot reload): `npm run dev:server` and `npm run dev:client` (UI on :5173).

Data (SQLite db + uploaded songs) lives in `./data`, or set `DATA_DIR`. Port: `PORT`.

## How sync works
The server stores only *when* the current song started (server ms). Each client
estimates its clock offset from the server (lowest-RTT of several pings), computes
`position = serverNow - startedAt`, and corrects drift every second (rate nudge
0.97/1.03 for small drift, seek above 300 ms). The server's own timer moves to the
next song, so everyone advances together.

## Song library
Every uploaded song goes into one shared library, playable on the home page and in every room.
Uploading needs a name + PIN; only the uploader can edit or delete a song. The library password
(`data/library-password.txt`, used on `/library`) can manage all of them. Tests: `npm test`.

## Roles
- **admin**: the device that created the room (token kept in localStorage). Playlists, roles, kick.
- **dj**: can play/pause/seek/skip.
- **listener**: listens only. The admin can also tick "Let everyone control playback".
