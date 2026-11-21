# 工程施工进度、历史与全息标注数据契约

本文描述 Gate 1–5 已实现的后端契约和兼容边界。共享请求与响应类型以 [types.ts](../../src/constructionProgress/types.ts) 为准，路由以 [http.ts](../../server/engineeringProgress/http.ts) 为准。文中不包含部署地址、业务库内容或实际资产指纹。

## 独立存储与身份

新业务仅使用数据根目录中的 engineering-state.sqlite，当前 schema 版本为 1。管理库的账号、会话、成员和权限继续作为唯一认证来源；新模块不修改原管理库 schema、旧业务集合、构件显隐或遮挡偏好。服务关闭时一并关闭新库连接和定时器。

新库不存在时，读取接口不创建数据库。GET /scopes 中 available 表示工程服务可用，initialized 表示新库是否已经存在。首次有效登记可创建新库，不能把 initialized=false 当作无权登记。已有文件版本不受支持时，新接口返回错误并保留原文件，不重建或清空；新模块定时器错误不导致旧管理服务退出。

工程实体 scopeId 由服务端生成。资料实例通过 projectId、libraryRecordId 显式绑定 scope；相同模型哈希不会自动合并不同实体。关联已有实体必须明确提供 scopeId 和 expectedScopeRevision。单元模型登记仍保存所属完整工程的物理构件目录；参考几何不计入施工状态或统计。

服务端核验已提交资料记录、删除标记、实际模型内容 SHA-256、可信目录及结构索引。排队后再次核验原绑定和实际模型，不能通过替换同一资料记录的模型继承旧实体身份。模型版本迁移不做隐式映射。客户端不能指定本机资源路径或任意资源 URL。当前接入只允许原资料库所属项目的资料；没有放宽为任意项目共享资产。

| 新库实体 | 保存内容 |
|---|---|
| engineering_scopes | 身份、目录、结构索引、时区、覆盖起日、成员摘要和修订 |
| engineering_bindings | 资料实例、所属实体、实际模型摘要和单元绑定 |
| component_progress | 稀疏当前状态投影 |
| progress_events | 追加状态事件、记录时间、生效时间和操作者 |
| progress_operations、progress_receipts、progress_audit | 操作结果、幂等回执、变更前后和权限依据 |
| progress_daily_snapshots | 完整项目日终快照及追加修订 |
| progress_snapshot_jobs | 持久化任务、尝试次数、下次重试时间和错误码 |
| engineering_documents | resource、config、annotation 三类独立修订文档 |

## 权限与请求边界

所有路由继承原管理服务的同源检查、会话认证和项目范围。请求通过 projectId 查询参数指定项目；写入体的 projectId 必须一致。POST 必须使用 application/json 和 X-Cesium-Library: 1 标记。标记不是身份凭证。新接口请求体上限为 8 MiB；未知字段、无效修订或成员整体拒绝，不改变旧接口限制。

| 能力字段 | 权威权限要求 | 用途 |
|---|---|---|
| read | read、models，且没有 taskIds 范围限制 | 读取实体、状态、历史和文档 |
| register | 上述读取条件及 admin | 登记实体、资源；重新排队日终任务 |
| write | 上述读取条件及 field | 当前施工状态变更 |
| correct | 上述读取条件及 confirm | 追加历史更正、确认或修改已确认设计值 |
| hologramWrite | 上述读取条件及 field | 展示配置和尺寸标注编辑 |

当前未建立任务范围到构件的授权映射，所以 taskIds 已定义的账号，包括空列表，不能使用本模块。capabilities 从本次权威 actor 计算，仅用于界面能力提示，不能代替每次后端授权。写入在共享队列内重新认证，异步资产校验后再认证，然后进入新库事务；撤权后的重试也会拒绝。此授权和事务边界针对当前单管理服务进程，不是跨两个数据库的分布式事务。

## 三态、事务、修订与幂等

施工状态只有 pending、inProgress、completed。完整状态返回 scope、components、counts；未产生事件的物理构件也明确返回 pending、revision=0、source=default。它不表示经过人工确认的未施工情况。counts 的三态数量之和等于 total；参考几何不参与计数。

选择器支持 all、components、group、unit、type，由服务端固化目录展开。components 的 ids 会去重；包含未知构件、参考对象、空范围或超预算范围时，整批失败。单批最多 100000 个物理构件，建议大范围操作使用服务端选择器。

