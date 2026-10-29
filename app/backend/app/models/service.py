"""Customer-service records, deliberately separate from the legacy commerce/OMS tables."""
from datetime import datetime
from sqlalchemy import ForeignKey, String, Text, DateTime, JSON, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from .base import Base, utcnow


class ChannelEnvelope(Base):
    __tablename__='channel_envelope'
    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column(ForeignKey('tenant.id'), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey('channel_account.id'), index=True)
    external_platform: Mapped[str] = mapped_column(String(32))
    external_store_id: Mapped[str] = mapped_column(String(128))
    external_conversation_id: Mapped[str] = mapped_column(String(128))
    external_message_id: Mapped[str] = mapped_column(String(128))
    external_order_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    received_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    payload: Mapped[dict] = mapped_column(JSON)
    fingerprint: Mapped[str] = mapped_column(String(64))
    message_id: Mapped[int] = mapped_column(ForeignKey('message.id'))
    __table_args__=(UniqueConstraint('tenant_id','account_id','external_message_id',name='uq_channel_envelope'),)


class ServiceOrder(Base):
    __tablename__='service_order'
    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column(ForeignKey('tenant.id'), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey('channel_account.id'), index=True)
    external_order_id: Mapped[str] = mapped_column(String(128))
    customer_id: Mapped[int | None] = mapped_column(ForeignKey('user.id'), nullable=True)
    conversation_id: Mapped[int | None] = mapped_column(ForeignKey('conversation.id'), nullable=True)
    status: Mapped[str] = mapped_column(String(32))
    shipment_status: Mapped[str] = mapped_column(String(32))
    product_name: Mapped[str] = mapped_column(String(128))
    amount: Mapped[str] = mapped_column(String(32))
    promised_ship_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    tracking: Mapped[list] = mapped_column(JSON, default=list)
    data_source: Mapped[str] = mapped_column(String(24), default='MOCK')
    __table_args__=(UniqueConstraint('tenant_id','account_id','external_order_id',name='uq_service_order_external'),)


class ServiceTicket(Base):
    __tablename__='service_ticket'
    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column(ForeignKey('tenant.id'), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey('channel_account.id'), index=True)
    platform_code: Mapped[str] = mapped_column(String(32))
    conversation_id: Mapped[int] = mapped_column(ForeignKey('conversation.id'), index=True)
    order_id: Mapped[int | None] = mapped_column(ForeignKey('service_order.id'), nullable=True)
    source_message_id: Mapped[int | None] = mapped_column(ForeignKey('message.id'), nullable=True)
    ticket_type: Mapped[str] = mapped_column(String(32))
    description: Mapped[str] = mapped_column(Text)
    priority: Mapped[str] = mapped_column(String(16), default='NORMAL')
    status: Mapped[str] = mapped_column(String(16), default='PENDING', index=True)
    assignee_id: Mapped[int | None] = mapped_column(ForeignKey('user.id'), nullable=True)
    created_by: Mapped[int] = mapped_column(ForeignKey('user.id'))
    source: Mapped[str] = mapped_column(String(24), default='MANUAL')
    request_id: Mapped[str] = mapped_column(String(64))
    fingerprint: Mapped[str] = mapped_column(String(64))
    draft_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    resolution: Mapped[str] = mapped_column(Text, default='')
    revision: Mapped[int] = mapped_column(default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    __table_args__=(UniqueConstraint('tenant_id','created_by','request_id',name='uq_ticket_request'),
                    UniqueConstraint('tenant_id','draft_key',name='uq_ticket_draft'),)


class TicketNote(Base):
    __tablename__='ticket_note'
    id: Mapped[int] = mapped_column(primary_key=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey('service_ticket.id'), index=True)
    actor_id: Mapped[int] = mapped_column(ForeignKey('user.id'))
    status: Mapped[str] = mapped_column(String(16))
    content: Mapped[str] = mapped_column(Text, default='')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ExceptionEvent(Base):
    __tablename__='service_exception_event'
    id: Mapped[int] = mapped_column(primary_key=True)
    event_id: Mapped[str] = mapped_column(String(36), unique=True)
    event_type: Mapped[str] = mapped_column(String(64), default='after_sale.exception_detected')
    tenant_id: Mapped[int] = mapped_column(ForeignKey('tenant.id'), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey('channel_account.id'), index=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey('service_ticket.id'), index=True)
    order_id: Mapped[int | None] = mapped_column(ForeignKey('service_order.id'), nullable=True)
    exception_type: Mapped[str] = mapped_column(String(32))
    summary: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(24), default='WAITING_COO')
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    __table_args__=(UniqueConstraint('tenant_id','ticket_id','event_type',name='uq_ticket_exception_event'),)


class IntegrationCredential(Base):
    __tablename__='service_integration_credential'
    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column(ForeignKey('tenant.id'), index=True)
    name: Mapped[str] = mapped_column(String(100))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    store_ids: Mapped[list] = mapped_column(JSON)
    can_ack: Mapped[bool] = mapped_column(default=False)
    active: Mapped[bool] = mapped_column(default=True)
    created_by: Mapped[int] = mapped_column(ForeignKey('user.id'))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
