# B/C 最终设计与交付状态

本文记录 B/C 当前正式设计、已验证范围和剩余联调边界。它描述最终生产路径，不记录历史分支、临时提交或过渡兼容方案。

## 1. 最终角色边界

| 模块 | 权责 |
| --- | --- |
| A | Cloud Project、Task/execution、ResourceRef、HumanNeeded、confirmation、receipt 和 ProjectRecord 的唯一权威。 |
| B | Coordinator、Worker Runner、durable journal/outbox，以及 A/C/E 编排。 |
| C | Principal、OIDC/Device/Agent 凭据与身份、HTTP/WebSocket transport、持久 Inbox 和 B/C 节点公开服务。 |
| E | Content Space/OpenContent、正文与文件、Provider 凭据、materialize、agent download/upload。 |

B 不复制 A 的状态机或 Server 算法，C 不承担 Coordinator 或 Worker 业务实现，A 不保存 E 正文、Token、本地路径或本地 handle。模块之间只经过公开合同和 Host 扩展点。

## 2. Package 与组合原则

B 以 `@sciforge/domain-project-coordinator` 作为独立的所有权、安装、版本和发布单元。Coordinator、Worker Runner、journal/outbox、公共合同、main entrypoint 与可选 renderer entrypoint 属于同一个 package 和同一个版本；UI 可选，但不能拆成另一个独立版本的 B 产品。

Package 通过标准 manifest 和生成式 composition 被发现。Host 只依赖通用 Domain SDK、capability 和 internal-service 扩展点，不维护 B/C domain-ID switch、中央功能表或第二套 IPC。

C 以独立 collaboration-node package 提供 Principal、Cloud 调用和 Inbox 交付。B 通过 C 的 `collaboration.bc-node` 公共服务访问 A，不导入 C 私有实现，也不直接持有 OIDC 或 Device credential。

## 3. Project 创建与自然语言入口

Project 创建采用一条正式路径：用户通过 SciForge Agent Runtime 用自然语言表达项目目标，Agent 调用受治理的 Project 创建 capability。该 capability 负责生成并校验结构化输入，再写入 A。

B 不保留手工 Project 创建表单，也不增加 renderer 专用 `project.create`、并行 IPC 或测试旁路。这样可以保证自然语言入口、Agent、桌面 UI 和后续自动化最终汇聚到同一个 capability 与 A 写入路径。

创建 Project 后，A 向 Coordinator Agent 投递项目事件，B 再读取 A 的 coordination view 与 capability directory 开始规划。

## 4. Coordinator 正式流程

```text
A Project 事件
  -> C 持久 Inbox 并投递给 B
  -> B 读取 A coordination view / capability directory
  -> Agent Runtime 生成结构化 Plan 和 Task proposal
  -> B 校验成员、Worker 能力、证据、资源、预算和 revision
  -> A HumanNeeded 请求 Project Owner 决策
  -> Owner approve / reject
  -> approve 产生绑定精确 proposal 的 confirmation
  -> B 使用同一 confirmation 创建 Task
  -> A 向目标 Worker Agent 投递 task.offered
```

同一 Project 的 Coordinator 消息串行处理。Plan、HumanNeeded、confirmation 和 A 写入使用持久状态与稳定幂等键；响应不确定时，只允许以同一 key、同一 payload 重放。重复 Inbox 消息不能重复创建 Plan、HumanNeeded 或 Task。

Project Owner 始终是人工决策者。以下动作不能由 Agent 静默替代：初次 Task 分派、重新分派或取消、结果接受/拒绝，以及最终 Project 收尾。Agent 可以提供建议和推荐理由，但决定必须通过 A 的 HumanNeeded/confirmation 或 Owner 的权威操作完成。

## 5. Worker Runner 正式流程

```text
C 收到 task.offered
  -> B 先按 (taskId, executionId) durable queue
  -> C 才可 ACK Inbox
  -> B 校验 assignee 与 execution fence
  -> A portable ResourceRef
  -> E materialize / agent download
  -> Agent Runtime
  -> E agent upload-new
  -> A 创建输出 ResourceRef
  -> B 提交 StructuredTaskResult
  -> Owner 审查并接受 ProjectRecord
```

Worker journal、锁和恢复主键统一为 `(taskId, executionId)`。Agent 启动和 E 外部写入前先持久化阶段；崩溃后不能自动重跑结果未知的 Agent，也不能重复上传结果未知的文件。所有 progress、ResourceRef 和 terminal write 都在发送前重新检查 A execution fence。

成功结果只包含：