当前变更须提供 expectedScopeRevision，可额外提供所选构件的 expectedComponentRevisions。资源与标注文档使用自己的 expectedRevision，新建时为 0。修订冲突返回 409，客户端应刷新并让操作者重新确认。相同状态的 no-op 不生成虚假状态事件。

状态投影、实际变化事件、操作、回执、审计，以及历史更正引出的快照任务，在新库同一 BEGIN IMMEDIATE 事务中提交。提交前故障全部回滚。幂等键按项目、操作者唯一：相同键及完全相同请求返回原结果，相同键用于不同请求返回 409。审计与回执都保存在新库，不向旧业务审计表追加记录。

网络中断、取消等待、5xx 或成功状态下的无效 JSON，不能据此判定未提交。客户端应保留原请求体和幂等键，重试确认；不要换键重发同一业务操作。已知 operationId 可查询原结果，限原操作者或管理员访问。中止浏览器请求不撤销服务端已提交事务。

## 日终快照与追加更正

业务日期使用项目 IANA 时区；按本地日期求日界，不把每个本地日固定为 24 小时。普通变更以真正进入事务时的日期记账，队列跨午夜不会沿用请求发起日。实体登记前不补造历史，未结束的当天不生成最终日终快照。

快照算法版本为 1：

1. 枚举目标日结束前已登记的该项目全部实体，校验保存的目录和成员摘要。
2. 按生效时间及事件序号重放事件；每个实体补齐全部物理构件，包括默认 pending。
3. 原始视图只使用日界之前已经记录的事件，即使停机后补追，也保持当时可知的信息。更正版使用对应任务固化的知识截止序号。
4. 保存完整 scopes、memberCount、模型身份、时区、知识截止、快照修订和 checksum。checksum 是对包含 scopes 与 memberCount 的规范化 JSON 求 SHA-256；读取正文时再次校验摘要和总成员数。
5. 完整快照与任务完成状态在同一事务发布；故障不发布半份快照。

历史更正需 confirm 权限、非空原因、effectiveDate、expectedSnapshotRevision 和当前 scope 乐观锁。日期必须从该实体覆盖起日到昨天，且目标日完整快照已生成。更正追加一条在目标日日终生效的事件，不修改原事件；后续已有的明确状态事件仍按生效顺序覆盖更正。必要时同步重算当前投影，并为受影响的已结束日期追加快照修订。旧快照保持可按 ID 读取，没有覆盖或删除快照的 API。

GET /snapshots?view=original 返回每日原始版本；view=corrected 返回每日最新版本，没有更正的日期仍可返回其原始快照。列表只传摘要及 scopeIds，正文按需读取。历史回看需匹配快照保存的模型身份；缺少对应资源时应明确提示，不能用当前模型冒充历史版本。

服务启动及默认每 60 秒扫描缺失日期，每轮最多处理 32 项任务。任务身份包括项目、业务日期、视图、知识截止及算法版本。SQLite 写事务承担工作锁和原子发布边界，没有另设 lease 状态。失败后记录错误码与指数退避时间，退避上限一小时；累计十次失败转为 failed。任务状态为 pending、complete、failed。

任务查询返回最近最多 500 项，含 attempts、nextAttemptAt、error。管理员带原因及幂等键重试时，将本项目所有未完成任务重新排队并重置尝试次数；响应 retried 只是重新排队数量，不代表快照已经生成。后续调度继续处理，界面可刷新查看状态。

## HTTP 接口

以下路径均相对于 /__management/engineering-progress，所有请求都需要项目上下文。类型名称对应共享 TypeScript 契约。

