// VLESS-over-WebSocket proxy for Deno Deploy.
// Ported from the Cloudflare Workers version (worker.js) — same protocol logic,
// same UUID. Deploy on Deno Deploy (dash.deno.com) as a playground / project
// with this file as the entrypoint, then connect with v2box using:
// vless://09987610-033a-4a5c-8f9a-e8b2d66cb73f@<your-project>.deno.dev:443?encryption=none&security=tls&type=ws&path=%2F#Pip-VPN-Deno

const UUID = '09987610-033a-4a5c-8f9a-e8b2d66cb73f';

function bytesToUuid(bytes: Uint8Array): string {
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function handleWebSocket(socket: WebSocket): void {
  socket.binaryType = 'arraybuffer';

  let remoteConn: Deno.Conn | null = null;
  let remoteWriter: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let writeChain = Promise.resolve();

  const closeRemote = () => {
    try { remoteConn?.close(); } catch (_e) { /* ignore */ }
  };

  socket.addEventListener('message', (event: MessageEvent) => {
    const data = event.data;
    if (typeof data === 'string') return;
    const buf = new Uint8Array(data);
    writeChain = writeChain.then(async () => {
      try {
        if (!remoteConn) {
          if (buf.length < 18) return;
          const version = buf[0];
          if (bytesToUuid(buf.slice(1, 17)).toLowerCase() !== UUID.toLowerCase()) {
            socket.close();
            return;
          }
          let offset = 17;
          const addonLen = buf[offset];
          offset += 1 + addonLen;
          const command = buf[offset];
          offset += 1;
          if (command !== 1) { socket.close(); return; } // TCP only
          const port = (buf[offset] << 8) | buf[offset + 1];
          offset += 2;
          const addrType = buf[offset];
          offset += 1;
          let address;
          if (addrType === 1) {
            address = Array.from(buf.slice(offset, offset + 4)).join('.');
            offset += 4;
          } else if (addrType === 2) {
            const len = buf[offset];
            offset += 1;
            address = new TextDecoder().decode(buf.slice(offset, offset + len));
            offset += len;
          } else if (addrType === 3) {
            const parts = [];
            for (let i = 0; i < 8; i++) {
              parts.push(((buf[offset + i * 2] << 8) | buf[offset + i * 2 + 1]).toString(16));
            }
            address = parts.join(':');
            offset += 16;
          } else { socket.close(); return; }

          // Deno equivalent of cloudflare:sockets connect()
          remoteConn = await Deno.connect({ hostname: address, port });
          remoteWriter = remoteConn.writable.getWriter();

          // Forward ONLY the payload to the target — the VLESS response
          // header must NOT go to the target.
          const firstPayload = buf.slice(offset);
          await remoteWriter.write(firstPayload);

          // VLESS response header [version, 0] goes back to the CLIENT,
          // prepended to the first chunk received from the target.
          const header = new Uint8Array([version, 0]);
          let headerSent = false;
          remoteConn.readable.pipeTo(new WritableStream({
            write(chunk) {
              try {
                if (!headerSent) {
                  headerSent = true;
                  const out = new Uint8Array(header.length + chunk.length);
                  out.set(header, 0);
                  out.set(chunk, header.length);
                  socket.send(out);
                } else {
                  socket.send(chunk);
                }
              } catch (_e) { /* ignore */ }
            },
            close() { try { socket.close(); } catch (_e) { /* ignore */ } },
            abort() { try { socket.close(); } catch (_e) { /* ignore */ } },
          })).catch(() => { try { socket.close(); } catch (_e) { /* ignore */ } });
        } else {
          await remoteWriter!.write(buf);
        }
      } catch (_e) {
        closeRemote();
        try { socket.close(); } catch (_e2) { /* ignore */ }
      }
    }).catch(() => {});
  });

  socket.addEventListener('close', closeRemote);
  socket.addEventListener('error', closeRemote);
}

// Render injects the listen port via the $PORT env var; default to 8000 locally.
const PORT = Number(Deno.env.get('PORT') ?? '8000');

Deno.serve({ port: PORT }, (request) => {
  if (request.headers.get('Upgrade') !== 'websocket') {
    return new Response('OK', { status: 200 });
  }
  const { socket, response } = Deno.upgradeWebSocket(request);
  handleWebSocket(socket);
  return response;
});
