"""
Gateway that sends commands to a connected browser agent via WebSocket server.
"""

import asyncio
import json
import time
from typing import Optional

import websockets

from .browser_command import BrowserCommand
from .ping_response import PingResponse


class BrowserGateway:
    """
    WebSocket server that accepts one browser agent connection
    and provides methods to send commands and wait for results.
    """

    def __init__(self, host: str = "localhost", port: int = 8765):
        self.host = host
        self.port = port
        self._agent_ws = None
        self._pending: dict[str, asyncio.Future] = {}
        self._server = None

    # --- Server lifecycle ---

    async def start(self):
        self._server = await websockets.serve(self._on_connect, self.host, self.port)
        print(f"[Gateway] Listening on ws://{self.host}:{self.port}")

    async def stop(self):
        if self._server:
            self._server.close()
            await self._server.wait_closed()
            print("[Gateway] Stopped")

    # --- Connection handler ---

    async def _on_connect(self, ws):
        print("[Gateway] Agent connected")
        self._agent_ws = ws
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                self._handle_message(msg)
        except websockets.ConnectionClosed:
            pass
        finally:
            print("[Gateway] Agent disconnected")
            if self._agent_ws is ws:
                self._agent_ws = None

    def _handle_message(self, msg: dict):
        msg_type = msg.get("type")

        if msg_type == "register":
            print(f"[Gateway] Agent registered: {msg.get('agent', {}).get('agentId', '?')}")
            return

        if msg_type == "heartbeat":
            # Send heartbeat_ack
            if self._agent_ws:
                asyncio.ensure_future(
                    self._agent_ws.send(json.dumps({"type": "heartbeat_ack"}))
                )
            return

        if msg_type in ("result", "error"):
            cmd_id = msg.get("id")
            future = self._pending.pop(cmd_id, None)
            if future and not future.done():
                future.set_result(msg)
            return

    # --- Send command ---

    async def send_command(self, command: BrowserCommand, timeout: float = 10.0) -> dict:
        if not self._agent_ws:
            raise RuntimeError("No agent connected")

        future = asyncio.get_event_loop().create_future()
        self._pending[command.id] = future

        await self._agent_ws.send(json.dumps(command.to_dict()))

        try:
            return await asyncio.wait_for(future, timeout=timeout)
        except asyncio.TimeoutError:
            self._pending.pop(command.id, None)
            raise

    # --- Ping ---

    async def ping(self, agent_id: Optional[str] = None) -> PingResponse:
        cmd = BrowserCommand(action="system.ping")
        t0 = time.perf_counter()
        result = await self.send_command(cmd)
        latency = (time.perf_counter() - t0) * 1000

        data = result.get("data", result)
        return PingResponse(
            success=data.get("success", False),
            latency_ms=latency,
            agent_time=data.get("agentTime", ""),
            protocol_version=data.get("protocolVersion", ""),
        )