| 方法与路径 | 参数及响应 |
|---|---|
| GET /scopes | 可选 libraryRecordId；返回 available、initialized、scopes、bindings、capabilities、businessToday、timezone |
| POST /scopes/register | RegisterProgressScopeRequest；直接返回 scope、binding、operationId |
| GET /state?scopeId | 完整 ProgressStateResponse，包含业务日期和时区 |
| GET /scopes/:id/catalog | 返回该实体固化目录及 scope |
| POST /commands | SetProgressRequest，type=componentProgress.set；直接返回 ProgressOperationResult |
| POST /corrections | ProgressCorrectionRequest；直接返回 ProgressOperationResult |
| GET /snapshots | view=original 或 corrected，可选 businessDate；返回每日摘要、scopeIds、业务日期及时区 |
| GET /snapshots/:id | 直接返回完整 ProgressSnapshot |
| GET /history?scopeId | 可选 componentId、businessDate、after、limit；返回 events、nextAfter、limit |
| GET /operations/:id | 返回该操作已提交的原始结果 |
| GET /snapshot-jobs | 返回 jobs 数组，最多 500 项 |
| POST /snapshot-jobs/retry | projectId、idempotencyKey、reason；返回 operationId、retried；/snapshot-jobs 为同义 POST 路由 |
| GET /audit?scopeId | 返回该实体最近 200 条新业务审计 |
| GET /hologram/resources?scopeId | 返回 resources、availableUnits；候选单元含 unitId、count、modelSha256、modelUrl、structureUrl |
| POST /hologram/resources | 写入上下文、unitId、expectedRevision、reason；返回 resource、operationId |
| GET /hologram/config?scopeId&resourceId | 返回 config，未设置时为 null |
| POST /hologram/config | 写入上下文、resourceId、expectedRevision、reason、value；返回 config、operationId |
| GET /dimensions/annotations?scopeId | 可选 componentId；返回 annotations 数组 |
| POST /dimensions/annotations | 写入上下文、componentId、measurementKey、expectedRevision、reason、value；返回 annotation、operationId |

写入上下文为 projectId、scopeId、assetFingerprint、idempotencyKey。登记请求另使用 libraryRecordId，可选显式 scopeId 和 expectedScopeRevision。普通状态变更的 reason 可省略；提供时必须有效，不能用空字符串代替省略。历史更正和文档修改的 reason 必填。

历史事件按 eventSeq 升序分页，after 为排他游标，limit 范围 1–1000、默认 100。businessDate 按生效时间过滤当日本地日界，适合查询当天实际变更及追加更正。接口不把分页事件清单当作完整日终快照。

## 全息资源、展示与尺寸

资源关联保存已核验单元的模型及结构地址、内容摘要、成员列表和原模型版本。URL 由服务端生成，资源内容不写回原包。展示配置是独立文档，可保存 overlay/exploded 模式、透明度、线框、展开方向与距离、整体或单构件层级、逐级 step、旋转、缩放、单件显隐和总显隐。指定构件必须属于关联资源。

尺寸文档将 automatic、design 与人工展示分开。automatic 的 key 与 method 必须逐项匹配下表，几何版本必须匹配实体版本或资产指纹；不接受任意 method。它记录客户端量测来源，不代表后端重新计算或认证设计尺寸。原 axis 和 custom: 存储语义保持兼容，custom: 仍不能伪造 automatic。

| measurementKey | automatic.method | 几何来源语义 |
|---|---|---|
| axisX、axisY、axisZ | source-axis-aabb | 原几何对应轴向包围跨度 |
| verticalSpan | source-z-span | 桩/柱源 Z 竖向跨度，不能冒充斜轴长度 |
| circularDiameter | source-validated-circle | 足够周向采样、等半径以及截面共心等径核验后的直径 |
| orientedLength、orientedWidth | source-oriented-rectangle | XY 凸包矩形正交边及顶底同截面核验后的定向长宽 |
| orientedHeight | source-z-span | 承台源 Z 高度 |
| nearestCenterSpacing | source-validated-center-spacing | 同资源、同目录类型、已核验截面几何中心的最近水平距离 |

分类几何未通过对应校验时，前端提供原因，不生成自动数值。统计件数及源 Z 顶/底坐标只读，不使用尺寸保存接口；因此不会把件数伪装成米或为可能为负的坐标放宽非负尺寸限制。上述可靠尺寸沿用独立人工展示、设计值、恢复自动和审计流程，不需数据库迁移。
分类算法只使用实际引用的 POSITION 顶点及完整节点变换，先还原已核验源 Z-up 米制坐标。圆截面每层至少12个外凸包顶点，最大周向缺口不超过45°；每个顶点高程层必须共心等径，不能以方形外接圆、椭圆、变截面或倾斜柱代替。矩形必须实际凸包四角正交，各高度的四角一致，不能用世界轴 AABB 假定构件纵横长度。几何比较容差为0.1 mm与构件最大跨度百万分之一的较大者，仅反映源浮点几何一致性，不是测量精度或设计公差承诺。

分类计算每件最多100000个实际引用顶点、128个顶点高程层，最近邻同类型最多2000件；超过预算或校验失败时保留旧 XYZ 跨度并显示不可判定原因。源 Z 顶底坐标的高程基准未核验，不称为正式标高。统计仅含已核验结构包真实成员；所有同类型构件的等截面圆形或矩形中心均通过校验后才提供最近中心间距，不能把包围盒中心当作工程中心。没有已核验尺寸语义的类型明确提示，不能把类型名称加到 XYZ 跨度上冒充专属尺寸。

