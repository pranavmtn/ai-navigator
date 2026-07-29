"""Allow running with: python -m gateway"""
from .server import create_app
from aiohttp import web

web.run_app(create_app(), host="localhost", port=3000)
