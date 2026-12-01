# 六大功能中心与对象管理

基线：`24f79e0c2a62613417c61f61077949aee147c97e`（临建设施 1.1.0 基线及自动初始高度）。开发分支：`codex/function-centers-object-management-20261109`。

## 功能入口

| 中心 | 入口 |
| --- | --- |
| 数据资源中心 | 倾斜摄影、CAD 图纸、工程模型导入、GIS 数据、已保存资料 |
| 三维场景中心 | 对象目录与显示、已布置模型、标绘 |
| 施工管理中心 | 临建规划 |
| 安全监测中心 | 施工机械、邻近营业线管控 |
| 巡检融合中心 | 视频 AR |
| 展示汇报中心 | 平台总览、电子沙盘、三维汇报 |

左侧按中心展开并支持关键词搜索，例如输入“便道”定位到临建规划。窄屏以“功能中心”按钮打开导航。管理/现场工作台顶部也提供六中心入口，返回工程工作台仍执行原项目、权限和草稿检查。原 `?screen=management`、`?screen=safety`、legacy 入口与独立 AR V2 链接保留。

桌面导航复用 12 个原有专业按钮及其事件监听，切换时复用同一个 Cesium Viewer。

## 对象操作

| 操作 | 数据影响 |
| --- | --- |
| 隐藏/显示 | 保留对象和资料，通过现有个人显示偏好调整场景 |
| 图层移出场景 | 仅卸载本次运行的对象；保留资料库记录、原件、对象编号、显示分组，可重新载入 |
| 资料库删除资料 | 明确提示删除平台保存的记录与文件副本及引用影响，沿用原删除权限与确认 |
| 机械删除 | 沿用原机械删除命令，确认台账、模型、当前管控配置的影响，历史业务记录保留 |
| 临建配置/删除 | 复用原方案编号、专业编辑器和删除确认，保留自动初始高度逻辑 |
| 标绘配置 | 按选中编号打开已有对象，不另建记录，不自动移动镜头 |

“移出场景”是当前会话操作，重新打开平台仍按原规则自动恢复资料；它不是长期禁用自动加载。对象暂时卸载时保留其分组，明确删除才清理相应成员。

机械资源详情将“机械配置”和“台账资料”区分：配置进入同一机械编辑器，台账资料维护资格、状态等业务属性。沙盘场布、进度和风险说明仍保留各自已有编号及数据，界面明确其展示用途；不按名称自动合并到正式任务或临建方案。

## 编辑与失败处理

- 临建有未保存编辑、预览、取点或计算时，离开前确认；取消保持草稿。保存或删除进行中拒绝切换。
- 模型放置、标绘/重绘/贴图过程中阻止跳到其他编辑器，显示完成或取消提示。
- 目录配置先核验目标存在及可访问，再切换并选中同一记录；异步导航按有效请求顺序处理。
- 主动项目切换执行草稿检查，权限撤销强制清除失去授权的预览。既有浏览器存储模块的项目能力范围不扩大。

## 原版验证记录

验证使用独立检出目录、Node.js 24.22.1、仓库 `package-lock.json` 的 `npm ci`，没有更改依赖清单或锁文件。

```sh
npm run build
node tools/run-temporary-works-regression.mjs related --output output/function-centers-validation
node --experimental-transform-types --import ./tools/test-module-loader.mjs --test src/workbenchNavigation.test.ts src/functionCenters.test.ts tests/function-centers-dom.test.mjs tests/function-center-management.test.mjs src/objectEditorSelection.test.ts src/foundationPitDisplay.test.ts src/markupDisplay.test.ts
node --experimental-transform-types --import ./tools/test-module-loader.mjs --test tests/scene-library-cad-lifecycle.test.mjs tests/machinery-documents-workspace.test.mjs
git diff --check
```

临建/CAD/显示相关回归 514 项、导航与对象专项 34 项、资料生命周期及机械资料专项 27 项全部通过，共 575 项。验证摘要和源文件指纹见 `function-centers-validation.json`。构建保留大型分包警告，本次未实施按需加载改造。

浏览器实际检查 `/tools/fixtures/function-centers-ui.html` 的六中心布局、便道搜索、被阻止的切换保持高亮、正常入口切换、对象目录、移出场景和重新载入。该页使用真实导航与目录组件以及明确标记的内存样例，不请求业务后台。

当前云浏览器 WebGL2 检测不可用，真实平台在 Cesium Viewer 初始化时报 RuntimeError。真实三维渲染、所有专业面板端到端交互、私有模型及传感器联动尚未在本次浏览器环境验收；隔离界面验证和 CPU 测试不代替这些验收。

本改动没有实施数据库/原件迁移、全平台多项目统一、跨库引用阻断、新监测接口或场景空洞修复。资料永久删除的跨库引用约束仍沿用现状，删除前需核对关联用途。

## 本机验收

先在独立工作区检出上述分支，沿用现有依赖、私有资源和部署流程。测试至少覆盖：六中心及原 URL 入口可达；机械/临建/基坑/标绘目录配置打开选中对象；编辑中切换可拒绝；移出场景后原件可重载；机械删除后场景和台账同步；自动初始高度与后续升降仍有效。

当前交付为开发分支及审查请求。用户电脑的运行目录、端口、真实数据、服务和浏览器存储未由本次工作替换。正式切换前在用户本机完成以上三维验收，依照仓库现有部署流程保留运行版本与数据备份。