- `summary`
- `criterionEvidence`
- `resourceRefIds`
- 可选 `logSummary`

正文、完整日志、Token、绝对路径、workspace-relative path、本地 handle、Provider 内部 ID 和 portable envelope 不进入 A 的 StructuredTaskResult。

## 6. 可选 GUI 的边界

B renderer 与 backend 同包同版本。GUI 只呈现和操作下列 B 协调对象：

- Project 当前状态和目标
- 结构化 Plan 与 Task 依赖
- Project 成员、可用 Worker 和能力状态
- 推荐执行者与推荐理由
- HumanNeeded、确认状态和 Owner 决策入口
- Task 进度、异常和重试/改派建议
- Project Record、证据与结果审查状态
- 最终总结和收尾状态

GUI 不提供第二个手工 Project 创建表单，不保存 A 状态副本，不直接写 A 数据库，不展示或接收 OIDC Token、E Provider Token、本地路径或文件正文。所有命令仍调用 package 自己的受治理 capability；关闭可选 renderer 不影响 B backend 和 Worker Runner 运行。

## 7. 当前交付与验证事实

### 已验证

- 同一个真实云 Project `prj_781878f1ab954094bffa98015060d8ed` 已连续验证：自然语言目标 -> Coordinator 结构化 Plan 与 Linux Worker 推荐 -> HumanNeeded -> Owner approve -> confirmation -> Task 创建 -> 独立 Linux Worker AgentRuntime -> StructuredTaskResult -> Owner 接受 Task Result -> B 生成最终 Summary -> Owner 接受 Summary -> project.complete HumanNeeded -> Owner approve -> Project `completed@11`。
- 真实 Task 为 `tsk_5ba07b6c05394effaca641e8dcbf2307`，execution 为 `exe_58201538f02e46319eb13f1c944d7c95`，由独立 Linux Worker `agt_65d746f7650e47089f87566742df0f2f` 执行；Task Result `rec_0e10834c0b744d808c843c58a24af207` 与最终 Summary `rec_fac072ee6076417bad980317fcde60ca` 均由 Owner 正式接受。
- 该次连续实测没有使用 Owner-direct Task 绕过 Coordinator，也没有手工调用 Worker Task API；A 保持 Project/Task/execution/HumanNeeded/ProjectRecord 权威，B 通过 C 的正式传输与 Principal 边界运行。
- Worker durability、同 key/同 payload 重放、旧 execution 拦截、ResourceRef 边界和 terminal fence 有自动化覆盖。
- B package 测试：53 passed。
- C package 测试：47 passed。
- 生成式 domain composition freshness check：通过。
- capability governance check：通过。

### 尚未完成或不能扩大表述

- 真实 E Provider 尚未接入这条已验证主链；当前文件 materialize/download/upload 使用 E 公共 port 的 Mock 实现。因此可以确认 B/E 合同与编排，不可以宣称真实 OpenContent 文件闭环已经通过。
- 自动化测试覆盖断线重放、重复消息、stale execution、取消和崩溃恢复边界，但跨两台或更多真实设备的全部异常矩阵尚未形成完整验收证据。尤其是物理设备断网、撤销、改派、旧节点迟到写入和恢复后的连续 ACK，仍需按真机测试清单逐项留证。
- 主链通过不等于所有异常路径通过；未执行的真实设备场景保持“待真机验证”，不能用 Fake A、Mock E 或单机测试替代。

## 8. 后续真机异常验证清单

1. Coordinator 断网后重连，同一 Inbox 不重复创建 HumanNeeded 或 Task。
2. Worker 在 Agent 启动前断网，可安全恢复；Agent 已启动但结果未知时进入人工恢复，不自动重跑。
3. E 上传结果未知时不自动重复上传；恢复后只重放已持久化的精确 A 写入。
4. Task 改派或产生新 executionId 后，旧 Worker 的 progress、ResourceRef 和 terminal write 全部被 execution fence 拒绝。
5. Device 或 Agent 被撤销后，credential、WebSocket、Inbox 和 outbox 均 fail closed。
6. Owner 拒绝、confirmation 过期或 superseded 时，不创建 Task，不复用旧 confirmation。
7. 两台真实设备断线重连后保持连续 ACK，不丢失也不重复执行关键消息。
8. 接入真实 E 后重复完整文件链路，并验证 Token、正文、路径和本地 handle 不进入 A。

当前交付结论为：B/C 的一次连续正式端到端真实云主链已经通过，完整状态机自动化回归与组合治理检查通过；真实 E 文件闭环和完整跨设备异常路径仍待单独验收，不能由本次无文件输入的成功主链替代。
