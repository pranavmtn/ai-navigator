"""
REST API + WebSocket gateway server.

Usage:
    python -m gateway.server

Endpoints:
    GET /api/browser/ping   — ping the connected browser agent
"""

import asyncio
import json

from aiohttp import web

from .browser_gateway import BrowserGateway

gateway = BrowserGateway()


async def handle_ping(request: web.Request) -> web.Response:
    try:
        resp = await gateway.ping()
        return web.json_response(
            {
                "success": resp.success,
                "latency": round(resp.latency_ms),
                "agent_time": resp.agent_time,
                "protocol": resp.protocol_version,
            }
        )
    except RuntimeError as e:
        return web.json_response({"success": False, "error": str(e)}, status=503)
    except asyncio.TimeoutError:
        return web.json_response({"success": False, "error": "Timeout"}, status=504)


async def on_startup(app: web.Application):
    await gateway.start()


async def on_cleanup(app: web.Application):
    await gateway.stop()


def create_app() -> web.Application:
    app = web.Application()
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    app.router.add_get("/api/browser/ping", handle_ping)
    return app


if __name__ == "__main__":
    web.run_app(create_app(), host="localhost", port=3000)
