# arisa-signaling-server

Daemon Arisa tool for minimal standalone WebRTC signaling with public, in-memory rooms.

The manifest declares the daemon entrypoint:

```json
{
  "daemon": {
    "command": "node index.js daemon",
    "scope": "global",
    "autoStart": true,
    "health": "internal",
    "healthPath": "/signaling/health",
    "publicPath": "/signaling",
    "websocketPath": "/signaling/ws"
  }
}
```

## Run

```bash
cd tools/signaling-server
npm install
npm start -- --port 8787
```

Default endpoints:

- `GET /signaling`
- `GET /signaling/help`
- `GET /signaling/health`
- `GET /signaling/ice-servers`
- `GET /signaling/client.js`
- `WS /signaling/ws?room=ROOM&peer=PEER`

For `arisa.sh/signaling`, run this service behind the site/proxy and forward `/signaling/*` to the Node process.

## ICE servers

```js
const { iceServers } = await fetch("https://arisa.sh/signaling/ice-servers").then(r => r.json())
const pc = new RTCPeerConnection({ iceServers })
```

By default this returns a public STUN server. When `turnUrls` is empty, the daemon derives UDP and TCP TURN URLs from `publicBaseUrl` and reuses the managed `turn-server` secret when available. Each response carries its own time-limited credentials, so do not cache or share it between clients.

TURN can also be configured explicitly in the tool's `config.js`:

- `turnUrls`: array of TURN URLs
- `turnSecret`: shared coturn REST API secret, with `turnTtlSeconds` as the credential lifetime
- `turnUsername` and `turnCredential`: static credentials, used when there is no shared secret

## Protocol

Connect:

```js
const ws = new WebSocket("wss://arisa.sh/signaling/ws?room=my-room&peer=peer-a")
```

Server sends:

```json
{ "type": "joined", "room": "my-room", "peer": "peer-a", "peers": ["peer-b"] }
```

Presence events:

```json
{ "type": "peer-joined", "peer": "player-b" }
{ "type": "peer-left", "peer": "player-b" }
```

Relay to one peer:

```json
{ "type": "offer", "to": "player-b", "sdp": "..." }
{ "type": "answer", "to": "player-a", "sdp": "..." }
{ "type": "ice", "to": "player-b", "candidate": {} }
{ "type": "message", "to": "player-b", "data": { "ready": true } }
```

Relay to everyone else in the room by omitting `to`:

```json
{ "type": "broadcast", "data": { "kind": "ready" } }
```

Allowed relay types: `offer`, `answer`, `ice`, `candidate`, `signal`, `message`, `broadcast`.

## Browser helper

```html
<script src="https://arisa.sh/signaling/client.js"></script>
<script>
  const signaling = new ArisaSignaling({ room: 'my-room', peer: 'peer-a' })
  signaling.on('joined', ({ peers }) => console.log('existing peers', peers))
  signaling.on('message', ({ from, data }) => console.log(from, data))
  signaling.message({ hello: true }, 'player-b')
</script>
```

The helper connects to the server that served `client.js`, so it also works from other sites. Messages sent before the socket opens are queued.

## Limits

Configured in the tool's `config.js`:

- `maxRooms` default `1000`
- `maxPeersPerRoom` default `32`
- `maxMessageBytes` default `65536`
- `peerHeartbeatMs` default `30000`
- `basePath` default `/signaling`
- `publicBaseUrl` default `http://localhost:8787/signaling`

Rooms are removed as soon as their last peer leaves. A peer with more than `maxPeersPerRoom * maxMessageBytes` unread bytes is disconnected.
