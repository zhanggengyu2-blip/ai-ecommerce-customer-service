"""Outbox event and ticket are persisted in the same business transaction."""
from .events import record

def created(db,ticket):
    record(db,ticket)
