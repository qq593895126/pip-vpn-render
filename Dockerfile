# VLESS-over-WebSocket proxy (Deno) for Render.com
# Ported from the Cloudflare Workers version — same protocol logic, same UUID.
FROM denoland/deno:2.9.8

WORKDIR /app

COPY main.ts .

EXPOSE 8000

# --allow-env=PORT is required: main.ts reads the listen port from the $PORT
# env var that Render injects (defaults to 8000 when unset).
CMD ["run", "--allow-net", "--allow-env=PORT", "main.ts"]
