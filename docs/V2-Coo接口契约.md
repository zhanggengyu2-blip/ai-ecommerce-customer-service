# V2 → Coo 售后异常接口契约

当前实现采用授权拉取（Pull）和确认接收（Ack），不访问 Coo 仓库。所有事件来自已由客服确认创建的工单；摘要只使用固定问题类别，不输出工单描述、完整聊天、客户姓名、电话或地址。事件不代表异常已被调查证实，也不代表业务已解决。

## 身份与权限

管理员用现有员工登录调用：

- `GET /api/admin/integration-credentials`：查看凭证范围与状态，不返回密钥。
- `POST /api/admin/integration-credentials`：生成凭证，密钥只在该次响应中返回。请求为 `{"name":"Coo 售后接入","store_ids":[3],"can_ack":true}`。
- `DELETE /api/admin/integration-credentials/{id}`：立即撤销凭证。

服务端只保存 SHA-256 密钥摘要。普通客服和客户不能生成凭证；员工 JWT（登录凭证）及客户凭证不能调用 Coo 接口。对接凭证也不能读取聊天、订单和工单全文。

新店铺不会自动加入既有凭证范围。停用企业或店铺会停止对应访问。实际部署应使用 HTTPS、妥善保管对接凭证，并由双方协商轮换策略。

## 增量拉取

`GET /api/integrations/coo/events?after_sequence=0&limit=50`

请求头：`Authorization: Bearer <专用对接凭证>`。`limit` 为 1–100。

示例响应（ID 仅为示例，使用实际响应中的值）：

```json
{
  "items": [
    {
      "sequence": 1,
      "event_id": "b8f91e53-120f-4f50-a1a4-ebf9b161d3a2",
      "event_type": "after_sale.exception_detected",
      "source_system": "ai_customer_service",
      "tenant_id": 1,
      "platform_code": "TAOBAO",
      "store_id": 3,
      "ticket_id": 1,
      "order_id": 1,
      "exception_type": "SHIPMENT_DELAYED",
      "summary": "客服确认登记发货延迟，等待进一步核实",
      "occurred_at": "2026-10-29T02:00:00+00:00",
      "status": "WAITING_COO",
      "acknowledged_at": null,
      "data_source": "LOCAL_SIMULATION",
      "delivery_mode": "PULL",
      "webhook_status": "NOT_CONFIGURED"
    }
  ],
  "has_more": false,
  "next_sequence": 1
}
```

| 字段 | 含义 |
| --- | --- |
| sequence / next_sequence | 数据库递增游标；排序与分页用途，允许不连续 |
| event_id | UUID，消费去重的稳定业务标识 |
| tenant_id / store_id / ticket_id / order_id | 内部整数 ID；order_id 可空，不能当外部 OMS 订单 ID |
| platform_code | TAOBAO、JD、DOUYIN 或 SELF |
| exception_type | SHIPMENT_DELAYED、LOGISTICS_EXCEPTION、PRODUCT_ISSUE、REFUND_ISSUE、OTHER |
| occurred_at | 带时区 ISO 8601 时间，服务端输出 UTC |
| status | WAITING_COO 或 ACKNOWLEDGED，只表示接收状态 |
| data_source | 当前订单和平台的本地模拟来源标记 |

Coo 应先持久化处理结果或收件记录，再保存 `next_sequence`。因网络失败重复拉取时，用 event_id 去重。查询包含已经确认的历史事件，不是只返回待处理事件。若扩大凭证的店铺范围，需使用新凭证并从 0 拉取；不可沿用旧范围的游标跳过新增店铺的旧事件。

## 确认接收

`POST /api/integrations/coo/events/{event_id}/ack`

请求头仍使用专用对接凭证，不需要正文。凭证必须开启 `can_ack`。成功返回该事件，状态为 ACKNOWLEDGED，设置 acknowledged_at。对同一事件重复确认返回原确认时间，不重复产生事件或工单。

确认只表示外部系统已接收，不推进售后工单状态，也不表示完成调查、退款或发货。

## 错误

- `401 INTEGRATION_AUTH_REQUIRED`：未使用专用凭证、凭证无效或已撤销。
- `403 INTEGRATION_READ_ONLY`：只读凭证不能确认接收。
- `404 EVENT_NOT_FOUND`：事件不存在或不在凭证授权的有效店铺范围。
- `422`：游标或分页参数不正确。

响应使用现有 `detail.code`、`detail.message` 格式。接口 OpenAPI 说明位于运行服务的 `/docs`。

## 后续主动通知

`foundation/events.py` 保留 EventNotifier 接口。未来 Webhook 实现应复用 event_id、脱敏事件结构和同事务事件记录，增加签名验证、超时、重试、失败记录和消费去重。当前没有发送 HTTP 通知，没有投递重试队列，也没有 Coo 任务编号；不要把 WAITING_COO 描述成“已推送成功”。