人工 displayValue 为 null 表示恢复自动显示，不删除设计来源。design 保存独立数值、单位、来源及 verified 状态。已确认设计值完全不变时，field 用户仍可调整展示、位置和引线；首次确认、修改、删除或撤销已确认设计值需要 confirm。标注支持软删除、文字、单位、前后缀、锚点、偏移、引线及端点；每次保存都有原因、独立修订、幂等回执和审计。

## 故障与回退兼容

输入无效、鉴权失败、缺失对象、修订冲突、资源版本变化、目录或快照校验失败，会明确返回错误，不静默接受部分成员或重新绑定模型。常见状态包括 400 参数错误、401/403 身份或权限错误、404 对象不存在、409 修订或版本冲突、413 请求体超限、503 新库版本或完整性异常；具体失败还应读取 error/code/message 内容。

浏览器关闭、切换项目/模型或撤权后，应取消等待并丢弃旧代次响应；取消本身不改变服务端提交结果。历史和渲染请求使用独立中止与代次检查，防止旧数据覆盖新选择。新业务效果退出时释放独立显示资源，原构件显隐、遮挡及原业务状态继续由原模块管理。

回退采用代码兼容隔离：旧版本不依赖新路由和 engineering-state.sqlite，原业务库结构保持原样。切换代码前正常停止写入并关闭服务连接，保留所有业务文件，包括新库和仍有效的 SQLite 辅助文件；不恢复旧业务库备份、不删除新库、不把旧库覆盖到当前数据上。旧代码运行期间，新模块入口和数据访问暂不可用，已提交的新业务数据仍保留。重新运行兼容 schema 的新代码后可继续读取并补追日终任务；补追只重放已有事件，不推测停用期间的实际施工情况。

该隔离设计不等同于任意未来版本可无条件回退。未知新库版本会拒绝访问，需显式兼容迁移；跨版本模型身份迁移也需要独立方案。专项测试验证了旧库数据摘要不变和新库故障后重开，不把这些测试表述为已经完成任意旧二进制的生产回退演练。

## 已验证能力与范围

后端与 API 专项共 33 项通过，覆盖完整目录、显式实体绑定、25258 件合成构件批量、三态统计、权限与撤权、乐观锁、幂等、事务回滚、排队后模型变化、跨午夜、23/25 小时日界、停机补追、失败重启、完整项目快照、多次更正、设计确认权限以及不确定网络响应。追加专项直接验证了 failed 日终任务手动重排、同键不重复审计、排队后撤权拒绝、真实重试 HTTP 路由，以及六项分类几何尺寸的保存/恢复与严格方法白名单。成功 200 返回有效但结构不完整的 JSON 也按结果不确定处理；真实服务提交后模拟返回空对象，再以原体原键重试，验证仍为同一操作且仅一条事件。测试入口为 [store.test.ts](../../server/engineeringProgress/store.test.ts)、[http.test.ts](../../server/engineeringProgress/http.test.ts)、[api.test.ts](../../src/constructionProgress/api.test.ts)。

原管理与安全接口专项共 32 项通过。隔离 HTTP 测试对旧管理库各表 schema/行摘要及资料元数据、模型摘要做操作前后比较，确认新业务未改变这些旧数据。测试生成合成业务库，不复制正式数据库作为测试底座。

独立真实浏览器旧功能链共 35 项通过，执行了主页面新入口、原工程构件操作、临建设施保存与恢复、机械/邻营分类与报警、摄影变换及 AR 进入退出和故障恢复，以及原模型旋转微调、颜色/亮度/照明、透明度保存刷新与原材质恢复。各专项页面异常为零，显式采集的渲染异常为零；原模型历史脚本未采集的错误类型不计作额外监测证据。受控保存失败的预期网络错误及开发服务器缺失站点图标的 404 均单独核对。入口见 [progress-main-compatibility-browser.mjs](../../tests/progress-main-compatibility-browser.mjs)、[verify-machinery-construction-ranges.mjs](../../tools/verify-machinery-construction-ranges.mjs)、[photogrammetry-transform-browser.mjs](../../tests/photogrammetry-transform-browser.mjs)、[model-edit-appearance-browser.mjs](../../tests/model-edit-appearance-browser.mjs)；透明度另以独立合成夹具补充，不修改原脚本断言。这些是功能兼容证据，不代表现场定位精度或任意设备上的性能保证；全量回归与发布验收由发布记录另行给出。
