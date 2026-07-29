"""
Represents a command to be sent to the browser agent.
"""

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone


@dataclass
class BrowserCommand:
    action: str
    params: dict = field(default_factory=dict)
    id: str = field(default_factory=lambda: str(uuid.uuid4()))
    protocol_version: str = "1.0.0"
    timestamp: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "type": "command",
            "protocolVersion": self.protocol_version,
            "timestamp": self.timestamp,
            "action": self.action,
            "params": self.params,
        }
