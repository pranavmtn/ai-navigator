"""
Structured response for the system.ping command.
"""

from dataclasses import dataclass


@dataclass
class PingResponse:
    success: bool
    latency_ms: float
    agent_time: str
    protocol_version: str

    def to_dict(self) -> dict:
        return {
            "success": self.success,
            "latency_ms": round(self.latency_ms, 2),
            "agent_time": self.agent_time,
            "protocol_version": self.protocol_version,
        }

    def __str__(self) -> str:
        if self.success:
            return (
                f"Ping successful\n"
                f"  Latency: {round(self.latency_ms)} ms\n"
                f"  Protocol: {self.protocol_version}\n"
                f"  Agent Time: {self.agent_time}"
            )
        return "Ping failed"
