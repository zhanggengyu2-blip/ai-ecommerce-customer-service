# AI 电商统一客服与售后协同中心 V2.0

当前分支是用于简历和面试的静态作品集。进入首页即可使用统一客服工作台，体验数据由浏览器保存。正式访问域名为 [service.zack-chueng.cn](https://service.zack-chueng.cn)。

```bash
pnpm --dir app/frontend install --frozen-lockfile
pnpm --dir app/frontend build
```

构建输出为 `app/frontend/dist/`，可直接部署到 Nginx。打开「体验说明」可了解本地接待规则、数据存储范围并恢复初始数据。启动、发布及验收步骤见[静态作品集部署与验收](docs/静态作品集部署与验收.md)。

下文记录原 V2 全栈版本的功能及运行方式。使用[全栈分支](https://github.com/zhanggengyu2-blip/ai-ecommerce-customer-service/tree/feature/multichannel-service-v2)可按原命令运行。在当前分支运行全栈时请用下文带 `:fullstack` 的命令。

在原有 AI 电商智能客服基础上增量扩展的多平台、多店铺客服应用。一个客服团队可以在统一工作台接待已授权店铺的咨询，查询模拟订单事实，把需要跟进的售后诉求转成工单，再向企业协作系统提供脱敏异常事件。

## 实际可用的功能

- 员工登录、单一有效接待登录、在线状态、持久化聊天、人工接管、完结及接待历史。
- 复用 ChannelAccount 管理淘宝、京东、抖音电商及自营商城模拟店铺；新增、编辑、停启用及员工店铺授权。
- 同企业员工也需要明确的店铺授权；会话、消息、专属知识、订单、工单、调用记录和事件均校验店铺权限。
- 统一工作台展示平台、店铺、客户、最新消息、AI / 人工状态；支持平台、店铺、接待状态和关键词筛选。
- 企业共享模型配置；真实模型 Key 在服务端加密保存。AI 按会话店铺使用专属及企业共享知识，保留版本发布、Embedding（向量化）、混合检索、Rerank（重排序）与来源引用。
- 模拟消息通过独立渠道适配器转成统一消息；保留原始消息与内部记录的关联，重复送达不会重复入库。
- 售后工单：确认创建、关联会话及可选订单、指派处理人、待处理 → 处理中 → 已解决 → 已关闭、处理记录与重试去重。
- 模拟订单查询：正常待发货、超时未发货、运输中、物流异常。订单与会话店铺、客户关联。
- 工单及异常事件在同一次数据库保存中提交；事件唯一编号、脱敏摘要、指定店铺的对接凭证、增量查询与幂等确认接收。

## 模拟能力与接入边界

| 能力 | 当前实现 |
| --- | --- |
| 多平台消息 | 本地模拟适配器；没有接入淘宝、京东、抖音官方消息 API |
| 订单与物流 | 独立 Mock OrderAdapter（模拟订单查询层）；不执行发货、退款或库存操作 |
| AI 自动接待 | 配置模型并发布有效知识后使用真实模型 API；订单事实来自查询层，调用绑定店铺与会话 |
| 无 Key 演示 | “检查订单与售后”使用明确标注的规则演示辅助，不冒充真实 LLM 调用 |
| Coo 协同 | 事件记录、授权拉取、确认接收真实可用；Coo 项目、任务系统及 Webhook 主动推送尚未接入 |

没有复制 OMS、ERPNext、Coo Runtime 或完整订单履约引擎。本项目未完成生产规模、安全攻防或真实平台联调验证。

## 启动

使用 Python 3.12、Node.js 24、pnpm 11。默认本地 SQLite，不需要 Docker、Redis、Celery 或 OpenSearch。

从项目根目录执行：

```bash
python3.12 -m venv app/.venv
app/.venv/bin/python -m pip install -r app/backend/requirements.lock.txt
pnpm --dir app/frontend install --frozen-lockfile
pnpm --dir app/frontend build:fullstack
app/.venv/bin/python app/scripts/foundation_backend.py
```

前端构建后由同一后端提供页面：

- 工作台：http://127.0.0.1:8002/?mode=live
- 原有客户入口：http://127.0.0.1:8002/?mode=customer&store=qinghe
- 接口文档：http://127.0.0.1:8002/docs

首次启动创建本地随机密码与加密主密钥，保存在被忽略的 `app/var/foundation/`。账号和密码见 `local-login.txt`。已有 SQLite 会先备份再增量迁移，保留已有账号、聊天、知识和模型配置；不会重新初始化或清空数据。

开发前端时可另开终端：

```bash
cd app/frontend
VITE_API_TARGET=http://127.0.0.1:8002 pnpm dev:fullstack --host 127.0.0.1 --port 6174
```

开发入口为 http://127.0.0.1:6174/?mode=live。旧 `app/README.md`、旧电商后台和预览页不是当前 foundation 模式的运行说明。

本地开发入口会自动使用启动器创建的本机账号进入工作台，无需手动填写账号密码；前后端需同时运行。账号密码由开发服务器在本机读取，不写入浏览器源码。需要测试其他员工账号时，可使用 `?mode=live&login=1` 手动登录；正式构建继续使用原有登录及店铺权限校验。

## 五分钟演示

1. 用本地账号登录，进入“店铺管理”，点击“初始化多平台演示”。此操作只增加模拟店铺、四类订单、咨询和知识；重复执行不重复创建，也不重置原数据。
2. 到“会话工作台”，选择淘宝平台，打开 `demo-delay` 客户咨询。
3. 右侧“检查订单与售后”显示模拟订单超时、当前店铺有效知识及工单草稿建议。此按钮是规则演示辅助，无需模型 Key。
4. 点击“确认并编辑工单草稿”→“确认创建工单”。此时才创建待处理工单及一条待 Coo 接收的事件。
5. 查看工单详情，指派客服，切到处理中并记录核实进展，再查看“异常事件”。
6. 切回工作台，选择京东平台，继续处理物流异常客户。

如需演示真实 AI 自动接待：在“模型配置”保存自己的模型 Key；在“知识管理”逐店选择并重新发布演示知识，使其完成向量化；再开启 AI 自动接待。演示初始化的知识可供规则辅助直接读取，尚未向量化。已有等待人工的接待不会因开启 AI 而自动切回 AI；新建接待才遵循新设置。模型调用可能产生供应商费用。

详细讲解见[面试演示脚本](docs/V2面试演示脚本.md)。

## 验证

受控模型测试不调用付费供应商，使用临时数据库：

```bash
PYTHONPATH=app/backend JWT_SECRET=foundation-tests-distinct-local-key-2026 app/.venv/bin/python -m unittest discover -s app/backend/tests -v
pnpm --dir app/frontend test
pnpm --dir app/frontend build:fullstack
```

真实浏览器测试使用独立临时 SQLite 和测试账号，不读取现有聊天库或模型 Key：

```bash
pnpm --dir app/frontend exec playwright install chromium
pnpm --dir app/frontend test:e2e:fullstack
```

浏览器测试需要先完成前端构建。默认使用 `app/.venv/bin/python`，可通过 `E2E_PYTHON` 指定 Python 3.12 环境。截图保存在 `output/multichannel-v2/`，仅含自动创建的模拟数据。

## 架构与限制

- [V2 架构、审计与交付](docs/多平台V2架构与交付.md)
- [Coo 对接接口契约](docs/V2-Coo接口契约.md)
- [原有基础改造](app/FOUNDATION.md)与[模型知识能力](app/MODELS_KNOWLEDGE.md)
- [产品文档入口](docs/README.md)

知识向量仍存数据库并在本机检索，适用于小规模演示；后台任务使用数据库租约和本机线程。统一列表为小规模工作台实现，暂未做大规模懒加载和性能优化。附件、回复辅助、摘要生成、定时补位及复杂工单流转未在本次实现。SQLite 已验证；本轮未运行真实 MySQL 服务集成测试。

项目基于 AgentServe 修改，保留[Apache License 2.0](app/LICENSE)与[第三方来源说明](THIRD_PARTY_NOTICES.md)。不提交 API Key、生产客户记录或运行数据库。
